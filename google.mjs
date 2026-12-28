// Integrasi Google (Drive + Sheets) memakai akun layanan (service account). Tanpa dependensi.
// Aktif jika GOOGLE_SA_JSON (isi kunci JSON, boleh base64) atau GOOGLE_SA_FILE (path file kunci) valid. Lihat README.
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));

const env = () => process.env;
let sa = null, saPath = null, tok = null;

function loadSA() {
  const j = env().GOOGLE_SA_JSON;
  if (j) {
    if (sa && saPath === "env") return sa;
    try {
      const t = j.trim();
      sa = JSON.parse(t.startsWith("{") ? t : Buffer.from(t, "base64").toString("utf8"));
      saPath = "env";
    } catch { sa = null; }
    return sa && sa.client_email && sa.private_key ? sa : null;
  }
  const raw = env().GOOGLE_SA_FILE;
  if (!raw) return null;
  const p = path.resolve(here, raw);
  if (sa && saPath === p) return sa;
  try { sa = JSON.parse(fs.readFileSync(p, "utf8")); saPath = p; } catch { sa = null; }
  return sa && sa.client_email && sa.private_key ? sa : null;
}
// Mode Apps Script (lebih mudah: tanpa Google Cloud). Aktif bila APPS_SCRIPT_URL + APPS_SCRIPT_TOKEN diisi.
const viaScript = () => !!(env().APPS_SCRIPT_URL && env().APPS_SCRIPT_TOKEN);
async function script(payload) {
  const r = await fetch(env().APPS_SCRIPT_URL, { method: "POST", redirect: "follow", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token: env().APPS_SCRIPT_TOKEN, ...payload }), signal: AbortSignal.timeout(120000) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { throw new Error("Apps Script membalas bukan JSON (cek URL /exec & akses 'Anyone'): " + t.slice(0, 80).replace(/\s+/g, " ")); }
  if (!j.ok) throw new Error("Apps Script: " + (j.error || "gagal"));
  return j;
}
export const ready = () => viaScript() || !!loadSA();
export const saEmail = () => (loadSA() || {}).client_email || null;

const TOKEN_URL = () => env().GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const DRIVE = () => env().GOOGLE_DRIVE_API || "https://www.googleapis.com";
const SHEETS = () => env().GOOGLE_SHEETS_API || "https://sheets.googleapis.com";

async function token() {
  if (tok && tok.exp > Date.now() + 60000) return tok.v;
  const s = loadSA(); if (!s) throw new Error("akun layanan Google belum diatur");
  const now = Math.floor(Date.now() / 1000);
  const b = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b({ alg: "RS256", typ: "JWT" });
  const claim = b({ iss: s.client_email, scope: "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets", aud: TOKEN_URL(), iat: now, exp: now + 3600 });
  const sig = crypto.createSign("RSA-SHA256").update(head + "." + claim).sign(s.private_key).toString("base64url");
  const r = await fetch(TOKEN_URL(), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + claim + "." + sig }), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("login Google gagal: " + (j.error_description || j.error || r.status));
  tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.v;
}

async function g(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: "Bearer " + await token() }, signal: AbortSignal.timeout(60000) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) {
    const msg = (j && j.error && (j.error.message || j.error)) || String(t).slice(0, 200);
    const e = new Error(`Google ${r.status}: ${msg}`); e.status = r.status; throw e;
  }
  return j;
}

function multipart(meta, buf) {
  const bd = "hc" + crypto.randomBytes(8).toString("hex");
  const pre = Buffer.from(`--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${bd}\r\nContent-Type: application/pdf\r\n\r\n`);
  return { body: Buffer.concat([pre, buf, Buffer.from(`\r\n--${bd}--`)]), type: `multipart/related; boundary=${bd}` };
}

async function createFile(name, pdf, folder) {
  const m = multipart({ name, mimeType: "application/pdf", ...(folder ? { parents: [folder] } : {}) }, pdf);
  return g(`${DRIVE()}/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id`, { method: "POST", headers: { "Content-Type": m.type }, body: m.body });
}

/**
 * Menyimpan PDF baru ke Drive:
 *  - salinan arsip bernama <fileName> (tidak pernah dihapus), dan
 *  - satu berkas "TERBARU - <mitra>.pdf" per mitra yang isinya DIGANTI dengan PDF baru,
 *    sehingga tautannya tetap sama tetapi selalu menampilkan PDF terbaru.
 * Mengembalikan { latestId, archiveId, link }.
 */
export async function publishPdf({ name, fileName, pdf, latestId, archive: keepArchive = true }) {
  const folder = env().DRIVE_FOLDER_ID || null;
  if (viaScript()) {
    const j = await script({ action: "publish", name, fileName, pdf: pdf.toString("base64"), latestId: latestId || "", folderId: folder || "", archive: keepArchive });
    return { latestId: j.latestId, archiveId: j.archiveId, link: j.link, warn: j.warn || "" };
  }
  const archive = await createFile(fileName, pdf, folder);
  let id = latestId, fresh = false;
  if (id) {
    try {
      await g(`${DRIVE()}/upload/drive/v3/files/${id}?uploadType=media&supportsAllDrives=true&fields=id`, { method: "PATCH", headers: { "Content-Type": "application/pdf" }, body: pdf });
    } catch (e) { if (e.status === 404) id = null; else throw e; }
  }
  if (!id) { id = (await createFile(`TERBARU - ${name.trim()}.pdf`, pdf, folder)).id; fresh = true; }
  if (fresh) {
    await g(`${DRIVE()}/drive/v3/files/${id}/permissions?supportsAllDrives=true`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "reader", type: "anyone", allowFileDiscovery: false }) });
  }
  return { latestId: id, archiveId: archive.id, link: `https://drive.google.com/file/d/${id}/view?usp=sharing` };
}

export const driveLink = id => `https://drive.google.com/file/d/${id}/view?usp=sharing`;

// cadangan catatan harian (perlu Apps Script dengan aksi "catat")
export async function catat(tab, date, rows) {
  const id = env().SHEET_ID; if (!id || !viaScript()) return null;
  return script({ action: "catat", sheetId: id, tab, date, rows });
}

export async function appendRow(values) {
  const id = env().SHEET_ID; if (!id) throw new Error("SHEET_ID belum diatur");
  const tab = env().SHEET_TAB || "Sheet1";
  if (viaScript()) return script({ action: "append", sheetId: id, tab, values });
  return g(`${SHEETS()}/v4/spreadsheets/${id}/values/${encodeURIComponent(tab + "!A:H")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [values] }) });
}

export async function readRange(sheetId, range, extra = {}) {
  if (viaScript()) { const m = /^'?([^'!]+)'?!/.exec(range); return (await script({ action: "read", sheetId, tab: m ? m[1] : "", ...extra })).values || []; }
  const j = await g(`${SHEETS()}/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}`);
  return j.values || [];
}
