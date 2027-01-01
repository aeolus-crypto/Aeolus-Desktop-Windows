'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const h = require('./harness');

const { COIN, PIN } = h;
const skip = !(h.NODE_BIN && h.ENGINE) && 'needs ZEPHYRD_RS_BIN and AEOLUS_TEST_ENGINE';
const sum = (b, a) => BigInt(b.total[a]);
const free = (b, a) => BigInt(b.unlocked[a]);
const view = (txs) => txs.map((t) => [t.hash, t.height, t.confirmed, t.failed, t.out ? [t.out.asset, t.out.amount, !!t.out.self] : null, t.in.map((x) => x.asset + x.amount)]);

function netstat(pid, saw) {
  let on = true;
  const { execFile } = require('child_process');
  const loop = (async () => {
    while (on) {
      const out = await new Promise((r) => execFile('netstat', ['-ano'], { maxBuffer: 1 << 24 }, (e, o) => r(o || '')));
      for (const l of out.split('\n')) {
        const c = l.trim().split(/\s+/);
        if (c[c.length - 1] !== String(pid)) continue;
        saw();
        assert.match(c[1] + ' ' + c[2], /^127\.0\.0\.1:\d+ 127\.0\.0\.1:\d+$/);
      }
    }
  })();
  loop.catch(() => {});
  return { stop: () => { on = false; return loop; } };
}

const hold = (file) => new Promise((res, rej) => {
  const f = Buffer.from(file).toString('base64');
  const p = require('child_process').spawn('powershell.exe', ['-NoProfile', '-Command', '$s=[IO.File]::Open([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + f +
    '")),"Open","Read","Read"); [Console]::Out.WriteLine("held"); $null=[Console]::In.ReadLine(); $s.Close()'], { stdio: ['pipe', 'pipe', 'inherit'] });
  p.stdout.once('data', () => res(() => new Promise((r) => { p.on('exit', r); p.stdin.end('\n'); })));
  p.once('exit', () => rej(new Error('not held')));
});
const holdFor = async (file, ms) => { const free = await hold(file); setTimeout(free, ms); };
const isRelay = (p) => /send_?raw_?transaction/.test(p);
const refusal = { body: Buffer.from(JSON.stringify({ status: 'Failed', reason: 'tx sanity check failed', sanity_check_failed: true, not_relayed: false })) };

