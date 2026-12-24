self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((list) => {
        const tg = e.notification.data && e.notification.data.target;
        const ts = e.notification.data && e.notification.data.ts;
        for (const c of list) {
          if ('focus' in c) {
            c.postMessage({ type: 'notifyTap', ts: ts, target: tg });
            return c.focus();
          }
        }
        return self.clients.openWindow(
          './?username=' + encodeURIComponent(tg || '') +
          (ts ? '&notifyTs=' + ts : ''));
      })
  );
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json(); } catch (err) {
    data = { title: 'tt_comment', body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(
    self.registration.showNotification(data.title || 'tt_comment', {
      body: data.body || '',
      tag: 'tt_comment_' + (data.target || ''),
      data: { target: data.target || '', ts: data.ts || 0 }
    })
  );
});
