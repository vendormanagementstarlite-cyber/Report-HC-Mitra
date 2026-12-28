// Menyusun situs statis (folder site/) dari berkas dashboard yang sama dengan versi server:
//   index.html = halaman login (membuka data terenkripsi di browser), app.html = dashboard, report.html = pratinjau laporan.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.env.OUT || path.join(here, "site"));
const rd = f => fs.readFileSync(path.join(here, f), "utf8");
fs.mkdirSync(OUT, { recursive: true });
const must = (s, a, b) => { if (!s.includes(a)) throw new Error("make-site: teks tidak ditemukan: " + a.slice(0, 60)); return s.split(a).join(b); };

// Pembuka enkripsi di browser (AES-GCM + PBKDF2, cocok dengan build.mjs)
const DEC = `
const hcB64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
let hcKC=null; // kunci turunan disimpan di memori halaman (salt tetap), jadi segarkan data tidak menghitung ulang PBKDF2
async function hcKey(j,pw){
  if(hcKC&&hcKC.pw===pw&&hcKC.salt===j.salt&&hcKC.iter===j.iter)return hcKC.key;
  const km=await crypto.subtle.importKey("raw",new TextEncoder().encode(pw),"PBKDF2",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"PBKDF2",salt:hcB64(j.salt),iterations:j.iter,hash:"SHA-256"},km,{name:"AES-GCM",length:256},false,["decrypt"]);
  hcKC={pw:pw,salt:j.salt,iter:j.iter,key:key};return key;
}
async function hcDecrypt(j,pw){
  const key=await hcKey(j,pw);
  const pt=await crypto.subtle.decrypt({name:"AES-GCM",iv:hcB64(j.iv)},key,hcB64(j.ct));
  if(j.z)return await new Response(new Blob([pt]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return new TextDecoder().decode(pt);
}
async function hcLoad(pw){const r=await fetch("data.enc.json?t="+Date.now(),{cache:"no-store"});if(!r.ok)throw new Error("data belum tersedia ("+r.status+")");return hcDecrypt(await r.json(),pw)}
`;

// ---------- login ----------
{
  let h = rd("login.html");
  h = must(h, '<form class="card" method="post" action="/login" autocomplete="off">', '<form class="card" id="lf" autocomplete="off">');
  h = must(h, "{{MSG}}", '<div id="msg"></div>');
  h = must(h, 'src="/logo.png"', 'src="logo.png"');
  h = must(h, "url(/login-bg.webp)", "url(login-bg.webp)");
  h = must(h, '<button class="go">Masuk', '<button class="go" id="go">Masuk');
  h = must(h, "</body>", `<script>${DEC}
const lf=document.getElementById("lf"),msg=document.getElementById("msg"),go=document.getElementById("go");
const err=t=>{msg.innerHTML=t?'<div class="e">'+t+'</div>':""};
if(!window.crypto||!crypto.subtle)err("Browser tidak mendukung enkripsi. Buka lewat alamat https.");
lf.addEventListener("submit",async e=>{
  e.preventDefault();err("");const pw=document.getElementById("pw").value;if(!pw)return;
  go.disabled=true;const old=go.innerHTML;go.innerHTML="Membuka…";
  try{
    let text;try{text=await hcLoad(pw)}catch(x){if(x&&x.name==="OperationError")throw new Error("Kata sandi salah.");throw x}
    sessionStorage.setItem("hc_pw",pw);sessionStorage.setItem("hc_data",text);location.href="app.html";
  }catch(x){err(x.message||"Gagal membuka data.");go.disabled=false;go.innerHTML=old;document.getElementById("pw").select()}
});
if(sessionStorage.getItem("hc_data"))location.replace("app.html");
</script></body>`);
  fs.writeFileSync(path.join(OUT, "index.html"), h);
}

