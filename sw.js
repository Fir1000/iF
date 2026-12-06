/* =====================================================================
   sw.js — Service Worker ให้ติดตั้งเว็บเป็นแอปบนมือถือได้ (PWA)
   ไฟล์ของเว็บ: โหลดจากเน็ตก่อนเสมอ (ได้เวอร์ชันล่าสุด) ถ้าออฟไลน์ค่อยใช้ที่เก็บไว้
   ข้อมูลร้าน/สินค้า/ออเดอร์ (Supabase) ไม่ผ่านแคชนี้
   ===================================================================== */

const CACHE = 'if-shell-v2';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
      }
      return res;
    } catch (err) {
      const cached = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (cached) return cached;
      throw err;
    }
  })());
});

/* ---------- แจ้งเตือนออเดอร์ใหม่ให้ Admin (Web Push จาก Edge Function "order-push") ---------- */

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'iF', body: event.data?.text() || '' }; }
  const scope = self.registration.scope;
  event.waitUntil((async () => {
    // หน้าเว็บที่เปิดอยู่แจ้งเตือนออเดอร์นี้ไปแล้ว -> ไม่ขึ้นซ้ำ
    if (data.tag) {
      const shown = await self.registration.getNotifications({ tag: data.tag });
      if (shown.length) return;
    }
    await self.registration.showNotification(data.title || '🛒 ออเดอร์ใหม่', {
      body: data.body || '',
      tag: data.tag,
      icon: scope + 'assets/icon-192.png?v=2',
      badge: scope + 'assets/icon-192.png?v=2',
      vibrate: [200, 100, 200, 100, 200],
      requireInteraction: true,
      data: { url: new URL(data.url || 'admin/orders.html', scope).href }
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || new URL('admin/orders.html', self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const admin = wins.find(w => w.url.includes('/admin/'));
    if (admin) {
      await admin.focus();
      return admin.navigate(url).catch(() => {});
    }
    return self.clients.openWindow(url);
  })());
});
