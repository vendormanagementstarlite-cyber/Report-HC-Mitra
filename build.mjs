// Build statis untuk GitHub Pages: ambil data, hitung rekap, (opsional) buat PDF per mitra ke Google Drive,
// lalu simpan semuanya sebagai satu berkas TERENKRIPSI (site/data.enc.json). Dijalankan oleh GitHub Actions.
//   Wajib: API_KEY, DASH_PASSWORD.  Opsional: SITE_URL, APPS_SCRIPT_URL/TOKEN, DRIVE_FOLDER_ID, SHEET_ID, SHEET_TAB,
//   CONTACTS_SHEET_ID, PDF=1 (buat PDF), PDF_LIMIT=n (uji coba), CHROME_PATH.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as google from "./google.mjs";
import { computeStats, normName } from "./stats.mjs";
import * as catatan from "./catatan.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
if (fs.existsSync(path.join(here, ".env"))) {
  for (const l of fs.readFileSync(path.join(here, ".env"), "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const env = process.env;
const BASE_URL = env.BASE_URL || "https://db.pmosurge.com/api";
const OUT = path.resolve(env.OUT || path.join(here, "site"));
const ITER = 600000;
if (!env.API_KEY) { console.error("API_KEY belum diset"); process.exit(1); }
if (!env.DASH_PASSWORD) { console.error("DASH_PASSWORD belum diset"); process.exit(1); }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- enkripsi (AES-256-GCM, kunci dari PBKDF2) ----------
// salt tetap (bukan rahasia) agar kunci turunan bisa disimpan sementara di browser dan tidak dihitung ulang tiap "Segarkan data"
const SALT = crypto.createHash("sha256").update("report-hc-mitra|salt|v1").digest().subarray(0, 16);
function encrypt(text, pw, z) {
  const salt = SALT, iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(pw, salt, ITER, 32, "sha256");
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(z ? zlib.gzipSync(Buffer.from(text, "utf8")) : text, z ? undefined : "utf8"), c.final(), c.getAuthTag()]); // tag di akhir = format WebCrypto
  return { v: 1, iter: ITER, salt: salt.toString("base64"), iv: iv.toString("base64"), ct: ct.toString("base64"), ...(z ? { z: 1 } : {}) };
}
function decrypt(j, pw) {
  const key = crypto.pbkdf2Sync(pw, Buffer.from(j.salt, "base64"), j.iter, 32, "sha256");
  const ct = Buffer.from(j.ct, "base64"), d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(j.iv, "base64"));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return (j.z ? zlib.gunzipSync(out) : out).toString("utf8");
}

// kolom berkas unduhan data pelanggan (memuat data pribadi: hanya boleh keluar dalam bentuk terenkripsi)
const CUST_COLS = ["stasiun", "mitra", "province", "customer_code", "customer_name", "customer_status", "phone_number", "address", "city", "active_at", "ikr_name", "ikr_number", "sales_name", "sales_number", "isolir_date", "customer_status_display"];

// ---------- data dari database ----------
async function api(p) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(BASE_URL + p, { headers: { "X-API-Key": env.API_KEY }, signal: AbortSignal.timeout(90000) });
      if (r.ok) return await r.json();
      last = new Error(`API ${p.split("?")[0]} -> ${r.status}`);
    } catch (e) { last = e; }
    await new Promise(r => setTimeout(r, 2000 * (i + 1)));
  }
  throw last;
}
async function fetchAll(table, columns) {
  const out = []; let off = 0;
  for (;;) {
    const j = await api(`/data/${table}?limit=100000&offset=${off}&columns=${columns}${table === "customer" ? "&sort=customer_id" : ""}`);
    out.push(...j.data); if (j.data.length < 100000) break; off += 100000;
  }
  return out;
}

