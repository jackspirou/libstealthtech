// The page of the local server has no service worker. A browser asks for this
// file only when an exported site used the same address before and left its
// worker there. That worker would show its kept page in place of the page of
// the server. This worker replaces it, removes its caches, removes itself, and
// loads each open page again, now from the server.

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((names) => names.filter((name) => name.startsWith("stealthtech-")))
            .then((old) => Promise.all(old.map((name) => caches.delete(name))))
            .then(() => self.registration.unregister())
            .then(() => self.clients.matchAll({ type: "window" }))
            .then((pages) => Promise.all(pages.map((page) => page.navigate(page.url)))),
    );
});
