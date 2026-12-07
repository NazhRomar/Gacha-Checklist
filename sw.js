const CACHE = "gacha-checklist-v60";

const PRECACHE_URLS = [
    "./",
    "./index.html",
    "./styles.css",
    "./script.js",
    "./data.js",
    "./lib/time.js",
    "./lib/items.js",
    "./lib/reminders.js",
    "./lib/icons.js",
    "./lib/game-data.js",
    "./lib/resets.js",
    "./lib/notify-text.js",
    "./fonts/plus-jakarta-sans.woff2",
    "./manifest.json",
    "./images/icon-192.png",
    "./images/icon-512.png",
    "./images/icon-192-maskable.png",
    "./images/icon-512-maskable.png",
    "./images/gi-icon.png",
    "./images/hi3-icon.png",
    "./images/hsr-icon.png",
    "./images/zzz-icon.png",
    "./images/pp-icon.png",
];

self.addEventListener("install", (event) => {
    // cache: "reload" skips the browser's HTTP cache - otherwise a new
    // version can precache a stale copy of a file (GitHub Pages caches for
    // 10 minutes) and serve a mix of old and new files until the next bump.
    const fresh = PRECACHE_URLS.map((url) => new Request(url, { cache: "reload" }));
    event.waitUntil(
        caches.open(CACHE).then((cache) => cache.addAll(fresh)).then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

// Cache-first for same-origin assets, network-first (falling back to cache) for everything else.
self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;

    const url = new URL(event.request.url);

    if (url.origin === self.location.origin) {
        event.respondWith(
            caches.match(event.request).then((cached) => {
                if (cached) return cached;
                return fetch(event.request).then((res) => {
                    const clone = res.clone();
                    caches.open(CACHE).then((cache) => cache.put(event.request, clone));
                    return res;
                }).catch(() => cached);
            })
        );
        return;
    }

    event.respondWith(
        fetch(event.request)
            .then((res) => {
                const clone = res.clone();
                caches.open(CACHE).then((cache) => cache.put(event.request, clone));
                return res;
            })
            .catch(() => caches.match(event.request))
    );
});

// Reminders sent by sync-worker/worker.js. `game` is the game a tap opens.
self.addEventListener("push", (event) => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch (e) {
        // Ignore - fall back to the generic title/body below.
    }
    event.waitUntil(
        self.registration.showNotification(data.title || "Gacha Checklist", {
            body: data.body || "",
            icon: "./images/icon-192.png",
            badge: "./images/icon-192-maskable.png",
            tag: data.tag,
            data: { game: data.game || null },
        })
    );
});

// Opens the app on the notification's game: an open tab is focused and told
// which game (script.js listens for "open-game"); otherwise a new one opens
// at ./?game=<id>.
self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const game = event.notification.data && event.notification.data.game;
    event.waitUntil((async () => {
        const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        const client = open.find((c) => new URL(c.url).origin === self.location.origin);
        if (client) {
            await client.focus();
            if (game) client.postMessage({ type: "open-game", game });
            return;
        }
        await self.clients.openWindow(game ? `./?game=${encodeURIComponent(game)}` : "./");
    })());
});
