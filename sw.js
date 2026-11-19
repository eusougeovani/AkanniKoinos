/* ==========================================================================
   SERVICE WORKER — cache do app shell para instalação e uso offline básico.

   Estratégias:
   - Navegação (HTML): rede primeiro; se offline, cai para a cópia em cache.
   - Demais arquivos do mesmo domínio: stale-while-revalidate.
   - Firebase/CDNs externos passam direto para a rede.

   Cuidados:
   - O pré-cache é tolerante: um arquivo que falhe (404) NÃO derruba a instalação.
   - Respostas redirecionadas (cleanUrls da Vercel: /app.html → /app) nunca são
     guardadas nem servidas de cache — o navegador recusa redirects vindos do SW.
   - Ao publicar mudanças, incremente CACHE_NAME para limpar o cache antigo.
   ========================================================================== */

const CACHE_NAME = 'akanni-koinos-v9';

// URLs finais (já sem redirect): com cleanUrls a página do app é /app, não /app.html
const APP_SHELL = [
    '/',
    '/app',
    '/site.webmanifest',
    '/css/style.css',
    '/js/firebase-config.js',
    '/js/utils.js',
    '/js/a11y.js',
    '/js/auth.js',
    '/js/store.js',
    '/js/charts.js',
    '/js/dashboard.js',
    '/js/transactions.js',
    '/js/goals.js',
    '/js/vault.js',
    '/js/analytics.js',
    '/js/accounts.js',
    '/js/cards.js',
    '/js/recurring.js',
    '/js/alerts.js',
    '/js/reports.js',
    '/js/ofx.js',
    '/js/csv-import.js',
    '/js/app.js',
    '/img/favicon.svg',
    '/img/web-app-manifest-192x192.png',
    '/img/web-app-manifest-512x512.png',
];

function isCacheable(response) {
    return response && response.status === 200 && response.type === 'basic' && !response.redirected;
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) =>
            Promise.all(APP_SHELL.map(async (url) => {
                try {
                    const res = await fetch(url, { cache: 'reload' });
                    if (isCacheable(res)) await cache.put(url, res);
                } catch (err) {
                    console.warn('SW: não foi possível pré-carregar', url);
                }
            }))
        ).then(() => self.skipWaiting())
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
    const req = event.request;
    const url = new URL(req.url);

    // Só intercepta GET do mesmo domínio (deixa Firebase/CDNs seguirem direto pra rede)
    if (req.method !== 'GET' || url.origin !== self.location.origin) return;

    // Navegação: rede primeiro (sempre a versão mais nova do HTML); offline → cache
    if (req.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const res = await fetch(req);
                if (isCacheable(res)) {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, copy));
                }
                return res; // inclui redirects (opaqueredirect), que o navegador segue sozinho
            } catch (err) {
                const cached = await caches.match(req);
                if (cached) return cached;
                const isApp = /^\/(app|app\.html)\/?$/.test(url.pathname);
                return (await caches.match(isApp ? '/app' : '/')) || Response.error();
            }
        })());
        return;
    }

    // Demais arquivos: stale-while-revalidate
    event.respondWith(
        caches.match(req).then((cached) => {
            const network = fetch(req)
                .then((res) => {
                    if (isCacheable(res)) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, copy));
                    }
                    return res;
                })
                .catch(() => cached);
            if (cached) event.waitUntil(network.catch(() => { }));
            return cached || network;
        })
    );
});