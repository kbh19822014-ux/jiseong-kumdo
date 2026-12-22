/* =========================================================
   진성검도관 학부모 웹앱 — Service Worker (등·하원 웹 푸시)
   - push 수신 → showNotification
   - notificationclick → /app.html 탭 포커스(없으면 새로 열기)
   ========================================================= */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  var data = {};
  try {
    if (event.data) data = event.data.json();
  } catch (e) {
    try { data = { body: event.data ? event.data.text() : '' }; } catch (e2) { data = {}; }
  }
  if (!data || typeof data !== 'object') data = {};

  var title = data.title || '진성검도관';
  var options = {
    body: data.body || '',
    icon: data.icon || '/assets/icon-192.png',
    badge: data.badge || '/assets/icon-192.png',
    tag: data.tag || 'jinseong-attendance',
    renotify: true,
    vibrate: [120, 60, 120],
    data: { url: data.url || '/app.html' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var target = (event.notification.data && event.notification.data.url) || '/app.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (c.url.indexOf('/app.html') >= 0) {
          return c.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
