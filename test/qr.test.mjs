import test from 'node:test';
import assert from 'node:assert/strict';
import {qrImage,qrModules} from '../qr.mjs';
import {readQr} from '../relay/public/qr-read.mjs';

const address='https://mayhem-remote.example.workers.dev/#abcdefghijklmnopqrstuv';

test('draws the fixed patterns a camera needs to find and orient the code',()=>{
  const grid=qrModules(address);
  assert.equal(grid.length,37);
  assert.ok(grid.every(row=>row.length===37 && row.every(cell=>typeof cell==='boolean')));
  const finder=['1111111','1000001','1011101','1011101','1011101','1000001','1111111'];
  const at=(x,y)=>grid.slice(y,y+7).map(row=>row.slice(x,x+7).map(Number).join(''));
  for(const [x,y] of [[0,0],[30,0],[0,30]])assert.deepEqual(at(x,y),finder);
  assert.equal(grid[6].slice(8,29).map(Number).join(''),'101010101010101010101');
  // Level L with mask 0 has the published format sequence 111011111000100.
  const format=[...[0,1,2,3,4,5,7,8].map(x=>grid[8][x]),...[7,5,4,3,2,1,0].map(y=>grid[y][8])].map(Number).join('');
  assert.equal(format,'111011111000100');
});

test('keeps a quiet border and refuses an address that does not fit',()=>{
  const {size,path}=qrImage(address);
  assert.equal(size,45);
  assert.match(path,/^M4 4h1v1h-1z/);
  assert.doesNotThrow(()=>qrImage('a'.repeat(106)));
  assert.throws(()=>qrImage('a'.repeat(107)));
});

test('the phone page reads the code this app draws',()=>{
  // Six camera pixels per square, inside the white border the PC shows.
  const picture=text=>{
    const grid=qrModules(text), side=(grid.length+8)*6, data=new Uint8ClampedArray(side*side*4).fill(255);
    for(let y=0;y<side;y++)for(let x=0;x<side;x++)if(grid[Math.floor(y/6)-4]?.[Math.floor(x/6)-4])data.fill(0,(y*side+x)*4,(y*side+x)*4+3);
    return {width:side,height:side,data};
  };
  for(const text of [address,'a'.repeat(106)])assert.equal(readQr(picture(text)),text);
  const blank=picture(address);
  blank.data.fill(255);
  assert.throws(()=>readQr(blank));
});
