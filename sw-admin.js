/**
 * =========================================================================
 * ⚙️ SERVICE WORKER PWA & FCM - F&B PARTS ADMIN (iOS & Mobile)
 * Inversiones FB Parts C.A.
 * =========================================================================
 */

// 1. Importar SDK Compat de Firebase para Service Worker
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

// 2. Configuración de Firebase del Proyecto
const firebaseConfig = {
    apiKey: "AIzaSyC9bOFYHL68yoksRU9G2dwLSxCfMrSW-ew",
    authDomain: "fb-parts-app.firebaseapp.com",
    projectId: "fb-parts-app",
    storageBucket: "fb-parts-app.firebasestorage.app",
    messagingSenderId: "21714159445",
    appId: "1:21714159445:web:8f4946cd1c98d9b95dd1dc"
};

// 3. Inicializar Firebase Messaging en Segundo Plano
firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
    console.log('📬 [SW Admin] Notificación recibida en segundo plano:', payload);
    const titulo = payload.notification?.title || payload.data?.title || 'F&B Parts - Notificación';
    const opciones = {
        body: payload.notification?.body || payload.data?.body || 'Nueva actualización en el panel administrativo.',
        icon: payload.notification?.icon || payload.data?.icon || './img/logo-fb-parts.png',
        badge: payload.notification?.badge || payload.data?.badge || './img/icon-192.png',
        data: {
            url: payload.data?.url || payload.fcmOptions?.link || 'https://www.fybparts.com/admin.html',
            ...payload.data
        }
    };
    return self.registration.showNotification(titulo, opciones);
});

// 4. Manejador de Clic en la Notificación Nativa
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const targetUrl = event.notification.data?.url || 'https://www.fybparts.com/admin.html';

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
            // Si ya hay una pestaña de admin.html abierta, enfocarla
            for (const client of windowClients) {
                if (client.url.includes('admin.html') && 'focus' in client) {
                    if (client.url !== targetUrl && 'navigate' in client) {
                        client.navigate(targetUrl);
                    }
                    return client.focus();
                }
            }
            // Si no hay ventana abierta, abrir la URL objetivo
            if (clients.openWindow) {
                return clients.openWindow(targetUrl);
            }
        })
    );
});

// =========================================================================
// 📦 GESTIÓN DE CACHÉ PWA Y ESTRATEGIAS OFFLINE
// =========================================================================

const SW_VERSION = '2026.12.29-v31';
const CACHE_NAME = 'fbparts-admin-pwa-v31';

// Recursos base del App Shell (solo estáticos)
const APP_SHELL = [
    './admin.html',
    './admin-login.html',
    './manifest-admin.json',
    './styles.css',
    './styles-mobile-admin.css',
    './contabilidad_fiscal.js',
    './img/logo-fb-parts.png',
    './img/icon-192.png',
    './img/icon-512.png',
    './img/apple-touch-icon.png'
];

// Dominios y rutas que NUNCA deben cachearse (datos en vivo de Firebase, Storage, Auth, Maps y APIs)
const BYPASS_URL_PATTERNS = [
    'firestore.googleapis.com',
    'identitytoolkit.googleapis.com',
    'securetoken.googleapis.com',
    'fcm.googleapis.com',
    'firebaseinstallations.googleapis.com',
    'firebasestorage.googleapis.com',
    'firebasestorage.app',
    'storage.googleapis.com',
    'firebaseio.com',
    'firebaseapp.com',
    'maps.googleapis.com',
    'maps.google.com',
    'www.google.com/maps',
    'maps.gstatic.com',
    've.dolarapi.com',
    'criptoya.com',
    'js.puter.com',
    'cdn.tailwindcss.com',
    '_vercel',
    'chrome-extension'
];

// 5. INSTALACIÓN: Cachear App Shell estático y activar de inmediato
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            console.log('📦 [PWA Admin] Pre-cacheando App Shell estático (' + SW_VERSION + ')...');
            return cache.addAll(APP_SHELL).catch((err) => {
                console.warn('⚠️ [PWA Admin] Aviso al pre-cachear algunos archivos:', err);
            });
        }).then(() => self.skipWaiting())
    );
});

// 6. ACTIVACIÓN: Limpiar cachés antiguas y tomar control inmediato
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((key) => {
                    if (key !== CACHE_NAME) {
                        console.log('🧹 [PWA Admin] Eliminando caché obsoleta:', key);
                        return caches.delete(key);
                    }
                })
            );
        }).then(() => self.clients.claim())
    );
});

// Mensajes de control desde la app (actualización manual y consulta de versión)
self.addEventListener('message', (event) => {
    if (!event.data) return;
    if (event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    } else if (event.data.type === 'CLEAR_ALL_CACHES') {
        event.waitUntil(
            caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        );
    } else if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
        event.ports[0].postMessage({ version: SW_VERSION, cacheName: CACHE_NAME });
    }
});

// 7. ESTRATEGIA DE RED:
// - Peticiones no-GET (POST/PUT/DELETE): Directas a red sin interceptar
// - Firebase Auth / Firestore / Storage / Google Maps / APIs: Network-Only (bypass)
// - HTML, JS, CSS y Navegación: Network-First estricto (código siempre fresco en iOS)
// - Imágenes y otros estáticos: Stale-While-Revalidate
self.addEventListener('fetch', (event) => {
    const { request } = event;

    // Excluir cualquier petición que no sea GET (ej. POST de Firebase / IA / uploads)
    if (request.method !== 'GET') {
        return;
    }

    const url = request.url;

    // Bypassear Firebase Auth, Firestore, Storage, Google Maps y APIs en vivo
    if (!url.startsWith('http')) return;
    const shouldBypass = BYPASS_URL_PATTERNS.some((pattern) => url.includes(pattern));
    if (shouldBypass) {
        return;
    }

    let urlObj;
    try {
        urlObj = new URL(url);
    } catch (e) {
        return;
    }

    // No cachear recursos de otros orígenes (CDNs externos siguen flujo normal del navegador)
    if (urlObj.origin !== self.location.origin) {
        return;
    }

    const isCodeOrHtml =
        request.mode === 'navigate' ||
        request.destination === 'document' ||
        request.destination === 'script' ||
        request.destination === 'style' ||
        /\.(html|js|css|json)$/i.test(urlObj.pathname);

    // Network-First para código (.html, .js, .css, .json) y navegación
    if (isCodeOrHtml) {
        event.respondWith(
            fetch(request, { cache: 'no-cache' })
                .then((networkResponse) => {
                    if (networkResponse && networkResponse.status === 200) {
                        const copy = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return networkResponse;
                })
                .catch(() => {
                    return caches.match(request).then((cached) => {
                        if (cached) return cached;
                        if (request.mode === 'navigate' || request.destination === 'document') {
                            return caches.match('./admin.html');
                        }
                        return new Response('Sin conexión', { status: 503, statusText: 'Offline' });
                    });
                })
        );
        return;
    }

    // Imágenes / iconos locales: Stale-While-Revalidate
    event.respondWith(
        caches.match(request).then((cachedResponse) => {
            const fetchPromise = fetch(request)
                .then((networkResponse) => {
                    if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
                        const copy = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return networkResponse;
                })
                .catch(() => null);

            return cachedResponse || fetchPromise;
        })
    );
});
