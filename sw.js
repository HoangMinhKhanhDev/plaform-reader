const CACHE = "docreader-v-0ff25e3ad3bd";
const PRECACHE = ["./", "./index.html", "./styles.css", "./app.js", "./doccore.js", "./core-worker.js", "./doccore_bg.wasm", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./favicon.ico", "./logo-symbol.png", "./apple-touch-icon.png"];
const EXTENDED = ["./vendor/pdfjs/pdf.mjs", "./vendor/pdfjs/pdf.worker.mjs"];
const PRECACHE_SET = new Set(PRECACHE.map((u) => new URL(u, self.registration.scope).href));
function putAll(cache, urls) {
  return Promise.allSettled(urls.map((url) =>
    fetch(url).then((r) => { if (r.ok) return cache.put(url, r); })
  ));
}
async function precacheExtended() {
  if (!EXTENDED.length) return;
  const c = await caches.open(CACHE);
  // Fully-offline goal: pdf.js must be on-device before the user needs it,
  // not fetched on first PDF open. Skip URLs already cached.
  const missing = [];
  for (const u of EXTENDED) {
    if (!(await c.match(u, { ignoreSearch: true }))) missing.push(u);
  }
  if (missing.length) await putAll(c, missing);
}
self.addEventListener("install", (e) => {
  // Shell + extended (pdf.js) in ONE install step: the app is guaranteed
  // fully offline from the moment the new SW activates — no window where a
  // PDF open could still need the network. putAll never rejects, so a single
  // flaky asset cannot brick the update; activation-time retry covers gaps.
  e.waitUntil(
    caches.open(CACHE).then((c) => putAll(c, PRECACHE.concat(EXTENDED))).then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(() => precacheExtended())
  );
});
self.addEventListener("message", (e) => {
  // App asks for the extended precache on idle if activation-time fetch was
  // interrupted (e.g. user went offline mid-download on first launch).
  if (e.data && e.data.type === "precache-extended") e.waitUntil(precacheExtended());
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method === "POST" && new URL(req.url).pathname.endsWith("/share-target")) {
    // Web Share Target: stash shared files in cache, then open the app
    e.respondWith((async () => {
      try {
        const form = await req.formData();
        const files = form.getAll("files").filter((v) => typeof v !== "string" && v && v.size >= 0);
        if (files.length) {
          const c = await caches.open(CACHE);
          await c.put("./shared-meta", new Response(JSON.stringify(files.map((f) => f.name || "shared"))));
          for (let i = 0; i < files.length; i++) {
            await c.put("./shared-" + i, new Response(files[i], { headers: { "Content-Type": files[i].type || "application/octet-stream" } }));
          }
        } else {
          const sharedUrl = form.get("url") || form.get("text");
          if (sharedUrl) {
            const c = await caches.open(CACHE);
            await c.put("./shared-url", new Response(String(sharedUrl)));
          }
        }
      } catch (err) {}
      return Response.redirect(self.registration.scope + "?shared=1", 303);
    })());
    return;
  }
  if (req.method !== "GET") return;
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then((resp) => {
        const copy = resp.clone();
        caches.open(CACHE).then((c) => c.put("./index.html", copy));
        return resp;
      }).catch(() => caches.match("./index.html"))
    );
    return;
  }
  if (new URL(req.url).origin !== self.location.origin) return; // cross-origin: browser default
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      // Versioned shell (cache name hashes every shell byte): cache-first,
      // no network at all. Everything else: stale-while-revalidate.
      if (hit && PRECACHE_SET.has(req.url.split("?")[0])) return hit;
      const network = fetch(req).then((resp) => {
        if (resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return resp;
      }).catch(() => hit);
      if (hit) {
        e.waitUntil(network);
        return hit;
      }
      return network;
    })
  );
});
