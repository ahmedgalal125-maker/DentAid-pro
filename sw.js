const C='dentaid-v10',F=['./','index.html','app.js','manifest.json','icon-180.png','icon-512.png'];
const LIB='fblib-1'; /* Firebase libraries: versioned URLs never change, so they stay saved on the device */
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('dentaid-')&&n!==C).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(u.hostname==='www.gstatic.com'&&u.pathname.startsWith('/firebasejs/')){
    e.respondWith(caches.open(LIB).then(async c=>{
      const hit=await c.match(r);if(hit)return hit;
      const res=await fetch(r);if(res.ok)c.put(r,res.clone());return res;
    }));
    return;
  }
  e.respondWith(caches.match(r,{ignoreSearch:true}).then(x=>x||fetch(r)));
});