// Hasil salinan logika agregasi dari server.mjs (dipakai build.mjs di GitHub Actions).
// ---- definisi metrik (ubah di sini bila definisi bisnis berbeda) ----
const AKTIF = ["AKTIF"];
const ISOLIR = ["ISOLIR", "PERANGKAT SIAP DIAMBIL", "PERANGKAT SEDANG DIAMBIL"];
const DISMANTLED = ["PERANGKAT SUDAH DIAMBIL"];
const WO_OPEN = ["MENUNGGU PEMBAYARAN PERTAMA", "MENUNGGU PENUGASAN", "MENUNGGU KUNJUNGAN", "SEDANG DIKERJAKAN"];
// Total HC = Aktif + Isolir (ISOLIR, PERANGKAT SIAP DIAMBIL, PERANGKAT SEDANG DIAMBIL) + Dismantled (PERANGKAT SUDAH DIAMBIL).
// WO open = 4 status di atas. INSTALASI DIBATALKAN tidak dihitung.
// Total HC = Aktif + Isolir + Dismantled (pelanggan yang pernah terpasang; tidak termasuk batal & WO open)


const jakartaDate = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(d);
const d10 = v => (v ? String(v).slice(0, 10) : "");

function blank() { return { total: 0, aktif: 0, isolir: 0, dismantled: 0, woOpen: 0 }; }
function add(o, s) {
  if (AKTIF.includes(s)) { o.aktif++; o.total++; }
  else if (ISOLIR.includes(s)) { o.isolir++; o.total++; }
  else if (DISMANTLED.includes(s)) { o.dismantled++; o.total++; }
  else if (WO_OPEN.includes(s)) o.woOpen++;
}

// pelacak pelanggan yang berubah menjadi PERANGKAT SUDAH DIAMBIL (database tidak punya tanggal dismantle)
const pack = ids => { const a = [...ids].sort((x, y) => x - y); let p = 0; return a.map(x => { const d = x - p; p = x; return d; }); };
const unpack = d => { let p = 0; return d.map(x => (p += x)); };

// pelacak aliran status per pelanggan: 1=Aktif, 2=Isolir, 3=Dismantle. Status disimpan terpisah (state.enc.json), bukan di payload browser.
const packSt = m => { const ids = [...m.keys()].sort((a, b) => a - b); let p = 0; return ids.map(x => { const d = x - p; p = x; return d * 4 + m.get(x); }); };
const unpackSt = a => { const m = new Map(); let p = 0; for (const v of a) { p += Math.floor(v / 4); m.set(p, v % 4); } return m; };

