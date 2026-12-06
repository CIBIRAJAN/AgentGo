// AI Calls tab: what each AI reminder call costs, this month's usage across
// every agent, and a calculator to check that plan prices stay profitable.
//
// Cost of one call (INR) = ElevenLabs cost (USD from the call record × USD→INR)
//                        + telephony (billed minutes × ₹ per minute).
// Monthly fixed costs (ElevenLabs plan, Vobiz rental) are added on top.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n, d = 0) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const TIERS = { base: 'Basic (Free)', mid: 'Pro', premium: 'Elite' };
const DEFAULTS = { usd_inr_rate: 88, telephony_inr_per_min: 0.6, elevenlabs_plan_usd: 6, vobiz_fixed_inr: 0, gateway_fee_pct: 2.36 };
const SETTING_LABELS = {
  usd_inr_rate: 'USD → INR rate',
  telephony_inr_per_min: 'Vobiz telephony, ₹ per minute',
  elevenlabs_plan_usd: 'ElevenLabs monthly plan (USD)',
  vobiz_fixed_inr: 'Vobiz number rental / fixed (₹ per month)',
  gateway_fee_pct: 'Payment gateway fee incl. GST (%)',
};

let settings = { ...DEFAULTS };
let monthStats = null;

function callCostInr(c) {
  const eleven = (Number(c.cost_usd) || 0) * settings.usd_inr_rate;
  const mins = c.duration > 0 ? Math.ceil(c.duration / 60) : 0;
  return eleven + mins * settings.telephony_inr_per_min;
}

function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  return [new Date(Date.UTC(y, m - 1, 1)).toISOString(), new Date(Date.UTC(y, m, 1)).toISOString()];
}

export function aiCallsViewHtml() {
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return `
  <div class="view hidden" id="aicalls-view">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:20px">
      <p style="margin:0;color:var(--text-muted)">Real cost of every AI reminder call, taken from ElevenLabs after each call.</p>
      <label style="display:flex;align-items:center;gap:8px;font-weight:600">Month
        <input type="month" id="ai-month" value="${ym}" style="padding:8px 10px;border-radius:10px;border:1px solid var(--border-color);background:var(--input-bg);color:var(--text-main)" />
      </label>
    </div>

    <div class="stats-grid" id="ai-kpis"><div class="stat-card"><h3>Loading…</h3><p class="stat-value">…</p></div></div>

    <div class="card" style="padding:24px;margin-top:20px">
      <h3 style="margin-top:0">Profit calculator</h3>
      <p class="help-text" style="margin-top:-6px">Change any number to see the monthly result. Users and the cost per call start from your real data.</p>
      <div id="ai-calc" class="detail-grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px"></div>
      <div id="ai-calc-out" style="margin-top:20px"></div>
    </div>

    <div class="card" style="padding:24px;margin-top:20px">
      <h3 style="margin-top:0">Usage by agent</h3>
      <div style="overflow-x:auto"><table class="data-table">
        <thead><tr><th>Agent</th><th>Plan</th><th>Calls</th><th>Responded</th><th>Failed</th><th>Minutes</th><th>Credits</th><th>Cost (₹)</th><th>Plan price</th><th>Margin</th></tr></thead>
        <tbody id="ai-agents-body"><tr><td colspan="10" class="loading">Loading…</td></tr></tbody>
      </table></div>
    </div>

    <div class="card" style="padding:24px;margin-top:20px">
      <h3 style="margin-top:0">Recent calls</h3>
      <div style="overflow-x:auto"><table class="data-table">
        <thead><tr><th>Time</th><th>Agent</th><th>Client</th><th>Result</th><th>Type</th><th>Sec</th><th>Credits</th><th>USD</th><th>₹</th></tr></thead>
        <tbody id="ai-calls-body"><tr><td colspan="9" class="loading">Loading…</td></tr></tbody>
      </table></div>
    </div>

    <div class="card" style="padding:24px;margin-top:20px">
      <h3 style="margin-top:0">Cost settings</h3>
      <p class="help-text" style="margin-top:-6px">Used for every ₹ figure on this page. Update them when your ElevenLabs plan, Vobiz rate or the dollar rate changes.</p>
      <form id="ai-settings-form" class="detail-grid" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px"></form>
      <p id="ai-settings-msg" class="success-msg"></p>
    </div>
  </div>`;
}

