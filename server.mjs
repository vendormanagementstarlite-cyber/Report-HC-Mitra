import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import * as google from "./google.mjs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// load .env
if (fs.existsSync(path.join(here, ".env"))) {
  for (const l of fs.readFileSync(path.join(here, ".env"), "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const { API_KEY, BASE_URL = "https://db.pmosurge.com/api", PORT = 3000 } = process.env;
const DATA = path.resolve(process.env.DATA_DIR || path.join(here, "data"));
fs.mkdirSync(DATA, { recursive: true });
if (!API_KEY) { console.error("API_KEY belum diset (.env)"); process.exit(1); }

// ---- definisi metrik (ubah di sini bila definisi bisnis berbeda) ----
const AKTIF = ["AKTIF"];
const ISOLIR = ["ISOLIR", "PERANGKAT SIAP DIAMBIL"];
const DISMANTLED = ["PERANGKAT SUDAH DIAMBIL"];
const WO_OPEN = ["MENUNGGU PEMBAYARAN PERTAMA", "MENUNGGU PENUGASAN", "MENUNGGU KUNJUNGAN"];
// Total HC = Aktif + Isolir + Dismantled (pelanggan yang pernah terpasang; tidak termasuk batal & WO open)

const SNAP = path.join(DATA, "snapshots.json");
const TTL = 5 * 60 * 1000;
let cache = null, inflight = null;

async function api(p) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(BASE_URL + p, { headers: { "X-API-Key": API_KEY }, signal: AbortSignal.timeout(60000) });
      if (r.ok) return await r.json();
      last = new Error(`API ${p} -> ${r.status}`);
    } catch (e) { last = e; }
    await new Promise(r => setTimeout(r, 1500 * (i + 1)));
  }
  throw last;
}
async function fetchAll(table, columns) {
  const out = []; let off = 0;
  for (;;) {
    const j = await api(`/data/${table}?limit=100000&offset=${off}&columns=${columns}`);
    out.push(...j.data); if (j.data.length < 100000) break; off += 100000;
  }
  return out;
}
const jakartaDate = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(d);
const d10 = v => (v ? String(v).slice(0, 10) : "");

function blank() { return { total: 0, aktif: 0, isolir: 0, dismantled: 0, woOpen: 0 }; }
function add(o, s) {
  if (AKTIF.includes(s)) { o.aktif++; o.total++; }
  else if (ISOLIR.includes(s)) { o.isolir++; o.total++; }
  else if (DISMANTLED.includes(s)) { o.dismantled++; o.total++; }
  else if (WO_OPEN.includes(s)) o.woOpen++;
}

