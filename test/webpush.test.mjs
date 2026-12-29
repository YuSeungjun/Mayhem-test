import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicKey,verify} from 'node:crypto';
import {createPushKeys,encryptPush,sendPush,validSubscription} from '../webpush.mjs';

// The worked example in RFC 8291, section 5 and appendix A.
const keys={p256dh:'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',auth:'BTBZMqHH6r4Tts7J_aSIgg'};
const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/example',keys};

test('matches the encrypted message published in RFC 8291',()=>{
  const body=encryptPush('When I grow up, I want to be a watermelon',keys,{
    salt:Buffer.from('DGv6ra1nlYgDCS1FRnbzlw','base64url'),privateKey:Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw','base64url')});
  assert.equal(body.toString('base64url'),'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('signs a short-lived urgent message without personal contact details',async()=>{
  const push=createPushKeys(), sent=[];
  const request=async(url,options)=>{sent.push([url,options]);return new Response(null,{status:201});};
  assert.equal(await sendPush(subscription,{type:'ready'},push,{contact:'https://relay.example',ttl:15,request,now:()=>1000}),true);
  const [url,{headers,redirect}]=sent[0];
  assert.equal(url,subscription.endpoint);
  assert.equal(redirect,'error');
  assert.equal(headers.TTL,'15');
  assert.equal(headers.Urgency,'high');
  const [,token,key]=headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key,push.publicKey);
  const [header,claims,signature]=token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(claims,'base64url')),{aud:'https://fcm.googleapis.com',exp:7201,sub:'https://relay.example'});
  const {kty,crv,x,y}=push.privateKey;
  const authorizationAt=async(seconds,endpoint=subscription.endpoint)=>{
    await sendPush({...subscription,endpoint},{},push,{contact:'https://relay.example',ttl:15,request,now:()=>seconds*1000});
    return sent.at(-1)[1].headers.Authorization;
  };
  assert.equal(await authorizationAt(3000),headers.Authorization,'reused within the hour');
  assert.notEqual(await authorizationAt(3000,'https://web.push.apple.com/abc'),headers.Authorization);
  assert.notEqual(await authorizationAt(3700),headers.Authorization);
  assert.ok(verify('sha256',Buffer.from(header+'.'+claims),{key:createPublicKey({key:{kty,crv,x,y},format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
});

test('only contacts known push services and reports withdrawn subscriptions',async()=>{
  for(const endpoint of ['http://fcm.googleapis.com/x','https://127.0.0.1/x','https://fcm.googleapis.com.evil.test/x','https://push.apple.com:8443/x','nope']){
    assert.equal(validSubscription({endpoint,keys}),false,endpoint);
  }
  assert.equal(validSubscription({...subscription,keys:{}}),false);
  assert.equal(validSubscription({endpoint:'https://web.push.apple.com/abc',keys}),true);
  const options={contact:'https://relay.example',ttl:15};
  assert.equal(await sendPush(subscription,{},createPushKeys(),{...options,request:async()=>new Response(null,{status:410})}),false);
  await assert.rejects(sendPush(subscription,{},createPushKeys(),{...options,request:async()=>new Response(null,{status:500})}));
});