async function loadSettings(supabase) {
  const { data } = await supabase.from('admin_settings').select('key, value');
  settings = { ...DEFAULTS };
  (data || []).forEach((r) => { if (r.key in settings) settings[r.key] = Number(r.value); });
}

function renderSettingsForm(supabase, reload) {
  const form = document.getElementById('ai-settings-form');
  form.innerHTML = Object.keys(DEFAULTS).map((k) => `
    <div class="input-group" style="margin:0">
      <label>${esc(SETTING_LABELS[k])}</label>
      <input type="number" step="any" min="0" name="${k}" value="${settings[k]}" />
    </div>`).join('') + `<div style="display:flex;align-items:flex-end"><button type="submit" class="primary-btn">Save settings</button></div>`;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const rows = Object.keys(DEFAULTS).map((k) => ({ key: k, value: Number(fd.get(k)) || 0, label: SETTING_LABELS[k] }));
    const { error } = await supabase.from('admin_settings').upsert(rows, { onConflict: 'key' });
    document.getElementById('ai-settings-msg').innerText = error ? `Could not save: ${error.message}` : 'Saved.';
    if (!error) reload();
  };
}

export async function loadAiCalls(supabase) {
  const monthInput = document.getElementById('ai-month');
  const reload = () => loadAiCalls(supabase);
  monthInput.onchange = reload;
  await loadSettings(supabase);
  renderSettingsForm(supabase, reload);

  const [from, to] = monthBounds(monthInput.value);
  const [{ data: users }, { data: calls, error }] = await Promise.all([
    supabase.from('user').select('id, name, email, plan_tier'),
    supabase.from('call_logs')
      .select('id, user_id, status, duration, cost_credits, cost_usd, created_at, source, language, client:client_id(full_name)')
      .gte('created_at', from).lt('created_at', to)
      .order('created_at', { ascending: false })
      .limit(5000),
  ]);
  if (error) {
    document.getElementById('ai-kpis').innerHTML = `<div class="stat-card"><h3>Error</h3><p class="error-msg">${esc(error.message)}</p></div>`;
    return;
  }

  const userMap = Object.fromEntries((users || []).map((u) => [u.id, u]));
  const list = calls || [];
  const done = list.filter((c) => c.status !== 'initiated');
  const responded = list.filter((c) => c.status === 'completed').length;
  const failed = done.length - responded;
  const totalCredits = list.reduce((s, c) => s + (Number(c.cost_credits) || 0), 0);
  const totalUsd = list.reduce((s, c) => s + (Number(c.cost_usd) || 0), 0);
  const totalMin = list.reduce((s, c) => s + (c.duration > 0 ? Math.ceil(c.duration / 60) : 0), 0);
  const variableInr = list.reduce((s, c) => s + callCostInr(c), 0);
  const fixedInr = settings.elevenlabs_plan_usd * settings.usd_inr_rate + settings.vobiz_fixed_inr;
  const costed = list.filter((c) => c.cost_usd != null);
  const avgCall = costed.length ? costed.reduce((s, c) => s + callCostInr(c), 0) / costed.length : 3.5;
  const avgResponded = (() => {
    const r = costed.filter((c) => c.status === 'completed');
    return r.length ? r.reduce((s, c) => s + callCostInr(c), 0) / r.length : avgCall;
  })();

  const tierCounts = { base: 0, mid: 0, premium: 0 };
  (users || []).forEach((u) => { tierCounts[u.plan_tier || 'base'] = (tierCounts[u.plan_tier || 'base'] || 0) + 1; });
  const revenue = tierCounts.mid * 999 + tierCounts.premium * 1999;

  const kpi = (t, v, sub = '') => `<div class="stat-card"><h3>${t}</h3><p class="stat-value">${v}</p>${sub ? `<p class="help-text" style="margin:4px 0 0">${sub}</p>` : ''}</div>`;
  document.getElementById('ai-kpis').innerHTML = [
    kpi('Calls this month', list.length, `${responded} responded · ${failed} failed`),
    kpi('Answer rate', done.length ? Math.round((responded / done.length) * 100) + '%' : '–', 'full message heard'),
    kpi('ElevenLabs credits', totalCredits.toLocaleString('en-IN'), `$${totalUsd.toFixed(2)} · ${totalMin} billed min`),
    kpi('Call cost', inr(variableInr, 2), `ElevenLabs + telephony`),
    kpi('Fixed monthly', inr(fixedInr), 'plan + number rental'),
    kpi('Avg per call', inr(avgCall, 2), `responded call ≈ ${inr(avgResponded, 2)}`),
    kpi('Total users', (users || []).length, `Free ${tierCounts.base} · Pro ${tierCounts.mid} · Elite ${tierCounts.premium}`),
    kpi('Est. profit this month', inr(revenue * (1 - settings.gateway_fee_pct / 100) - variableInr - fixedInr),
      `on ${inr(revenue)} plan revenue`),
  ].join('');

  // Per-agent table
  const per = {};
  list.forEach((c) => {
    const p = (per[c.user_id] ||= { calls: 0, ok: 0, fail: 0, min: 0, credits: 0, inr: 0 });
    p.calls++; if (c.status === 'completed') p.ok++; else if (c.status !== 'initiated') p.fail++;
    p.min += c.duration > 0 ? Math.ceil(c.duration / 60) : 0;
    p.credits += Number(c.cost_credits) || 0;
    p.inr += callCostInr(c);
  });
  const price = { base: 0, mid: 999, premium: 1999 };
  const rows = Object.entries(per).sort((a, b) => b[1].inr - a[1].inr);
  document.getElementById('ai-agents-body').innerHTML = rows.length ? rows.map(([uid, p]) => {
    const u = userMap[uid] || {};
    const pr = price[u.plan_tier || 'base'] || 0;
    const margin = pr - p.inr;
    return `<tr><td>${esc(u.name || u.email || uid.slice(0, 8))}</td><td>${esc(TIERS[u.plan_tier || 'base'] || u.plan_tier)}</td>
      <td>${p.calls}</td><td>${p.ok}</td><td>${p.fail}</td><td>${p.min}</td><td>${p.credits}</td><td>${inr(p.inr, 2)}</td>
      <td>${inr(pr)}</td><td style="color:${margin < 0 ? '#ef4444' : '#10b981'};font-weight:700">${inr(margin, 0)}</td></tr>`;
  }).join('') : '<tr><td colspan="10" class="loading">No calls this month.</td></tr>';

  // Recent calls
  const label = { completed: 'Responded', 'no-answer': 'No answer', busy: 'Busy', failed: 'Failed', initiated: 'In progress' };
  document.getElementById('ai-calls-body').innerHTML = list.length ? list.slice(0, 50).map((c) => {
    const u = userMap[c.user_id] || {};
    return `<tr><td>${new Date(c.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</td>
      <td>${esc(u.name || u.email || '')}</td><td>${esc(c.client?.full_name || '')}</td>
      <td><span class="badge">${esc(label[c.status] || c.status)}</span></td><td>${esc(c.source || 'manual')}${c.language === 'en' ? ' · EN' : ''}</td>
      <td>${c.duration || 0}</td><td>${c.cost_credits ?? '–'}</td><td>${c.cost_usd != null ? '$' + Number(c.cost_usd).toFixed(3) : '–'}</td>
      <td>${inr(callCostInr(c), 2)}</td></tr>`;
  }).join('') : '<tr><td colspan="9" class="loading">No calls this month.</td></tr>';

  monthStats = { tierCounts, avgCall: Math.round(avgCall * 100) / 100, fixedInr };
  renderCalculator();
}