// ---------- muat hasil build sebelumnya (snapshot harian, tautan Drive, cadangan kontak/PIC) ----------
// Catatan harian hanya tersimpan di hasil build sebelumnya. Kalau berkas itu ada tetapi gagal diambil, build dihentikan
// (situs lama tetap tampil) supaya catatan tidak tertimpa kosong. prevInfo ikut diterbitkan untuk memeriksa hal ini.
let prevInfo = { status: "tidak ada" };
async function loadPrev() {
  const f = env.PREV_FILE;
  let j;
  if (f && fs.existsSync(f)) j = JSON.parse(fs.readFileSync(f, "utf8"));
  else if (env.SITE_URL) {
    const url = env.SITE_URL.replace(/\/+$/, "") + "/data.enc.json";
    for (let i = 1; ; i++) {
      try {
        const r = await fetch(url + "?t=" + Date.now(), { signal: AbortSignal.timeout(60000) });
        if (r.status === 404) return null; // build pertama
        if (!r.ok) throw new Error("HTTP " + r.status);
        j = await r.json(); break;
      } catch (e) {
        log("hasil sebelumnya gagal diambil (percobaan " + i + "):", e.message);
        if (i >= 4) throw new Error("hasil sebelumnya tidak bisa diambil; build dihentikan agar catatan harian tidak hilang");
        await new Promise(r => setTimeout(r, 5000 * i));
      }
    }
  } else return null;
  try {
    const p = JSON.parse(decrypt(j, env.DASH_PASSWORD));
    prevInfo = { status: "dimuat", builtAt: p.builtAt, snapshots: Object.keys(p.snaps || {}).length };
    return p;
  } catch (e) { // biasanya karena DASH_PASSWORD diganti
    prevInfo = { status: "gagal dibuka", error: String(e.message).slice(0, 120) };
    log("hasil sebelumnya tidak dapat dibuka:", e.message); return null;
  }
}

