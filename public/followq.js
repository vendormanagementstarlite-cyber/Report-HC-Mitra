// Pertanyaan tindak lanjut untuk mitra. Dipakai pesan WhatsApp (dashboard) dan form jawaban (jawab.html), supaya isinya selalu sama.
// d: {isoPrev, iso, yesterday, dayBefore, newY2, newY, salesY2, salesY, ikrY2, ikrY}
(function(){
  const nf=n=>n==null||isNaN(n)?"–":Number(n).toLocaleString("id-ID");
  const MON=["Jan","Feb","Mar","Apr","Mei","Jun","Jul","Agu","Sep","Okt","Nov","Des"];
  const fd=s=>{if(!s)return"";const[y,m,d]=s.split("-");return +d+" "+MON[+m-1]+" "+y};
  const chg=(a,b)=>b>a?"🔺 +"+nf(b-a):b<a?"🔻 -"+nf(a-b):"➖ tetap";
  const rows=(la,x,lb,y)=>["• "+la+": *"+nf(x)+"*","• "+lb+": *"+nf(y)+"*  "+chg(x,y)];
  window.followQuestions=function(d){
    const q=[];
    if(d.isoPrev!=null&&d.iso>0&&d.iso>=d.isoPrev)q.push({t:"Pelanggan isolir belum turun",l:[...rows("Kemarin",d.isoPrev,"Hari ini",d.iso),"👉 Apakah pelanggan isolir sudah di-follow up? Mohon Bapak/Ibu segera menindaklanjuti."]});
    if(d.dayBefore&&d.newY2!=null){
      const a=fd(d.dayBefore),b=fd(d.yesterday);
      if(d.newY<d.newY2)q.push({t:"Aktivasi turun",l:[...rows(a,d.newY2,b,d.newY),"👉 Mohon penjelasan penyebab turunnya aktivasi."]});
      const sd=d.salesY<d.salesY2,id=d.ikrY<d.ikrY2;
      if(sd||id){
        const l=[];
        if(sd)l.push("👤 Sales yang mendaftarkan pelanggan",...rows(a,d.salesY2,b,d.salesY));
        if(id)l.push("🛠️ IKR yang mengaktifkan pelanggan",...rows(a,d.ikrY2,b,d.ikrY));
        l.push("👉 Mohon penjelasan mengapa jumlahnya turun.");
        q.push({t:sd&&id?"Sales dan IKR turun":sd?"Sales turun":"IKR turun",l:l});
      }
    }
    return q;
  };
  // angka ikut di tautan supaya pertanyaan di form sama persis dengan pesan yang diterima mitra
  const K=["today","yesterday","dayBefore","isoPrev","iso","newY2","newY","salesY2","salesY","ikrY2","ikrY"];
  window.packQ=d=>btoa(JSON.stringify(K.map(k=>d[k]==null?null:d[k]))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  window.unpackQ=s=>{const a=JSON.parse(atob(s.replace(/-/g,"+").replace(/_/g,"/"))),d={};K.forEach((k,i)=>d[k]=a[i]);return d};
})();
