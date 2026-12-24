// Daily sourcing report posted to a Microsoft Teams channel.
//
//   Runs from the weekday recruiter-nudges cron (~9:30 am IST): posts the previous working day's sourcing
//   (Monday posts Friday). Nothing extra to schedule.
//   POST /api/sourcing-teams?now=1[&date=YYYY-MM-DD]   (signed-in @aionos.ai user) -> posts that day now (default today)
//
// Data: the Sourcing Activity rows the site saved in ledger_docs "ta/latest" (AIONOS TA) and "ta/indigo" (IndiGo TA).
// Env: TEAMS_SOURCING_WEBHOOK (the Teams Workflows "When a Teams webhook request is received" URL), SUPABASE_SERVICE_ROLE_KEY.

const SB_URL = process.env.SUPABASE_URL || "https://ixkgcggnfcjsmdbxgbro.supabase.co";
const SB_ANON = process.env.SUPABASE_ANON_KEY || "sb_publishable_JuFmt8_yIAtaks9226AGcw_kf_6oUXS";
const SB_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const HOOK = String(process.env.TEAMS_SOURCING_WEBHOOK || "").trim();
const DOMAIN = "aionos.ai";

const fail = (res, status, error, message) => res.status(status).json({ error, message });
const ist = (d = new Date()) => new Date(d.getTime() + 5.5 * 36e5);
const isoDay = d => d.toISOString().slice(0, 10);
const label = day => new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const num = v => Number(v) || 0;
const fmt = v => num(v).toLocaleString("en-IN");
const pct = (a, b) => (b ? Math.round((a / b) * 100) + "%" : "—");

