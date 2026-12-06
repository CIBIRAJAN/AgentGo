// trigger-auto-call
// Places an AI reminder call through ElevenLabs on behalf of the signed-in agent,
// or on behalf of an agent when the background job (bulk / scheduled / retry)
// calls it with the shared secret.
//
// Required secrets (Supabase Dashboard > Edge Functions > Secrets):
//   ELEVENLABS_API_KEY
// Optional:
//   ELEVENLABS_AGENT_ID_OVERRIDE / ELEVENLABS_PHONE_NUMBER_ID_OVERRIDE - replace the defaults below
//   ELEVENLABS_PROVIDER          - twilio | sip_trunk | exotel (skips auto-detection)
//   ELEVENLABS_API_BASE          - e.g. https://api.in.residency.elevenlabs.io for India residency
//
// Security properties:
//   * Caller must be signed in, or be the background job (secret checked in the DB).
//   * The phone number is read from the client row in the database, never from the
//     request body, so the endpoint can't be used to call arbitrary numbers.
//   * The client must belong to the caller (or to an agent the caller manages).
//   * Plan limits are enforced on the server, not only in the app.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MID_PLAN_FREE_CALLS = 10;
const DEFAULT_AGENT_ID = "agent_3801m83cq3wefp6t1mpcq09xmmcs"; // AgentGo Premium Reminder (Tamil)
const DEFAULT_PHONE_NUMBER_ID = "phnum_2801m93mazedewz9fg377dxs2wqj"; // Vobiz +91 80 6426 4631 (SIP trunk)

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizePhone(raw: string | null, cc: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.replace(/[\s\-()]/g, "");
  if (trimmed.startsWith("+")) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  let code = (cc || "+91").replace(/[^\d+]/g, "");
  if (!code.startsWith("+")) code = `+${code}`;
  // Strip a leading trunk 0 (e.g. 09876543210 -> 9876543210)
  return `${code}${digits.replace(/^0+/, "")}`;
}

const OUTBOUND_PATH: Record<string, string> = {
  twilio: "/v1/convai/twilio/outbound-call",
  sip_trunk: "/v1/convai/sip-trunk/outbound-call",
  exotel: "/v1/convai/exotel/outbound-call",
};

// Which telephony provider the imported ElevenLabs number belongs to.
async function detectProvider(apiBase: string, apiKey: string, phoneId: string): Promise<string> {
  const forced = Deno.env.get("ELEVENLABS_PROVIDER");
  if (forced && OUTBOUND_PATH[forced]) return forced;
  try {
    const res = await fetch(`${apiBase}/v1/convai/phone-numbers/${phoneId}`, {
      headers: { "xi-api-key": apiKey },
    });
    if (res.ok) {
      const info = await res.json();
      if (typeof info.provider === "string" && OUTBOUND_PATH[info.provider]) return info.provider;
    }
  } catch { /* fall through */ }
  return "sip_trunk"; // the current number is a Vobiz SIP trunk
}

function spacedPolicy(p: string) {
  return p.toString().replace(/(\d{2})/g, "$1 ").trim();
}

const TAMIL_MONTHS: Record<string, string> = {
  january: "ஜனவரி", february: "பிப்ரவரி", march: "மார்ச்", april: "ஏப்ரல்",
  may: "மே", june: "ஜூன்", july: "ஜூலை", august: "ஆகஸ்ட்",
  september: "செப்டம்பர்", october: "அக்டோபர்", november: "நவம்பர்", december: "டிசம்பர்",
  jan: "ஜனவரி", feb: "பிப்ரவரி", mar: "மார்ச்", apr: "ஏப்ரல்", jun: "ஜூன்", jul: "ஜூலை",
  aug: "ஆகஸ்ட்", sep: "செப்டம்பர்", sept: "செப்டம்பர்", oct: "அக்டோபர்", nov: "நவம்பர்", dec: "டிசம்பர்",
};

// "December 2026" -> "டிசம்பர் 2026" so the Tamil voice reads it naturally.
function tamilMonths(text: string) {
  return text.replace(/[A-Za-z]+/g, (w) => TAMIL_MONTHS[w.toLowerCase()] ?? w);
}

// 1500 -> "1500", 1500.5 -> "1500.50" (no ".00" read aloud).
function spokenAmount(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];

// "2026-12" -> "December 2026"; anything else is returned unchanged.
function monthLabel(dueMonth: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(dueMonth.trim());
  return m ? `${EN_MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}` : dueMonth;
}

// Fill `{placeholder}` tokens in a template.
function applyTemplate(tpl: string, vars: Record<string, string>) {
  return tpl.replace(/\{(\w+)\}/g, (_m, k) => vars[k] ?? "");
}

