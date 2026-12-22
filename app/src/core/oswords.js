// Windows wording for the shared page. Loaded by the page before desktop.js and by the tests with require().
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make(); else root.AeolusOS = make();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Must match strongBackend() in platform/index.js.
  function keysProtected(backend) { return backend === 'dpapi'; }

  var words = {
    keySub: 'Required. Your wallet keys are locked to your Windows account by Windows data protection (DPAPI).',
    gateTitle: 'Windows data protection is not available',
    gateHtml: '<p>Aeolus Wallet locks your wallet keys to your Windows account, so other accounts can\u2019t read them. Windows didn\u2019t make that protection available.</p>' +
      '<p>Sign out of Windows and back in, then reopen Aeolus Wallet. Don\u2019t run it from a guest or temporary account.</p>',
    torMissing: 'tor.exe is missing. Your antivirus may have removed it. Install Aeolus again to use Tor.',
    bioTitle: 'Confirm with Windows Hello',
    bioSub: 'Use your fingerprint, face or Windows Hello PIN',
    bioSend: 'Confirm the send with Windows Hello',
    bioUnlock: 'Unlock with Windows Hello',
  };

  // The shared page says "fingerprint"; Windows Hello can also be a face or a PIN.
  function say(text) {
    if (typeof text !== 'string') return text;
    return text
      .replace('Fingerprints changed on this phone', 'Windows Hello was changed on this PC')
      .replace('check your keyring and try again', 'sign out of Windows and back in, then try again')
      .replace(/(your |the )?fingerprint/gi, 'Windows Hello');
  }

  return { keysProtected: keysProtected, words: words, say: say };
});
