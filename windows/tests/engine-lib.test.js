'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { readPe } = require('../pe');

const EXE = process.env.AEOLUS_FFI_TEST;
const opt = { skip: !EXE && 'set AEOLUS_FFI_TEST=<ffi-lines.exe>', timeout: 120_000 };
const SEED_HEIGHT = 900000;

async function engine() {
  const p = spawn(EXE, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  const next = async () => { const r = await lines.next(); if (r.done) throw new Error('engine ended'); return r.value; };
  const version = await next();
  const raw = async (m, a = {}) => { p.stdin.write(m + '\t' + JSON.stringify(a) + '\n'); return JSON.parse(await next()); };
  const call = async (m, a) => { const r = await raw(m, a); assert.ok(r.ok, m + ': ' + JSON.stringify(r.error)); return r.result; };
  const code = async (m, a) => { const r = await raw(m, a); assert.strictEqual(r.ok, false, m + ' should fail'); return r.error.code; };
  const ended = new Promise((r) => p.on('exit', r));
  return { p, version, call, code, end: () => { p.stdin.end(); return ended; }, kill: () => { p.kill('SIGKILL'); return ended; } };
}
const folder = () => {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aeo-')), 'Jürgen Łukasz 日本 Ж', 'Aeolus Desktop');
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const cfg = (f) => ({ network: 'mainnet', wallet_path: f });

test('library: version', opt, async () => {
  const e = await engine();
  assert.strictEqual(e.version, '0.9.5');
  assert.strictEqual((await e.call('get_version')).schema_version, 1);
  await e.end();
});

test('library: create, wrong password, reopen and restore in a folder with other letters', opt, async () => {
  const d = folder(), f = path.join(d, 'a.wallet'), g = path.join(d, 'b.wallet');
  const e = await engine();
  const made = await e.call('create', { config: cfg(f), password: 'pässword 1', restore_height: SEED_HEIGHT });
  assert.strictEqual(made.mnemonic.split(' ').length, 25);
  await e.call('close');
  assert.ok(fs.existsSync(f));
  assert.strictEqual(await e.code('open', { config: cfg(f), password: 'wrong' }), 9);
  const again = await e.call('open', { config: cfg(f), password: 'pässword 1' });
  assert.strictEqual(again.primary_address, made.primary_address);
  assert.strictEqual(again.restore_height, SEED_HEIGHT);
  await e.call('close');
  assert.strictEqual(await e.code('restore', { config: cfg(f), password: 'x', mnemonic: made.mnemonic, restore_height: 1 }), 7, 'never over an existing file');
  const back = await e.call('restore', { config: cfg(g), password: 'y', mnemonic: made.mnemonic, restore_height: 1 });
  assert.strictEqual(back.primary_address, made.primary_address);
  await e.end();
});

test('library: one process at a time, and a killed one leaves the wallet usable', opt, async () => {
  const f = path.join(folder(), 'w.wallet');
  const a = await engine(), b = await engine();
  await a.call('create', { config: cfg(f), password: 'p', restore_height: SEED_HEIGHT });
  assert.strictEqual(await b.code('open', { config: cfg(f), password: 'p' }), 10);
  await a.call('set_app_data', { key: 'k', value: 'saved' });
  await a.kill();
  await b.call('open', { config: cfg(f), password: 'p' });
  assert.strictEqual((await b.call('get_app_data', { key: 'k' })).value, 'saved');
  await b.end();
});

test('library: a file another program holds open makes the save fail cleanly or go through', opt, async () => {
  const f = path.join(folder(), 'w.wallet');
  const e = await engine();
  await e.call('create', { config: cfg(f), password: 'p', restore_height: SEED_HEIGHT });
  await e.call('set_app_data', { key: 'k', value: 'one' });
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command',
    '$s=[IO.File]::Open([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + Buffer.from(f).toString('base64') +
    '")),"Open","Read","Read"); [Console]::Out.WriteLine("held"); $null=[Console]::In.ReadLine(); $s.Close()'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const over = new Promise((r) => ps.on('exit', r));
  await new Promise((r, j) => { ps.stdout.once('data', r); ps.once('exit', () => j(new Error('no lock'))); });
  assert.strictEqual(await e.code('set_app_data', { key: 'k', value: 'two' }), 10);
  assert.strictEqual((await e.call('get_app_data', { key: 'k' })).value, 'one');
  ps.stdin.end('\n');
  await over;
  await e.call('set_app_data', { key: 'k', value: 'three' });
  await e.kill();
  const b = await engine();
  await b.call('open', { config: cfg(f), password: 'p' });
  assert.strictEqual((await b.call('get_app_data', { key: 'k' })).value, 'three');
  await b.end();
});

test('library: linked into one x64 file with ASLR and DEP that imports only Windows DLLs', opt, () => {
  const pe = readPe(fs.readFileSync(EXE));
  assert.strictEqual(pe.machine, 0x8664);
  assert.ok(pe.dynamicBase && pe.nxCompat && pe.highEntropyVa, JSON.stringify(pe));
  console.log('control flow guard: ' + pe.guardCf + ', imports: ' + pe.imports.join(' '));
  assert.ok(!pe.imports.some((d) => /zephyr|gcc|stdc|pthread|unwind/.test(d)), pe.imports.join(' '));
});
