// call-audio
// Returns a short-lived link to the recording of one AI reminder call.
// The audio is fetched from ElevenLabs once, kept in the private
// "call-recordings" bucket, and shared only through a 15-minute signed URL.
// Only the agent who owns the call, their supervisor, or an admin can get it.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const BUCKET = "call-recordings";
const LINK_SECONDS = 15 * 60;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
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
  const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: "Not signed in" }, 401);

  let body: { call_log_id?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  if (typeof body.call_log_id !== "string") return json({ error: "call_log_id is required" }, 400);

  // Row-level security decides access: owner, supervisor or admin can read it.
  const { data: log } = await userClient
    .from("call_logs")
    .select("id, conversation_id, status")
    .eq("id", body.call_log_id)
    .maybeSingle();
  if (!log) return json({ error: "Call not found" }, 404);
  if (!log.conversation_id) return json({ error: "No recording: this call was never connected." }, 404);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const path = `${log.conversation_id}.mp3`;

  let signed = await admin.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
  if (signed.error) {
    const res = await fetch(`${apiBase}/v1/convai/conversations/${log.conversation_id}/audio`, {
      headers: { "xi-api-key": elevenKey },
    });
    if (!res.ok) {
      return json({ error: "No recording available for this call (it may not have been answered)." }, 404);
    }
    const audio = new Uint8Array(await res.arrayBuffer());
    if (audio.byteLength < 1000) return json({ error: "No recording available for this call." }, 404);
    const up = await admin.storage.from(BUCKET).upload(path, audio, { contentType: "audio/mpeg", upsert: true });
    if (up.error) return json({ error: `Could not save the recording: ${up.error.message}` }, 500);
    signed = await admin.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
    if (signed.error) return json({ error: signed.error.message }, 500);
  }

  return json({ url: signed.data.signedUrl, expires_in: LINK_SECONDS });
});
