// Sihirli Makine: çevrimdışı servis çalışanı.
// Strateji: sayfa (HTML) için önce ağ (güncelleme hemen gelir), ağ yoksa önbellek; diğer dosyalar önbellek öncelikli + arka planda yenileme. Ağ yoksa oyun yine açılır.
// Sürüm değişince eski önbellek silinir. Hiçbir kullanıcı verisi saklanmaz ya da gönderilmez.
const SURUM = 'sihirli-makine-v3';
const DOSYALAR = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './fonts/fredoka-latin-600-normal.woff2',
  './fonts/fredoka-latin-700-normal.woff2',
  './fonts/fredoka-latin-ext-600-normal.woff2',
  './fonts/fredoka-latin-ext-700-normal.woff2'
];

self.addEventListener('install', (olay) => {
  olay.waitUntil(
    caches.open(SURUM)
      .then((onbellek) => onbellek.addAll(DOSYALAR))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (olay) => {
  olay.waitUntil(
    caches.keys()
      .then((anahtarlar) => Promise.all(
        anahtarlar.filter((a) => a !== SURUM).map((a) => caches.delete(a))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (olay) => {
  const istek = olay.request;
  if (istek.method !== 'GET') return;
  const adres = new URL(istek.url);
  if (adres.origin !== self.location.origin) return; // yalnızca kendi dosyalarımız

  if (istek.mode === 'navigate') {
    olay.respondWith(
      fetch(istek)
        .then((yanit) => {
          if (yanit && yanit.ok && yanit.type === 'basic') {
            const kopya = yanit.clone();
            caches.open(SURUM).then((onbellek) => onbellek.put('./index.html', kopya));
          }
          return yanit;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  olay.respondWith(
    caches.match(istek, { ignoreSearch: true }).then((onbellekte) => {
      const agdan = fetch(istek)
        .then((yanit) => {
          if (yanit && yanit.ok && yanit.type === 'basic') {
            const kopya = yanit.clone();
            caches.open(SURUM).then((onbellek) => onbellek.put(istek, kopya));
          }
          return yanit;
        })
        .catch(() => null);

      if (onbellekte) { olay.waitUntil(agdan); return onbellekte; }
      return agdan.then((yanit) => {
        if (yanit) return yanit;
        if (istek.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
