// sync-call-status
// Asks ElevenLabs how each still-pending AI reminder call ended and sorts it:
//   completed (shown as "Responded") - the client answered, the whole message
//       played without being cut, and the AI ended the call itself.
//   failed / no-answer / busy - everything else, with a reason in error_reason:
//       not answered, busy or rejected, voicemail, or the client hung up before
//       the message finished (including picking up and cutting in a few seconds).
//
// Called by the app when the dashboard or a call list opens. Only touches the
// caller's own calls, or those of agents the caller manages.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// A call still without a final state after this long is treated as failed.
const STALE_AFTER_MS = 15 * 60 * 1000;
const MAX_PER_RUN = 25;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

type Outcome = {
  status: string;
  reason: string | null;
  endedBy: string | null;
  duration: number;
  costCredits?: number | null;
  costUsd?: number | null;
} | null;

// ElevenLabs bills each conversation in credits; cost_fiat is the USD value.
// deno-lint-ignore no-explicit-any
function costOf(conv: any) {
  const m = conv?.metadata ?? {};
  const credits = Number(m.cost);
  const usd = Number(m.cost_fiat ?? m.charging?.cost_fiat);
  return {
    costCredits: Number.isFinite(credits) ? Math.round(credits) : null,
    costUsd: Number.isFinite(usd) ? usd : null,
  };
}

