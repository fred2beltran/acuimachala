// Service worker de Acuimachala: permite abrir sin señal Registrar (agua, muestreos, cosechas) y el
// descargo de bodega. Solo guarda esas pantallas y los archivos estáticos de la app; los datos viajan
// al servidor y nunca se guardan aquí.
const CACHE = "zora-campo-v34";
const CAMPO = "/registrar";
const DESCARGO = "/bodega/descargo/nuevo";

async function cachePage(path) {
  const cache = await caches.open(CACHE);
  const res = await fetch(path, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok || res.redirected) return;
  const html = await res.clone().text();
  await cache.put(path, res);
  // Los scripts y estilos que usa la pantalla, para que funcione sin señal.
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) || [])];
  await Promise.all(assets.map((a) => cache.match(a).then((hit) => hit || cache.add(a).catch(() => {}))));
}

const cacheCampo = () => Promise.all([cachePage(CAMPO), cachePage(DESCARGO)]);

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(cacheCampo().catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "guardar-campo") e.waitUntil(cacheCampo().catch(() => {}));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  // Archivos estáticos con nombre único: primero lo guardado.
  if (url.pathname.startsWith("/_next/static/")) {
    e.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(req).then((hit) => hit || fetch(req).then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })),
      ),
    );
    return;
  }

  // Páginas: primero la red. Sin señal se abre el registro de campo guardado.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then((res) => {
        if ((url.pathname === CAMPO || url.pathname === DESCARGO) && res.ok && !res.redirected) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(url.pathname, copy));
        }
        return res;
      }).catch(() =>
        caches.match(url.pathname.startsWith("/bodega/descargo") ? DESCARGO : CAMPO).then((hit) => hit || new Response(
          "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Sin señal</title>" +
          "<body style='font-family:system-ui;padding:24px'><h1>Sin señal</h1><p>Abre Acuimachala una vez con conexión y entra a <b>Registrar</b> para poder registrar sin señal.</p>",
          { headers: { "content-type": "text/html; charset=utf-8" } },
        )),
      ),
    );
  }
});
