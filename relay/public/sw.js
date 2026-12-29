'use strict';
self.addEventListener('install',() => self.skipWaiting());
self.addEventListener('activate',event => event.waitUntil(self.clients.claim()));
self.addEventListener('push',event => {
  event.waitUntil(self.registration.showNotification('매칭이 잡혔어요',{body:'눌러서 수락하세요.',tag:'ready',renotify:true,
    requireInteraction:true,vibrate:[200,100,200],icon:'/icon-192.png'}));
});
self.addEventListener('notificationclick',event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(pages => {
    if (!pages[0]) return self.clients.openWindow('/');
    pages[0].postMessage('opened');
    return pages[0].focus();
  }));
});
