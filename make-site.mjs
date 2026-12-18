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
async function hcDecrypt(j,pw){
  const km=await crypto.subtle.importKey("raw",new TextEncoder().encode(pw),"PBKDF2",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"PBKDF2",salt:hcB64(j.salt),iterations:j.iter,hash:"SHA-256"},km,{name:"AES-GCM",length:256},false,["decrypt"]);
  const pt=await crypto.subtle.decrypt({name:"AES-GCM",iv:hcB64(j.iv)},key,hcB64(j.ct));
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
  h = must(h, '<a class="btn" id="lo" href="/logout" hidden>Keluar</a>', '<a class="btn" id="lo" href="index.html" onclick="sessionStorage.clear()" hidden>Keluar</a>');
  h = h.replace(/function getPdf\(m\)\{[^\n]*\n/, 'function getPdf(m){const l=(window.__D.links||{})[m.name];if(l&&l.url)window.open(l.url,"_blank","noopener");else window.open("report.html?mitra="+encodeURIComponent(m.name),"_blank")}\n');
  if (!h.includes("function getPdf(m){const l=")) throw new Error("make-site: getPdf tidak terganti");
  h = must(h, 'window.open("/report.html?mitra="+encodeURIComponent(name),"_blank","noopener")', 'window.open("report.html?mitra="+encodeURIComponent(name),"_blank")');
  h = must(h, 'toast("Membuat laporan PDF terbaru untuk "+m.name.trim()+"… (sekitar 10 detik)");', 'toast("Membuka WhatsApp untuk "+m.name.trim()+"…");');
  h = must(h, 'j.public?"PDF terbaru sudah dibuat. WhatsApp dibuka dengan tautan laporan.":', 'j.public?(j.url?"WhatsApp dibuka dengan tautan laporan PDF.":"WhatsApp dibuka tanpa tautan PDF (PDF mitra ini belum dibuat otomatis)."):');
  const shim = `<script>${DEC}
(function(){
  let D=null;try{D=JSON.parse(sessionStorage.getItem("hc_data")||"null")}catch(e){}
  if(!D){location.replace("index.html");return}
  window.__D=D;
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
  async function followup(){
    const out=Object.assign({},D.followup||{});
    try{ // baca log terbaru langsung dari spreadsheet (maks 8 detik)
      const c=D.cfg||{};
      const j=await Promise.race([script({action:"read",sheetId:c.sheetId,tab:c.logTab||"Sheet1",startCol:1,numCols:9}),new Promise((_,no)=>setTimeout(()=>no(new Error("lambat")),8000))]);
      const by=new Map(D.stats.mitras.map(m=>[norm(m.name),m.name]));
      (j.values||[]).forEach(r=>{const nm=by.get(norm(r[2]||"")),ep=Number(r[8]);if(nm&&ep){const v={at:new Date(ep).toISOString()};if(later(out[nm],v))out[nm]=v}});
    }catch(e){}
    const l=lsGet();Object.keys(l).forEach(k=>{if(later(out[k],l[k]))out[k]=l[k]});
    return out;
  }
  window.fetch=async function(u,o){
    const url=typeof u==="string"?u:(u&&u.url)||"";
    if(!url.startsWith("/api/"))return real(u,o);
    const q=new URL(url,location.href),p=q.pathname,method=(o&&o.method)||"GET";
    try{
      if(p==="/api/stats"){
        if(q.searchParams.has("refresh")){const t=await hcLoad(sessionStorage.getItem("hc_pw")||"");sessionStorage.setItem("hc_data",t);D=JSON.parse(t);window.__D=D}
        return J(D.stats);
      }
      if(p==="/api/followup"){
        if(method==="POST"){const b=JSON.parse(o.body||"{}"),l=lsGet();if(b.done)l[b.mitra]={at:new Date().toISOString()};else delete l[b.mitra];lsSet(l)}
        return J(await followup());
      }
      if(p==="/api/mitra-link"){
        const name=q.searchParams.get("mitra")||"",m=D.stats.mitras.find(x=>x.name===name);
        if(!m)return J({error:"mitra tidak dikenal"},404);
        const lk=(D.links||{})[name],url=lk&&lk.url?lk.url:"";
        if(method!=="POST")return J({url:url||null,public:true});
        const b=JSON.parse((o&&o.body)||"{}"),warnings=[];
        try{
          const wib=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Jakarta",dateStyle:"short",timeStyle:"short"}).format(new Date()).split(" ");
          const c=D.cfg||{};
          await script({action:"append",sheetId:c.sheetId,tab:c.logTab||"Sheet1",values:[wib[0],wib[1],name.trim(),(m.contact&&m.contact.director)||"",String(b.wa||"").replace(/[^0-9+]/g,""),m.total,m.isolir,url,Date.now()]});
        }catch(e){warnings.push("Spreadsheet: "+e.message)}
        return J({url,public:true,warnings});
      }
      return J({error:"tidak tersedia pada versi GitHub"},404);
    }catch(e){return J({error:e.message},500)}
  };
})();
</script>`;
  h = must(h, "</style></head><body>", "</style>" + shim + "</head><body>");
  fs.writeFileSync(path.join(OUT, "app.html"), h);
}

// ---------- pratinjau laporan ----------
{
  let h = rd("public/report.html");
  h = must(h, 'src="/logo.png"', 'src="logo.png"');
  fs.writeFileSync(path.join(OUT, "report.html"), h);
}

// ---------- aset ----------
for (const f of ["logo.png", "login-bg.webp", "bg-home.webp"]) fs.copyFileSync(path.join(here, "public", f), path.join(OUT, f));
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");
fs.writeFileSync(path.join(OUT, "robots.txt"), "User-agent: *\nDisallow: /\n");
console.log("situs statis dibuat di", OUT);
