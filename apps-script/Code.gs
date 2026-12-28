/**
 * HC Report - penghubung Google (Apps Script).
 * Dipakai dashboard untuk: menyimpan PDF ke Drive, mencatat riwayat ke Sheet, dan membaca kontak direksi.
 * Berjalan atas nama akun Google pemilik skrip. Tidak butuh Google Cloud / kunci JSON.
 *
 * LANGKAH: ganti RAHASIA di bawah, lalu Deploy > New deployment > Web app
 *          (Execute as: Me, Who has access: Anyone). Salin URL /exec ke Railway (APPS_SCRIPT_URL).
 */
var RAHASIA = "GANTI-DENGAN-KATA-RAHASIA-PANJANG";

function doPost(e) {
  try {
    var p = JSON.parse(e.postData.contents);
    if (p && p.action === "jawab") return out(jawab(p)); // dari form mitra: tanpa token utama, diperiksa dengan kode khusus mitra
    if (!p || p.token !== RAHASIA || RAHASIA.indexOf("GANTI-") === 0) return out({ ok: false, error: "tidak diizinkan" });
    if (p.action === "ping") return out({ ok: true, user: Session.getActiveUser().getEmail() || "ok" });
    if (p.action === "publish") return out(publish(p));
    if (p.action === "append") return out(append(p));
    if (p.action === "read") return out(read(p));
    return out({ ok: false, error: "aksi tidak dikenal" });
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  }
}

function doGet() { return out({ ok: true, info: "HC Report connector aktif" }); }

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function publish(p) {
  var folder = p.folderId ? DriveApp.getFolderById(p.folderId) : DriveApp.getRootFolder();
  var bytes = Utilities.base64Decode(p.pdf);
  // 1) arsip: berkas baru setiap kirim, tidak pernah dihapus
  var archiveId = "";
  if (p.archive !== false) archiveId = folder.createFile(Utilities.newBlob(bytes, "application/pdf", p.fileName)).getId();
  // 2) "TERBARU": isi diganti, ID/tautan tetap sama
  var id = p.latestId, fresh = false;
  var nm = String(p.name).trim();
  if (!id) { // tanpa ID: pakai berkas milik mitra ini yang sudah ada di folder (jika ada), supaya tautan tetap sama
    var it = folder.searchFiles("title contains '" + nm.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'");
    while (it.hasNext()) {
      var cf = it.next(), cn = cf.getName();
      if (cn === "TERBARU - " + nm + ".pdf" || cn.indexOf(nm + " (") === 0) { id = cf.getId(); break; }
    }
  }
  if (id) {
    try {
      var r = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files/" + id + "?uploadType=media&supportsAllDrives=true", {
        method: "patch", contentType: "application/pdf", payload: bytes,
        headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
      });
      var code = r.getResponseCode();
      if (code === 404 || code === 403) id = null; else if (code >= 300) throw new Error("update gagal " + code + ": " + r.getContentText().slice(0, 150));
    } catch (e) { if (String(e.message).indexOf("update gagal") === 0) throw e; id = null; }
  }
  if (!id) {
    var f = folder.createFile(Utilities.newBlob(bytes, "application/pdf", p.fileName || ("TERBARU - " + nm + ".pdf")));
    id = f.getId(); fresh = true;
  }
  var warn = "";
  if (!fresh && p.fileName) { // beri nama sesuai waktu pembuatan: NAMA MITRA (TGL-BLN-THN JAM.MENIT).pdf
    try { DriveApp.getFileById(id).setName(p.fileName); } catch (e) { warn = "PDF diperbarui, tetapi nama berkas tidak bisa diubah: " + e.message; }
  }
  if (fresh) {
    try { DriveApp.getFileById(id).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
    catch (e) { warn = "Berkas dibuat tapi tidak bisa dibuka publik: " + e.message; }
  }
  return { ok: true, latestId: id, archiveId: archiveId, link: "https://drive.google.com/file/d/" + id + "/view?usp=sharing", warn: warn };
}

// Jawaban mitra. Kode = HMAC(RAHASIA, "jawab|sheetId|nama mitra"), sehingga satu mitra tidak bisa mengisi atas nama mitra lain
// dan form tidak bisa membaca atau menulis hal lain.
function jawab(p) {
  if (RAHASIA.indexOf("GANTI-") === 0) return { ok: false, error: "tidak diizinkan" };
  var sig = Utilities.computeHmacSha256Signature("jawab|" + p.sheetId + "|" + p.mitra, RAHASIA, Utilities.Charset.UTF_8);
  var kode = sig.map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("").slice(0, 24);
  if (p.kode !== kode) return { ok: false, error: "tautan tidak valid" };
  var items = (p.items || []).slice(0, 5).map(function (i) {
    return { t: String(i.t || "").slice(0, 100), q: String(i.q || "").slice(0, 600), a: String(i.a || "").slice(0, 2000) };
  });
  if (!items.length) return { ok: false, error: "jawaban kosong" };
  // awalan ' supaya isian tidak pernah dibaca sebagai rumus oleh Sheet
  var teks = function (v) { v = String(v || "").slice(0, 100); return /^[=+\-@]/.test(v) ? "'" + v : v; };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.openById(p.sheetId);
    var sh = ss.getSheetByName("Jawaban");
    if (!sh) { sh = ss.insertSheet("Jawaban"); sh.appendRow(["WAKTU", "MITRA", "NAMA PENGISI", "PERTANYAAN DAN JAWABAN", "TARGET SELESAI", "DATA PER"]); }
    sh.appendRow([new Date().toISOString(), teks(p.mitra), teks(p.nama), JSON.stringify(items), "'" + String(p.target || "").slice(0, 10), "'" + String(p.dataPer || "").slice(0, 10)]);
  } finally { lock.releaseLock(); }
  return { ok: true };
}

function append(p) {
  var ss = SpreadsheetApp.openById(p.sheetId);
  var sh = ss.getSheetByName(p.tab || "Sheet1") || ss.getSheets()[0];
  sh.appendRow(p.values);
  return { ok: true };
}

function read(p) {
  var ss = SpreadsheetApp.openById(p.sheetId);
  var sh = ss.getSheetByName(p.tab);
  if (!sh) return { ok: false, error: "tab tidak ditemukan: " + p.tab };
  var last = sh.getLastRow();
  if (last < 2) return { ok: true, values: [] };
  // bawaan: kolom B..H, baris 2..akhir. Bisa diatur lewat startCol dan numCols (mis. 1 dan 8 untuk kolom A..H)
  return { ok: true, values: sh.getRange(2, p.startCol || 2, last - 1, p.numCols || 7).getDisplayValues() };
}