async function build() {
  const rows = await fetchAll("customer", "customer_status_display,stasiun,registration_date,active_at,isolir_date,sales_id,ikr_id,mitra");
  const [ikr, sales] = await Promise.all([
    fetchAll("ikr", "status"), fetchAll("ikr_sales", "account_type,status"),
  ]);
  const today = jakartaDate();
  const yesterday = jakartaDate(new Date(Date.now() - 864e5));
  let woT = 0, woY = 0, isoY = 0;
  const mt = new Map();
  const pipe = {};
  const act = { sY: new Set(), sT: new Set(), iY: new Set(), iT: new Set() };
  const overall = blank(), st = new Map(), todayEv = { total: 0, aktif: 0, isolir: 0, woOpen: 0 };
  for (const r of rows) {
    const s = r.customer_status_display;
    add(overall, s);
    const k = r.stasiun || "(tanpa stasiun)";
    if (!st.has(k)) st.set(k, blank());
    add(st.get(k), s);
    const rd = d10(r.registration_date), ad = d10(r.active_at);
    if (r.sales_id != null) { if (rd === yesterday) act.sY.add(r.sales_id); if (rd === today) act.sT.add(r.sales_id); }
    if (r.ikr_id) { if (ad === yesterday) act.iY.add(r.ikr_id); if (ad === today) act.iT.add(r.ikr_id); }
    if (WO_OPEN.includes(s)) { if (rd === today) woT++; if (rd === yesterday) woY++; }
    if (WO_OPEN.includes(s) || s === "SEDANG DIKERJAKAN") { const p = pipe[s] || (pipe[s] = { total: 0, st: {} }); p.total++; p.st[k] = (p.st[k] || 0) + 1; }
    if (ISOLIR.includes(s) && d10(r.isolir_date) === yesterday) isoY++;
    const mk = r.mitra || "(tanpa mitra)";
    if (!mt.has(mk)) mt.set(mk, { ...blank(), isoT: 0, isoY: 0, isoOnly: 0, siap: 0, newT: 0, newAktifT: 0, woT: 0, woY: 0, wo: {}, sY: new Set(), sT: new Set(), iY: new Set(), iT: new Set(), st: new Map() });
    const m = mt.get(mk); add(m, s);
    if (s === "ISOLIR") m.isoOnly++; else if (s === "PERANGKAT SIAP DIAMBIL") m.siap++;
    if (r.sales_id != null) { if (rd === yesterday) m.sY.add(r.sales_id); if (rd === today) m.sT.add(r.sales_id); }
    if (r.ikr_id) { if (ad === yesterday) m.iY.add(r.ikr_id); if (ad === today) m.iT.add(r.ikr_id); }
    if (WO_OPEN.includes(s)) { m.wo[s] = (m.wo[s] || 0) + 1; if (rd === today) m.woT++; if (rd === yesterday) m.woY++; }
    if (ad === today && (AKTIF.includes(s) || ISOLIR.includes(s) || DISMANTLED.includes(s))) { m.newT++; if (AKTIF.includes(s)) m.newAktifT++; }
    const ms = m.st.get(k) || (m.st.set(k, { ...blank(), isoT: 0 }), m.st.get(k)); add(ms, s);
    if (ISOLIR.includes(s)) { if (d10(r.isolir_date) === today) { m.isoT++; ms.isoT++; } else if (d10(r.isolir_date) === yesterday) m.isoY++; }
    // kejadian hari ini
    if (d10(r.active_at) === today && (AKTIF.includes(s) || ISOLIR.includes(s) || DISMANTLED.includes(s))) {
      todayEv.total++; if (AKTIF.includes(s)) todayEv.aktif++;
    }
    if (d10(r.isolir_date) === today && ISOLIR.includes(s)) todayEv.isolir++;
    if (d10(r.registration_date) === today && WO_OPEN.includes(s)) todayEv.woOpen++;
  }
  const isActive = x => String(x.status).toLowerCase() === "active";
  const salesAktif = sales.filter(x => x.account_type === "sales" && isActive(x)).length;
  const ikrAktif = ikr.filter(isActive).length;
  const snapshot = { overall, salesAktif, ikrAktif, mitra: Object.fromEntries([...mt].map(([k, v]) => [k, [v.total, v.aktif, v.isolir, v.dismantled, v.woOpen]])) };

  // snapshot harian
  let snaps = {}; try { snaps = JSON.parse(fs.readFileSync(SNAP, "utf8")); } catch {}
  snaps[today] = { ...snapshot, takenAt: new Date().toISOString() };
  fs.writeFileSync(SNAP, JSON.stringify(snaps));
  const prevKey = Object.keys(snaps).filter(k => k < today).sort().pop() || null;
  const prev = prevKey ? snaps[prevKey] : null;

  return {
    today, prevDate: prevKey, generatedAt: new Date().toISOString(), rowCount: rows.length,
    woPipeline: [...WO_OPEN, "SEDANG DIKERJAKAN"].map(n => ({ status: n, total: (pipe[n]||{total:0}).total, top: Object.entries((pipe[n]||{st:{}}).st).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([name,n])=>({name,n})) })),
    isolirKemarin: isoY,
    mitras: [...mt].map(([name, { st: sm, sY, sT, iY, iT, ...v }]) => ({ name, ...v, salesY: sY.size, salesT: sT.size, ikrY: iY.size, ikrT: iT.size, stations: [...sm].map(([sn, sv]) => ({ name: sn, ...sv })).sort((a, b) => b.total - a.total) })).sort((a, b) => b.total - a.total),
    prevMitra: prev && prev.mitra ? prev.mitra : null,
    woHariIni: woT, woKemarin: woY, yesterday, salesKemarin: act.sY.size, salesHariIni: act.sT.size, ikrKemarin: act.iY.size, ikrHariIni: act.iT.size,
    overall, prev: prev && prev.overall, today_events: todayEv,
    prevDismantled: prev ? prev.overall.dismantled : null,
    salesAktif, ikrAktif, prevSales: prev && prev.salesAktif, prevIkr: prev && prev.ikrAktif,
    stations: [...st].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.total - a.total),
  };
}

