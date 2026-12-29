// A QR code of one fixed size: version 5, error correction L, one block. It holds any address up to 106 bytes.
const size = 37, dataLength = 108, eccLength = 26, quiet = 4;
const exp = new Uint8Array(510), log = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  exp[i] = exp[i + 255] = x;
  log[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const times = (a,b) => a && b ? exp[log[a] + log[b]] : 0;

function errorCorrection(data) {
  let generator = [1];
  for (let i = 0; i < eccLength; i++) {
    const next = [...generator,0];
    generator.forEach((value,j) => { next[j + 1] ^= times(value,exp[i]); });
    generator = next;
  }
  const rest = [...data,...new Array(eccLength).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = rest[i];
    generator.forEach((value,j) => { rest[i + j] ^= times(value,factor); });
  }
  return rest.slice(data.length);
}

function codewords(text) {
  const bytes = Buffer.from(text,'utf8');
  if (bytes.length > dataLength - 2) throw Error('Address is too long for the QR code');
  const bits = [4,bytes.length >> 4,bytes.length & 15,...[...bytes].flatMap(byte => [byte >> 4,byte & 15]),0];
  const data = [];
  for (let i = 0; i < bits.length; i += 2) data.push((bits[i] << 4) | bits[i + 1]);
  for (let pad = 0xec; data.length < dataLength; pad ^= 0xec ^ 0x11) data.push(pad);
  return [...data,...errorCorrection(data)];
}

export function qrModules(text) {
  const grid = Array.from({length:size},() => new Array(size).fill(null));
  const set = (x,y,dark) => { if (x >= 0 && y >= 0 && x < size && y < size) grid[y][x] = Boolean(dark); };
  for (let i = 0; i < size; i++) { set(6,i,i % 2 === 0); set(i,6,i % 2 === 0); }
  for (const [cx,cy] of [[3,3],[size - 4,3],[3,size - 4]]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      const ring = Math.max(Math.abs(x),Math.abs(y));
      set(cx + x,cy + y,ring !== 2 && ring !== 4);
    }
  }
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(30 + x,30 + y,Math.max(Math.abs(x),Math.abs(y)) !== 1);

  // Format information for level L and mask 0.
  const level = 1 << 3;
  let remainder = level;
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >> 9) * 0x537);
  const format = ((level << 10) | remainder) ^ 0x5412;
  const bit = i => (format >> i) & 1;
  for (let i = 0; i < 6; i++) set(8,i,bit(i));
  set(8,7,bit(6)); set(8,8,bit(7)); set(7,8,bit(8));
  for (let i = 9; i < 15; i++) set(14 - i,8,bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i,8,bit(i));
  for (let i = 8; i < 15; i++) set(8,size - 15 + i,bit(i));
  set(8,size - 8,true);

  const stream = codewords(text);
  let index = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right,right - 1]) {
        if (grid[y][x] !== null) continue;
        const dark = (stream[index >> 3] >> (7 - (index & 7))) & 1;
        index++;
        grid[y][x] = Boolean(dark) !== ((x + y) % 2 === 0);
      }
    }
  }
  return grid;
}

export function qrImage(text) {
  const path = qrModules(text).flatMap((row,y) => row.map((dark,x) => dark ? 'M' + (x + quiet) + ' ' + (y + quiet) + 'h1v1h-1z' : '')).join('');
  return {size:size + quiet * 2,path};
}
