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
