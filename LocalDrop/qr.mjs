// A version 5-L symbol fits a pairing URL of up to 106 bytes in one block.
const size = 37;
const dataWords = 108;
const checkWords = 26;

function multiply(a, b) {
  let product = 0;
  while (b) {
    if (b & 1) product ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    b >>>= 1;
  }
  return product;
}

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > dataWords - 2) throw new RangeError('Pairing URL exceeds 106 bytes');
  const words = [0x40 | (bytes.length >>> 4)];
  let last = bytes.length;
  for (const byte of bytes) {
    words.push(((last & 15) << 4) | (byte >>> 4));
    last = byte;
  }
  words.push((last & 15) << 4);
  for (let pad = 0; words.length < dataWords; pad++) words.push(pad % 2 ? 0x11 : 0xec);

  // Reed-Solomon generator and remainder over GF(256).
  const generator = [1];
  let root = 1;
  for (let degree = 1; degree <= checkWords; degree++) {
    generator.push(0);
    for (let i = degree; i > 0; i--) generator[i] ^= multiply(generator[i - 1], root);
    root = multiply(root, 2);
  }
  const parity = new Uint8Array(checkWords);
  for (const word of words) {
    const factor = word ^ parity[0];
    for (let i = 0; i < checkWords; i++) {
      parity[i] = (parity[i + 1] ?? 0) ^ multiply(generator[i + 1], factor);
    }
  }
  return words.concat(...parity);
}

export function qrSvg(text) {
  const words = encode(text);
  const cells = Array.from({ length: size }, () => Array(size));
  function target(cx, cy, radius) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        cells[y][x] = radius === 4 ? distance !== 2 && distance !== 4 : distance !== 1;
      }
    }
  }
  target(3, 3, 4);
  target(size - 4, 3, 4);
  target(3, size - 4, 4);
  target(size - 7, size - 7, 2);
  for (let i = 8; i < size - 8; i++) cells[6][i] = cells[i][6] = i % 2 === 0;

  // Both copies of the BCH-protected format word for level L, mask 0.
  for (let i = 0; i < 15; i++) {
    const bit = Boolean((0x77c4 >>> i) & 1);
    if (i < 8) {
      cells[i < 6 ? i : i + 1][8] = bit;
      cells[8][size - i - 1] = bit;
    } else {
      cells[8][i === 8 ? 7 : 14 - i] = bit;
      cells[size - 15 + i][8] = bit;
    }
  }
  cells[size - 8][8] = true;

  let index = 0;
  let upwards = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let row = 0; row < size; row++) {
      const y = upwards ? size - 1 - row : row;
      for (let x = right; x >= right - 1; x--) {
        if (cells[y][x] !== undefined) continue;
        const bit = ((words[index >>> 3] ?? 0) >>> (7 - (index % 8))) & 1;
        cells[y][x] = bit === ((x + y) & 1);
        index++;
      }
    }
    upwards = !upwards;
  }
  let path = '';
  cells.forEach((row, y) => row.forEach((black, x) => {
    if (black) path += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z';
  }));
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45" width="360" height="360" shape-rendering="crispEdges">' +
    '<rect width="45" height="45" fill="white"/><path d="' + path + '"/></svg>';
}
