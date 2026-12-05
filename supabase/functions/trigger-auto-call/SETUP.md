# Auto Call – Indian number setup (Vobiz or Exotel)

The app and the `trigger-auto-call` Edge Function are finished. The function
detects whether the ElevenLabs number is a SIP trunk (Vobiz/Plivo), Exotel or
Twilio and uses the matching ElevenLabs outbound-call API. You only need to
connect an Indian number once.

Why not Twilio / your Jio number: Indian telecom rules (DoT, 2024) block calls
from abroad that show a +91 caller ID, and Twilio only calls India from
non-Indian numbers. An Indian provider is the reliable route.

ElevenLabs agent to use: **AgentGo Premium Reminder (Tamil)** –
`agent_3801m83cq3wefp6t1mpcq09xmmcs`

---

## Option A – Vobiz (SIP trunk)

1. Sign up at https://console.vobiz.ai, finish KYC, add balance, get one Indian number.
2. **SIP Trunk → Outbound Trunks → Trunks** → create a trunk.
   In *Authentication & Linking* set a username + password and link your number.
   Note: address `<your-domain>.sip.vobiz.ai`, username, password.
3. **SIP Trunk → Inbound Trunks → Trunks** → Primary URI
   `sip.rtc.in.residency.elevenlabs.io:5060` (or `sip.rtc.elevenlabs.io:5060`), Transport `TCP`,
   assign the same number.
4. ElevenLabs → Agents → Phone Numbers → **Import number → SIP trunk**:
   - Phone number: `+91XXXXXXXXXX` (same as in Vobiz)
   - Outbound address: `<your-domain>.sip.vobiz.ai` (no `sip:`), Transport `TCP`
   - Media encryption: `Allowed`; Codecs: G.722, PCMU, PCMA
   - Authentication: on, with the Vobiz username/password
   - Assign agent: AgentGo Premium Reminder (Tamil)
5. Copy the new number's id (`phnum_...`).

## Option B – Exotel

1. Exotel account with KYC, one ExoPhone, voicebot applet enabled.
2. ElevenLabs → Phone Numbers → **Import → Exotel**, follow the form, assign the agent.
3. Copy the `phnum_...` id.

---

## Supabase secrets (Dashboard → Edge Functions → Secrets)

| Secret | Value |
| --- | --- |
| `ELEVENLABS_API_KEY` | ElevenLabs API key of the **same** workspace as the agent |
| `ELEVENLABS_AGENT_ID` | `agent_3801m83cq3wefp6t1mpcq09xmmcs` |
| `ELEVENLABS_PHONE_NUMBER_ID` | the `phnum_...` id from above |
| `ELEVENLABS_API_BASE` (optional) | `https://api.in.residency.elevenlabs.io` only if your ElevenLabs workspace is on India residency |

No redeploy is needed after changing secrets.

## Test

Open the app → Dues → a client with your own phone number → **Auto Call**.
If it fails, the reason is in `call_logs.error_reason` (and shown in the app).
Common: SIP 408 = wrong address/transport; auth failed = wrong trunk
username/password; no connect = no Vobiz balance or wrong number format.
