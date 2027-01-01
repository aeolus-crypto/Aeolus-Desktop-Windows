'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const win32 = require('../src/platform/win32');
const { strongBackend } = require('../src/platform/index');

function fakeSafeStorage(available = true) {
  const k = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => available,
    encryptString(s) {
      const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', k, iv);
      const ct = Buffer.concat([c.update(s, 'utf8'), c.final()]);
      return Buffer.concat([iv, ct, c.getAuthTag()]);
    },
    decryptString(b) {
      const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12)); d.setAuthTag(b.subarray(b.length - 16));
      return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8');
    },
  };
}

function fakeHello(opts = {}) {
  let key = opts.key || null;
  const calls = [];
  const spki = () => key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const run = async (req) => {
    calls.push(req.op);
    if (opts.unsupported) return { s: 'unavailable' };
    if (req.op === 'available') return { s: 'ok' };
    if (opts.status) return { s: opts.status };
    if (req.op === 'create') key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    else if (!key) return { s: 'NotFound' };
    const signer = opts.forger || key.privateKey;
    const sig = crypto.sign('sha256', Buffer.from(req.c, 'base64'), signer);
    return { s: 'ok', pub: spki(), sig: sig.toString('base64') };
  };
  return { run, calls, reset: () => { key = null; }, replace: () => { key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); } };
}

function make(hello, safe = fakeSafeStorage()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aeolus-win-'));
  const app = { getPath: () => dir };
  return { p: win32.create({ app, safeStorage: safe, resourcesBin: dir, runHello: hello.run }), dir };
}

test('windows: DPAPI-backed sealing round-trips and counts as strong storage', () => {
  const { p } = make(fakeHello());
  assert.strictEqual(p.name, 'win32');
  assert.strictEqual(p.secureBackend(), 'dpapi');
  assert.ok(strongBackend('dpapi'));
  const secret = crypto.randomBytes(32);
  const blob = p.seal(secret);
  assert.ok(!blob.includes(secret), 'sealed blob holds the secret in clear');
  assert.deepStrictEqual(Buffer.from(p.unseal(blob)), secret);
});

test('windows: without DPAPI, sealing is refused (never a weak fallback)', () => {
  const { p } = make(fakeHello(), fakeSafeStorage(false));
  assert.strictEqual(p.secureBackend(), 'weak');
  assert.ok(!strongBackend('weak'));
  assert.throws(() => p.seal(Buffer.alloc(32)), /DPAPI/);
});

test('windows: data stays out of the roaming profile and tor.exe is only the bundled one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(src, /setPath\('userData', path\.join\(process\.env\.LOCALAPPDATA/);
  const { p } = make(fakeHello());
  assert.strictEqual(p.torBinary(), null, 'no tor.exe bundled -> null, never one from PATH');
});

