'use strict';

function strongBackend(b) { return b === 'dpapi'; }

function load(opts) {
  if (process.platform !== 'win32') throw new Error('This build of Aeolus Wallet runs on Windows only');
  return require('./win32').create(opts);
}

module.exports = { load, strongBackend };
