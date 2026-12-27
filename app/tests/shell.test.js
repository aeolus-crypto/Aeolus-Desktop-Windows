'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('fuses: package.json turns off Node, inspect and NODE_OPTIONS, turns on asar-only and integrity', () => {
  const f = require('../package.json').build.electronFuses;
  assert.ok(f, 'build.electronFuses missing');
  assert.strictEqual(f.runAsNode, false);
  assert.strictEqual(f.enableNodeOptionsEnvironmentVariable, false);
  assert.strictEqual(f.enableNodeCliInspectArguments, false);
  assert.strictEqual(f.enableEmbeddedAsarIntegrityValidation, true);
  assert.strictEqual(f.onlyLoadAppFromAsar, true);
  assert.strictEqual(f.enableCookieEncryption, true);
  assert.strictEqual(f.grantFileProtocolExtraPrivileges, false);
});

function loadMain({ isPackaged, argv }) {
  const Module = require('module');
  const calls = { exit: [], sandbox: 0, handlers: {} };
  const app = {
    isPackaged, setName() {}, setPath() {}, setAppUserModelId() {}, requestSingleInstanceLock: () => true, quit() {},
    exit: (c) => calls.exit.push(c), enableSandbox: () => { calls.sandbox++; },
    commandLine: { hasSwitch: (s) => argv.some((a) => a === '--' + s || a.startsWith('--' + s + '=')) },
    whenReady: () => new Promise(() => {}), on: (ev, fn) => { calls.handlers[ev] = fn; }, getPath: () => '/tmp',
  };
  const fake = {
    app, BrowserWindow: function () {}, ipcMain: { handle() {}, on() {} }, protocol: { registerSchemesAsPrivileged() {} },
    net: {}, session: {}, safeStorage: {}, clipboard: {}, Notification: {}, shell: {}, Menu: {}, nativeImage: {}, powerMonitor: { on() {} },
  };
  const origLoad = Module._load;
  const origExit = process.exit;
  const origArgv = process.argv;
  const mainPath = require.resolve('../src/main/main.js');
  delete require.cache[mainPath];
  Module._load = function (req, ...rest) { return req === 'electron' ? fake : origLoad.call(this, req, ...rest); };
  process.exit = (c) => { calls.exit.push(c); throw Object.assign(new Error('exit'), { isExit: true }); };
  process.argv = ['aeolus-wallet', ...argv];
  const origRes = process.resourcesPath;
  process.resourcesPath = '/tmp/aeolus-test-resources';
  try { require(mainPath); } catch (e) { if (!e.isExit) throw e; } finally {
    Module._load = origLoad; process.exit = origExit; process.argv = origArgv; process.resourcesPath = origRes; delete require.cache[mainPath];
  }
  return calls;
}

test('release build exits when started with remote debugging or inspector switches', () => {
  for (const sw of ['--remote-debugging-port=9222', '--remote-debugging-pipe', '--inspect', '--inspect-brk=9229', '--js-flags=--expose-gc']) {
    const c = loadMain({ isPackaged: true, argv: [sw] });
    assert.ok(c.exit.includes(1), 'did not exit for ' + sw);
  }
});

test('release build starts normally without debugging switches, with every renderer sandboxed', () => {
  const c = loadMain({ isPackaged: true, argv: [] });
  assert.deepStrictEqual(c.exit, []);
  assert.strictEqual(c.sandbox, 1);
  assert.ok(c.handlers['web-contents-created'], 'no web-contents-created guard');
});

test('web-contents-created guard denies popups, webviews and outside navigation', () => {
  const c = loadMain({ isPackaged: true, argv: [] });
  const ev = {}; let openHandler = null;
  const wc = { setWindowOpenHandler: (f) => { openHandler = f; }, on: (n, f) => { ev[n] = f; } };
  c.handlers['web-contents-created']({}, wc);
  assert.deepStrictEqual(openHandler({ url: 'https://example.com' }), { action: 'deny' });
  let prevented = 0; const e = { preventDefault: () => { prevented++; } };
  ev['will-attach-webview'](e);
  ev['will-navigate'](e, 'https://evil.example/');
  ev['will-navigate'](e, 'app://aeolus/index.html');
  assert.strictEqual(prevented, 2);
});

test('app:// addresses only reach files inside the page folder', () => {
  const { pageFile } = require('../src/main/shellguard');
  const { fileURLToPath } = require('url');
  const www = path.join(path.parse(__dirname).root, 'opt', 'aeolus', 'www');
  assert.strictEqual(fileURLToPath(pageFile(www, 'app://aeolus/')), path.join(www, 'index.html'));
  assert.strictEqual(fileURLToPath(pageFile(www, 'app://aeolus/index.html?x=1#y')), path.join(www, 'index.html'));
  assert.strictEqual(fileURLToPath(pageFile(www, 'app://aeolus/desktop/desktop.js')), path.join(www, 'desktop', 'desktop.js'));
  for (const a of ['..%5C..%5Csecret', '%5C..%5C..%5Csecret', '..%5c..%5csecret', 'x%5C..%5C..%5C..%5Csecret', '%00', 'C:%5CWindows%5Cwin.ini', 'C:/Windows/win.ini', 'index.html::$DATA', '%E0%A4%A']) {
    assert.strictEqual(pageFile(www, 'app://aeolus/' + a), null, a);
  }
  assert.strictEqual(pageFile(www, 'app://other/index.html'), null);
  assert.strictEqual(pageFile(www, 'not a url'), null);
  for (const a of ['../../secret', '%2e%2e/%2e%2e/secret', 'a%2F..%2F..%2F..%2Fsecret', '%252e%252e%252fsecret', '..%255Csecret', '%2F%2Fhost/share', 'a%23b', 'a%3Fb']) {
    const f = pageFile(www, 'app://aeolus/' + a);
    if (f !== null) assert.ok(fileURLToPath(new URL(f).href).startsWith(www + path.sep), a + ' -> ' + f);
  }
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /pageFile\(WWW, req\.url\)/);
  assert.ok(!/'file:\/\/'/.test(main), 'main.js builds a file URL itself');
});

test('sleep, lid close and wake-up reach a running combine, and it keeps the PC awake meanwhile', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(src, /'suspend', \(\) => \{ clearTimeout\(wake\); ctx\.wallet\.combine\.sleep\(true\);/);
  assert.match(src, /'resume',[\s\S]{0,120}setTimeout\(\(\) => ctx\.wallet\.combine\.sleep\(false\), 5_000\)/);
  assert.match(src, /keepAwake\(e\.state === 'start' \|\| e\.state === 'batch'\)/);
});