test('windows: PowerShell for Hello is System32\'s, by absolute path', () => {
  const ps = win32.create({ app: { getPath: () => os.tmpdir() }, safeStorage: fakeSafeStorage(), resourcesBin: '' }).helpers.powershell;
  assert.match(ps, /System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
  assert.ok(path.isAbsolute(ps) || /^[A-Za-z]:\\/.test(ps));
  assert.ok(win32.HELLO_PS.includes("'" + win32.CRED_NAME + "'"), 'credential name interpolated into the script');
  assert.ok(!/\$\{/.test(win32.HELLO_PS), 'no unreplaced template placeholders in the script');
});

test('windows hello: first use enrols a key, later unlocks need a valid signature by that key', async () => {
  const h = fakeHello();
  const { p } = make(h);
  assert.strictEqual(p.biometric.name, 'Windows Hello');
  assert.strictEqual(await p.biometric.verify('x'), 'unavailable', 'before refresh nothing is offered');
  assert.strictEqual(await p.biometric.refresh(), true);
  assert.strictEqual(await p.biometric.enroll(), 'ok');
  assert.deepStrictEqual(h.calls.slice(-1), ['create']);
  assert.strictEqual(await p.biometric.verify('Unlock'), 'ok');
  assert.deepStrictEqual(h.calls.slice(-1), ['sign']);
});

test('windows hello: a signature by another key, or a replaced Hello key, is not accepted', async () => {
  const h = fakeHello();
  const { p } = make(h);
  await p.biometric.refresh();
  assert.strictEqual(await p.biometric.enroll(), 'ok');
  h.replace();
  assert.strictEqual(await p.biometric.verify('unlock'), 'invalidated');
  assert.strictEqual(await p.biometric.enroll(), 'ok', 'Hello can be turned on again after a reset');
  assert.strictEqual(await p.biometric.verify('unlock'), 'ok');
  fs.rmSync(path.join(p.paths.data, 'secure', 'hello.key'));
  assert.strictEqual(await p.biometric.verify('unlock'), 'invalidated', 'an unlock never enrolls a new key');
  assert.notStrictEqual(h.calls.at(-1), 'create');
});

test('windows hello: cancel, missing key, locked device and no hardware map to the interface words', async () => {
  assert.strictEqual(win32.mapStatus('UserCanceled'), 'cancelled');
  assert.strictEqual(win32.mapStatus('UserPrefersPassword'), 'cancelled');
  assert.strictEqual(win32.mapStatus('NotFound'), 'invalidated');
  assert.strictEqual(win32.mapStatus('SecurityDeviceLocked'), 'failed');
  assert.strictEqual(win32.mapStatus('error'), 'failed');
  const { p } = make(fakeHello({ unsupported: true }));
  assert.strictEqual(await p.biometric.refresh(), false);
  assert.strictEqual(p.biometric.available(), false);
  const c = make(fakeHello({ status: 'UserCanceled' }));
  await c.p.biometric.refresh();
  assert.strictEqual(await c.p.biometric.enroll(), 'cancelled');
});

test('windows hello: the script has no timer callback, which would end PowerShell while the prompt is open', () => {
  assert.doesNotMatch(win32.HELLO_PS, /Threading\.Timer/);
  assert.strictEqual(win32.HELLO_PS.match(/ -Raise$|\) \$RT -Raise/gm).length, 3);
});

test('windows hello: a forged signature over the challenge fails', async () => {
  const good = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const bad = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = good.publicKey.export({ type: 'spki', format: 'der' });
  const ch = crypto.randomBytes(32);
  assert.ok(win32.verifySignature(spki, ch, crypto.sign('sha256', ch, good.privateKey)));
  assert.ok(!win32.verifySignature(spki, ch, crypto.sign('sha256', ch, bad.privateKey)));
  assert.ok(!win32.verifySignature(spki, crypto.randomBytes(32), crypto.sign('sha256', ch, good.privateKey)));
  assert.ok(!win32.verifySignature(Buffer.from('junk'), ch, Buffer.alloc(256)));
  let impl = fakeHello().run;
  const { p } = make({ run: (req) => impl(req) });
  await p.biometric.refresh();
  assert.strictEqual(await p.biometric.enroll(), 'ok');
  let enrolled = null;
  impl = async (req) => {
    if (req.op === 'available') return { s: 'ok' };
    return { s: 'ok', pub: enrolled, sig: crypto.sign('sha256', Buffer.from(req.c, 'base64'), bad.privateKey).toString('base64') };
  };
  enrolled = Buffer.from(p.unseal(fs.readFileSync(path.join(p.paths.data, 'secure', 'hello.key')))).toString('base64');
  assert.strictEqual(await p.biometric.verify('unlock'), 'failed');
});

test('a wallet file held for a moment by another program is waited out, other storage errors and sends are not', async () => {
  const { WalletPlugin } = require('../src/main/wallet');
  const held = 'wallet file: in use (os error 32)';
  const run = async (m, message, times) => {
    let calls = 0;
    const engine = Object.assign(new EventEmitter(), { call: async () => { if (calls++ < times) throw Object.assign(new Error(message), { code: 10 }); return calls; } });
    const w = new WalletPlugin({ engine, auth: { s: {} }, vault: { get: () => null }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'held-')), log() {} });
    Object.assign(w, { open: true, retryMs: 1 });
    return { r: await w._call(m).catch((e) => e.message), calls };
  };
  for (const m of ['coins', 'prepare_combine', 'abandon']) assert.deepStrictEqual(await run(m, held, 3), { r: 4, calls: 4 });
  assert.deepStrictEqual(await run('abandon', held, 9), { r: held, calls: 4 });
  for (const m of ['relay_prepared', 'prepare_txs']) assert.deepStrictEqual(await run(m, held, 1), { r: held, calls: 1 });
  assert.strictEqual((await run('abandon', 'wallet file: disk full (os error 112)', 1)).calls, 1);
});

