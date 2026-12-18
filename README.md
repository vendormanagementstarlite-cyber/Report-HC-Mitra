# Report HC Mitra

Dashboard laporan Home Connected (HC) per mitra: rekap pelanggan, status isolir, pesan WhatsApp ke direksi,
dan laporan PDF per mitra dengan tautan tetap yang selalu menunjuk ke PDF terbaru.

## Menjalankan
Butuh Node.js 20+ (tanpa dependensi lain) dan Chrome atau Edge (untuk membuat PDF).

1. Salin `.env.example` menjadi `.env`, isi `API_KEY`.
2. Buat `data/contacts.json` (kontak direksi, lihat format di bawah). File ini tidak ikut repo karena berisi data pribadi.
3. `node server.mjs`, lalu buka http://localhost:3000

Server menarik data pelanggan dari API, menghitung ringkasan di memori, dan menyegarkannya tiap 5 menit.
Pertama kali butuh sekitar 1 menit.

## Format `data/contacts.json`
Kunci = nama mitra tanpa spasi/tanda baca, huruf besar:
```json
{ "NAMAMITRA": { "sheetName": "NAMA MITRA", "director": "Nama Direksi", "phone": "0812-3456-7890" } }
```

## Berkas data (dibuat otomatis di `data/`, tidak ikut repo)
- `snapshots.json`: rekaman harian untuk perbandingan dengan kemarin
- `followup.json`: mitra yang sudah di-follow up
- `links.json`: kode tautan tetap per mitra
- `pdf/`: arsip PDF (tidak pernah dihapus otomatis)

## Tautan laporan publik
Atur `PUBLIC_URL` di `.env`. Akses dari alamat selain localhost hanya boleh membuka `/l/<kode>`;
dashboard dan API lain tertutup. Gunakan tunnel/proxy yang meneruskan header `Host` apa adanya.

## Arsip PDF ke Google Drive + catatan follow up ke Spreadsheet (opsional)
Saat tombol **Kirim WA** ditekan dan Google aktif:
- PDF baru disimpan di folder Drive sebagai arsip bertanda waktu (tidak pernah dihapus),
- satu berkas `TERBARU - <mitra>.pdf` per mitra diganti isinya, sehingga **tautan yang dikirim ke mitra tetap sama dan selalu menampilkan PDF terbaru**,
- satu baris ditambahkan ke spreadsheet: tanggal, jam, mitra, direksi, no. WhatsApp, total HC, HC isolir, tautan.

Pemasangan:
1. Google Cloud Console: buat proyek, aktifkan **Google Drive API** dan **Google Sheets API**.
2. IAM & Admin > Service Accounts: buat akun layanan, lalu **Keys > Add key > JSON**. Simpan sebagai `data/google-sa.json`.
3. Bagikan **folder Drive** dan **spreadsheet** ke email akun layanan (`...@...iam.gserviceaccount.com`) sebagai **Editor**.
4. Isi `DRIVE_FOLDER_ID` dan `SHEET_ID` di `.env` (lihat `.env.example`), lalu restart server.

Catatan: akun layanan tidak punya kuota penyimpanan sendiri di "Drive Saya" milik pengguna. Jika unggahan gagal dengan
pesan `storageQuotaExceeded`, pindahkan folder tujuan ke **Drive Bersama (Shared Drive)** dan tambahkan akun layanan sebagai anggota.

## Pemasangan di server (disarankan: Docker)
Dashboard harus berjalan di server yang selalu menyala (VPS, atau Railway/Render yang mendukung Docker).
GitHub Pages **tidak bisa** dipakai: dashboard butuh server Node.js, Chrome (untuk PDF), dan menyimpan kunci API di sisi server.

