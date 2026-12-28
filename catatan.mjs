// Cadangan catatan harian per mitra di tab "Catatan Harian" (kolom: TANGGAL, MITRA, TOTAL, AKTIF, ISOLIR, DISMANTLE, WO).
// Ditulis tiap build; dipakai mengisi tanggal yang hilang dari hasil build sebelumnya.
export const TAB = "Catatan Harian";
const KEYS = ["total", "aktif", "isolir", "dismantled", "woOpen"];
const num = v => Number(String(v).replace(/[^0-9-]/g, "")) || 0;

/** Tambahkan ke snaps tanggal (sebelum hari ini) yang hanya ada di cadangan. Mengembalikan jumlah tanggal yang dipulihkan. */
export function pulihkan(snaps, values, today) {
  const byDate = {};
  for (const r of values || []) {
    const [d, nama, ...a] = r;
    if (!/^\d{4}-\d\d-\d\d$/.test(d) || !nama || d >= today || snaps[d]) continue;
    (byDate[d] || (byDate[d] = {}))[nama] = KEYS.map((_, i) => num(a[i]));
  }
  for (const [d, mitra] of Object.entries(byDate)) {
    const overall = Object.fromEntries(KEYS.map((k, i) => [k, Object.values(mitra).reduce((s, x) => s + x[i], 0)]));
    snaps[d] = { mitra, overall, dariCadangan: true };
  }
  return Object.keys(byDate).length;
}

export const baris = snap => Object.entries((snap && snap.mitra) || {}).map(([nama, a]) => [nama, ...a]);