test('windows packaging: per-user NSIS installer named Aeolus Wallet v1.4.2', () => {
  const pkg = require('../package.json');
  const b = pkg.build;
  assert.strictEqual(b.productName, 'Aeolus Wallet');
  assert.strictEqual(b.nsis.perMachine, false);
  assert.strictEqual(b.nsis.allowElevation, false);
  assert.strictEqual(b.nsis.deleteAppDataOnUninstall, false, 'uninstall must not delete the wallet');
  assert.match(b.nsis.artifactName, /^Aeolus-Wallet-v1\.4\.2-Setup-x64\.exe$/);
  assert.strictEqual(b.nsis.uninstallDisplayName, 'Aeolus Wallet v1.4.2');
  const from = b.win.extraResources.map((r) => r.from);
  assert.deepStrictEqual(from, ['resources/bin-win']);
  assert.deepStrictEqual(b.win.extraResources[0].filter.sort(), ['BUILDINFO', 'aeolus-engine.exe', 'tor.exe']);
  for (const k of ['runAsNode', 'enableNodeOptionsEnvironmentVariable', 'enableNodeCliInspectArguments']) assert.strictEqual(b.electronFuses[k], false, k);
  for (const k of ['enableEmbeddedAsarIntegrityValidation', 'onlyLoadAppFromAsar', 'enableCookieEncryption']) assert.strictEqual(b.electronFuses[k], true, k);
  const html = fs.readFileSync(path.join(__dirname, '..', 'www', 'index.html'), 'utf8');
  assert.match(html, /Aeolus Wallet v1\.4\.2/);
  assert.ok(!/Aeolus Desktop/.test(html), 'old name still shown in the page');
});