test('the whole wallet on a private stagenet', { skip, timeout: 1_500_000 }, async (t) => {
  const node = await h.startNode(), front = await h.startFront(node.port);
  const apps = [];
  const start = (o) => { const a = h.startApp(front, o); apps.push(a); return a; };
  t.after(() => { for (const a of apps) a.kill(); front.stop(); node.stop(); });
  const a = start(), b = start();
  const sync = async (x) => { const r = await x.w.sync(); assert.strictEqual(r.unfinished, false, JSON.stringify(r)); return r; };
  const settle = async (x) => { await node.mine(12); await sync(x); };
  let A, B;

  await t.test('create, open, first sync', async () => {
    await node.mine(160);
    A = await a.w.createKeys(); B = await b.w.createKeys();
    assert.strictEqual(A.mnemonic.split(' ').length, 25);
    assert.deepStrictEqual(await a.w.restoreKeys({ phrase: A.mnemonic }), A);
    assert.ok(!fs.readdirSync(a.w.dir).some((n) => n.startsWith('keys-')), 'no key files left');
    for (const [x, K] of [[a, A], [b, B]]) {
      assert.ok(x.w.enrollSendPin({ pin: PIN }).ok);
      const o = await x.open(K.mnemonic, 0, K.address);
      assert.deepStrictEqual([o.address, o.viewKey, o.viewOnly], [K.address, K.viewKey, false]);
      await assert.rejects(x.send('ZPH', B.address, 1), /still being scanned/);
      await sync(x);
      assert.strictEqual(sum(await x.w.getBalances(), 'ZPH'), 0n);
    }
    assert.ok([...a.gateway.status.values()].every((s) => s.secure === 'pinned'), 'through the gateway, TLS with a pinned key');
  });

  await t.test('receive, also at a subaddress', async () => {
    const s = await a.w.createSubaddress({ label: 'one', minCount: 1 });
    assert.strictEqual(s.index, 1);
    a.news.length = 0;
    await node.pay(A.address, 'ZPH', 50n * COIN); await node.pay(s.address, 'ZPH', 7n * COIN);
    await settle(a);
    const bal = await a.w.getBalances();
    assert.deepStrictEqual([sum(bal, 'ZPH'), free(bal, 'ZPH')], [57n * COIN, 57n * COIN]);
    assert.strictEqual(a.news.filter((e) => e.type === 'outputReceived' && !e.quiet).length, 2);
    assert.strictEqual(a.events.filter((e) => e.type === 'balancesChanged' && e.a3 === 'ZPH').pop().a1, String(57n * COIN));
  });

  await t.test('send, history, sweep', async () => {
    a.news.length = 0;
    const p = await a.send('ZPH', B.address, 3n * COIN);
    assert.deepStrictEqual([p.amount, p.count, p.txs.length], [String(3n * COIN), 1, 1]);
    const pend = (await a.w.getTxHistory()).txs.find((x) => x.hash === p.txs[0].hash);
    assert.deepStrictEqual([pend.inPool, pend.confirmed, pend.out.amount], [true, false, p.amount]);
    assert.strictEqual(sum(await a.w.getBalances(), 'ZPH'), 54n * COIN - BigInt(p.fee), 'change is counted at once');
    await settle(a); await sync(b);
    assert.strictEqual(a.news.filter((e) => e.type === 'outputReceived').length, 0, 'change is no payment');
    assert.strictEqual(sum(await a.w.getBalances(), 'ZPH'), 54n * COIN - BigInt(p.fee));
    assert.strictEqual(sum(await b.w.getBalances(), 'ZPH'), 3n * COIN);
    const s = await b.send('ZPH', A.address, 0, { sweep: true });
    assert.strictEqual(BigInt(s.amount) + BigInt(s.fee), 3n * COIN);
    await settle(b); await sync(a);
    assert.strictEqual(sum(await b.w.getBalances(), 'ZPH'), 0n);
    await assert.rejects(b.send('ZPH', A.address, COIN), /insufficient funds/);
    await assert.rejects(a.send('ZPH', 'garbage', COIN));
  });

  await t.test('swap ZPH to ZRS, ZSD and ZYS and back', async () => {
    const third = (await b.w.createKeys()).address;
    while (await node.height() < 700) await node.mine(20);
    let zrs;
    for (let i = 0; !zrs; i++) {
      await sync(a);
      try { zrs = await a.send('ZPH', A.address, 10n * COIN, { dst: 'ZRS' }); } catch (e) { if (i > 80) throw e; await node.mine(1); }
    }
    assert.ok(BigInt(zrs.minted) > 0n);
    assert.strictEqual(sum(await a.w.getBalances(), 'ZRS'), BigInt(zrs.minted), 'on its way, already counted');
    for (const s of ['ZRS', 'ZSD', 'ZYS']) await node.pay(third, s, COIN / 10n);
    await settle(a);
    assert.strictEqual(free(await a.w.getBalances(), 'ZRS'), BigInt(zrs.minted));
    for (const [from, to, amount] of [['ZPH', 'ZSD', 4n * COIN], ['ZSD', 'ZYS', COIN], ['ZYS', 'ZSD', COIN / 5n], ['ZSD', 'ZPH', COIN / 2n]]) {
      const before = await a.w.getBalances();
      const p = await a.send(from, A.address, amount, { dst: to });
      await settle(a);
      const after = await a.w.getBalances();
      assert.strictEqual(sum(before, from) - sum(after, from), amount + BigInt(p.fee), from + ' to ' + to);
      assert.strictEqual(sum(after, to) - sum(before, to), BigInt(p.minted), from + ' to ' + to);
      const row = (await a.w.getTxHistory()).txs.find((x) => x.hash === p.txs[0].hash && x.out);
      assert.deepStrictEqual([row.out.asset, row.in[0].asset, row.in[0].amount], [from, to, p.minted]);
    }
    const sub = (await a.w.createSubaddress({ label: '' })).address;
    for (const to of [sub, B.address]) {
      const before = sum(await a.w.getBalances(), 'ZSD'), p = await a.send('ZPH', to, COIN, { dst: 'ZSD' });
      await settle(a);
      assert.strictEqual(sum(await a.w.getBalances(), 'ZSD') - before, to === sub ? BigInt(p.minted) : 0n);
    }
    const r = await a.w.getReserveInfo();
    assert.ok(Number(r.reserveRatio) > 1 && r.hfVersion === 11, JSON.stringify(r));
  });

  await t.test('combine: a node that refuses big batches gets smaller ones, big coins stay', async () => {
    for (let i = 0; i < 12; i++) await node.pay(B.address, 'ZPH', COIN + BigInt(i));
    await settle(b);
    const before = sum(await b.w.getBalances(), 'ZPH');
    let tries = 0;
    front.hook = (p) => (/send_?raw_?transaction/.test(p) && ++tries <= 2
      ? { body: Buffer.from(JSON.stringify({ status: 'Failed', reason: 'tx sanity check failed', sanity_check_failed: true, not_relayed: false })) } : null);
    const { review, end } = await b.combine('ZPH');
    front.hook = null;
    assert.strictEqual(review.inputs, 12);
    assert.deepStrictEqual([end.state, end.joined, end.refusals, end.sent], ['done', 12, 2, 4], JSON.stringify(end) + b.logs.slice(-9).join('\n'));
    assert.strictEqual(sum(await b.w.getBalances(), 'ZPH'), before - BigInt(end.fees), 'combined coins stay in the total');
    await settle(b);
    const bal = await b.w.getBalances();
    assert.deepStrictEqual([sum(bal, 'ZPH'), free(bal, 'ZPH')], [before - BigInt(end.fees), before - BigInt(end.fees)]);
    const rows = (await b.w.getTxHistory()).txs.filter((x) => end.hashes.includes(x.hash) && x.out);
    assert.ok(rows.length === 4 && rows.every((x) => x.out.self && !x.failed), JSON.stringify(rows));
    assert.strictEqual((await b.w.getTxHistory()).txs.filter((x) => x.failed).length, 2, 'refused ones are listed as failed');
  });

  await t.test('combine: hundreds of mined coins and five big ones, locked while the first batch is made', async (x) => {
    const c = start(), C = await c.w.createKeys();
    assert.ok(c.w.enrollSendPin({ pin: PIN }).ok);
    await c.open(C.mnemonic, await node.height(), C.address);
    await node.rpc('generateblocks', { amount_of_blocks: 420, wallet_address: C.address });
    await node.mine(70);
    await sync(c);
    const coins = async () => (await c.engine.call('coins', { asset: 'ZPH' })).amounts.map(BigInt);
    const one = (await coins())[0];
    for (const n of [10n, 11n, 30n, 31n, 32n]) await c.send('ZPH', C.address, n * one);
    await settle(c);
    const all = await coins(), before = sum(await c.w.getBalances(), 'ZPH');
    const many = all.length - 3, left = many - 260;
    assert.ok(many > 270 && left <= 120 && all[4] >= 10n * one && all[5] < 2n * one, all.length + ' coins, biggest ' + all.slice(0, 6));
    const prepare = () => c.w.prepareCombine({ asset: 'ZPH', nodeUrl: h.NODE_URL });
    const at = [Date.now()];
    let review = prepare();
    await c.w.lock();
    review = await review;
    at.push(Date.now());
    assert.deepStrictEqual([review.inputs, review.coins, review.batches], [20, many, 4]);
    await assert.rejects(c.w.startCombine({ token: review.token }), /locked/);
    assert.ok((await c.w.unlock({ pin: PIN })).ok);
    assert.strictEqual((await c.open('', 0, C.address)).address, C.address);
    if (process.platform === 'win32') {
      await holdFor(c.w.walletFile, 2500);
      review = await prepare();
      assert.ok(c.logs.some((l) => /wallet file busy/.test(l)), 'the file was held');
      assert.strictEqual(review.inputs, 20);
    }
    const sent = [Date.now()];
    front.hook = (p) => { if (isRelay(p)) sent.push(Date.now()); return null; };
    const run = await c.startCombine(review.token);
    await c.w.lock();
    const end = await run.end;
    front.hook = null;
    x.diagnostic(all.length + ' coins, ready to confirm after ' + (at[1] - at[0]) + ' ms, then a batch sent after ' + sent.slice(1).map((m, i) => m - sent[i]).join(', ') + ' ms');
    assert.deepStrictEqual([end.state, end.sent, end.joined, end.unsure, end.refusals], ['done', 4, many, 0, 0], JSON.stringify(end) + c.logs.slice(-9).join('\n'));
    assert.deepStrictEqual(Object.values(end.parts), [20, 120, 120, left]);
    await settle(c);
    const now = await coins(), bal = await c.w.getBalances();
    assert.strictEqual(now.length, 3 + 4 + 3, 'the three biggest, a joined coin for each batch, and the change of the first three');
    assert.ok(all.slice(0, 3).every((n) => now.includes(n)), 'the three biggest are untouched');
    assert.deepStrictEqual([sum(bal, 'ZPH'), free(bal, 'ZPH')], [before - BigInt(end.fees), before - BigInt(end.fees)]);
    await c.quit();
  });

  await t.test('combine: a batch with a lost answer is counted as unsure and never sent again', async () => {
    for (let i = 0; i < 4; i++) await node.pay(B.address, 'ZPH', COIN);
    await settle(b);
    const before = sum(await b.w.getBalances(), 'ZPH');
    let relays = 0;
    front.hook = async (p, _b, forward) => { if (!/send_?raw_?transaction/.test(p)) return null; relays++; await forward(); return 'drop'; };
    const { review, end } = await b.combine('ZPH');
    front.hook = null;
    assert.deepStrictEqual([end.state, end.joined, end.unsure, relays], ['unsure', 0, 1, 1], JSON.stringify(end));
    await settle(b);
    assert.strictEqual(sum(await b.w.getBalances(), 'ZPH'), before - BigInt(review.fee), 'it was out');
  });

  await t.test('a send with a lost answer is uncertain, and settles by itself', async () => {
    front.hook = async (p, _b, forward) => { if (!/send_?raw_?transaction/.test(p)) return null; await forward(); return 'drop'; };
    await assert.rejects(a.send('ZPH', B.address, COIN), (e) => /^Broadcast status uncertain: .*[0-9a-f]{64}/.test(e.message) && e.code === 16);
    front.hook = null;
    await settle(a); await sync(b);
    assert.ok((await a.w.getTxHistory()).txs.filter((x) => x.out).every((x) => x.confirmed));
  });

  await t.test('a node that hangs up during a sync is tried again', async () => {
    await node.mine(3);
    let n = 0;
    front.hook = (p) => (/blocks/.test(p) && n++ < 1 ? 'drop' : null);
    a.w.retryMs = 10;
    await sync(a);
    front.hook = null;
    assert.ok(n >= 1);
  });

  let balA, histA;
  await t.test('rescan, reopen, and a second copy restored from the seed agree', async () => {
    balA = await a.w.getBalances(); histA = view((await a.w.getTxHistory()).txs);
    a.w.resetMs = 300;
    front.hook = async (p) => { if (/blocks/.test(p)) await h.sleep(900); };
    const r = await a.w.rescanWallet({ height: 200 });
    front.hook = null;
    assert.ok(r.height >= 200 && r.height < await node.height(), 'stopped after the reset: ' + r.height);
    assert.deepStrictEqual(await a.w.getBalances(), { scanning: true });
    await assert.rejects(a.send('ZPH', B.address, COIN), /still being scanned/);
    await sync(a);
    assert.deepStrictEqual(await a.w.getBalances(), balA);
    assert.deepStrictEqual(view((await a.w.getTxHistory()).txs), histA);
    await a.quit();
    const a2 = start({ dir: a.dir });
    assert.strictEqual((await a2.w.unlock({ pin: '111222' })).ok, false);
    await assert.rejects(a2.open(A.mnemonic, 0, A.address), /locked/);
    assert.ok((await a2.w.unlock({ pin: PIN })).ok);
    await a2.open('', 0, A.address);
    assert.deepStrictEqual(await a2.w.getBalances(), balA, 'without a sync');
    const c = start();
    assert.ok(c.w.enrollSendPin({ pin: PIN }).ok);
    await c.open(A.mnemonic, 0, A.address, { subaddresses: 2 });
    await sync(c);
    assert.deepStrictEqual(await c.w.getBalances(), balA);
    const seen = (v) => v.filter((x) => !x[3]).map((x) => JSON.stringify(x)).sort();
    assert.deepStrictEqual(seen(view((await c.w.getTxHistory()).txs)), seen(histA));
    Object.assign(a, a2);
  });

  await t.test('a second instance on the same files is refused and harms nothing', async () => {
    const x = start({ dir: a.dir });
    assert.ok((await x.w.unlock({ pin: PIN })).ok);
    await assert.rejects(x.open(A.mnemonic, 0, A.address), /wallet file/);
    assert.ok(x.w.hasWallet && !fs.existsSync(x.w.walletFile + '.old'));
    await sync(a);
    assert.deepStrictEqual(await a.w.getBalances(), balA);
    await x.quit();
  });

  await t.test('a killed engine and a damaged file both recover', async () => {
    const pid = a.engine.proc.pid;
    process.kill(pid, 'SIGKILL');
    await assert.rejects(a.w.getBalances(), /stopped|No wallet/);
    await a.open(A.mnemonic, 0, A.address);
    assert.deepStrictEqual(await a.w.getBalances(), balA);
    await a.w.closeWallet();
    fs.writeFileSync(a.w.walletFile, 'broken');
    await assert.rejects(a.open('', 0, A.address), /seed phrase|PIN/);
    await a.open(A.mnemonic, 0, A.address, { subaddresses: 2 });
    assert.deepStrictEqual(await a.w.getBalances(), { scanning: true });
    await sync(a);
    assert.deepStrictEqual(await a.w.getBalances(), balA);
  });

  await t.test('All traffic over Tor: the engine only talks to the local gateway, and the gateway only to Tor', async () => {
    const asked = [];
    const socks = net.createServer((s) => {
      s.once('data', () => { s.write(Buffer.from([5, 0])); s.once('data', (d) => {
        asked.push(d.subarray(5, 5 + d[4]).toString());
        const u = net.connect(front.port, '127.0.0.1', () => { s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); s.pipe(u).pipe(s); });
        u.on('error', () => s.destroy()); s.on('error', () => u.destroy());
      }); });
    });
    await new Promise((r) => socks.listen(0, '127.0.0.1', r));
    const { Tor } = require('../../src/core/tor');
    const tor = new Tor({ binary: null, dataDir: h.tmp() });
    tor.ready = async () => { if (!tor.up) throw new Error('Tor is not running'); };
    const x = start({ tor, mode: 'all' });
    assert.ok(x.w.enrollSendPin({ pin: PIN }).ok);
    await x.open(B.mnemonic, 0, B.address);
    x.w.retryMs = 5;
    await assert.rejects(x.w.sync());
    assert.strictEqual(asked.length, 0, 'Tor is down: nothing goes out');
    tor.up = true; tor.socksPort = socks.address().port;
    let seen = 0;
    const watch = process.platform === 'win32' ? netstat(x.engine.proc.pid, () => { seen++; }) : setInterval(() => {
      const inodes = new Set();
      try { for (const f of fs.readdirSync('/proc/' + x.engine.proc.pid + '/fd')) { const m = /socket:\[(\d+)\]/.exec(fs.readlinkSync('/proc/' + x.engine.proc.pid + '/fd/' + f)); if (m) inodes.add(m[1]); } } catch (_) {}
      for (const f of ['tcp', 'tcp6', 'udp', 'udp6']) if (fs.existsSync('/proc/net/' + f)) for (const l of fs.readFileSync('/proc/net/' + f, 'utf8').split('\n')) {
        const c = l.trim().split(/\s+/);
        if (inodes.has(c[9])) { seen++; assert.match(f + c[2], /^tcp0100007F:/); }
      }
    }, 5);
    await sync(x);
    if (process.platform === 'win32') await watch.stop(); else clearInterval(watch);
    assert.ok(seen > 0 && asked.length > 0 && asked.every((n) => n === 'nodes.hashvault.pro'), 'names are resolved by Tor: ' + asked);
    assert.deepStrictEqual(await x.w.getBalances(), await b.w.getBalances());
    socks.close();
  });

  await t.test('a node shorter than the start block never ends the scan, and a rescan has to reach the old height', async () => {
    const x = start(), K = await x.w.createKeys(), tip = await node.height();
    assert.ok(x.w.enrollSendPin({ pin: PIN }).ok);
    await x.open(K.mnemonic, tip + 30, K.address);
    const r = await x.w.sync();
    assert.deepStrictEqual([r.unfinished, r.daemonSynced, r.height], [true, false, tip]);
    await assert.rejects(x.send('ZPH', B.address, COIN), /still being scanned/);
    await node.mine(40);
    await node.pay(K.address, 'ZPH', COIN);
    await node.mine(12);
    await sync(x);
    assert.strictEqual(sum(await x.w.getBalances(), 'ZPH'), COIN);
    const was = await node.height();
    await x.w.rescanWallet({ height: tip });
    assert.strictEqual(x.w.scan.from, was);
    await sync(x);
    assert.strictEqual(sum(await x.w.getBalances(), 'ZPH'), COIN);
    await x.quit();
  });

  await t.test('upgrade: old files stay, and a kill while the wallet is made or scanned loses nothing', async () => {
    const real = path.join(h.tmp(), 'J\u00fcrgen \u65e5\u672c \u0416'), link = path.join(h.tmp(), 'link');
    fs.mkdirSync(real);
    fs.symlinkSync(real, link, 'junction');
    const x = start({ dir: link });
    assert.ok(x.w.enrollSendPin({ pin: PIN }).ok);
    const old = ['keys.bin', 'cache.bin'].map((n) => path.join(x.w.dir, n));
    for (const f of old) fs.writeFileSync(f, 'old');
    const untouched = () => { for (const f of old) assert.strictEqual(fs.readFileSync(f, 'utf8'), 'old'); };
    const extra = { subaddresses: 2 };
    assert.ok(x.w.needsPin);
    for (const ms of [0, 5, 30, 120]) {
      const y = start({ dir: x.dir });
      assert.ok((await y.w.unlock({ pin: PIN })).ok);
      await y.engine.start();
      const made = y.open(A.mnemonic, 0, A.address, extra).catch((e) => e);
      await h.sleep(ms);
      y.engine.proc.kill('SIGKILL');
      await made;
      y.kill();
      untouched();
      assert.ok(!y.w.hasWallet || y.w.scan.hold, 'a new file always comes with the unfinished mark');
    }
    const y = start({ dir: x.dir });
    assert.ok((await y.w.unlock({ pin: PIN })).ok);
    assert.strictEqual((await y.open(A.mnemonic, 0, A.address, extra)).scanning, true);
    const step = y.w._step;
    y.w._step = () => step.call(y.w, 100);
    front.hook = async (p) => { if (/blocks/.test(p)) await h.sleep(300); };
    const run = y.w.sync().catch((e) => e);
    while (!y.events.some((e) => e.type === 'progress')) await h.sleep(20);
    y.engine.proc.kill('SIGKILL');
    await run;
    front.hook = null;
    const z = start({ dir: x.dir });
    assert.ok((await z.w.unlock({ pin: PIN })).ok);
    assert.strictEqual((await z.open(A.mnemonic, 0, A.address, extra)).scanning, true);
    assert.ok((await z.engine.call('node')).height < await node.height(), 'killed in the middle');
    assert.deepStrictEqual(await z.w.getBalances(), { scanning: true });
    await assert.rejects(z.send('ZPH', B.address, COIN), /still being scanned/);
    await sync(z);
    assert.deepStrictEqual(await z.w.getBalances(), balA);
    untouched();
    assert.ok(fs.existsSync(path.join(real, 'zephyr', 'wallet.zph')), 'written through the link');
    await z.quit();
  });

  await t.test('Windows: a wallet file held open by another program', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
    a.w.retryMs = 1000;
    let relays = 0;
    front.hook = (p) => { if (/send_?raw_?transaction/.test(p)) relays++; return null; };
    const before = await a.w.getBalances();
    let free1 = await hold(a.w.walletFile);
    await assert.rejects(a.send('ZPH', B.address, COIN), (e) => e.code === 10);
    assert.strictEqual(relays, 0, 'nothing was sent');
    assert.deepStrictEqual(await a.w.getBalances(), before, 'and no coin is taken');
    await node.mine(3);
    const scan = a.w.sync();
    await h.sleep(1500);
    await free1();
    assert.strictEqual((await scan).unfinished, false);
    assert.ok(a.logs.some((l) => /wallet file busy/.test(l)));
    await a.send('ZPH', B.address, COIN);
    assert.strictEqual(relays, 1);
    front.hook = null;
    free1 = await hold(a.w.walletFile);
    await a.w.closeWallet();
    await free1();
    await a.open('', 0, A.address);
    await settle(a);
    assert.ok((await a.w.getTxHistory()).txs.filter((x) => x.out && !x.failed).every((x) => x.confirmed));
  });

  await t.test('Windows: a wallet file held right after a refused batch still gets its coins freed', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
    for (let i = 0; i < 4; i++) await node.pay(B.address, 'ZPH', COIN);
    await settle(b);
    const before = sum(await b.w.getBalances(), 'ZPH'), from = b.logs.length;
    let tries = 0;
    front.hook = async (p) => {
      if (!isRelay(p) || ++tries > 1) return null;
      await holdFor(b.w.walletFile, 2500);
      return refusal;
    };
    const { end } = await b.combine('ZPH');
    front.hook = null;
    assert.ok(b.logs.slice(from).some((l) => /wallet file busy/.test(l)), 'the file was held');
    assert.deepStrictEqual([end.state, end.refusals, end.unsure], ['done', 1, 0], JSON.stringify(end));
    await settle(b);
    assert.strictEqual(sum(await b.w.getBalances(), 'ZPH'), before - BigInt(end.fees));
  });

  await t.test('deleting the wallet leaves no file', async () => {
    await a.w.wipe();
    assert.deepStrictEqual(fs.readdirSync(a.w.dir), []);
    assert.ok(!path.relative(a.dir, a.w.dir).startsWith('..'));
  });
});