function renderCalculator() {
  const s = monthStats;
  const fields = [
    ['c-free', 'Free users', s.tierCounts.base],
    ['c-pro', 'Pro users', s.tierCounts.mid],
    ['c-elite', 'Elite users', s.tierCounts.premium],
    ['c-pro-price', 'Pro price (₹/month)', 999],
    ['c-elite-price', 'Elite price (₹/month)', 1999],
    ['c-pro-calls', 'Calls per Pro user / month (limit is 10)', 10],
    ['c-elite-calls', 'Calls per Elite user / month (unlimited)', 60],
    ['c-cost', 'Cost per call (₹, from your data)', s.avgCall],
    ['c-fixed', 'Fixed costs (₹/month)', Math.round(s.fixedInr)],
    ['c-other', 'Other monthly costs (₹: Supabase, Vercel, staff…)', 0],
  ];
  const box = document.getElementById('ai-calc');
  box.innerHTML = fields.map(([id, l, v]) => `
    <div class="input-group" style="margin:0"><label for="${id}">${l}</label>
    <input type="number" step="any" min="0" id="${id}" value="${v}" /></div>`).join('');
  box.querySelectorAll('input').forEach((i) => (i.oninput = computeCalculator));
  computeCalculator();
}

function computeCalculator() {
  const v = (id) => Number(document.getElementById(id).value) || 0;
  const fee = settings.gateway_fee_pct / 100;
  const cost = v('c-cost');
  const proRev = v('c-pro') * v('c-pro-price');
  const eliteRev = v('c-elite') * v('c-elite-price');
  const revenue = proRev + eliteRev;
  const gateway = revenue * fee;
  const proCalls = v('c-pro') * v('c-pro-calls');
  const eliteCalls = v('c-elite') * v('c-elite-calls');
  const callCost = (proCalls + eliteCalls) * cost;
  const fixed = v('c-fixed') + v('c-other');
  const profit = revenue - gateway - callCost - fixed;
  const margin = revenue ? (profit / revenue) * 100 : 0;
  const perUser = (price, calls) => price * (1 - fee) - calls * cost;
  const breakEvenElite = cost ? Math.floor((v('c-elite-price') * (1 - fee)) / cost) : Infinity;
  const breakEvenPro = cost ? Math.floor((v('c-pro-price') * (1 - fee)) / cost) : Infinity;
  const safeElite = cost ? Math.floor((v('c-elite-price') * (1 - fee) * 0.3) / cost) : Infinity;
  const paying = v('c-pro') + v('c-elite');
  const usersToCoverFixed = paying ? Math.ceil(fixed / ((revenue - gateway - callCost) / paying || 1)) : '–';
  const color = profit >= 0 ? '#10b981' : '#ef4444';
  const row = (k, val, strong) => `<tr><td>${k}</td><td style="text-align:right;${strong ? 'font-weight:800' : ''}">${val}</td></tr>`;
  document.getElementById('ai-calc-out').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px">
      <table class="data-table"><tbody>
        ${row('Plan revenue', inr(revenue))}
        ${row(`Gateway fees (${settings.gateway_fee_pct}%)`, '– ' + inr(gateway))}
        ${row(`AI call cost (${(proCalls + eliteCalls).toLocaleString('en-IN')} calls × ${inr(cost, 2)})`, '– ' + inr(callCost))}
        ${row('Fixed + other costs', '– ' + inr(fixed))}
        ${row('<b>Monthly profit</b>', `<span style="color:${color}">${inr(profit)}</span>`, true)}
        ${row('Margin', `<span style="color:${color}">${margin.toFixed(1)}%</span>`, true)}
      </tbody></table>
      <table class="data-table"><tbody>
        ${row('Profit per Pro user', inr(perUser(v('c-pro-price'), v('c-pro-calls'))))}
        ${row('Profit per Elite user', inr(perUser(v('c-elite-price'), v('c-elite-calls'))))}
        ${row('Pro break-even (calls/month)', breakEvenPro.toLocaleString('en-IN'))}
        ${row('Elite break-even (calls/month)', breakEvenElite.toLocaleString('en-IN'))}
        ${row('Elite calls to keep 70% margin', safeElite.toLocaleString('en-IN'))}
        ${row('Free users cost (no AI calls)', inr(0))}
        ${row('Paying users needed to cover fixed costs', usersToCoverFixed)}
      </tbody></table>
    </div>
    ${v('c-elite-calls') > safeElite ? `<div class="info-banner" style="margin-top:16px">⚠️ Elite has unlimited calls. At ${v('c-elite-calls')} calls a month an Elite user leaves less than 70% margin. Consider a fair-use cap of about ${safeElite} calls, or a higher price.</div>` : ''}`;
}