test('one version everywhere, and the release workflow takes it from package.json', () => {
  const root = path.join(__dirname, '..', '..');
  const v = require('../package.json').version;
  const lock = require('../package-lock.json');
  assert.deepStrictEqual([lock.version, lock.packages[''].version], [v, v]);
  for (const f of ['README.md', 'build-windows.ps1', '.github/release-notes.md', 'windows/sign-aeolus-windows.ps1', 'app/package.json', 'app/www/index.html', 'app/www/desktop/desktop.js']) {
    const found = fs.readFileSync(path.join(root, f), 'utf8').match(/(Aeolus[- ]Wallet[^\n]{0,20}? ?-?v|VER = 'v|class="s">v)\d+\.\d+\.\d+/g) || [];
    assert.ok(found.length, f);
    for (const x of found) assert.ok(x.endsWith('v' + v), f + ': ' + x);
  }
  for (const f of ['build.yml', 'release.yml']) assert.doesNotMatch(fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8'), /v\d+\.\d+\.\d+/, f);
  const on = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8').match(/^on:\n([^]*?)^\S/m)[1];
  assert.strictEqual(on.trim(), 'workflow_dispatch:');
});

const osw = require('../src/core/oswords');
test('windows page: DPAPI counts as protected storage, so the page does not block the wallet', () => {
  const w = make({ run: async () => ({ s: 'unavailable' }) }).p;
  assert.strictEqual(w.secureBackend(), 'dpapi');
  for (const b of ['keyring', 'dpapi', 'tpm', 'secure-enclave', 'weak', '', undefined]) assert.strictEqual(osw.keysProtected(b), strongBackend(b), String(b));
  assert.ok(osw.keysProtected(w.secureBackend()));
  assert.ok(!osw.keysProtected('weak'));
  const js = fs.readFileSync(path.join(__dirname, '..', 'www', 'desktop', 'desktop.js'), 'utf8');
  assert.ok(!/[=!]==? *'(keyring|dpapi)'/.test(js), 'desktop.js compares the key storage name itself');
  assert.match(js, /classList\.toggle\('on', !window\.AeolusOS\.keysProtected\(state\)\)/);
});

test('windows page: Windows wording, no Linux instructions', () => {
  const win = Object.values(osw.words).join(' ');
  assert.ok(!/apt |gnome|kwallet|keyring|libsecret|package/i.test(win), win);
  assert.strictEqual(osw.say('Unlock with your fingerprint?'), 'Unlock with Windows Hello?');
  assert.strictEqual(osw.say('PIN or passphrase once, a fingerprint is not enough'), 'PIN or passphrase once, Windows Hello is not enough');
  assert.ok(!/keyring|phone/.test(osw.say('Secure storage is not available — check your keyring and try again')));
});

const WIN = process.env.AEOLUS_WIN_DIR;
test('windows binary: fuses read from Aeolus Wallet.exe', { skip: !WIN && 'set AEOLUS_WIN_DIR=<win-unpacked>' }, async () => {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const w = await getCurrentFuseWire(path.join(WIN, 'Aeolus Wallet.exe'));
  const on = (o) => w[o] === 49;
  assert.ok(!on(FuseV1Options.RunAsNode), 'RunAsNode');
  assert.ok(!on(FuseV1Options.EnableNodeOptionsEnvironmentVariable), 'NODE_OPTIONS');
  assert.ok(!on(FuseV1Options.EnableNodeCliInspectArguments), 'inspect');
  assert.ok(on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation), 'asar integrity');
  assert.ok(on(FuseV1Options.OnlyLoadAppFromAsar), 'asar only');
  assert.ok(on(FuseV1Options.EnableCookieEncryption), 'cookie encryption');
});

test('windows binary: engine and tor are ASLR + DEP PE32+ files that import only Windows DLLs', { skip: !WIN && 'set AEOLUS_WIN_DIR=<win-unpacked>' }, () => {
  const { readPe } = require('../../windows/pe');
  for (const f of ['aeolus-engine.exe', 'tor.exe']) {
    const pe = readPe(fs.readFileSync(path.join(WIN, 'resources', 'bin', f)));
    assert.strictEqual(pe.machine, 0x8664, f + ' x64');
    assert.ok(pe.dynamicBase && pe.nxCompat && pe.highEntropyVa, f + ' ASLR/DEP flags ' + JSON.stringify(pe));
    const bad = pe.imports.filter((d) => !/^(kernel32|user32|advapi32|ws2_32|mswsock|iphlpapi|crypt32|bcrypt|bcryptprimitives|shell32|ole32|oleaut32|shlwapi|msvcrt|ucrtbase|api-ms-win-.*|gdi32|rpcrt4|userenv|psapi|secur32|dnsapi|ntdll|setupapi|hid|wer)\.dll$/i.test(d));
    assert.deepStrictEqual(bad, [], f + ' imports non-system DLLs');
  }
});

test('windows binary: the engine keeps a wallet in a folder with other letters, also through a junction', { skip: !WIN && 'set AEOLUS_WIN_DIR=<win-unpacked>', timeout: 120_000 }, async (t) => {
  const { Engine } = require('../src/main/engine');
  const e = new Engine(path.join(WIN, 'resources', 'bin', 'aeolus-engine.exe'));
  t.after(() => e.stop());
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aeo-')), 'J\u00fcrgen \u65e5\u672c \u0416');
  fs.mkdirSync(dir);
  assert.strictEqual((await e.call('version')).version, 'zephyr-wallet-ffi 0.9.5');
  assert.deepStrictEqual(await e.call('selftest'), { ok: true });
  assert.ok(Object.entries(e.sandbox).every(([k, v]) => v === (k !== 'dumpable')), JSON.stringify(e.sandbox));
  const keys = await e.call('keys', { file: path.join(dir, 'k'), password: 'k' });
  const link = dir + ' link';
  fs.symlinkSync(dir, link, 'junction');
  const w = { file: path.join(link, 'w'), password: 'p' };
  await e.call('create', { ...w, mnemonic: keys.mnemonic, restoreHeight: 900000 });
  assert.strictEqual((await e.call('info')).address, keys.address);
  await e.call('close');
  await assert.rejects(e.call('open', { ...w, password: 'x' }), (x) => x.code === 9);
  await e.call('open', w);
  assert.strictEqual((await e.call('node')).restoreHeight, 900000);
  assert.ok(fs.existsSync(path.join(dir, 'w')));
});

test('windows binary: Windows holds the engine to its limits', { skip: !WIN && 'set AEOLUS_WIN_DIR=<win-unpacked>', timeout: 120_000 }, async (t) => {
  const { Engine } = require('../src/main/engine');
  const e = new Engine(path.join(WIN, 'resources', 'bin', 'aeolus-engine.exe'));
  t.after(() => e.stop());
  await e.start();
  const ps = "$m = Get-ProcessMitigation -Id " + e.proc.pid + "; @($m.ChildProcess.DisallowChildProcessCreation, $m.ImageLoad.BlockRemoteImageLoads, " +
    "$m.ImageLoad.BlockLowLabelImageLoads, $m.ExtensionPoint.DisableExtensionPoints, $m.StrictHandle.Enable, $m.Dep.Enable, $m.Aslr.HighEntropy) -join ' '";
  const out = require('child_process').execFileSync(win32.create({ app: { getPath: () => os.tmpdir() }, safeStorage: fakeSafeStorage(), resourcesBin: '' }).helpers.powershell,
    ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  assert.strictEqual(out.trim(), 'ON ON ON ON ON ON ON');
});