// One-way reminder: the agent speaks this as its first message and hangs up.
// When a matching template is found in app_content (passed as [template]) it is
// used, so the call script can be edited in Supabase without redeploying.
function buildCallContext(o: {
  clientName: string;
  agentName: string;
  policy: string;
  amount: string;
  dueMonth: string;
  isOverdue: boolean;
  overdueMonths: number;
  language?: string;
  template?: string | null;
}) {
  const policy = spacedPolicy(o.policy);
  const monthText =
    o.language === "en" ? monthLabel(o.dueMonth) : tamilMonths(monthLabel(o.dueMonth));
  if (o.template && o.template.trim()) {
    return applyTemplate(o.template, {
      clientName: o.clientName,
      agentName: o.agentName,
      policy,
      amount: o.amount,
      dueMonth: monthText,
      overdueMonths: String(o.overdueMonths),
    });
  }
  if (o.language === "en") {
    const intro = `Hello ${o.clientName}, this is a reminder call from your LIC agent ${o.agentName}. Your policy number is ${policy}.`;
    const outro = `For more details, please contact your LIC agent ${o.agentName}. Thank you.`;
    if (o.isOverdue) {
      return `${intro} The total premium of rupees ${o.amount} for the last ${o.overdueMonths} months is still unpaid. ${outro}`;
    }
    return `${intro} The premium of rupees ${o.amount} for ${monthLabel(o.dueMonth)} is still unpaid. ${outro}`;
  }
  const intro = `வணக்கம் ${o.clientName}, இது உங்கள் எல்ஐசி ஏஜெண்ட் ${o.agentName}-இன் எல்ஐசி ரிமைண்டர் அழைப்பு. உங்கள் பாலிசி எண் ${policy}.`;
  const outro = `மேலும் விவரங்கள் அறிய உங்கள் எல்ஐசி ஏஜெண்ட் ${o.agentName}-ஐ தொடர்பு கொள்ளவும். நன்றி.`;
  if (o.isOverdue) {
    return `${intro} கடந்த ${o.overdueMonths} மாதங்களுக்கான மொத்த தவணைத் தொகை ரூபாய் ${o.amount} இன்னும் கட்டப்படவில்லை. ${outro}`;
  }
  return `${intro} ${tamilMonths(monthLabel(o.dueMonth))} மாதத்திற்கான தவணைத் தொகை ரூபாய் ${o.amount} இன்னும் கட்டப்படவில்லை. ${outro}`;
}

