#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'www');
const OUT = path.join(ROOT, 'build', 'www');
fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true });
// On Windows python3 is often missing or a Microsoft Store stub, so try the other names too.
const pythons = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3'];
const python = pythons.find((p) => { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } });
if (!python) throw new Error('Python 3 is needed to prepare the page');
execFileSync(python, ['-I', path.join(__dirname, 'csp_strict.py'), OUT], { stdio: 'inherit' });

const f = path.join(OUT, 'index.html');
let html = fs.readFileSync(f, 'utf8');
if (!/script-src 'self'[;"]/.test(html) || /script-src[^;]*unsafe-inline/.test(html)) throw new Error('strict CSP missing');
for (const f of ['privacy.js', 'oswords.js']) fs.copyFileSync(path.join(ROOT, 'src', 'core', f), path.join(OUT, 'desktop', f));
html = html.replace('</head>', '<link rel="stylesheet" href="desktop/desktop.css">\n<script src="desktop/privacy.js"></script>\n<script src="desktop/oswords.js"></script>\n</head>');
const i = html.lastIndexOf('</body>');
html = html.slice(0, i) + '<script src="desktop/desktop.js"></script>\n<script src="desktop/privacy-ui.js"></script>\n' + html.slice(i);
fs.writeFileSync(f, html);
console.log('build/www ready');
