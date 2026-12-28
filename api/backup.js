// Daily backups of all RMG data (ledger_docs), kept for 14 days, with restore.
//
//   GET  /api/backup                      Authorization: Bearer <CRON_SECRET>   (Vercel Cron, daily ~midnight IST) -> back up now
//   GET  /api/backup?list=1               signed-in RMG admin -> [{ id, at, by, docs, people }]
//   POST /api/backup?now=1                signed-in RMG admin -> back up now
//   POST /api/backup?restore=<id>&scope=people|all   signed-in RMG admin -> restore (takes a backup first, so it can be undone)
//
// A backup <id> is stored as ledger_docs "backup/<id>/<original path>" (one row per original document) plus
// "backup/<id>/_meta". The site doesn't load backup/ rows on start-up. Undo copies (app/undo-*) aren't backed up.
// Env: SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET (both already used by the other scheduled jobs).

const crypto = require("crypto");
const SB_URL = process.env.SUPABASE_URL || "https://ixkgcggnfcjsmdbxgbro.supabase.co";
const SB_ANON = process.env.SUPABASE_ANON_KEY || "sb_publishable_JuFmt8_yIAtaks9226AGcw_kf_6oUXS";
const SB_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const CRON_SECRET = process.env.CRON_SECRET || "";
const ADMINS = ["kunal.thakur@aionos.ai", "rajveer.singh1@aionos.ai"];
const KEEP_DAYS = 14;

const fail = (res, status, error, message) => res.status(status).json({ error, message });
const same = (a, b) => { const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || "")); return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y); };
const H = extra => Object.assign({ apikey: SB_SERVICE, authorization: "Bearer " + SB_SERVICE }, extra || {});
const enc = encodeURIComponent;
const skip = p => p.startsWith("backup/") || p.startsWith("app/undo-");
const isPeople = p => p.startsWith("emps/");

async function sb(path, init) {
  const r = await fetch(SB_URL + "/rest/v1/" + path, init);
  if (!r.ok) throw new Error(`Database answered ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`);
  return r;
}
async function readMany(filter) { return (await sb(`ledger_docs?select=path,data&${filter}`, { headers: H() })).json(); }
async function upsert(rows) {
  for (let i = 0; i < rows.length; i += 8)
    await sb("ledger_docs?on_conflict=path", { method: "POST", headers: H({ "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" }), body: JSON.stringify(rows.slice(i, i + 8)) });
}
async function signedInUser(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return null;
  const r = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_ANON, authorization: auth } });
  if (!r.ok) return null;
  return r.json();
}
const istStamp = () => { const t = new Date(Date.now() + 5.5 * 36e5).toISOString(); return t.slice(0, 10) + "_" + t.slice(11, 16).replace(":", ""); };
const peopleCount = docs => docs.filter(d => isPeople(d.path)).reduce((n, d) => n + Object.keys((d.data && d.data.rows) || {}).length, 0);

async function backup(by, label) {
  const docs = (await readMany("path=not.like.backup/*")).filter(d => !skip(d.path));
  if (!docs.length) throw new Error("There's no data to back up.");
  const id = istStamp() + (label ? "_" + label : "");
  await upsert(docs.map(d => ({ path: `backup/${id}/${d.path}`, data: d.data })));
  const meta = { id, at: new Date().toISOString(), by, label: label || "", docs: docs.length, people: peopleCount(docs) };
  await upsert([{ path: `backup/${id}/_meta`, data: meta }]); // written last: a backup without _meta is incomplete and isn't listed
  return meta;
}
async function list() {
  return (await readMany("path=like.backup/*/_meta")).map(r => r.data).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
async function prune() {
  const cut = Date.now() - KEEP_DAYS * 864e5, all = await list(), old = all.filter(m => Date.parse(m.at) < cut).map(m => m.id);
  for (const id of old) await sb(`ledger_docs?path=like.${enc(`backup/${id}/*`)}`, { method: "DELETE", headers: H({ prefer: "return=minimal" }) });
  return old.length;
}
async function restore(id, scope, by) {
  const metas = await list(), meta = metas.find(m => m.id === id);
  if (!meta) throw Object.assign(new Error("That backup doesn't exist (or isn't complete)."), { status: 404 });
  const rows = (await readMany(`path=like.${enc(`backup/${id}/*`)}`)).filter(r => !r.path.endsWith("/_meta"));
  const docs = rows.map(r => ({ path: r.path.slice(`backup/${id}/`.length), data: r.data })).filter(d => !skip(d.path) && (scope === "all" || isPeople(d.path)));
  if (!docs.length) throw new Error("That backup has nothing to restore for this choice.");
  const pre = await backup(by, "before-restore");
  await upsert(docs);
  // documents created after the backup (in the restored scope) would otherwise stay: remove them
  const now = (await readMany("path=not.like.backup/*")).filter(d => !skip(d.path) && (scope === "all" || isPeople(d.path)));
  const keep = new Set(docs.map(d => d.path)), extra = now.map(d => d.path).filter(p => !keep.has(p) && (isPeople(p) || scope === "all"));
  for (const p of extra) await sb(`ledger_docs?path=eq.${enc(p)}`, { method: "DELETE", headers: H({ prefer: "return=minimal" }) });
  return { restored: docs.length, removed: extra.length, people: peopleCount(docs), safety: pre.id };
}

module.exports = async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  if (!SB_SERVICE) return fail(res, 503, "setup", "Add SUPABASE_SERVICE_ROLE_KEY in Vercel.");
  const q = req.query || {};
  try {
    if (q.list || q.now || q.restore) {
      const u = await signedInUser(req), email = String((u && u.email) || "").toLowerCase();
      if (!ADMINS.includes(email)) return fail(res, 403, "auth", "Only RMG admins can manage backups.");
      if (q.list) return res.status(200).json({ backups: await list(), keepDays: KEEP_DAYS });
      if (req.method !== "POST") return fail(res, 405, "method", "Use POST.");
      if (q.now) { const m = await backup(email, "manual"); await prune(); return res.status(200).json({ ok: true, backup: m }); }
      const scope = q.scope === "all" ? "all" : "people";
      return res.status(200).json(Object.assign({ ok: true, scope }, await restore(String(q.restore), scope, email)));
    }
    if (!CRON_SECRET) return fail(res, 503, "setup", "Add CRON_SECRET in Vercel so the daily backup can run.");
    if (!same(req.headers.authorization, "Bearer " + CRON_SECRET)) return fail(res, 401, "auth", "Not allowed.");
    const m = await backup("RMG scheduler", ""), pruned = await prune();
    return res.status(200).json({ ok: true, backup: m, pruned });
  } catch (e) {
    return fail(res, e.status || 502, "backup", e.message || "The backup didn't work.");
  }
};
module.exports.config = { maxDuration: 60 };