export async function computeStats(fetchAll, snaps, dismPrev, flowPrev) {
  const rows = await fetchAll("customer", "customer_id,customer_status_display,stasiun,registration_date,active_at,isolir_date,sales_id,ikr_id,mitra");
  const [ikr, sales] = await Promise.all([
    fetchAll("ikr", "status"), fetchAll("ikr_sales", "account_type,status"),
  ]);
  const today = jakartaDate();
  const yesterday = jakartaDate(new Date(Date.now() - 864e5));
  const dayBefore = jakartaDate(new Date(Date.now() - 2 * 864e5)); // untuk perbandingan kemarin vs 2 hari lalu (dua-duanya hari penuh)
  let woT = 0, woY = 0, isoY = 0;
  const mt = new Map();
  const pipe = {};
  const act = { sY: new Set(), sT: new Set(), iY: new Set(), iT: new Set() };
  const overall = blank(), st = new Map(), todayEv = { total: 0, aktif: 0, isolir: 0, woOpen: 0 };
  const seenId = new Set(); let dobelId = 0; const dismNow = new Map(); const clsNow = new Map(), mitraOf = new Map(), stOf = new Map();
  for (const r of rows) {
    if (r.customer_id != null) { if (seenId.has(r.customer_id)) { dobelId++; continue; } seenId.add(r.customer_id); }
    const s = r.customer_status_display;
    add(overall, s);
    const k = r.stasiun || "(tanpa stasiun)";
    if (!st.has(k)) st.set(k, blank());
    add(st.get(k), s);
    const rd = d10(r.registration_date), ad = d10(r.active_at);
    if (r.sales_id != null) { if (rd === yesterday) act.sY.add(r.sales_id); if (rd === today) act.sT.add(r.sales_id); }
    if (r.ikr_id) { if (ad === yesterday) act.iY.add(r.ikr_id); if (ad === today) act.iT.add(r.ikr_id); }
    if (WO_OPEN.includes(s)) { if (rd === today) woT++; if (rd === yesterday) woY++; }
    if (WO_OPEN.includes(s)) { const p = pipe[s] || (pipe[s] = { total: 0, st: {} }); p.total++; p.st[k] = (p.st[k] || 0) + 1; }
    if (ISOLIR.includes(s) && d10(r.isolir_date) === yesterday) isoY++;
    const mk = r.mitra || "(tanpa mitra)";
    if (!mt.has(mk)) mt.set(mk, { ...blank(), isoT: 0, isoY: 0, isoOnly: 0, siap: 0, newT: 0, newAktifT: 0, newY: 0, newAktifY: 0, salesCustY: 0, ikrCustY: 0, dismY: 0, dismT: 0, woT: 0, woY: 0, wo: {}, sc: {}, scT: {}, sY: new Set(), sT: new Set(), iY: new Set(), iT: new Set(), st: new Map() });
    const m = mt.get(mk); add(m, s);
    { const nid = Number(r.customer_id), cc = AKTIF.includes(s) ? 1 : ISOLIR.includes(s) ? 2 : DISMANTLED.includes(s) ? 3 : 0; if (cc && r.customer_id != null && Number.isFinite(nid)) { clsNow.set(nid, cc); mitraOf.set(nid, mk); stOf.set(nid, k); } }
    if (DISMANTLED.includes(s) && r.customer_id != null && Number.isFinite(Number(r.customer_id))) dismNow.set(Number(r.customer_id), mk); m.sc[s] = (m.sc[s] || 0) + 1;
    if (s === "ISOLIR") m.isoOnly++; else if (s === "PERANGKAT SIAP DIAMBIL") m.siap++;
    if (ad === dayBefore && (AKTIF.includes(s) || ISOLIR.includes(s) || DISMANTLED.includes(s))) m.newY2 = (m.newY2 || 0) + 1;
    if (r.sales_id != null && rd === dayBefore) (m.s2 || (m.s2 = new Set())).add(r.sales_id);
    if (r.ikr_id && ad === dayBefore) (m.i2 || (m.i2 = new Set())).add(r.ikr_id);
    if (r.sales_id != null) { if (rd === yesterday) m.sY.add(r.sales_id); if (rd === today) m.sT.add(r.sales_id); }
    if (r.ikr_id) { if (ad === yesterday) m.iY.add(r.ikr_id); if (ad === today) m.iT.add(r.ikr_id); }
    if (WO_OPEN.includes(s)) { m.wo[s] = (m.wo[s] || 0) + 1; if (rd === today) m.woT++; if (rd === yesterday) m.woY++; }
    if (ad === today && (AKTIF.includes(s) || ISOLIR.includes(s) || DISMANTLED.includes(s))) { m.newT++; if (AKTIF.includes(s)) m.newAktifT++; }
    if (ad === yesterday && (AKTIF.includes(s) || ISOLIR.includes(s) || DISMANTLED.includes(s))) { m.newY++; if (AKTIF.includes(s)) m.newAktifY++; }
    if (r.sales_id != null && rd === yesterday) m.salesCustY++;
    if (r.ikr_id && ad === yesterday) m.ikrCustY++;
    const ms = m.st.get(k) || (m.st.set(k, { ...blank(), isoT: 0 }), m.st.get(k)); add(ms, s);
    if (ISOLIR.includes(s)) { if (d10(r.isolir_date) === today) { m.isoT++; ms.isoT++; m.scT[s] = (m.scT[s] || 0) + 1; } else if (d10(r.isolir_date) === yesterday) m.isoY++; }
    // kejadian hari ini
    if (d10(r.active_at) === today && (AKTIF.includes(s) || ISOLIR.includes(s) || DISMANTLED.includes(s))) {
      todayEv.total++; if (AKTIF.includes(s)) todayEv.aktif++;
    }
    if (d10(r.isolir_date) === today && ISOLIR.includes(s)) todayEv.isolir++;
    if (d10(r.registration_date) === today && WO_OPEN.includes(s)) todayEv.woOpen++;
  }
  // lacak perubahan ke dismantle: id yang baru muncul di daftar dismantle dicatat pada tanggal terlihatnya
  let dism = null, dismTrack = null;
  if (dismPrev !== undefined && dismNow.size) {
    if (!dismPrev || !dismPrev.baseDate) dism = { baseDate: today, base: pack(dismNow.keys()), days: {} };
    else {
      dism = { baseDate: dismPrev.baseDate, base: dismPrev.base, days: { ...dismPrev.days } };
      const known = new Set(unpack(dism.base));
      for (const a of Object.values(dism.days)) for (const x of unpack(a)) known.add(x);
      const fresh = [...dismNow.keys()].filter(x => !known.has(x));
      if (fresh.length) dism.days[today] = pack([...(dism.days[today] ? unpack(dism.days[today]) : []), ...fresh]);
    }
    for (const [d, key] of [[yesterday, "dismY"], [today, "dismT"]])
      for (const id of (dism.days[d] ? unpack(dism.days[d]) : [])) { const k = dismNow.get(id); if (k != null) mt.get(k)[key]++; }
    dismTrack = { from: dism.baseDate, ready: yesterday > dism.baseDate };
  }
  // aliran status hari ini dibanding akhir kemarin (state terakhir dari tanggal sebelumnya)
  let flow = null, flowTrack = null;
  if (flowPrev !== undefined && clsNow.size) {
    const ps = flowPrev && flowPrev.state;
    let base = null, baseDate = null, state;
    if (!ps) state = { date: today, cur: packSt(clsNow), base: null, baseDate: null };
    else if (ps.date === today) { base = ps.base; baseDate = ps.baseDate; state = { date: today, cur: packSt(clsNow), base, baseDate }; }
    else { base = ps.cur; baseDate = ps.date; state = { date: today, cur: packSt(clsNow), base, baseDate }; }
    const flows = { ...((flowPrev && flowPrev.flows) || {}) };
    if (base) {
      const bm = unpackSt(base), per = {};
      for (const [id, c] of clsNow) {
        const b = bm.get(id) || 0; if (b === c) continue;
        const key = b === 2 && c === 1 ? "iA" : b === 2 && c === 3 ? "iD" : b === 1 && c === 2 ? "aI" : b === 1 && c === 3 ? "aD" : b === 3 ? "dX" : c === 1 ? "nA" : c === 2 ? "nI" : "nD";
        const k = mitraOf.get(id), o = per[k] || (per[k] = {}); o[key] = (o[key] || 0) + 1;
      }
      // perubahan bersih jumlah Isolir per stasiun (sekarang dibanding awal hari): masuk dikurangi keluar
      for (const m2 of mt.values()) for (const sv of m2.st.values()) sv.isoNet = 0;
      for (const [id, c] of clsNow) { const d = (c === 2 ? 1 : 0) - ((bm.get(id) || 0) === 2 ? 1 : 0); if (!d) continue; const m2 = mt.get(mitraOf.get(id)), sv = m2 && m2.st.get(stOf.get(id)); if (sv) sv.isoNet += d; }
      flows[today] = { baseDate, m: per };
    }
    for (const k of Object.keys(flows).sort().slice(0, -14)) delete flows[k];
    for (const [k, v] of mt) {
      if (base) v.flT = (flows[today].m[k]) || {};
      if (flows[yesterday]) v.flY = (flows[yesterday].m[k]) || {};
    }
    flow = { state, flows };
    flowTrack = { ready: !!base, baseDate, yesterday: !!flows[yesterday] };
  }
  const isActive = x => String(x.status).toLowerCase() === "active";
  const salesAktif = sales.filter(x => x.account_type === "sales" && isActive(x)).length;
  const ikrAktif = ikr.filter(isActive).length;
  const snapshot = { overall, salesAktif, ikrAktif, mitra: Object.fromEntries([...mt].map(([k, v]) => [k, [v.total, v.aktif, v.isolir, v.dismantled, v.woOpen]])) };

  // snapshot harian
  snaps[today] = { ...snapshot, takenAt: new Date().toISOString() };
  for (const k of Object.keys(snaps).sort().slice(0, -40)) delete snaps[k]; // simpan 40 hari terakhir
  const prevKey = Object.keys(snaps).filter(k => k < today).sort().pop() || null;
  const prev = prevKey ? snaps[prevKey] : null;
  const prev2Key = prevKey ? (Object.keys(snaps).filter(k => k < prevKey).sort().pop() || null) : null;
  const prev2 = prev2Key ? snaps[prev2Key] : null;

  return { snaps, dism, flow, stats: {
    dismTrack, flowTrack,
    today, prevDate: prevKey, generatedAt: new Date().toISOString(), rowCount: rows.length,
    woPipeline: [...WO_OPEN].map(n => ({ status: n, total: (pipe[n]||{total:0}).total, top: Object.entries((pipe[n]||{st:{}}).st).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([name,n])=>({name,n})) })),
    isolirKemarin: isoY,
    mitras: [...mt].map(([name, { st: sm, sY, sT, iY, iT, s2, i2, ...v }]) => ({ name, ...v, newY2: v.newY2 || 0, salesY2: s2 ? s2.size : 0, ikrY2: i2 ? i2.size : 0, salesY: sY.size, salesT: sT.size, ikrY: iY.size, ikrT: iT.size, stations: [...sm].map(([sn, sv]) => ({ name: sn, ...sv })).sort((a, b) => b.total - a.total) })).sort((a, b) => b.total - a.total),
    prevMitra: prev && prev.mitra ? prev.mitra : null,
    prevMitra2: prev2 && prev2.mitra ? prev2.mitra : null,
    prev2Date: prev2Key,
    woHariIni: woT, woKemarin: woY, yesterday, dayBefore, salesKemarin: act.sY.size, salesHariIni: act.sT.size, ikrKemarin: act.iY.size, ikrHariIni: act.iT.size,
    overall, prev: prev && prev.overall, today_events: todayEv,
    prevDismantled: prev ? prev.overall.dismantled : null,
    salesAktif, ikrAktif, prevSales: prev && prev.salesAktif, prevIkr: prev && prev.ikrAktif,
    stations: [...st].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.total - a.total),
  } };
}
export const normName = x => String(x).toUpperCase().replace(/[^A-Z0-9]/g, "");
