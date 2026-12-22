'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
function env() {
  const out = {};
  for (const l of read('windows/deps-win.env').split('\n')) {
    const m = /^([A-Z0-9_]+)=("?)(.*?)\2(\s+#.*)?$/.exec(l.trim());
    if (m) out[m[1]] = m[3];
  }
  return out;
}
const ver = (v) => v.split('.').map(Number);
const atLeast = (v, min) => { const a = ver(v), b = ver(min); for (let i = 0; i < b.length; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; return true; };

test('every dependency is pinned by sha256 to https sources', () => {
  const e = env();
  for (const n of ['OPENSSL', 'SODIUM', 'EXPAT', 'UNBOUND', 'ZEROMQ', 'BOOST', 'LIBEVENT', 'TOR', 'ZLIB']) {
    assert.match(e[n + '_SHA256'] || '', /^[0-9a-f]{64}$/, n + ' sha256');
    assert.ok(e[n + '_FILE'] && e[n + '_VERSION'], n + ' file/version');
    const urls = (e[n + '_URLS'] || '').split(/\s+/).filter(Boolean);
    assert.ok(urls.length, n + ' urls');
    for (const u of urls) assert.match(u, /^https:\/\//, n + ' ' + u);
  }
});

test('security-relevant versions are current', () => {
  const e = env();
  assert.ok(atLeast(e.OPENSSL_VERSION, '3.5.10') && !e.OPENSSL_VERSION.startsWith('3.0.'), 'OpenSSL on a supported line');
  assert.ok(atLeast(e.SODIUM_VERSION, '1.0.20'), 'libsodium');
  assert.ok(atLeast(e.UNBOUND_VERSION, '1.26.3'), 'unbound');
  assert.ok(atLeast(e.TOR_VERSION, '0.4.9.18'), 'tor');
  assert.ok(atLeast(e.ZLIB_VERSION, '1.4'), 'zlib');
});

test('build image pinned by digest, apt from a snapshot, sources checked before use', () => {
  const e = env();
  assert.match(e.WIN_BUILD_IMAGE, /@sha256:[0-9a-f]{64}$/);
  assert.match(e.WIN_APT_SNAPSHOT, /^\d{8}T\d{6}Z$/);
  const s = read('windows/build_windows.sh');
  assert.ok(!/curl[^\n]*http:\/\//.test(s), 'no plain-http downloads');
  assert.match(s, /sha256sum -c/);
  assert.match(s, /SOURCE_DATE_EPOCH/);
  assert.match(s, /file-prefix-map/);
  assert.ok(!/apt-get install[^]*?lib(ssl|sodium|unbound|zmq3|boost[a-z-]*|expat1|event)-dev/.test(s), 'no system copies of pinned libraries');
});

test('build output and wallet secrets stay out of git', () => {
  const g = read('.gitignore').split('\n');
  for (const l of ['windows/work/', 'app/resources/bin-win/', '*.exe', '*.keys', '.env', '*.pem', 'hs_ed25519_secret_key']) assert.ok(g.includes(l), l);
});

test('electron-builder at 26.18+ with the tar fix', () => {
  const p = JSON.parse(read('app/package.json'));
  assert.ok(atLeast(p.devDependencies['electron-builder'], '26.18.0'));
  const lock = JSON.parse(read('app/package-lock.json'));
  const tar = lock.packages['node_modules/tar'];
  assert.ok(tar && atLeast(tar.version, '8.0.2'), 'tar > 8.0.1');
});
