/* ==========================================================================
   SERVICE WORKER — cache do app shell para instalação e uso offline básico.
   Estratégia: stale-while-revalidate para arquivos do próprio domínio.
   Requisições ao Firebase/CDNs externos passam direto para a rede.
   ========================================================================== */

const CACHE_NAME = 'akanni-koinos-v2';
const APP_SHELL = [
    '/',
    '/index.html',
    '/app.html',
    '/manifest.json',
    '/css/style.css',
    '/js/firebase-config.js',
    '/js/utils.js',
    '/js/auth.js',
    '/js/store.js',
    '/js/charts.js',
    '/js/dashboard.js',
    '/js/transactions.js',
    '/js/goals.js',
    '/js/vault.js',
    '/js/alerts.js',
    '/js/reports.js',
    '/js/csv-import.js',
    '/js/app.js',
    '/assets/icons/icon-192.png',
    '/assets/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(APP_SHELL))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((names) =>
            Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Só intercepta GET do mesmo domínio (deixa Firebase/CDNs seguirem direto pra rede)
    if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

    event.respondWith(
        caches.match(event.request).then((cached) => {
            const network = fetch(event.request)
                .then((response) => {
                    if (response && response.status === 200) {
                        const clone = response.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                    }
                    return response;
                })
                .catch(() => cached);
            return cached || network;
        })
    );
});