// status per pelanggan (besar) disimpan di berkas terpisah yang tidak dimuat browser
async function loadPrevState() {
  try {
    let j;
    const f = env.PREV_STATE_FILE;
    if (f && fs.existsSync(f)) j = JSON.parse(fs.readFileSync(f, "utf8"));
    else if (env.SITE_URL) { const r = await fetch(env.SITE_URL.replace(/\/+$/, "") + "/state.enc.json?t=" + Date.now(), { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error("HTTP " + r.status); j = await r.json(); }
    else return null;
    return JSON.parse(zlib.gunzipSync(Buffer.from(decrypt(j, env.DASH_PASSWORD), "base64")).toString("utf8"));
  } catch (e) { log("state status sebelumnya tidak dapat dimuat:", e.message); return null; }
}

async function main() {
  const prev = await loadPrev();
  const prevState = await loadPrevState();
  log(prev ? "hasil sebelumnya dimuat" : "mulai dari nol", "| snapshot:", prev && prev.snaps ? Object.keys(prev.snaps).length : 0);

  log("mengambil data pelanggan…");
  const [rows, ikr, sales] = await Promise.all([
    fetchAll("customer", ["customer_id,registration_date,sales_id,ikr_id", ...CUST_COLS].join(",")),
    fetchAll("ikr", "status"), fetchAll("ikr_sales", "account_type,status"),
  ]);
  const snapsLama = (prev && prev.snaps) || {}, hariIni = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
  const cad = prevInfo.cadangan = { dipulihkan: 0, ditulis: 0 };
  if (env.SHEET_ID && google.ready()) {
    try { cad.dipulihkan = catatan.pulihkan(snapsLama, await google.readRange(env.SHEET_ID, `'${catatan.TAB}'!A2:G20000`, { startCol: 1, numCols: 7 }), hariIni); }
    catch (e) { if (!/tab tidak ditemukan/.test(e.message)) { cad.error = e.message.slice(0, 120); log("cadangan catatan gagal dibaca:", e.message); } }
  }

  const { snaps, dism, flow, stats: S0 } = await computeStats(async t => t === "customer" ? rows : t === "ikr" ? ikr : sales, snapsLama, (prev && prev.dism) || null, { state: prevState, flows: (prev && prev.flows) || {} });
  log("selesai dihitung:", S0.mitras.length, "mitra,", S0.rowCount, "baris");
  try { const r = await catatan.baris(snaps[S0.today]); if (r.length && await google.catat(catatan.TAB, S0.today, r)) cad.ditulis = r.length; }
  catch (e) { cad.error = e.message.slice(0, 120); log("cadangan catatan gagal ditulis:", e.message); }
  log("cadangan catatan:", JSON.stringify(cad));

  // kontak direksi + PIC + log follow up dari Google Sheet (cadangan: hasil sebelumnya)
  const ready = google.ready();
  const asArr = v => Array.isArray(v) ? v : (v && (v.director || v.phone) ? [v] : []);
  const pk = v => { let d = String(v || "").replace(/\D/g, ""); if (d.startsWith("0")) d = "62" + d.slice(1); else if (d.startsWith("8")) d = "62" + d; return d; };
  const fixPh = v => { v = String(v || "").trim(); const d = v.replace(/\D/g, ""); return /^8\d{7,}$/.test(d) && !/^[+0]/.test(v) ? "0" + d : v; }; // Sheets menghapus angka 0 di depan
  let contacts = {}; for (const [k, v] of Object.entries((prev && prev.contacts) || {})) contacts[k] = asArr(v);
  let pics = (prev && prev.pics) || [], followRows = null, ctOps = (prev && prev.ctOps) || {};
  if (ready && env.CONTACTS_SHEET_ID) {
    try {
      const rs = await google.readRange(env.CONTACTS_SHEET_ID, `'${env.CONTACTS_TAB || "INFORMASI PERUSAHAAN"}'!B2:H3000`);
      const out = {};
      for (const r of rs) {
        const n = (r[0] || "").trim(), dir = (r[5] || "").trim(), ph = (r[6] || "").trim();
        if (!n || (!dir && !ph)) continue;
        const k = normName(n), a = out[k] || (out[k] = []);
        if (!a.some(x => (pk(ph) && pk(x.phone) === pk(ph)) || (!ph && !x.phone && x.director.toLowerCase() === dir.toLowerCase()))) a.push({ director: dir, phone: fixPh(ph) });
      }
      if (Object.keys(out).length) { contacts = out; log("kontak:", Object.keys(out).length); }
    } catch (e) { log("kontak gagal dibaca:", e.message); }
  }
  if (ready && env.SHEET_ID) {
    try {
      const rs = await google.readRange(env.SHEET_ID, `'${env.PIC_TAB || "PIC"}'!B2:H3000`);
      const l = rs.map(r => ({ name: (r[0] || "").trim(), tier: (r[1] || "").trim(), pic: (r[2] || "").trim().toUpperCase() })).filter(r => r.name && r.pic);
      if (l.length) { pics = l; log("PIC:", l.length, "baris"); }
      // kontak direksi tambahan: kolom E (nama), F (telepon), G (STATUS=HAPUS untuk menghapus), banyak baris per mitra
      const ops = {};
      for (const r of rs) {
        const nm = (r[0] || "").trim(), dir = (r[3] || "").trim(), ph = fixPh(r[4]), st = String(r[5] || "");
        if (!nm || (!dir && !ph)) continue;
        (ops[normName(nm)] || (ops[normName(nm)] = [])).push({ op: /hapus/i.test(st) ? "del" : "add", director: dir, phone: ph });
      }
      ctOps = ops; log("kontak tambahan (tab PIC):", Object.keys(ops).length, "mitra");
    } catch (e) { log("PIC gagal dibaca:", e.message); }
    try { followRows = await google.readRange(env.SHEET_ID, `'${env.SHEET_TAB || "Sheet1"}'!A2:I20000`, { startCol: 1, numCols: 9 }); } catch (e) { log("log follow up gagal dibaca:", e.message); }
  }
  // hanya mitra yang tercantum di tab "MITRA ACTIVE FTTH" kolom B (cadangan: daftar build sebelumnya)
  let activeList = (prev && prev.activeList) || null, activeUnmatched = [];
  if (ready && env.CONTACTS_SHEET_ID) {
    try {
      const rs = await google.readRange(env.CONTACTS_SHEET_ID, `'${env.ACTIVE_TAB || "MITRA ACTIVE FTTH"}'!B2:B3000`, { startCol: 2, numCols: 1 });
      const l = [...new Set(rs.map(r => (r[0] || "").trim()).filter(x => x && !/^MITRA ACTIVE/i.test(x)))];
      if (l.length >= 20) { activeList = l; log("mitra aktif dari sheet:", l.length); } else log("daftar mitra aktif terlalu pendek, diabaikan:", l.length);
    } catch (e) { log("daftar mitra aktif gagal dibaca:", e.message); }
  }
  if (!(activeList && activeList.length) && fs.existsSync(path.join(here, "mitra-active.txt"))) { activeList = fs.readFileSync(path.join(here, "mitra-active.txt"), "utf8").split(/\r?\n/).map(x => x.trim()).filter(Boolean); log("daftar mitra aktif dari berkas cadangan:", activeList.length); }
  // mitra ISP akuisisi (tambahan di luar sheet), selalu ikut
  if (activeList && activeList.length && fs.existsSync(path.join(here, "mitra-akuisisi.txt"))) { const ak = fs.readFileSync(path.join(here, "mitra-akuisisi.txt"), "utf8").split(/\r?\n/).map(x => x.trim()).filter(Boolean); activeList = [...activeList, ...ak]; log("ditambah mitra akuisisi:", ak.length); }
  if (activeList && activeList.length) {
    const strip = n => String(n).replace(/^\s*(PT|CV)\.?\s+/i, "");
    const want = new Map(activeList.map(n => [normName(strip(n)), n])), hit = new Set();
    const ok = n => { const k = normName(strip(n)); if (want.has(k)) { hit.add(k); return true; } return false; };
    const keep = S0.mitras.filter(m => m.name !== "(tanpa mitra)" && ok(m.name));
    const keepSet = new Set(keep.map(m => m.name));
    activeUnmatched = [...want].filter(([k]) => !hit.has(k)).map(([, n]) => n);
    log("mitra aktif:", keep.length, "cocok dengan database dari", want.size, "| tidak ada di database:", activeUnmatched.length);
    const sum = ms => ms.reduce((o, m) => { for (const f of ["total", "aktif", "isolir", "dismantled", "woOpen"]) o[f] += m[f] || 0; return o; }, { total: 0, aktif: 0, isolir: 0, dismantled: 0, woOpen: 0 });
    S0.mitras = keep; S0.activeTotal = want.size; S0.activeUnmatched = [...want].filter(([k]) => !hit.has(k)).map(([, n]) => n);
    S0.overall = sum(keep);
    const pm = S0.prevDate && snaps[S0.prevDate] && snaps[S0.prevDate].mitra;
    if (pm) { const o = { total: 0, aktif: 0, isolir: 0, dismantled: 0, woOpen: 0 }; for (const [k, a] of Object.entries(pm)) if (keepSet.has(k)) { o.total += a[0]; o.aktif += a[1]; o.isolir += a[2]; o.dismantled += a[3]; o.woOpen += a[4]; } S0.prev = o; S0.prevDismantled = o.dismantled; }
    S0.today_events = { total: keep.reduce((s, m) => s + (m.newT || 0), 0), aktif: keep.reduce((s, m) => s + (m.newAktifT || 0), 0), isolir: S0.today_events.isolir, woOpen: S0.today_events.woOpen };
    const stm = new Map(); for (const m of keep) for (const s of m.stations) { const o = stm.get(s.name) || { name: s.name, total: 0, aktif: 0, isolir: 0, dismantled: 0, woOpen: 0 }; for (const f of ["total", "aktif", "isolir", "dismantled", "woOpen"]) o[f] += s[f] || 0; stm.set(s.name, o); }
    S0.stations = [...stm.values()].sort((a, b) => b.total - a.total);
  }
  const picMap = new Map();
  for (const r of pics) { const k = normName(r.name), a = picMap.get(k) || []; if (!a.some(x => x.pic === r.pic)) a.push({ pic: r.pic, tier: r.tier || "" }); picMap.set(k, a); }
  const stats = { ...S0, mitras: S0.mitras.map(m => {
    const k0 = normName(m.name), p = picMap.get(k0);
    const c = (contacts[k0] || []).map(x => ({ ...x }));
    for (const x of ctOps[k0] || []) {
      const k = pk(x.phone), same = y => k ? pk(y.phone) === k : (!y.phone && y.director.toLowerCase() === x.director.toLowerCase()), i = c.findIndex(same);
      if (x.op === "del") { if (i >= 0) c.splice(i, 1); } else if (i < 0) c.push({ director: x.director, phone: x.phone }); else if (x.director && !c[i].director) c[i].director = x.director;
    }
    const c1 = c.find(x => x.phone) || c[0];
    let o = c.length ? { ...m, contact: { director: c1.director, phone: c1.phone }, contacts: c } : m;
    if (p) o = { ...o, pics: p.map(x => x.pic), tiers: [...new Set(p.map(x => x.tier))] };
    return o;
  }) };

  // follow up: baris log terbaru per mitra (kolom I = waktu epoch ms, ditulis dashboard)
  const followup = {}, fuH = {}; const wibDay = ms => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date(ms)); const byNorm = new Map(stats.mitras.map(m => [normName(m.name), m.name]));
  for (const r of followRows || []) {
    const nm = byNorm.get(normName(r[2] || "")), ep = Number(r[8]);
    if (!nm || !ep) continue;
    if (!followup[nm] || Date.parse(followup[nm].at) < ep) followup[nm] = { at: new Date(ep).toISOString() };
    const dk = wibDay(ep); (fuH[dk] || (fuH[dk] = new Set())).add(nm);
  }
  const fuHist = {}; for (const k of Object.keys(fuH).sort().slice(-45)) fuHist[k] = [...fuH[k]];
  log("follow up terbaca:", Object.keys(followup).length);

  // PDF per mitra -> Drive
  const links = { ...((prev && prev.links) || {}) };
  if (env.PDF === "1") await makePdfs(stats, links);
  else log("lewati pembuatan PDF (PDF!=1); tautan lama dipakai:", Object.keys(links).length);

  // tautan laporan permanen per mitra: berkas terenkripsi rpt/<id>.json, kunci diturunkan dari rahasia tetap dan dibawa di #fragmen tautan
  const sec = env.LINK_SECRET || env.DASH_PASSWORD, rl = {}, rfiles = [];
  for (const m of stats.mitras) {
    const hm = t => crypto.createHmac("sha256", sec).update(t + "|" + m.name).digest();
    const id = hm("id").toString("hex").slice(0, 24), key = hm("key");
    const one = { today: stats.today, yesterday: stats.yesterday, prevDate: stats.prevDate, generatedAt: stats.generatedAt, dismTrack: stats.dismTrack,
      jw: env.APPS_SCRIPT_URL && env.APPS_SCRIPT_TOKEN && env.SHEET_ID ? { u: env.APPS_SCRIPT_URL, s: env.SHEET_ID, k: crypto.createHmac("sha256", env.APPS_SCRIPT_TOKEN).update("jawab|" + env.SHEET_ID + "|" + m.name).digest("hex").slice(0, 24) } : undefined, // kode khusus mitra untuk form jawaban; token utama tidak ikut
      mitras: [{ ...m, contact: m.contact ? { director: m.contact.director } : undefined }], prevMitra: { [m.name]: stats.prevMitra && stats.prevMitra[m.name] }, prevMitra2: { [m.name]: stats.prevMitra2 && stats.prevMitra2[m.name] } };
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([c.update(JSON.stringify(one), "utf8"), c.final(), c.getAuthTag()]);
    rfiles.push([id, JSON.stringify({ v: 1, iv: iv.toString("base64"), ct: ct.toString("base64") })]);
    rl[m.name] = id + "#" + key.toString("base64url");
  }
  // data pelanggan per mitra: berkas cust/<id>.json terenkripsi (password dashboard), diambil browser hanya saat tombol unduh diklik
  const cl = {}, cfiles = [], byMitra = new Map(stats.mitras.map(m => [m.name, []])), seen = new Set();
  for (const r of rows) {
    const list = byMitra.get(r.mitra || "(tanpa mitra)");
    if (!list || (r.customer_id != null && seen.has(r.customer_id))) continue;
    seen.add(r.customer_id);
    list.push(CUST_COLS.map(k => r[k] == null ? "" : /^(active_at|isolir_date)$/.test(k) ? String(r[k]).slice(0, 10) : String(r[k])));
  }
  for (const [name, list] of byMitra) {
    const id = crypto.createHmac("sha256", sec).update("cust|" + name).digest("hex").slice(0, 24);
    cfiles.push([id, JSON.stringify(encrypt(JSON.stringify({ cols: CUST_COLS, rows: list }), env.DASH_PASSWORD, true))]);
    cl[name] = id;
  }
  const payload = {
    cl,
    v: 1, builtAt: new Date().toISOString(), stats, prevInfo, followup, fuHist, links, snaps, dism: dism || (prev && prev.dism) || null, flows: (flow && flow.flows) || (prev && prev.flows) || {}, contacts, pics, ctOps, activeList, activeUnmatched, rl,
    cfg: { url: env.APPS_SCRIPT_URL || "", token: env.APPS_SCRIPT_TOKEN || "", sheetId: env.SHEET_ID || "", folderId: env.DRIVE_FOLDER_ID || "", logTab: env.SHEET_TAB || "Sheet1", picTab: env.PIC_TAB || "PIC" },
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(path.join(OUT, "rpt"), { recursive: true, force: true }); fs.mkdirSync(path.join(OUT, "rpt"), { recursive: true });
  for (const [id, body] of rfiles) fs.writeFileSync(path.join(OUT, "rpt", id + ".json"), body);
  log("laporan per mitra ditulis:", rfiles.length);
  fs.rmSync(path.join(OUT, "cust"), { recursive: true, force: true }); fs.mkdirSync(path.join(OUT, "cust"), { recursive: true });
  for (const [id, body] of cfiles) fs.writeFileSync(path.join(OUT, "cust", id + ".json"), body);
  log("data pelanggan per mitra ditulis:", cfiles.length, "|", (cfiles.reduce((a, [, b]) => a + b.length, 0) / 1048576).toFixed(1), "MB");
  fs.writeFileSync(path.join(OUT, "data.enc.json"), JSON.stringify(encrypt(JSON.stringify(payload), env.DASH_PASSWORD, true)));
  fs.writeFileSync(path.join(OUT, "ver.json"), JSON.stringify({ builtAt: payload.builtAt }));
  const stateOut = (flow && flow.state) || prevState;
  if (stateOut) {
    fs.writeFileSync(path.join(OUT, "state.enc.json"), JSON.stringify(encrypt(zlib.gzipSync(JSON.stringify(stateOut)).toString("base64"), env.DASH_PASSWORD)));
    log("state.enc.json ditulis:", (fs.statSync(path.join(OUT, "state.enc.json")).size / 1024).toFixed(0), "KB");
  }
  log("data.enc.json ditulis:", (fs.statSync(path.join(OUT, "data.enc.json")).size / 1024).toFixed(0), "KB");
}

// ---------- PDF: Chrome headless mencetak report.html dari server lokal sementara ----------
const BROWSERS = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
const slugOf = n => (n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mitra");
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { for (; i < items.length;) { const x = items[i++]; await fn(x); } })); }
async function makePdfs(stats, links) {
  const exe = [env.CHROME_PATH, ...BROWSERS].filter(Boolean).find(p => fs.existsSync(p));
  if (!exe) throw new Error("Chrome tidak ditemukan");
  if (!google.ready()) throw new Error("Apps Script belum diatur (APPS_SCRIPT_URL/APPS_SCRIPT_TOKEN), PDF tidak bisa diunggah");
  const body = JSON.stringify(stats), pub = path.join(here, "public");
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/api/stats") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(body); }
    const f = path.join(pub, path.normalize(u.pathname).replace(/^(\.\.[\\/])+/, ""));
    if (!f.startsWith(pub) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": { ".html": "text/html; charset=utf-8", ".png": "image/png" }[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(res);
  });
  await new Promise(ok => srv.listen(0, "127.0.0.1", ok));
  const port = srv.address().port, tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hcpdf-"));
  let list = stats.mitras.map(m => m.name).filter(n => n !== "(tanpa mitra)");
  if (env.PDF_LIMIT) list = list.slice(0, Number(env.PDF_LIMIT));
  log("membuat PDF:", list.length, "mitra");
  let ok = 0; const bad = [];
  await pool(list, 3, async name => {
    const out = path.join(tmpRoot, slugOf(name) + "-" + crypto.createHash("sha1").update(name).digest("hex").slice(0, 6) + ".pdf");
    try {
      await new Promise((res, rej) => execFile(exe, ["--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--user-data-dir=" + path.join(tmpRoot, "p" + Math.random().toString(36).slice(2)), "--no-pdf-header-footer", "--virtual-time-budget=20000", "--print-to-pdf=" + out, `http://127.0.0.1:${port}/report.html?mitra=${encodeURIComponent(name)}`], { timeout: 90000 }, e => (e && !fs.existsSync(out) ? rej(e) : res())));
      if (!fs.existsSync(out)) throw new Error("PDF tidak terbentuk");
      const r = await google.publishPdf({ name, fileName: `laporan-hc-${slugOf(name)}-${stats.today}.pdf`, pdf: fs.readFileSync(out), latestId: links[name] && links[name].id, archive: false });
      links[name] = { id: r.latestId, url: r.link, at: new Date().toISOString() }; ok++;
      if (r.warn) log("peringatan", name.trim(), r.warn);
    } catch (e) { bad.push(name.trim() + ": " + e.message.slice(0, 120)); }
    finally { try { fs.rmSync(out, { force: true }); } catch {} }
  });
  srv.close(); fs.rmSync(tmpRoot, { recursive: true, force: true });
  log(`PDF selesai: ${ok} berhasil, ${bad.length} gagal`); bad.slice(0, 10).forEach(x => log("  gagal:", x));
}

main().catch(e => { console.error("BUILD GAGAL:", e.message); process.exit(1); });
