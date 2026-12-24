self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((list) => {
        for (const c of list) {
          if ('focus' in c) return c.focus();
        }
        const tg = e.notification.data && e.notification.data.target;
        return self.clients.openWindow(tg ? './' + tg : './');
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
      data: { target: data.target || '' }
    })
  );
});
