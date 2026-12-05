// trigger-auto-call
// Places an AI reminder call through ElevenLabs on behalf of the signed-in agent.
// Works with any number imported into ElevenLabs: an Indian SIP trunk number
// (Vobiz, Plivo, ...), an Exotel ExoPhone, or a Twilio number. The provider is
// detected from the imported number, so no code change is needed when it changes.
//
// Required secrets (Supabase Dashboard > Edge Functions > Secrets):
//   ELEVENLABS_API_KEY           - a NEW, rotated ElevenLabs key (the old one leaked in git)
//   ELEVENLABS_AGENT_ID          - agent_3801m83cq3wefp6t1mpcq09xmmcs ("AgentGo Premium Reminder (Tamil)")
//   ELEVENLABS_PHONE_NUMBER_ID   - the phnum_... id of the number imported into ElevenLabs (Vobiz/Exotel/Twilio)
// Optional:
//   ELEVENLABS_PROVIDER          - twilio | sip_trunk | exotel (skips auto-detection)
//   ELEVENLABS_API_BASE          - e.g. https://api.in.residency.elevenlabs.io for India residency
// SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are provided automatically.
//
// Security properties:
//   * Caller must be signed in (JWT verified here and by the gateway).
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
  return "twilio";
}

function spacedPolicy(p: string) {
  return p.toString().replace(/(\d{2})/g, "$1 ").trim();
}

function buildCallContext(o: {
  clientName: string;
  agentName: string;
  policy: string;
  amount: string;
  dueMonth: string;
  isOverdue: boolean;
  overdueMonths: number;
}) {
  const policy = spacedPolicy(o.policy);
  if (o.isOverdue) {
    return `வணக்கம் ${o.clientName}, இது உங்கள் எல்ஐசி ஏஜெண்ட் ${o.agentName}-இன் Over due Remainder அழைப்பு. உங்களின் எல்ஐசி பாலிசி எண் ${policy}, கடந்த ${o.overdueMonths} மாதங்களாக செலுத்தப்படாமல் நிலுவையில் உள்ளது. உங்களின் மொத்த நிலுவைத் தொகை ரூபாய் ${o.amount}. இதனை உடனடியாக செலுத்தவும், இல்லையெனில் உங்கள் பாலிசி Close ஆகி விடும. தகவல் அறிய உங்கள் எல்ஐசி ஏஜெண்டை அணுகவும். நன்றி.`;
  }
  return `வணக்கம் ${o.clientName}, இது உங்கள் எல்ஐசி ஏஜெண்ட் ${o.agentName}-இன் LIC remainder அழைப்பு. உங்கள் எல்ஐசி பாலிசி எண் ${policy} உடைய, ${o.dueMonth} மாதத்திற்கான தவணைத் தொகை ரூபாய் ${o.amount} இன்னும் செலுத்தப்படாமல் உள்ளது. தாங்கள் அந்தத் தொகையை சீக்கிரம் செலுத்தவும், இல்லையெனில் உங்களின் எல்ஐசி ஏஜெண்டை அணுகவும். நன்றி.`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const elevenKey = Deno.env.get("ELEVENLABS_API_KEY");
  const elevenAgentId = Deno.env.get("ELEVENLABS_AGENT_ID");
  const elevenPhoneId = Deno.env.get("ELEVENLABS_PHONE_NUMBER_ID");

  if (!elevenKey || !elevenAgentId || !elevenPhoneId) {
    return json({ error: "Auto call is not configured on the server (missing ElevenLabs secrets)." }, 500);
  }

  // 1. Who is calling?
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Not signed in" }, 401);
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) return json({ error: "Not signed in" }, 401);

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  let clientId = (body.client_id as string) || null;
  const dueId = (body.due_id as string) || null;
  const isOverdue = body.is_overdue === true;
  const overdueMonths = Number(body.overdue_months ?? 0) || 0;
  const amountDue = Number(body.amount_due ?? 0);
  const dueMonth = String(body.due_month ?? "");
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
      .select("id, user_id, policy_number, client_id")
      .eq("id", dueId)
      .maybeSingle();
    if (!due || !(await mayActFor(due.user_id))) return json({ error: "Due not found" }, 404);
    dueOwnerId = due.user_id;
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
    .select("id, user_id, full_name, mobile_number, mobile_number_cc, Policy_Number")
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
    })
    .select("id")
    .single();

  const agentName = profile.name || (user.user_metadata?.full_name as string) || "AgentGo";
  const clientName = (clientRow.full_name as string) || String(body.client_name ?? "");
  const amount = amountDue.toFixed(2);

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
            pending_due_month: dueMonth,
            call_context: buildCallContext({
              clientName,
              agentName,
              policy: policyNumber,
              amount,
              dueMonth,
              isOverdue,
              overdueMonths,
            }),
          },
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
  if (log?.id) {
    await admin
      .from("call_logs")
      .update(
        callOk
          ? { transcript: conversationId ? `conversation_id: ${conversationId}` : null, error_reason: null }
          : { status: "failed", error_reason: errorReason },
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

  if (!callOk) return json({ error: errorReason ?? "Call failed", call_log_id: log?.id }, 502);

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
