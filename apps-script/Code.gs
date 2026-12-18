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
