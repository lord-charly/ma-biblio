// Changer ce numéro (et VERSION dans app.js) à chaque modification pour que les téléphones se mettent à jour.
const VERSION = 'app-v27'
const COVERS = 'couvertures'
const FILES = ['./', 'style.css', 'app.js', 'lookup.js', 'translate.js', 'media.js', 'tv.js', 'catalog.js', 'brands.js', 'store.js', 'scanner.js', 'sync.js', 'cloud.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'vendor/zxing-reader.js', 'vendor/zxing_reader.wasm',
  'vendor/firebase-app.js', 'vendor/firebase-auth.js', 'vendor/firebase-firestore-lite.js']

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION)
    .then(cache => cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name.startsWith('app-') && name !== VERSION).map(name => caches.delete(name))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET') return
  const isLocal = new URL(request.url).origin === location.origin
  if (!isLocal && request.destination !== 'image') return
  event.respondWith((async () => {
    const cache = await caches.open(isLocal ? VERSION : COVERS)
    return await cache.match(request, { ignoreSearch: isLocal, ignoreVary: true }) || fetch(request)
  })())
})

// Notifications envoyées par le robot du matin (nouvel épisode, sortie au cinéma).
self.addEventListener('push', event => {
  let message = {}
  try { message = event.data?.json() ?? {} } catch { message = { body: event.data?.text() } }
  event.waitUntil(self.registration.showNotification(message.title || 'Ma Biblio', {
    body: message.body || '', tag: message.tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: message.url || './' },
  }))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || './', self.registration.scope).href
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const open = windows.find(w => w.url.startsWith(self.registration.scope))
    if (open) { open.postMessage({ onglet: new URL(url).searchParams.get('onglet') }); return open.focus() }
    return self.clients.openWindow(url)
  }))
})
