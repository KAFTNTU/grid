const CACHE='tacheometer-nav-v49-dimmer-glow';
const CORE=['./','./index.html','./styles.css?v=49','./app.js?v=36','./leica.js','./project-store.js?v=33','./page-scrollbar.js?v=47','./manifest.webmanifest','./surface-fit.html','./surface-fit.css','./surface-fit.js?v=33'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET') return;
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(resp=>{
    const copy=resp.clone(); caches.open(CACHE).then(c=>c.put(e.request,copy)); return resp;
  }).catch(()=>r)));
});
