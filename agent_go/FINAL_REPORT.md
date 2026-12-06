# AgentGo: final report (6 Dec 2026)

## Deliverables
- **APK:** `agent_go/AgentGo-autocall-arm64.apk`, 46.5 MB (under 50 MB). All features included; built for 64-bit Android phones, which covers nearly every phone sold since 2019.
- **Website and admin:** https://agentgo-app.vercel.app and https://agentgo-app.vercel.app/admin.html. Both are deployed. The admin has a new **AI Calls & Profit** tab.
- **Server:** all Supabase functions and database jobs are live.

## Items I cannot do for you, and why
| Item | Why it stays with you |
|---|---|
| Recharge Vobiz | It is a payment. I am not allowed to make payments on your behalf. |
| Reset admin password / enter the OTP | Passwords and one-time codes must be typed by you. Use "Forgot password" on the admin page. |
| Rotate the Vobiz auth token | It is a secret credential. Create a new token in Vobiz, then paste it into Supabase → Edge Functions → Secrets yourself. The old token was shared in chat, so please rotate it. |
| Test on a real phone | I have no physical phone. Install the APK and run the checklist below. |

## New features added (everything except #8 UPI link and #11 Play Store)
1. **Bulk auto call.** On the Dues screen, pick a month and tap "Send AI Reminder Calls to All". The calls are queued on the server and keep going after you close the app. They go out 4 at a time, every 2 minutes. Overdue (multi-month) lists still use the old in-app loop.
2. **Scheduled calls.** Use "Schedule calls" to pick a date and time. "My schedules" lists them, lets you cancel, and shows how many calls are waiting.
3. **Auto-retry.** A call that is not answered or is busy is retried automatically after 2 hours, at most twice. It is skipped if the due has been paid. You can switch this on or off in Profile → "Auto-retry AI calls".
4. **WhatsApp fallback.** Every failed call's popup has a WhatsApp button that opens a ready-made reminder message. It is one tap, not automatic: automatic sending needs the paid Meta WhatsApp Business API.
5. **Instant call results.** A background job checks every 2 minutes, so results arrive within about 2 minutes even when no one opens the app.
6. **Phone notifications.** You get a notification such as "AI call responded: name" or "AI call failed: name" with the reason. Limit: these appear while the app is open or running in the background. Notifications when the app is fully closed need Firebase Cloud Messaging, which is not set up.
7. **Call recording playback.** "Recording" in the call popup plays the audio. Recordings are stored privately, and each link expires after 15 minutes. Only the agent, their supervisor and the admin can play them.
9. **Admin call report.** The AI Calls & Profit tab shows:
   - this month's calls and answer rate;
   - ElevenLabs credits, USD and ₹;
   - cost per call;
   - usage and margin per agent;
   - the last 50 calls;
   - editable cost settings;
   - a profit calculator.
10. **More languages.** Each client can be set to Tamil or English under Clients → Edit → "AI reminder call language". English calls use an English script.

Each call also shows its type (Bulk, Scheduled or Retry) and its cost in credits.

## Cost of one call (measured on your real calls)
- A 23-second answered call used **166 ElevenLabs credits = $0.033 ≈ ₹2.90**, at ₹88 per USD.
- Telephony: about **₹0.60 per minute**. This is my estimate, because Vobiz does not publish an India rate. Check your Vobiz bill and update it in admin → Cost settings.
- **Total ≈ ₹3.50 per answered call.** Unanswered calls cost almost nothing.
- Now that the closing line is added, calls are a little longer. Expect ₹3.5–4.5.
- Fixed costs: ElevenLabs Starter plan of about $6 (≈ ₹528) per month, plus any Vobiz number rental.

### Is the pricing profitable? (same numbers as the admin calculator)
| Plan | Price | After 2.36% gateway fee | Calls included | Call cost | Profit per user |
|---|---|---|---|---|---|
| Basic | Free | – | 0 AI calls | ₹0 | ₹0 (costs only hosting) |
| Pro | ₹999 | ₹975 | 10 | ₹35 | **≈ ₹940** |
| Elite | ₹1999 | ₹1952 | unlimited (at 60) | ₹210 | **≈ ₹1,742** |

- Elite breaks even at about **557 calls per user per month**. It keeps a 70% margin up to about **167 calls**.
- Unlimited is a risk only for an agent with a very large client list. I suggest a fair-use cap of about 150–200 calls per month on Elite.
- Note: the ElevenLabs $6 plan includes only a small number of minutes. Above that you pay about $0.08 per minute overage. Move to a larger plan once usage grows; the cost-settings form lets you update the numbers.

## Payment providers (research only; nothing added)
| Provider | Setup fee | Fee per payment | Subscriptions | Notes |
|---|---|---|---|---|
| Razorpay | ₹0 | 2% + GST | Yes (Subscriptions) | Easiest for monthly plans and UPI AutoPay |
| Cashfree | ₹0 | ~1.95% + GST | Yes | Slightly cheaper |
| PhonePe PG | ₹0 | ~1.99%, with occasional free offers | Limited | Good UPI success rate |

- No provider charges ₹0 per payment for cards or subscriptions. All of them need business KYC: PAN, bank account and business proof.
- If the app is ever on the Play Store, Google requires Google Play Billing (15% fee) for in-app digital subscriptions. Razorpay and similar can be used only for the APK and the website.
- **Recommendation:** Razorpay Subscriptions on the website, when you are ready.

Sources: razorpay.com/pricing, cashfree.com/payment-gateway-charges, phonepe.com/business-solutions/payment-gateway, Google Play payments policy (support.google.com/googleplay/android-developer/answer/9858738).

## Technical items fixed
- Monthly free-call counter now resets automatically on the 1st of each month.
- Admin website dependencies: `npm audit fix` applied, 0 vulnerabilities.
- Call results update on a server schedule; you no longer need to open the app.
- Supervisors and admin can see their agents' call logs, protected by row-level security.

Still open, by your choice or needing your action:
- release signing key (only needed for the Play Store);
- Firebase push for a fully closed app;
- the Gradle Java path, which is set for this Mac only.

## Checklist to test on your phone
- [ ] Install the APK and log in.
- [ ] Dues → pick a month → "Send AI Reminder Calls to All". Calls should arrive within about 2 minutes.
- [ ] Dues → "Schedule calls" 5 minutes from now → check "My schedules" → it should show "queued".
- [ ] Don't answer one call. After about 2 hours it should be called again, marked "Retry 1".
- [ ] Dashboard → Responded and Failed pages → tap a call → check the reason, seconds and who ended it.
- [ ] Popup → "Recording" plays the audio. "WhatsApp" opens with the message.
- [ ] Client → Edit → set English → AI call speaks English.
- [ ] Profile → Auto-retry switch saves.
- [ ] A notification pops up when a call result arrives.
- [ ] Admin → AI Calls & Profit shows the calls with ₹ cost.
