'use strict';
self.addEventListener('install',() => self.skipWaiting());
self.addEventListener('activate',event => event.waitUntil(self.clients.claim()));
// Some phones play no sound when an alert replaces one that is still showing, so the old one goes first and this one arrives as new.
async function alertMatch() {
  for (const shown of await self.registration.getNotifications().catch(() => [])) shown.close();
  await self.registration.showNotification('매칭이 잡혔어요',{body:'눌러서 수락하세요.',requireInteraction:true,vibrate:[200,100,200],icon:'/icon-192.png'});
}
self.addEventListener('push',event => event.waitUntil(alertMatch()));
self.addEventListener('notificationclick',event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(pages => {
    if (!pages[0]) return self.clients.openWindow('/');
    pages[0].postMessage('opened');
    return pages[0].focus();
  }));
});