// ---------- dashboard ----------
{
  let h = rd("public/index.html");
  h = must(h, "url(/bg-home.webp)", "url(bg-home.webp)");
  h = must(h, '<img src="/logo.png" alt="Starlite">', '<img src="logo.png" alt="Starlite">');
  h = must(h, '<a class="btn" id="lo" href="/logout" hidden>Keluar</a>', '<a class="btn" id="lo" href="index.html" onclick="sessionStorage.clear()" hidden>Keluar</a>');
  h = h.replace(/function getPdf\(m\)\{[^\n]*\n/, 'function getPdf(m){const pl=window.__permLink&&window.__permLink(m.name);if(pl){window.open(pl,"_blank");return}const l=(window.__D.links||{})[m.name];if(l&&l.url)window.open(l.url,"_blank","noopener");else window.open("report.html?mitra="+encodeURIComponent(m.name),"_blank")}\n');
  if (!h.includes("function getPdf(m){const pl=")) throw new Error("make-site: getPdf tidak terganti");
  h = must(h, 'window.open("/report.html?mitra="+encodeURIComponent(name),"_blank","noopener")', 'window.open("report.html?mitra="+encodeURIComponent(name),"_blank")');
  const shim = `<script>${DEC}
(function(){
  let D=null;try{D=JSON.parse(sessionStorage.getItem("hc_data")||"null")}catch(e){}
  if(!D){location.replace("index.html");return}
  window.__D=D;
  // sinkron otomatis: bila build di server lebih baru dari data sesi ini (atau sesi lama tanpa tautan laporan), muat ulang data satu kali
  (async()=>{try{const v=await (await fetch("ver.json?t="+Date.now(),{cache:"no-store"})).json();if(v&&v.builtAt&&(v.builtAt!==D.builtAt||!D.rl)&&sessionStorage.getItem("hc_sync")!==v.builtAt){sessionStorage.setItem("hc_sync",v.builtAt);const t=await hcLoad(sessionStorage.getItem("hc_pw")||"");sessionStorage.setItem("hc_data",t);location.reload()}}catch(e){}})();
  const real=window.fetch.bind(window),J=(o,c)=>new Response(JSON.stringify(o),{status:c||200,headers:{"Content-Type":"application/json"}});
  const norm=x=>String(x).toUpperCase().replace(/[^A-Z0-9]/g,"");
  async function script(p){
    const c=D.cfg||{};if(!c.url||!c.token)throw new Error("Apps Script belum diatur");
    const r=await real(c.url,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(Object.assign({token:c.token},p)),redirect:"follow"});
    const j=await r.json();if(!j.ok)throw new Error(j.error||"gagal");return j;
  }
  const lsGet=()=>{try{return JSON.parse(localStorage.getItem("hc_fu")||"{}")}catch(e){return {}}};
  const lsSet=o=>{try{localStorage.setItem("hc_fu",JSON.stringify(o))}catch(e){}};
  const later=(a,b)=>!a||Date.parse(b.at)>Date.parse(a.at);
  const wibDay=ms=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Jakarta"}).format(new Date(ms));
  async function followup(){
    const out=Object.assign({},D.followup||{});
    const hist={};Object.keys(D.fuHist||{}).forEach(k=>{hist[k]=new Set(D.fuHist[k])});
    const addH=(n,ms)=>{const k=wibDay(ms);(hist[k]||(hist[k]=new Set())).add(n)};
    try{ // baca log terbaru langsung dari spreadsheet (maks 8 detik)
      const c=D.cfg||{};
      const j=await Promise.race([script({action:"read",sheetId:c.sheetId,tab:c.logTab||"Sheet1",startCol:1,numCols:9}),new Promise((_,no)=>setTimeout(()=>no(new Error("lambat")),8000))]);
      const by=new Map(D.stats.mitras.map(m=>[norm(m.name),m.name]));
      (j.values||[]).forEach(r=>{const nm=by.get(norm(r[2]||"")),ep=Number(r[8]);if(nm&&ep){const v={at:new Date(ep).toISOString()};if(later(out[nm],v))out[nm]=v;addH(nm,ep)}});
    }catch(e){}
    const l=lsGet();Object.keys(l).forEach(k=>{if(later(out[k],l[k]))out[k]=l[k];addH(k,Date.parse(l[k].at))});
    const ho={};Object.keys(hist).forEach(k=>{ho[k]=[...hist[k]]});window.__fuHist=ho;
    return out;
  }
  // PDF dibuat di browser: laporan dimuat di iframe tersembunyi lalu diubah ke PDF (pustaka html2pdf dimuat dari situs ini)
  async function makePdf(name){
    const f=document.createElement("iframe");
    f.style.cssText="position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0";
    f.src="report.html?pdf=1&mitra="+encodeURIComponent(name);
    document.body.appendChild(f);
    try{
      await new Promise((ok,no)=>{f.onload=ok;setTimeout(()=>no(new Error("laporan tidak termuat")),20000)});
      const d=f.contentDocument,w=f.contentWindow;
      for(let i=0;i<60&&!d.querySelector("#p table");i++)await new Promise(r=>setTimeout(r,200));
      if(!d.querySelector("#p table"))throw new Error("laporan belum selesai dimuat");
      const bar=d.querySelector(".bar");if(bar)bar.style.display="none";
      await new Promise((ok,no)=>{const s=d.createElement("script");s.src="vendor/html2pdf.bundle.min.js";s.onload=ok;s.onerror=()=>no(new Error("pustaka PDF gagal dimuat"));d.head.appendChild(s)});
      const el=d.getElementById("p");
      // atur potongan halaman: jangan memotong kartu/baris; judul ikut bagian pertamanya; header tabel diulang
      (function(){
        const H=1142,S=6,r0=()=>el.getBoundingClientRect().top;
        const kids=[].slice.call(el.children),units=[];
        for(let i=0;i<kids.length;i++){
          const c=kids[i];
          if(c.tagName==="H2"){
            let j=i+1,last=c;
            if(kids[j]&&kids[j].tagName==="P"){last=kids[j];j++}
            const n=kids[j];
            if(n&&n.tagName==="TABLE"){const tr=n.tBodies[0]&&n.tBodies[0].rows[0];units.push({first:c,last:tr||n});i=j-1;
              const rows=[].slice.call(n.tBodies[0].rows).slice(1).concat([].slice.call(n.tFoot?n.tFoot.rows:[]));
              rows.forEach(r=>units.push({first:r,last:r,row:true,tbl:n}));i=j}
            else if(n&&n.tagName!=="H2"){units.push({first:c,last:n});i=j}
            else{units.push({first:c,last:last});i=j-1}
          } else units.push({first:c,last:c});
        }
        units.forEach(u=>{
          for(let g=0;g<3;g++){
            const t=u.first.getBoundingClientRect().top-r0(),b=u.last.getBoundingClientRect().bottom-r0(),k=Math.floor(t/H);
            if(!(b>(k+1)*H-S&&b-t<H-40&&t-k*H>2))break;
            const sh=Math.ceil((k+1)*H-t);
            if(u.row){
              const sp=d.createElement("tr"),td=d.createElement("td");td.colSpan=20;td.style.cssText="height:"+sh+"px;padding:0;border:0";sp.appendChild(td);
              u.first.parentNode.insertBefore(sp,u.first);
              const hr=u.tbl.tHead&&u.tbl.tHead.rows[0];if(hr)u.first.parentNode.insertBefore(hr.cloneNode(true),u.first);
            } else u.first.style.marginTop=((parseFloat(u.first.style.marginTop)||0)+sh)+"px";
          }
        });
      })();
      // opsi dibuat di realm iframe (pustaka memeriksa instanceof Array di dalam iframe)
      const opt=w.JSON.parse(JSON.stringify({margin:[6,6,6,6],image:{type:"jpeg",quality:0.9},html2canvas:{scale:2,useCORS:true,backgroundColor:"#ffffff",windowWidth:794},jsPDF:{unit:"mm",format:"a4",orientation:"portrait"},pagebreak:{mode:["css","legacy"],before:[".pb"],avoid:["tr",".c",".pr",".note",".comp",".hd"]}}));
      const uri=await w.html2pdf().set(opt).from(el).outputPdf("datauristring");
      return String(uri).split(",")[1];
    }finally{f.remove()}
  }
  const permLink=n=>{const r=(D.rl||{})[n];if(!r)return "";const i=r.indexOf("#");return location.href.replace(/[?#].*$/,"").replace(/[^/]*$/,"")+"report.html?m="+r.slice(0,i)+"#"+r.slice(i+1)};
  window.__permLink=permLink;
  // tautan form jawaban mitra: kunci yang sama dengan laporan (di #fragmen), angka pertanyaan di parameter n
  window.__jawabLink=(n,nums)=>{const c=D.cfg||{},p=permLink(n);return window.__jwReady&&p&&c.sheetId?p.replace("report.html?","jawab.html?n="+nums+"&"):""};
  // nama berkas: NAMA MITRA (TGL-BLN-THN JAM.MENIT), waktu WIB
  const pdfName=n=>{const t=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Jakarta",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date()).reduce((a,x)=>(a[x.type]=x.value,a),{});return String(n).trim().replace(/[\\\\/:*?"<>|]+/g," ")+" ("+t.day+"-"+t.month+"-"+t.year+" "+t.hour+"."+t.minute+").pdf"};
  window.fetch=async function(u,o){
    const url=typeof u==="string"?u:(u&&u.url)||"";
    if(!url.startsWith("/api/"))return real(u,o);
    const q=new URL(url,location.href),p=q.pathname,method=(o&&o.method)||"GET";
    try{
      if(p==="/api/stats"){
        if(q.searchParams.has("refresh")){let same=false;try{const v=await (await real("ver.json?t="+Date.now(),{cache:"no-store"})).json();same=!!(v&&v.builtAt&&D.builtAt&&v.builtAt===D.builtAt)}catch(e){}if(!same){const t=await hcLoad(sessionStorage.getItem("hc_pw")||"");sessionStorage.setItem("hc_data",t);D=JSON.parse(t);window.__D=D}}
        return J(D.stats);
      }
      if(p==="/api/followup"){
        if(method==="POST"){const b=JSON.parse(o.body||"{}"),l=lsGet();if(b.done)l[b.mitra]={at:new Date().toISOString()};else delete l[b.mitra];lsSet(l)}
        return J(await followup());
      }
      if(p==="/api/jawaban"){
        const c=D.cfg||{};let v=[];
        // Apps Script versi lama menjawab "tidak diizinkan"; versi baru mengenal aksi "jawab". Form hanya ditawarkan bila sudah baru.
        if(!window.__jwReady){const t=await (await real(c.url,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:'{"action":"jawab"}',redirect:"follow"})).json();if(t.error!=="tautan tidak valid")return J({error:"Apps Script belum diperbarui"},503);window.__jwReady=true}
        try{v=(await script({action:"read",sheetId:c.sheetId,tab:"Jawaban",startCol:1,numCols:6})).values||[]}catch(e){if(!/tab tidak ditemukan/.test(e.message))throw e}
        const out={};
        for(const r of v){let items;try{items=JSON.parse(r[3])}catch(e){continue}(out[norm(r[1])]=out[norm(r[1])]||[]).push({at:r[0],who:r[2],items:items,target:r[4]})}
        for(const k in out)out[k].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
        return J(out);
      }
      if(p==="/api/customers"){
        const id=(D.cl||{})[q.searchParams.get("mitra")||""];
        if(!id)return J({error:"data pelanggan belum tersedia, tunggu build berikutnya"},404);
        const r=await real("cust/"+id+".json?t="+Date.now(),{cache:"no-store"});
        if(!r.ok)return J({error:"berkas data tidak ditemukan"},404);
        return J(JSON.parse(await hcDecrypt(await r.json(),sessionStorage.getItem("hc_pw"))));
      }
      if(p==="/api/mitra-link"){
        const name=q.searchParams.get("mitra")||"",m=D.stats.mitras.find(x=>x.name===name);
        if(!m)return J({error:"mitra tidak dikenal"},404);
        const lk=(D.links||{})[name],perm=permLink(name),known=perm||(lk&&lk.url?lk.url:"");
        if(perm)return J({url:perm,public:true,warnings:[]}); // tautan permanen: laporan selalu terbaru, tanpa membuat PDF
        if(method!=="POST")return J({url:known||"(tautan laporan)",public:true});
        const b=JSON.parse((o&&o.body)||"{}"),warnings=[];
        let url=known;
        try{ // buat PDF terbaru lalu unggah ke Drive (berkas TERBARU ditimpa, tautan tetap)
          const c=D.cfg||{};
          const pdf=await makePdf(name);
          const r=await script({action:"publish",name:name.trim(),fileName:pdfName(name),pdf,latestId:(lk&&lk.id)||"",folderId:c.folderId||"",archive:false});
          url=r.link;D.links=D.links||{};D.links[name]={id:r.latestId,url:r.link,at:new Date().toISOString()};
          try{sessionStorage.setItem("hc_data",JSON.stringify(D))}catch(e){}
        }catch(e){warnings.push("PDF gagal dibuat ("+e.message+"), pesan dikirim tanpa tautan baru")}
        return J({url,public:true,warnings});
      }
      if(p==="/api/contacts"){ // kontak direksi tambahan: baca langsung dari tab PIC (kolom E, F, G)
        const out={};
        try{const c=D.cfg||{};const j=await Promise.race([script({action:"read",sheetId:c.sheetId,tab:c.picTab||"PIC",startCol:2,numCols:7}),new Promise((_,no)=>setTimeout(()=>no(new Error("lambat")),8000))]);
          (j.values||[]).forEach(r=>{const nm=String(r[0]||"").trim(),dir=String(r[3]||"").trim(),ph=String(r[4]||"").trim();if(!nm||(!dir&&!ph))return;const k=norm(nm);(out[k]=out[k]||[]).push({op:/hapus/i.test(String(r[5]||""))?"del":"add",director:dir,phone:ph})});
        }catch(e){}
        return J(out);
      }
      if(p==="/api/contact"&&method==="POST"){
        const b=JSON.parse((o&&o.body)||"{}"),m=D.stats.mitras.find(x=>x.name===b.mitra);
        if(!m)return J({error:"mitra tidak dikenal"},404);
        const c=D.cfg||{};
        await script({action:"append",sheetId:c.sheetId,tab:c.picTab||"PIC",values:["",m.name.trim(),"","",String(b.director||""),String(b.phone||""),b.del?"HAPUS":""]});
        return J({ok:true});
      }
      if(p==="/api/wa-sent"&&method==="POST"){ // dicatat hanya setelah pengguna mengonfirmasi pesan terkirim
        const b=JSON.parse((o&&o.body)||"{}"),m=D.stats.mitras.find(x=>x.name===b.mitra);
        if(!m)return J({error:"mitra tidak dikenal"},404);
        const wib=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Jakarta",dateStyle:"short",timeStyle:"short"}).format(new Date()).split(" ");
        const c=D.cfg||{};
        await script({action:"append",sheetId:c.sheetId,tab:c.logTab||"Sheet1",values:[wib[0],wib[1],m.name.trim(),b.director||(m.contact&&m.contact.director)||"",String(b.wa||"").replace(/[^0-9+]/g,""),m.total,m.isolir,b.url||"",Date.now()]});
        return J({ok:true});
      }
      return J({error:"tidak tersedia pada versi GitHub"},404);
    }catch(e){return J({error:e.message},500)}
  };
})();
</script>`;
  h = must(h, "</style></head><body>", "</style>" + shim + "</head><body>");
  fs.writeFileSync(path.join(OUT, "app.html"), h);
}

// ---------- pertanyaan bersama + form jawaban mitra ----------
for (const f of ["followq.js", "jawab.html"]) fs.copyFileSync(path.join(here, "public", f), path.join(OUT, f));

// ---------- pratinjau laporan ----------
{
  let h = rd("public/report.html");
  h = must(h, 'src="/logo.png"', 'src="logo.png"');
  fs.writeFileSync(path.join(OUT, "report.html"), h);
}

// ---------- aset ----------
for (const f of ["logo.png", "favicon.png", "apple-touch-icon.png", "icon-512.png", "login-bg.webp", "bg-home.webp"]) fs.copyFileSync(path.join(here, "public", f), path.join(OUT, f));
fs.mkdirSync(path.join(OUT, "vendor"), { recursive: true });
fs.copyFileSync(path.join(here, "public", "vendor", "html2pdf.bundle.min.js"), path.join(OUT, "vendor", "html2pdf.bundle.min.js"));
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");
fs.writeFileSync(path.join(OUT, "robots.txt"), "User-agent: *\nDisallow: /\n");
console.log("situs statis dibuat di", OUT);
