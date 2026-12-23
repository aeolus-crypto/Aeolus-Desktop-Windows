'use strict';
//  - seal/unseal: Electron safeStorage, which is DPAPI for the signed-in user.
//  - biometric: Windows Hello. 'ok' means Windows signed a fresh random challenge with the app's Hello key
//    and the signature matches the public key stored when Hello was turned on, never just a yes/no callback.
//    Electron has no WinRT access, so the Hello calls run in a short-lived hidden Windows PowerShell.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const CRED_NAME = 'AeolusDesktopWallet';

// Reads one JSON line on stdin:
//   {"op":"available"} | {"op":"create"} | {"op":"sign","c":"<base64 challenge>"}
// and writes one JSON line on stdout: {"s":"<status>", "pub":"<base64 SPKI>", "sig":"<base64>"}.
const HELLO_PS = String.raw`
$ErrorActionPreference = 'Stop'
function Out-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
try {
  $req = [Console]::In.ReadLine() | ConvertFrom-Json
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType = WindowsRuntime]
  $null = [Windows.Security.Cryptography.CryptographicBuffer, Windows.Security.Cryptography, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' } | Select-Object -First 1
  # The Hello dialog can open behind the wallet window, so -Raise brings it forward while waiting. No timer
  # callback: a script block on a thread without a runspace ends PowerShell.
  function Await($op, [Type]$t, [switch]$Raise) {
    $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op))
    while (-not $task.Wait(250)) {
      if ($Raise) {
        $h = [Aeolus.W]::FindWindow('Credential Dialog Xaml Host', $null)
        if ($h -ne [System.IntPtr]::Zero) { $null = [Aeolus.W]::SetForegroundWindow($h) }
      }
    }
    $task.Result
  }
  $KCM = [Windows.Security.Credentials.KeyCredentialManager]
  $ok = Await ($KCM::IsSupportedAsync()) ([bool])
  if ($req.op -eq 'available') { Out-Json @{ s = $(if ($ok) { 'ok' } else { 'unavailable' }) }; exit 0 }
  if (-not $ok) { Out-Json @{ s = 'unavailable' }; exit 0 }
  Add-Type -Namespace Aeolus -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);'
  $RT = [Windows.Security.Credentials.KeyCredentialRetrievalResult]
  if ($req.op -eq 'create') {
    $r = Await ($KCM::RequestCreateAsync('${CRED_NAME}', [Windows.Security.Credentials.KeyCredentialCreationOption]::ReplaceExisting)) $RT -Raise
  } else {
    $r = Await ($KCM::OpenAsync('${CRED_NAME}')) $RT -Raise
  }
  if ($r.Status -ne 'Success') { Out-Json @{ s = [string]$r.Status }; exit 0 }
  $cred = $r.Credential
  $pub = [Windows.Security.Cryptography.CryptographicBuffer]::EncodeToBase64String(
    $cred.RetrievePublicKey([Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType]::X509SubjectPublicKeyInfo))
  $challenge = [Windows.Security.Cryptography.CryptographicBuffer]::DecodeFromBase64String($req.c)
  $sr = Await ($cred.RequestSignAsync($challenge)) ([Windows.Security.Credentials.KeyCredentialOperationResult]) -Raise
  if ($sr.Status -ne 'Success') { Out-Json @{ s = [string]$sr.Status; pub = $pub }; exit 0 }
  Out-Json @{ s = 'ok'; pub = $pub; sig = [Windows.Security.Cryptography.CryptographicBuffer]::EncodeToBase64String($sr.Result) }
} catch {
  Out-Json @{ s = 'error' }
}
`;

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function mapStatus(s) {
  switch (s) {
    case 'ok': return 'ok';
    case 'UserCanceled': case 'UserPrefersPassword': return 'cancelled';
    case 'NotFound': return 'invalidated';
    case 'unavailable': return 'unavailable';
    default: return 'failed';
  }
}

function verifySignature(spkiDer, challenge, sig) {
  try {
    const key = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    return crypto.verify('sha256', challenge, { key, padding: crypto.constants.RSA_PKCS1_PADDING }, sig);
  } catch (_) {
    return false;
  }
}