async function readDoc(path) {
  const r = await fetch(`${SB_URL}/rest/v1/ledger_docs?path=eq.${encodeURIComponent(path)}&select=data`, { headers: { apikey: SB_SERVICE, authorization: "Bearer " + SB_SERVICE } });
  if (!r.ok) throw new Error("Database answered " + r.status);
  const rows = await r.json();
  return (rows && rows[0] && rows[0].data) || null;
}
async function mergeDoc(path, patch) {
  const cur = (await readDoc(path)) || {};
  const r = await fetch(`${SB_URL}/rest/v1/ledger_docs?on_conflict=path`, {
    method: "POST",
    headers: { apikey: SB_SERVICE, authorization: "Bearer " + SB_SERVICE, "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ path, data: Object.assign({}, cur, patch) }),
  });
  if (!r.ok) throw new Error("Database answered " + r.status);
}
async function signedInUser(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return null;
  const r = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_ANON, authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json();
  return (u.email || "").toLowerCase().endsWith("@" + DOMAIN) ? u : null;
}

// previous working day in India time (Monday -> Friday)
function prevWorkday() {
  const d = ist(); d.setUTCHours(0, 0, 0, 0);
  do { d.setUTCDate(d.getUTCDate() - 1); } while ([0, 6].includes(d.getUTCDay()));
  return isoDay(d);
}

const cell = (t, o = {}) => ({ type: "TableCell", items: [Object.assign({ type: "TextBlock", text: String(t), wrap: true, size: "Small" }, o)] });
const row = (cells, head) => ({ type: "TableRow", style: head ? "accent" : undefined, cells: cells.map((c, i) => cell(c, Object.assign(head || false ? { weight: "Bolder" } : {}, i ? { horizontalAlignment: "Right" } : {}))) });
function table(head, rows, widths) {
  return { type: "Table", gridStyle: "accent", firstRowAsHeader: true, showGridLines: true, columns: widths.map(w => ({ width: w })), rows: [row(head, true), ...rows.map(r => row(r))] };
}

function section(team, acts, day) {
  const M = (acts || []).filter(a => a && a.date === day);
  const T = ["reach", "resp", "int", "shared", "sl"].reduce((o, k) => ((o[k] = M.reduce((t, a) => t + num(a[k]), 0)), o), {});
  const out = [{ type: "TextBlock", text: team, weight: "Bolder", size: "Medium", spacing: "Large", separator: true }];
  if (!M.length) { out.push({ type: "TextBlock", text: "No sourcing logged for this day.", isSubtle: true, wrap: true }); return { blocks: out, n: 0 }; }
  out.push({ type: "FactSet", facts: [
    { title: "Reach-outs", value: fmt(T.reach) },
    { title: "Responses", value: `${fmt(T.resp)} (${pct(T.resp, T.reach)})` },
    { title: "Interested", value: fmt(T.int) },
    { title: "Profiles shared", value: fmt(T.shared) },
    { title: "Shortlisted by hiring manager", value: fmt(T.sl) },
  ] });
  const by = new Map();
  M.forEach(a => { const o = by.get(a.recruiter) || { reach: 0, resp: 0, int: 0, shared: 0, sl: 0 }; ["reach", "resp", "int", "shared", "sl"].forEach(k => (o[k] += num(a[k]))); by.set(a.recruiter, o); });
  const recRows = [...by.entries()].sort((a, b) => b[1].reach - a[1].reach).map(([n, o]) => [n, fmt(o.reach), fmt(o.resp), fmt(o.int), fmt(o.shared), fmt(o.sl)]);
  recRows.push(["Total", fmt(T.reach), fmt(T.resp), fmt(T.int), fmt(T.shared), fmt(T.sl)]);
  out.push({ type: "TextBlock", text: "By recruiter", weight: "Bolder", spacing: "Medium" });
  out.push(table(["Recruiter", "Reach-outs", "Responses", "Interested", "Shared", "Shortlisted"], recRows, [3, 2, 2, 2, 2, 2]));
  const roleRows = M.slice().sort((a, b) => String(a.recruiter).localeCompare(String(b.recruiter)) || num(b.reach) - num(a.reach)).slice(0, 40)
    .map(a => [`${a.recruiter}: ${a.role || "—"} (${a.channel || "Other"})`, fmt(a.reach), fmt(a.shared), fmt(a.sl)]);
  out.push({ type: "TextBlock", text: "By role", weight: "Bolder", spacing: "Medium" });
  out.push(table(["Recruiter: role (channel)", "Reach-outs", "Shared", "Shortlisted"], roleRows, [6, 2, 2, 2]));
  return { blocks: out, n: M.length };
}

async function post(day) {
  if (!HOOK) throw Object.assign(new Error("Teams isn't set up yet: add TEAMS_SOURCING_WEBHOOK in Vercel."), { code: "teams_not_setup" });
  const [ta, ig] = await Promise.all([readDoc("ta/latest"), readDoc("ta/indigo")]);
  const A = section("AIONOS TA", ta && ta.acts, day), parts = [A];
  if (ig && Array.isArray(ig.acts) && ig.acts.length) parts.push(section("IndiGo TA", ig.acts, day));
  const loaded = ta && ta.uploadedAt ? new Date(ta.uploadedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "";
  const card = {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.5", msteams: { width: "Full" },
    body: [
      { type: "TextBlock", text: `Sourcing report · ${label(day)}`, weight: "Bolder", size: "Large", wrap: true },
      { type: "TextBlock", text: `From the Sourcing Activity tab of the TA tracker${loaded ? ` (data loaded ${loaded})` : ""}.`, isSubtle: true, wrap: true, spacing: "None" },
      ...parts.flatMap(p => p.blocks),
    ],
    actions: [{ type: "Action.OpenUrl", title: "Open in RMG", url: "https://rmg-resourcemanagement.vercel.app" }],
  };
  const r = await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }] }) });
  if (!r.ok) throw new Error("Teams answered " + r.status + ". Check the TEAMS_SOURCING_WEBHOOK URL.");
  return { day, rows: parts.reduce((t, p) => t + p.n, 0) };
}

// called by the weekday cron in recruiter-nudges.js; posts once per day, never throws
async function daily() {
  if (!HOOK || !SB_SERVICE) return { skipped: "Teams not set up" };
  try {
    const cfg = (await readDoc("app/sourcing-teams")) || {};
    if (cfg.off) return { skipped: "Turned off" };
    const today = isoDay(ist());
    if (cfg.lastAuto === today) return { skipped: "Already posted today" };
    const r = await post(prevWorkday());
    await mergeDoc("app/sourcing-teams", { lastAuto: today, lastRun: { at: new Date().toISOString(), ok: true, day: r.day, rows: r.rows } });
    return r;
  } catch (e) {
    await mergeDoc("app/sourcing-teams", { lastRun: { at: new Date().toISOString(), ok: false, error: String(e.message || e) } }).catch(() => {});
    return { error: String(e.message || e) };
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  if (!SB_SERVICE) return fail(res, 503, "setup", "Add SUPABASE_SERVICE_ROLE_KEY in Vercel.");
  if (req.method !== "POST" || String(req.query.now || "") !== "1") return fail(res, 405, "method", "Use POST ?now=1.");
  const user = await signedInUser(req);
  if (!user) return fail(res, 401, "signin", "Sign in with your @" + DOMAIN + " account.");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : isoDay(ist());
  try { const r = await post(day); return res.status(200).json(Object.assign({ ok: true, by: user.email }, r)); }
  catch (e) { return fail(res, e.code === "teams_not_setup" ? 503 : 502, e.code || "teams", String(e.message || e)); }
};
module.exports.daily = daily;
