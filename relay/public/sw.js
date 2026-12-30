'use strict';
self.addEventListener('install',() => self.skipWaiting());
self.addEventListener('activate',event => event.waitUntil(self.clients.claim()));
// Some phones play no sound when an alert replaces one that is still showing, so the old one goes first and this one arrives as new.
async function alertMatch() {
  for (const shown of await self.registration.getNotifications().catch(() => [])) shown.close();
  await self.registration.showNotification('매칭이 잡혔어요',{body:'눌러서 수락하세요.',requireInteraction:true,vibrate:[200,100,200],
    icon:'/icon-192.png',badge:'/badge-96.png'});
}
// One at a time, because two alerts arriving together would not see each other and both would stay.
// A match waits only seconds for an answer, so an alert held up by a bad signal delays the next one by a second at most.
let turn = Promise.resolve();
self.addEventListener('push',event => {
  turn = Promise.race([turn.catch(() => {}),new Promise(done => setTimeout(done,1000))]).then(alertMatch);
  event.waitUntil(turn);
});
self.addEventListener('notificationclick',event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(pages => {
    if (!pages[0]) return self.clients.openWindow('/');
    pages[0].postMessage('opened');
    return pages[0].focus();
  }));
});
