'use strict';
// Minimal PE32+ reader for app/tests/windows.test.js.

function readPe(buf) {
  const pe = buf.readUInt32LE(0x3c);
  if (buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('not a PE file');
  const machine = buf.readUInt16LE(pe + 4);
  const nSections = buf.readUInt16LE(pe + 6);
  const optSize = buf.readUInt16LE(pe + 20);
  const opt = pe + 24;
  if (buf.readUInt16LE(opt) !== 0x20b) throw new Error('not PE32+');
  const dllChars = buf.readUInt16LE(opt + 70);
  const importRva = buf.readUInt32LE(opt + 112 + 8);
  const secs = [];
  for (let i = 0, s = opt + optSize; i < nSections; i++, s += 40) {
    secs.push({ va: buf.readUInt32LE(s + 12), vsize: buf.readUInt32LE(s + 8), raw: buf.readUInt32LE(s + 20), rsize: buf.readUInt32LE(s + 16) });
  }
  const off = (rva) => {
    const s = secs.find((x) => rva >= x.va && rva < x.va + Math.max(x.vsize, x.rsize));
    if (!s) throw new Error('rva outside sections');
    return rva - s.va + s.raw;
  };
  const imports = [];
  if (importRva) {
    for (let d = off(importRva); ; d += 20) {
      const nameRva = buf.readUInt32LE(d + 12);
      if (!nameRva) break;
      const o = off(nameRva);
      imports.push(buf.toString('latin1', o, buf.indexOf(0, o)).toLowerCase());
    }
  }
  return {
    machine,
    highEntropyVa: !!(dllChars & 0x0020),
    dynamicBase: !!(dllChars & 0x0040),
    nxCompat: !!(dllChars & 0x0100),
    guardCf: !!(dllChars & 0x4000),
    imports,
  };
}

module.exports = { readPe };