async function getStats(force) {
  if (!force && cache && Date.now() - cache.t < TTL) return cache.v;
  if (!inflight) inflight = build().then(v => { cache = { t: Date.now(), v }; return v; }).catch(e => { if (cache) { console.error("refresh gagal, pakai data terakhir:", e.message); cache.t = Date.now() - TTL + 60000; return cache.v; } throw e; }).finally(() => (inflight = null));
  return inflight;
}

async function exportMitra(u, res) {
  const name = u.searchParams.get("mitra") || "";
  const v = await getStats(false);
  if (!v.mitras.some(m => m.name === name)) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "mitra tidak dikenal" }));
  }
  const where = `mitra='${name.replace(/'/g, "''")}' AND customer_status_display IN ('ISOLIR','PERANGKAT SIAP DIAMBIL')`;
  const cols = "customer_code,customer_name,phone_number,customer_status_display,stasiun,isolir_date,address";
  const rows = []; let off = 0;
  for (;;) {
    const j = await api(`/data/customer?limit=100000&offset=${off}&columns=${cols}&where=${encodeURIComponent(where)}`);
    rows.push(...j.data); if (j.data.length < 100000) break; off += 100000;
  }
  const q = x => `"${String(x ?? "").replace(/"/g, '""')}"`;
  const txt = x => (x ? `="${String(x).replace(/"/g, "")}"` : "");
  const head = ["Kode Pelanggan", "Nama", "No. HP", "Status", "Stasiun", "Tanggal Isolir", "Alamat"];
  const lines = [head.map(q).join(",")].concat(rows.map(r =>
    [q(r.customer_code), q(r.customer_name), txt(r.phone_number), q(r.customer_status_display), q(r.stasiun), q(d10(r.isolir_date)), q(r.address)].join(",")));
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mitra";
  res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="isolir-${slug}-${v.today}.csv"` });
  res.end("\ufeff" + lines.join("\r\n"));
}

const normName = x => String(x).toUpperCase().replace(/[^A-Z0-9]/g, "");
let contacts = {};
try { contacts = JSON.parse(fs.readFileSync(path.join(DATA, "contacts.json"), "utf8")); } catch {}
// Pembagian PIC (pic.json: [{name,tier,pic}]). Satu mitra boleh punya lebih dari satu PIC.
let picMap = new Map();
function setPics(list) { const m = new Map(); for (const r of list) { if (!r.name || !r.pic) continue; const k = normName(r.name); const a = m.get(k) || []; if (!a.some(x => x.pic === r.pic)) a.push({ pic: r.pic, tier: r.tier || "" }); m.set(k, a); } if (m.size) picMap = m; return m.size; }
for (const f of [path.join(DATA, "pic.json"), path.join(here, "pic.json")]) { try { if (setPics(JSON.parse(fs.readFileSync(f, "utf8")))) break; } catch {} }
const withContact = v => ({ ...v, mitras: v.mitras.map(m => { const c = contacts[normName(m.name)]; const p = picMap.get(normName(m.name)); let o = c ? { ...m, contact: { director: c.director, phone: c.phone } } : m; if (p) o = { ...o, pics: p.map(x => x.pic), tiers: [...new Set(p.map(x => x.tier))] }; return o; }) });
const FU_FILE = path.join(DATA, "followup.json");
let followup = {};
try { followup = JSON.parse(fs.readFileSync(FU_FILE, "utf8")); } catch {}
const readBody = req => new Promise((ok, no) => { let b = ""; req.on("data", c => { b += c; if (b.length > 5000) { no(new Error("terlalu besar")); req.destroy(); } }); req.on("end", () => ok(b)); req.on("error", no); });
const PDF_DIR = path.join(DATA, "pdf"), LINK_FILE = path.join(DATA, "links.json");
let links = {};
try { links = JSON.parse(fs.readFileSync(LINK_FILE, "utf8")); } catch {}
const slugOf = n => (n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mitra");
const dirOf = n => path.join(PDF_DIR, slugOf(n) + "-" + crypto.createHash("sha1").update(n).digest("hex").slice(0, 8));
function linkToken(name) {
  if (!links[name]) { links[name] = crypto.randomBytes(24).toString("base64url"); fs.writeFileSync(LINK_FILE, JSON.stringify(links)); }
  return links[name];
}
const DRIVE_FILE = path.join(DATA, "drive.json");
let driveIds = {};
try { driveIds = JSON.parse(fs.readFileSync(DRIVE_FILE, "utf8")); } catch {}
const publicBase = req => (process.env.PUBLIC_URL || "").replace(/\/+$/, "") || `${req.headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${req.headers.host}`;
const linkUrl = (req, name) => `${publicBase(req)}/l/${linkToken(name)}`;
function latestPdf(name) {
  const d = dirOf(name); if (!fs.existsSync(d)) return null;
  const f = fs.readdirSync(d).filter(x => x.endsWith(".pdf")).sort();
  return f.length ? path.join(d, f[f.length - 1]) : null;
}
const BROWSERS = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"];
// Membuat PDF baru dan MENYIMPANNYA (arsip tidak pernah dihapus). Mengembalikan path file baru.
async function makePdf(name) {
  const v = await getStats(false);
  if (!v.mitras.some(m => m.name === name)) { const e = new Error("mitra tidak dikenal"); e.code = 404; throw e; }
  const exe = [process.env.CHROME_PATH, ...BROWSERS, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].filter(Boolean).find(p => fs.existsSync(p));
  if (!exe) { const e = new Error("Chrome/Edge tidak ditemukan di komputer ini"); e.code = 501; throw e; }
  const dir = dirOf(name); fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = path.join(dir, `laporan-hc-${slugOf(name)}-${stamp}.pdf`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hcpdf-"));
  try {
    await new Promise((ok, no) => execFile(exe, ["--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--user-data-dir=" + path.join(tmp, "p"), "--no-pdf-header-footer", "--virtual-time-budget=20000", "--print-to-pdf=" + out, `http://127.0.0.1:${PORT}/report.html?mitra=${encodeURIComponent(name)}&k=${INTERNAL_KEY}`], { timeout: 90000 }, e => (e && !fs.existsSync(out) ? no(e) : ok())));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  if (!fs.existsSync(out)) throw new Error("PDF tidak terbentuk");
  return out;
}
const json = (res, code, o) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
async function mitraPdf(u, res) {
  const name = u.searchParams.get("mitra") || "";
  try {
    const f = await makePdf(name), v = await getStats(false);
    res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="laporan-hc-${slugOf(name)}-${v.today}.pdf"` });
    res.end(fs.readFileSync(f));
  } catch (e) { json(res, e.code || 500, { error: "gagal membuat PDF: " + e.message }); }
}
// GET: tautan tetap mitra (tanpa membuat PDF). POST: buat PDF baru, tautan yang sama kini menunjuk ke PDF baru.
async function mitraLink(req, u, res) {
  const name = u.searchParams.get("mitra") || "";
  try {
    const v = await getStats(false);
    const m = v.mitras.find(x => x.name === name);
    if (!m) return json(res, 404, { error: "mitra tidak dikenal" });
    const gready = google.ready();
    const own = linkUrl(req, name);
    if (req.method !== "POST") {
      const file = latestPdf(name);
      const url = gready ? (driveIds[name] ? google.driveLink(driveIds[name]) : null) : own;
      return json(res, 200, { url, file: file ? path.basename(file) : null, public: gready || !!process.env.PUBLIC_URL });
    }
    let body = {}; try { body = JSON.parse(await readBody(req) || "{}"); } catch {}
    const file = await makePdf(name);
    const warnings = []; let url = own, isPublic = !!process.env.PUBLIC_URL;
    if (gready) {
      try {
        const r = await google.publishPdf({ name, fileName: path.basename(file), pdf: fs.readFileSync(file), latestId: driveIds[name] });
        driveIds[name] = r.latestId; fs.writeFileSync(DRIVE_FILE, JSON.stringify(driveIds));
        url = r.link; isPublic = true; if (r.warn) warnings.push("Drive: " + r.warn);
      } catch (e) { warnings.push("Drive: " + e.message); }
      try {
        const wib = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short" }).format(new Date()).split(" ");
        await google.appendRow([wib[0], wib[1], name.trim(), (m.contact && m.contact.director) || "", String(body.wa || "").replace(/[^0-9+]/g, ""), m.total, m.isolir, url]);
      } catch (e) { warnings.push("Spreadsheet: " + e.message); }
    }
    json(res, 200, { url, file: path.basename(file), public: isPublic, warnings });
  } catch (e) { json(res, e.code || 500, { error: e.message }); }
}
function serveLink(token, res) {
  const name = Object.keys(links).find(k => links[k] === token);
  const f = name && latestPdf(name);
  if (!f) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Laporan tidak ditemukan"); }
  res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${path.basename(f)}"`, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  fs.createReadStream(f).pipe(res);
}
const types = { ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
// ---- Login (aktif bila DASH_PASSWORD diisi) ----
const AUTH = !!process.env.DASH_PASSWORD;
const INTERNAL_KEY = crypto.randomBytes(24).toString("hex"); // dipakai Chrome internal saat membuat PDF
let SESSION_SECRET = process.env.SESSION_SECRET || null;
if (!SESSION_SECRET) {
  const f = path.join(DATA, "session.key");
  try { SESSION_SECRET = fs.readFileSync(f, "utf8"); } catch { SESSION_SECRET = crypto.randomBytes(32).toString("hex"); try { fs.writeFileSync(f, SESSION_SECRET); } catch {} }
}
const sign = v => crypto.createHmac("sha256", SESSION_SECRET).update(v).digest("base64url");
const sha = v => crypto.createHash("sha256").update(String(v)).digest();
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOf = (req, n) => { const m = (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(n + "=")); return m ? decodeURIComponent(m.slice(n.length + 1)) : ""; };
function validSession(req) { const [exp, sig] = cookieOf(req, "hc_session").split("."); return !!exp && !!sig && Number(exp) > Date.now() && safeEq(sig, sign(exp)); }
const fails = new Map();
const clientIp = req => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
const loginPage = (msg = "") => `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Masuk - Laporan HC</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fb;font:15px Inter,"Segoe UI",system-ui,sans-serif;color:#0f172a}form{background:#fff;padding:30px 28px;border-radius:18px;box-shadow:0 8px 30px rgba(15,23,42,.12);width:min(360px,92vw)}img{height:54px;display:block;margin:0 auto 12px}h1{font-size:19px;text-align:center;margin:0 0 4px}p{margin:0 0 18px;text-align:center;color:#64748b;font-size:13px}input{width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #cbd5e1;border-radius:11px;font:inherit;margin-bottom:12px}button{width:100%;padding:12px;border:0;border-radius:11px;background:#3b50e0;color:#fff;font:inherit;font-weight:600;cursor:pointer}.e{color:#be123c;font-size:13px;margin:0 0 10px;text-align:center}</style></head>
<body><form method="post" action="/login"><img src="/logo.png" alt="" onerror="this.style.display='none'"><h1>Laporan Home Connected (HC)</h1><p>Masukkan kata sandi untuk melanjutkan.</p>${msg ? `<div class="e">${msg}</div>` : ""}<input type="password" name="password" placeholder="Kata sandi" autofocus required><button>Masuk</button></form></body></html>`;
async function handleLogin(req, res) {
  const ip = clientIp(req), now = Date.now();
  const rec = (fails.get(ip) || []).filter(t => now - t < 600000);
  if (req.method !== "POST") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(loginPage()); }
  if (rec.length >= 8) { res.writeHead(429, { "Content-Type": "text/html; charset=utf-8" }); return res.end(loginPage("Terlalu banyak percobaan. Coba lagi beberapa menit lagi.")); }
  const pw = new URLSearchParams(await readBody(req)).get("password") || "";
  if (!safeEq(sha(pw), sha(process.env.DASH_PASSWORD))) {
    rec.push(now); fails.set(ip, rec);
    res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" }); return res.end(loginPage("Kata sandi salah."));
  }
  fails.delete(ip);
  const exp = String(now + 12 * 3600 * 1000), secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.writeHead(302, { "Set-Cookie": `hc_session=${exp}.${sign(exp)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secure}`, Location: "/" });
  res.end();
}
// ---- Pembagian PIC dari tab "PIC" di sheet laporan (B=nama mitra, C=kategori, D=PIC) ----
async function refreshPics() {
  const id = process.env.SHEET_ID;
  if (!id || !google.ready()) return;
  try {
    const rows = await google.readRange(id, `'${process.env.PIC_TAB || "PIC"}'!B2:D3000`);
    const list = rows.map(r => ({ name: (r[0] || "").trim(), tier: (r[1] || "").trim(), pic: (r[2] || "").trim().toUpperCase() })).filter(r => r.name && r.pic);
    if (list.length && setPics(list)) { fs.writeFileSync(path.join(DATA, "pic.json"), JSON.stringify(list)); console.log("PIC dari spreadsheet:", list.length, "baris"); }
  } catch (e) { console.error("gagal membaca PIC dari spreadsheet:", e.message); }
}
// ---- Kontak direksi dari Google Sheet (disegarkan berkala; cadangan: data/contacts.json) ----
async function refreshContacts() {
  const id = process.env.CONTACTS_SHEET_ID;
  if (!id || !google.ready()) return;
  try {
    const rows = await google.readRange(id, `'${process.env.CONTACTS_TAB || "INFORMASI PERUSAHAAN"}'!B2:H3000`); // B=mitra ... G=direksi, H=no HP
    const out = {};
    for (const r of rows) {
      const n = (r[0] || "").trim(), dir = (r[5] || "").trim(), ph = (r[6] || "").trim();
      if (!n || (!dir && !ph)) continue;
      const k = normName(n);
      if (!out[k] || (!out[k].phone && ph)) out[k] = { sheetName: n, director: dir, phone: ph };
    }
    if (Object.keys(out).length) { contacts = out; fs.writeFileSync(path.join(DATA, "contacts.json"), JSON.stringify(out)); console.log("kontak dari spreadsheet:", Object.keys(out).length); }
  } catch (e) { console.error("gagal membaca kontak dari spreadsheet:", e.message); }
}
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    // Akses dari luar (alamat publik / tunnel) HANYA boleh membuka tautan laporan; seluruh dashboard dan API tetap tertutup.
    const hostName = String(req.headers.host || "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    const lm = u.pathname.match(/^\/l\/([A-Za-z0-9_-]{20,})$/);
    if (lm) return serveLink(lm[1], res);
    if (AUTH) {
      if (u.pathname === "/login") return await handleLogin(req, res);
      if (u.pathname === "/logout") { res.writeHead(302, { "Set-Cookie": "hc_session=; HttpOnly; Path=/; Max-Age=0", Location: "/login" }); return res.end(); }
      const internal = safeEq(u.searchParams.get("k") || "", INTERNAL_KEY);
      if (!(validSession(req) || internal || u.pathname === "/logo.png")) {
        if (u.pathname.startsWith("/api/")) return json(res, 401, { error: "login diperlukan" });
        res.writeHead(302, { Location: "/login" }); return res.end();
      }
    } else if (!["localhost", "127.0.0.1", "::1"].includes(hostName)) { res.writeHead(404); return res.end("Not found"); }
    if (u.pathname === "/api/stats") {
      const v = await getStats(u.searchParams.has("refresh"));
      res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(withContact(v)));
    }
    if (u.pathname === "/api/followup") {
      if (req.method === "POST") {
        const { mitra, done } = JSON.parse(await readBody(req) || "{}");
        if (typeof mitra !== "string" || !mitra || mitra.length > 200) { res.writeHead(400); return res.end("{}"); }
        if (done) followup[mitra] = { at: new Date().toISOString() }; else delete followup[mitra];
        fs.writeFileSync(FU_FILE, JSON.stringify(followup));
      }
      res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(followup));
    }
    if (u.pathname === "/api/mitra-link") return await mitraLink(req, u, res);
    if (u.pathname === "/api/mitra-pdf") return await mitraPdf(u, res);
    if (u.pathname === "/api/mitra-export") return await exportMitra(u, res);
    const f = path.join(here, "public", u.pathname === "/" ? "index.html" : path.normalize(u.pathname).replace(/^(\.\.[\\/])+/, ""));
    if (!f.startsWith(path.join(here, "public")) || !fs.existsSync(f)) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(res);
  } catch (e) { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }
}).listen(PORT, () => { console.log(`Dashboard: http://localhost:${PORT}`); refreshContacts(); refreshPics(); setInterval(refreshContacts, 30 * 60 * 1000); setInterval(refreshPics, 30 * 60 * 1000);
  getStats().then(() => console.log("data siap")).catch(e => console.error(e.message)); });
