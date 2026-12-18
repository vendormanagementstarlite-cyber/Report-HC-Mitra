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