1. Bangun dan jalankan:
   ```
   docker build -t report-hc .
   docker run -d --name report-hc --restart unless-stopped -p 3000:3000 -v hcdata:/data \
     -e API_KEY=... -e DASH_PASSWORD=... \
     -e GOOGLE_SA_FILE=/data/google-sa.json -e DRIVE_FOLDER_ID=... -e SHEET_ID=... \
     -e CONTACTS_SHEET_ID=... report-hc
   ```
   Volume `/data` menyimpan arsip PDF, catatan follow up, dan snapshot harian; **wajib permanen** agar tidak hilang saat restart.
   Salin `google-sa.json` ke volume itu (mis. `docker cp google-sa.json report-hc:/data/`).
2. Pasang HTTPS di depannya (Caddy / Nginx / bawaan Railway-Render) agar kata sandi tidak terkirim polos.
   Proxy harus meneruskan header `X-Forwarded-Proto` dan `X-Forwarded-For`.
3. **`DASH_PASSWORD` wajib diisi** bila dapat diakses dari internet. Tanpa itu, dashboard hanya mau melayani `localhost`.

Kontak direksi dibaca otomatis dari Google Sheet (`CONTACTS_SHEET_ID`, tab `INFORMASI PERUSAHAAN`, kolom B/G/H) tiap 30 menit.
Bagikan sheet itu ke email akun layanan sebagai Viewer. Cadangan: `data/contacts.json`.
Tautan laporan `/l/<kode>` tetap terbuka tanpa login (isinya hanya angka rekap), selain itu semua halaman dan API butuh login.

## Google lewat Apps Script (tanpa Google Cloud)
1. Buka script.google.com → Project baru → tempel isi `apps-script/Code.gs`, ganti `RAHASIA`.
2. Deploy → New deployment → Web app → Execute as **Me**, Who has access **Anyone** → salin URL `/exec`.
3. Di server isi `APPS_SCRIPT_URL` (URL itu), `APPS_SCRIPT_TOKEN` (sama dengan `RAHASIA`), `DRIVE_FOLDER_ID`, `SHEET_ID`, `CONTACTS_SHEET_ID`.

## Versi GitHub Pages (gratis, tanpa server)

Dashboard juga bisa berjalan hanya di GitHub: **GitHub Actions** mengambil data dari database tiap jam, menghitung rekap,
lalu menyimpannya sebagai satu berkas **terenkripsi** (`data.enc.json`) yang diterbitkan di **GitHub Pages**.
Halaman login membuka enkripsi itu di browser dengan kata sandi Anda. API key tidak pernah keluar dari GitHub Secrets.

Pemasangan satu kali:
1. Repo → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Repo → **Settings → Secrets and variables → Actions → New repository secret**, isi:
   `API_KEY`, `DASH_PASSWORD` (kata sandi dashboard, **panjang & sulit ditebak**), `APPS_SCRIPT_URL`, `APPS_SCRIPT_TOKEN`,
   `DRIVE_FOLDER_ID`, `SHEET_ID`, `CONTACTS_SHEET_ID`.
3. Tab **Actions → "Bangun dan terbitkan dashboard" → Run workflow**, centang "Buat ulang PDF" untuk menjalankan pertama kali.
4. Alamat dashboard: `https://<nama-akun>.github.io/<nama-repo>/`

Jadwal: data diperbarui tiap jam (menit ke-5). PDF dibuat di browser saat tombol Kirim WA diklik (html2pdf) lalu diunggah ke Drive lewat Apps Script. Tautan PDF di pesan WhatsApp menunjuk ke
berkas "TERBARU - <mitra>.pdf" di Drive (PDF terakhir yang dibuat). Status follow up dicatat di Google Sheet (tab log) dan
dibaca ulang saat dashboard dibuka. Mengganti kata sandi: ubah secret `DASH_PASSWORD`, jalankan workflow sekali.
Catatan: GitHub menonaktifkan jadwal otomatis bila repo tidak ada aktivitas 60 hari; aktifkan lagi dari tab Actions.

Uji lokal: `DASH_PASSWORD=... node build.mjs && node make-site.mjs` lalu sajikan folder `site/`.