function create({ app, safeStorage, resourcesBin, runHello }) {
  const data = app.getPath('userData');
  const keyFile = path.join(data, 'secure', 'hello.key');
  let helloSupported = false;
  let current = null;

  const hello = runHello || function (req) {
    return new Promise((resolve) => {
      const script = Buffer.from(HELLO_PS, 'utf16le').toString('base64');
      let p;
      try {
        p = spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-EncodedCommand', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch (_) { return resolve({ s: 'unavailable' }); }
      current = p;
      let out = '';
      const timer = setTimeout(() => { try { p.kill(); } catch (_) {} }, 120_000);
      p.stdout.on('data', (d) => { if (out.length < 64 * 1024) out += d; });
      p.on('error', () => { clearTimeout(timer); if (current === p) current = null; resolve({ s: 'unavailable' }); });
      p.on('exit', (code, sig) => {
        clearTimeout(timer);
        if (current === p) current = null;
        if (sig) return resolve({ s: 'UserCanceled' });
        try {
          const m = JSON.parse(out.trim().split(/\r?\n/).pop());
          resolve(m && typeof m.s === 'string' ? m : { s: 'error' });
        } catch (_) { resolve({ s: 'error' }); }
      });
      p.stdin.end(JSON.stringify(req) + '\n');
    });
  };

  function storedKey() {
    try { return platform.unseal(fs.readFileSync(keyFile)); } catch (_) { return null; }
  }
  function storeKey(spki) {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    const tmp = keyFile + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, platform.seal(spki));
    fs.renameSync(tmp, keyFile);
  }

  const platform = {
    name: 'win32',

    paths: {
      data,
      tor: path.join(data, 'tor'),
    },

    torBinary() {
      const bundled = path.join(resourcesBin, 'tor.exe');
      try { fs.accessSync(bundled, fs.constants.R_OK); return bundled; } catch (_) {}
      return null;   // never a tor.exe from PATH
    },

    helpers: { powershell: powershellPath() },

    secureBackend() {
      return safeStorage.isEncryptionAvailable() ? 'dpapi' : 'weak';
    },

    seal(buf) {
      if (platform.secureBackend() !== 'dpapi') throw new Error('Windows data protection (DPAPI) is not available');
      return safeStorage.encryptString(Buffer.from(buf).toString('base64'));
    },

    unseal(blob) {
      const s = safeStorage.decryptString(Buffer.from(blob));
      return Buffer.from(s, 'base64');
    },

    biometric: {
      name: 'Windows Hello',

      async refresh() {
        const r = await hello({ op: 'available' });
        helloSupported = r.s === 'ok';
        return helloSupported;
      },

      available() { return helloSupported; },

      /** Creates the app's Hello key, replacing an old one, when the user turns Hello on. */
      async enroll() {
        if (!helloSupported) return 'unavailable';
        const challenge = crypto.randomBytes(32);
        const r = await hello({ op: 'create', c: challenge.toString('base64') });
        const st = mapStatus(r.s);
        if (st !== 'ok') return st;
        const pub = Buffer.from(String(r.pub || ''), 'base64');
        if (!verifySignature(pub, challenge, Buffer.from(String(r.sig || ''), 'base64'))) return 'failed';
        try { storeKey(pub); } catch (_) { return 'failed'; }
        return 'ok';
      },

      /** Never enrolls: with no stored key the answer is 'invalidated'. */
      async verify() {
        if (!helloSupported) return 'unavailable';
        const known = storedKey();
        if (!known) return 'invalidated';
        const challenge = crypto.randomBytes(32);
        const r = await hello({ op: 'sign', c: challenge.toString('base64') });
        const st = mapStatus(r.s);
        if (st !== 'ok') return st;
        const pub = Buffer.from(String(r.pub || ''), 'base64');
        const sig = Buffer.from(String(r.sig || ''), 'base64');
        // A different key than the enrolled one means Hello was reset.
        if (!crypto.timingSafeEqual(crypto.createHash('sha256').update(pub).digest(),
          crypto.createHash('sha256').update(known).digest())) return 'invalidated';
        return verifySignature(known, challenge, sig) ? 'ok' : 'failed';
      },

      cancel() { if (current) { try { current.kill(); } catch (_) {} current = null; } },
    },
  };
  return platform;
}

module.exports = { create, mapStatus, verifySignature, HELLO_PS, CRED_NAME };