// Turns a dial error into a status + a reason the agent can understand.
function classifyDialError(raw: string): { status: string; reason: string } {
  const r = raw.toLowerCase();
  if (r.includes("408") || r.includes("ringing timeout") || r.includes("no answer") || r.includes("480")) {
    return { status: "no-answer", reason: "Client did not answer. The phone rang until the timeout." };
  }
  if (r.includes("486") || r.includes("busy")) {
    return { status: "busy", reason: "Client's line was busy." };
  }
  if (r.includes("603") || r.includes("decline") || r.includes("rejected")) {
    return { status: "busy", reason: "Client rejected the call." };
  }
  if (r.includes("404") || r.includes("484") || r.includes("not found") || r.includes("invalid")) {
    return { status: "failed", reason: "Phone number is not reachable or invalid. Check the client's number." };
  }
  if (r.includes("402") || r.includes("insufficient") || r.includes("balance")) {
    return { status: "failed", reason: "Calling provider balance is low. Recharge the Vobiz account." };
  }
  return { status: "failed", reason: `Call could not be connected (${raw.slice(0, 200)}).` };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const elevenKey = Deno.env.get("ELEVENLABS_API_KEY");
  // Not secret: the Tamil reminder agent and the Vobiz number imported into
  // the same ElevenLabs workspace. *_OVERRIDE secrets can replace them.
  const elevenAgentId = Deno.env.get("ELEVENLABS_AGENT_ID_OVERRIDE") || DEFAULT_AGENT_ID;
  const elevenPhoneId = Deno.env.get("ELEVENLABS_PHONE_NUMBER_ID_OVERRIDE") || DEFAULT_PHONE_NUMBER_ID;

  if (!elevenKey || !elevenAgentId || !elevenPhoneId) {
    return json({ error: "Auto call is not configured on the server (missing ElevenLabs secrets)." }, 500);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  // 1. Who is calling? Either a signed-in agent, or the background job
  //    (bulk / scheduled / retry calls) acting for an agent, proven by the
  //    shared secret only the database knows.
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Not signed in" }, 401);
  let user: { id: string; user_metadata?: Record<string, unknown> };
  const cronSecret = req.headers.get("x-cron-secret");
  const isInternal = body.internal === true && !!cronSecret;
  if (isInternal) {
    const { data: okSecret } = await admin.rpc("check_cron_secret", { p_secret: cronSecret });
    if (okSecret !== true || typeof body.acting_user_id !== "string") return json({ error: "Forbidden" }, 403);
    user = { id: body.acting_user_id as string, user_metadata: {} };
  } else {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data, error: authError } = await userClient.auth.getUser();
    if (authError || !data.user) return json({ error: "Not signed in" }, 401);
    user = data.user;
  }
  const source = isInternal && typeof body.source === "string" ? body.source : "manual";
  const retryOf = isInternal && typeof body.retry_of === "string" ? body.retry_of : null;
  const retryCount = isInternal ? Number(body.retry_count ?? 0) || 0 : 0;

  let clientId = (body.client_id as string) || null;
  const dueId = (body.due_id as string) || null;
  const isOverdue = body.is_overdue === true;
  const overdueMonths = Number(body.overdue_months ?? 0) || 0;
  let amountDue = Number(body.amount_due ?? 0);
  let dueMonth = String(body.due_month ?? "");
  let policyNumber = String(body.policy_number ?? "").trim();

  const uid = user.id;
  const mayActFor = async (ownerId: string) => {
    if (ownerId === uid) return true;
    const { data } = await admin.rpc("check_is_manager_of", {
      p_manager_uid: uid,
      p_owner_uid: ownerId,
    });
    return data === true;
  };

  // 2. Load the due (if any); it fixes the owner and may carry the client link
  let dueOwnerId: string | null = null;
  if (dueId) {
    const { data: due } = await admin
      .from("monthly_dues")
      .select("id, user_id, policy_number, client_id, total_premium, due_month, status")
      .eq("id", dueId)
      .maybeSingle();
    if (!due || !(await mayActFor(due.user_id))) return json({ error: "Due not found" }, 404);
    if (isInternal && due.status !== "pending") return json({ error: "Due already paid" }, 409);
    dueOwnerId = due.user_id;
    // Queued calls carry only the due id: take the amount and month from it.
    if (!amountDue) amountDue = Number(due.total_premium ?? 0);
    if (!dueMonth) dueMonth = String(due.due_month ?? "");
    policyNumber = due.policy_number?.toString() ?? policyNumber;
    clientId = clientId ?? due.client_id ?? null;
  }

  // 3. Unlinked due: find the client by policy number under the owner
  if (!clientId && policyNumber) {
    const { data: match } = await admin
      .from("client")
      .select("id")
      .eq("user_id", dueOwnerId ?? uid)
      .eq("Policy_Number", policyNumber)
      .limit(1)
      .maybeSingle();
    clientId = match?.id ?? null;
  }

  if (!clientId) {
    return json({ error: "No client found for this policy. Add the client (with phone number) in the Clients tab." }, 400);
  }

  // 4. Load the client and check the caller may act on it
  const { data: clientRow, error: clientErr } = await admin
    .from("client")
    .select("id, user_id, full_name, mobile_number, mobile_number_cc, Policy_Number, call_language")
    .eq("id", clientId)
    .maybeSingle();
  if (clientErr || !clientRow) return json({ error: "Client not found" }, 404);

  const ownerId = clientRow.user_id as string;
  if (dueOwnerId && dueOwnerId !== ownerId) return json({ error: "Due not found" }, 404);
  if (!(await mayActFor(ownerId))) return json({ error: "You don't have access to this client" }, 403);
  if (!policyNumber) policyNumber = String(clientRow.Policy_Number ?? "");

  const phone = normalizePhone(clientRow.mobile_number, clientRow.mobile_number_cc);
  if (!phone) return json({ error: "Client has no phone number. Add it in the Clients tab." }, 400);

  // 5. Plan limits (enforced on the caller's own account)
  const { data: profile } = await admin
    .from("user")
    .select("id, name, plan_tier, status, free_calls_used_this_month, call_points_balance")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile) return json({ error: "Profile not found" }, 403);
  if (profile.status && profile.status !== "active") return json({ error: "Account is not active" }, 403);

  const plan = profile.plan_tier ?? "base";
  if (plan === "base") {
    return json({ error: "AI voice calling is not available on the Base plan.", code: "upgrade_required" }, 402);
  }
  if (plan === "mid" && (profile.free_calls_used_this_month ?? 0) >= MID_PLAN_FREE_CALLS) {
    return json({ error: `You have used all ${MID_PLAN_FREE_CALLS} AI calls for this month.`, code: "limit_reached" }, 402);
  }

  const language = clientRow.call_language === "en" ? "en" : "ta";

  // 6. Log the attempt
  const { data: log } = await admin
    .from("call_logs")
    .insert({
      user_id: ownerId,
      client_id: clientId,
      due_id: dueId,
      phone_number: phone,
      policy_number: policyNumber,
      status: "initiated",
      source,
      retry_of: retryOf,
      retry_count: retryCount,
      language,
    })
    .select("id")
    .single();

  const agentName = profile.name || (user.user_metadata?.full_name as string) || "AgentGo";
  const clientName = (clientRow.full_name as string) || String(body.client_name ?? "");
  const amount = spokenAmount(amountDue);

  // Editable call script from app_content (falls back to the built-in text).
  const scriptKey = `call_script_${language}${isOverdue ? "_overdue" : ""}`;
  let callTemplate: string | null = null;
  try {
    const { data: tplRow } = await admin
      .from("app_content")
      .select("value")
      .eq("Key", scriptKey)
      .maybeSingle();
    callTemplate = (tplRow?.value as string) ?? null;
  } catch (_e) {
    callTemplate = null;
  }

  // 7. Place the call
  let callOk = false;
  let errorReason: string | null = null;
  let conversationId: string | null = null;
  let providerCallId: string | null = null;
  const apiBase = (Deno.env.get("ELEVENLABS_API_BASE") || "https://api.elevenlabs.io").replace(/\/$/, "");
  try {
    const provider = await detectProvider(apiBase, elevenKey, elevenPhoneId);
    const res = await fetch(`${apiBase}${OUTBOUND_PATH[provider]}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "xi-api-key": elevenKey },
      body: JSON.stringify({
        agent_id: elevenAgentId,
        agent_phone_number_id: elevenPhoneId,
        to_number: phone,
        conversation_initiation_client_data: {
          dynamic_variables: {
            client_name: clientName,
            agent_name: agentName,
            policy_number: spacedPolicy(policyNumber),
            amount_due: amount,
            pending_due_month: language === "en" ? monthLabel(dueMonth) : tamilMonths(monthLabel(dueMonth)),
            call_context: buildCallContext({
              clientName,
              agentName,
              policy: policyNumber,
              amount,
              dueMonth,
              isOverdue,
              overdueMonths,
              language,
              template: callTemplate,
            }),
          },
          ...(language === "en" ? { conversation_config_override: { agent: { language: "en" } } } : {}),
        },
        telephony_call_config: { ringing_timeout_secs: 45 },
      }),
    });
    const text = await res.text();
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(text); } catch { /* not JSON */ }
    callOk = res.ok && payload.success !== false;
    conversationId = (payload.conversation_id as string) ?? null;
    providerCallId = ((payload.sip_call_id ?? payload.callSid) as string) ?? null;
    if (!callOk) errorReason = `ElevenLabs ${res.status}: ${(payload.message as string) ?? text}`.slice(0, 500);
  } catch (e) {
    errorReason = `ElevenLabs request failed: ${(e as Error).message}`.slice(0, 500);
  }

  // 8. Record the outcome
  // The final outcome (responded / failed) is filled in later by sync-call-status.
  const dialError = !callOk && errorReason ? classifyDialError(errorReason) : null;
  if (log?.id) {
    await admin
      .from("call_logs")
      .update(
        callOk
          ? {
            conversation_id: conversationId,
            transcript: conversationId ? `conversation_id: ${conversationId}` : null,
            error_reason: null,
          }
          : {
            status: dialError!.status,
            error_reason: dialError!.reason,
            ended_by: "network",
            synced_at: new Date().toISOString(),
          },
      )
      .eq("id", log.id);
  }

  await admin.from("reminders").insert({
    user_id: ownerId,
    due_id: dueId,
    client_id: clientId,
    policy_number: policyNumber,
    reminder_type: "call",
    call_type: "auto",
    status: callOk ? "sent" : "failed",
    call_sid: conversationId ?? providerCallId,
    sent_at: new Date().toISOString(),
  });

  if (!callOk) return json({ error: dialError?.reason ?? errorReason ?? "Call failed", call_log_id: log?.id }, 502);

  // 9. Count usage against the caller's plan
  if (plan === "mid") {
    await admin
      .from("user")
      .update({ free_calls_used_this_month: (profile.free_calls_used_this_month ?? 0) + 1 })
      .eq("id", user.id);
  } else if (plan === "premium") {
    await admin
      .from("user")
      .update({ call_points_balance: (profile.call_points_balance ?? 0) - 1 })
      .eq("id", user.id);
  }

  return json({ success: true, call_log_id: log?.id, conversation_id: conversationId });
});
