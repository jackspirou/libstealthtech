// The service worker of the exported site.
//
// `stealthtech export` writes two values before this text: BUILD, a hash of
// the files of the app page, and APP_FILES, the list of these files. The
// worker keeps the files in one cache for each build. Thus the next load of
// the page needs no network, and a new build replaces all the files together.

const PREFIX = "stealthtech-";
const CACHE = PREFIX + BUILD;
const APP_URLS = new Set(APP_FILES.map((file) => new URL(file, self.location).href));

self.addEventListener("install", (event) => {
    // `no-cache` asks the server about each file, also when the HTTP cache has
    // it. Thus the cache of a build has no file of an older build, and a file
    // that the page loaded a moment ago does not come a second time.
    //
    // `skipWaiting` gives a new build to the next load, with no wait for the
    // close of each open page. This needs an app page that requests all its
    // files when it loads: an open page of the older build that requests a
    // file later gets the file of the new build. One risk stays: a load that
    // starts some milliseconds before the change of the worker can get files
    // of two builds. A reload corrects that load.
    const requests = APP_FILES.map((file) => new Request(file, { cache: "no-cache" }));
    event.waitUntil(
        caches
            .open(CACHE)
            .then((cache) => cache.addAll(requests))
            .then(() => self.skipWaiting()),
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((names) => names.filter((name) => name.startsWith(PREFIX) && name !== CACHE))
            .then((old) => Promise.all(old.map((name) => caches.delete(name))))
            .then(() => self.clients.claim()),
    );
});

self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;

    // A directory has the content of its index.html, and a query string does
    // not change a file.
    const url = new URL(request.url);
    if (url.pathname.endsWith("/")) url.pathname += "index.html";
    url.search = "";

    // The browser gets each other file (a doc page, a file of a different
    // origin) as it does with no worker.
    if (!APP_URLS.has(url.href)) return;

    event.respondWith(
        caches
            .open(CACHE)
            .then((cache) => cache.match(url.href))
            .then((kept) => kept || fetch(request)),
    );
});
