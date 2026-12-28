const cacheName = 'flooping-6425360f9c7112e7'
const paths = ["/","/mobile.css","/pickers.css","/pickers.mjs","/manifest.webmanifest","/agent-messages.mjs","/voucher-card.mjs","/voucher-calculator.mjs","/leaderboard.mjs","/airdrop-calculator.mjs","/spend-estimate.mjs","/wallet-channels.mjs","/miner-market.mjs","/assets/flooping.png","/assets/infinity.webp","/assets/chat-mark.webp","/assets/icon-180.png","/assets/icon-192.png","/assets/icon-512.png","/runner/download.mjs","/runner/protocol.mjs","/runner/presets.mjs","/runner/flooping-runner.mjs","/runner/instabox.mjs","/payments.mjs","/assets/dm-sans.woff2","/assets/bricolage-grotesque.woff2","/assets/polkadot.js","/vyn-prompt.mjs"]
// build.mjs provides cacheName and paths, a fixed list of public shell assets.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(paths)))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('flooping-') && name !== cacheName) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search || !paths.includes(url.pathname)) return
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(cacheName)
    return await cache.match(url.pathname) || Response.error()
  }))
})
