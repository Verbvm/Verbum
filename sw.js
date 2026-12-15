// Service worker: guarda o aplicativo (interface, OCR, dados) para abrir sem internet.
// As chamadas /api/ (o Verbum do computador) nunca vêm do cache.
const VERSAO = "verbum-2.0.0";
const ESSENCIAIS = ["./", "index.html", "estilo.css", "app.js", "bolso.js", "ia.js", "agente.js", "livros.js", "ponte.js", "manifest.webmanifest",
  "vendor/jszip.min.js", "vendor/tesseract/tesseract.min.js", "vendor/tesseract/worker.min.js",
  "dados/regras_revisao.json", "dados/idiomatismos.json", "dados/falsos_amigos.json", "icones/icone-192.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(VERSAO).then(c => c.addAll(ESSENCIAIS)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.includes("/api/")) return;
  // OCR e PDF: grandes e imutáveis → cache primeiro; interface → rede primeiro (pega atualizações), cache se offline
  const imutavel = u.pathname.includes("/vendor/");
  e.respondWith(imutavel
    ? caches.match(e.request).then(r => r || fetch(e.request).then(resp => { const cp = resp.clone(); caches.open(VERSAO).then(c => c.put(e.request, cp)); return resp; }))
    : fetch(e.request).then(resp => { const cp = resp.clone(); caches.open(VERSAO).then(c => c.put(e.request, cp)); return resp; }).catch(() => caches.match(e.request, {ignoreSearch: true})));
});
