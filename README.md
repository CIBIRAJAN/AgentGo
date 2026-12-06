<div align="center">

# 📞 AgentGo

### The CRM for insurance agents, with AI voice calls that collect dues for you.

<p>
  <a href="https://agentgo-app.vercel.app"><img alt="Website" src="https://img.shields.io/badge/website-live-2ea043?style=flat-square&logo=vercel&logoColor=white"></a>
  <img alt="Flutter" src="https://img.shields.io/badge/Flutter-02569B?style=flat-square&logo=flutter&logoColor=white">
  <img alt="Supabase" src="https://img.shields.io/badge/Supabase-3ECF8E?style=flat-square&logo=supabase&logoColor=white">
  <img alt="ElevenLabs" src="https://img.shields.io/badge/ElevenLabs-voice%20AI-000000?style=flat-square">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Android-3DDC84?style=flat-square&logo=android&logoColor=white">
</p>

<a href="https://agentgo-app.vercel.app"><b>Website</b></a> ·
<a href="#-features"><b>Features</b></a> ·
<a href="#-architecture"><b>Architecture</b></a> ·
<a href="#-getting-started"><b>Getting started</b></a>

</div>

---

## ✨ Features

| | |
|---|---|
| 🤖 **AI reminder calls** | One tap sends natural-sounding voice calls, in Tamil or English, to every client with dues that month. |
| 🗓️ **Scheduled & bulk calling** | Calls are queued on the server and keep running after the app closes. Schedule them for any date and time. |
| 🔁 **Auto-retry** | Unanswered or busy calls retry automatically, and calls stop once the due is paid. |
| 💬 **WhatsApp fallback** | Every failed call has a one-tap WhatsApp button with a ready-made reminder. |
| 🎧 **Call recordings** | Play back any call. Recordings are private, with short-lived links. |
| 🔔 **Live results** | Call outcomes sync every ~2 minutes and show up as notifications. |
| 📊 **Admin dashboard** | Calls, answer rate, cost per call, per-agent usage, monthly dues and a profit calculator. |
| 👥 **Teams** | Agents, supervisors and admin roles, protected by row-level security. |

## 🏗️ Architecture

```mermaid
flowchart LR
    A[📱 Flutter app<br/>agents] --> S[(Supabase<br/>Postgres + RLS)]
    W[🖥️ Admin dashboard<br/>Vite + Chart.js] --> S
    S --> F[⚡ Edge Functions]
    F -->|trigger-auto-call| E[🗣️ ElevenLabs<br/>voice agent]
    E --> T[☎️ Telephony]
    F -->|sync-call-status| S
    N[🔄 n8n workflows] --> S
```

| Folder | What's inside |
|---|---|
| [`agent_go/agent_go_app`](agent_go/agent_go_app) | Flutter mobile app for agents |
| [`agent_go/agent_go_Admin`](agent_go/agent_go_Admin) | Landing page and admin dashboard (Vite, deployed on Vercel) |
| [`supabase/functions`](supabase/functions) | Edge Functions: calling, call status sync, call audio, PDF dues import, agent management |
| [`supabase/migrations`](supabase/migrations) | Database schema and scheduled jobs |
| [`agent_go/*.json`](agent_go) | n8n workflows (birthday greetings, voice flows) |

## 🚀 Getting started

**Mobile app**

```bash
cd agent_go/agent_go_app
flutter pub get
flutter run
```

**Admin dashboard**

```bash
cd agent_go/agent_go_Admin
npm install
npm run dev
```

**Backend**

```bash
supabase db push
supabase functions deploy
```

Set your ElevenLabs and telephony keys as Supabase Edge Function secrets. Never commit them.

---

<div align="center">
  <sub>Built by <a href="https://github.com/CIBIRAJAN">Cibirajan V</a></sub>
</div>
