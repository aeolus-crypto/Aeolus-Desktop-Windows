'use strict';

/** True when seal() is backed by real OS protection (never a fixed-key fallback). */
function strongBackend(b) { return b === 'dpapi'; }

function load(opts) {
  if (process.platform !== 'win32') throw new Error('This build of Aeolus Desktop runs on Windows only');
  return require('./win32').create(opts);
}

module.exports = { load, strongBackend };
