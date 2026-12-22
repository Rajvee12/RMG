// RMG service worker: only makes the site installable as a phone/desktop app.
// It caches nothing, so data is always live and nothing private is stored on the device.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {}); // let the browser fetch everything normally