// deno-lint-ignore no-explicit-any
function classify(conv: any, createdAt: string): Outcome {
  const meta = conv?.metadata ?? {};
  const callResult = String(meta.phone_call?.call_result ?? "").toLowerCase();
  const convStatus = String(conv?.status ?? "").toLowerCase();
  const term = String(meta.termination_reason ?? "");
  const termL = term.toLowerCase();
  const duration = Math.round(Number(meta.call_duration_secs ?? 0)) || 0;
  // deno-lint-ignore no-explicit-any
  const transcript: any[] = Array.isArray(conv?.transcript) ? conv.transcript : [];

  // Not picked up at all.
  if (callResult === "no_answer" || callResult === "no-answer") {
    return { status: "no-answer", reason: "Client did not answer the call.", endedBy: "network", duration: 0 };
  }
  if (callResult === "busy") {
    return { status: "busy", reason: "Client's line was busy or the call was rejected.", endedBy: "network", duration: 0 };
  }
  if (callResult === "rejected" || callResult === "declined") {
    return { status: "busy", reason: "Client rejected the call.", endedBy: "client", duration: 0 };
  }
  if (callResult === "failed" || callResult === "error") {
    return { status: "failed", reason: "Call could not be connected by the network.", endedBy: "network", duration: 0 };
  }

  // Still running or being processed: decide later, unless it is stuck.
  if (["initiated", "in-progress", "processing"].includes(convStatus)) {
    if (Date.now() - new Date(createdAt).getTime() < STALE_AFTER_MS) return null;
    return { status: "failed", reason: "No final status from the calling provider. The call probably did not connect.", endedBy: "network", duration };
  }

  if (convStatus === "failed") {
    return { status: "failed", reason: `Call failed: ${term || "unknown error"}.`, endedBy: "network", duration };
  }

  if (termL.includes("voicemail")) {
    return { status: "failed", reason: "The call went to voicemail.", endedBy: "network", duration };
  }

  // Answered: did the full message play and did the AI end the call?
  const firstAgentMsg = transcript.find((t) => t?.role === "agent" && typeof t?.message === "string" && t.message);
  const interrupted = firstAgentMsg?.interrupted === true;
  const aiEnded = termL.includes("end_call") ||
    transcript.some((t) =>
      (t?.tool_results ?? []).some((r: { tool_name?: string; is_error?: boolean }) =>
        r?.tool_name === "end_call" && !r?.is_error
      )
    );

  if (aiEnded && !interrupted) {
    return { status: "completed", reason: null, endedBy: "ai", duration };
  }

  return {
    status: "failed",
    reason: `Client answered but cut the call after ${duration} second${duration === 1 ? "" : "s"}, before the reminder message finished.`,
    endedBy: "client",
    duration,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const elevenKey = Deno.env.get("ELEVENLABS_API_KEY");
  const apiBase = (Deno.env.get("ELEVENLABS_API_BASE") || "https://api.elevenlabs.io").replace(/\/$/, "");
  if (!elevenKey) return json({ error: "ElevenLabs is not configured on the server." }, 500);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Not signed in" }, 401);
  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  let body: { user_ids?: unknown; internal?: unknown } = {};
  try { body = await req.json(); } catch { /* empty body is fine */ }

  // The background job (every 2 minutes) syncs every agent's calls; an agent
  // syncs their own calls plus those of agents they manage.
  let userIds: Set<string> | null = null;
  const cronSecret = req.headers.get("x-cron-secret");
  if (body.internal === true && cronSecret) {
    const { data: ok } = await admin.rpc("check_cron_secret", { p_secret: cronSecret });
    if (ok !== true) return json({ error: "Forbidden" }, 403);
  } else {
    const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "Not signed in" }, 401);
    const requested = Array.isArray(body.user_ids) ? body.user_ids.filter((x) => typeof x === "string") as string[] : [];
    userIds = new Set<string>([user.id]);
    for (const id of requested.slice(0, 50)) {
      if (id === user.id) continue;
      const { data } = await admin.rpc("check_is_manager_of", { p_manager_uid: user.id, p_owner_uid: id });
      if (data === true) userIds.add(id);
    }
  }

  let query = admin
    .from("call_logs")
    .select("id, user_id, conversation_id, created_at, policy_number, client:client_id(full_name)")
    .eq("status", "initiated")
    .order("created_at", { ascending: false })
    .limit(MAX_PER_RUN);
  if (userIds) query = query.in("user_id", [...userIds]);
  const { data: pending, error } = await query;
  if (error) return json({ error: error.message }, 500);

  let updated = 0;
  let stillPending = 0;
  for (const row of pending ?? []) {
    let outcome: Outcome;
    if (!row.conversation_id) {
      // No ElevenLabs conversation was ever created for this call.
      outcome = Date.now() - new Date(row.created_at).getTime() > STALE_AFTER_MS
        ? { status: "failed", reason: "Call was not placed.", endedBy: "network", duration: 0 }
        : null;
    } else {
      const res = await fetch(`${apiBase}/v1/convai/conversations/${row.conversation_id}`, {
        headers: { "xi-api-key": elevenKey },
      });
      if (!res.ok) { stillPending++; continue; }
      const conv = await res.json();
      outcome = classify(conv, row.created_at);
      if (outcome) Object.assign(outcome, costOf(conv));
    }
    if (!outcome) { stillPending++; continue; }

    const ok = outcome.status === "completed";
    await admin
      .from("call_logs")
      .update({
        status: outcome.status,
        error_reason: outcome.reason,
        ended_by: outcome.endedBy,
        duration: outcome.duration,
        cost_credits: outcome.costCredits ?? null,
        cost_usd: outcome.costUsd ?? null,
        cost: outcome.costUsd ?? null,
        synced_at: new Date().toISOString(),
        notified: true,
      })
      .eq("id", row.id);

    // In-app notification (the app also shows it as a phone notification).
    const name = (row as { client?: { full_name?: string } }).client?.full_name ?? "Client";
    await admin.from("notifications").insert({
      user_id: row.user_id,
      title: ok ? `AI call responded: ${name}` : `AI call failed: ${name}`,
      content: ok
        ? `${name} heard the full reminder (${outcome.duration} sec).`
        : `${outcome.reason ?? "The call did not complete."}`,
      type: "auto_call",
      data: { call_log_id: row.id, status: outcome.status, policy_number: row.policy_number },
      is_read: false,
    });
    updated++;
  }

  return json({ success: true, updated, pending: stillPending });
});
