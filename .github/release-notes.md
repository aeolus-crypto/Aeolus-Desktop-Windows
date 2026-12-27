# Aeolus Wallet for Windows v1.4.0 BETA

Aeolus is a non-custodial desktop wallet for Zephyr. Your keys and seed phrase stay on your own computer, so only you control your funds. Send, receive and swap from your desktop.

**This is BETA software and still being tested.** Start with a small amount and write your seed phrase on paper. Never share it. If you lose it, nobody can recover it.

## What's new in v1.4.0
**A new wallet engine**, the same one the Aeolus phone apps already use.

**What happens after the update**
- Enter your PIN or passphrase the first time you open the app. Windows Hello is not enough this once.
- Your wallet is then scanned one time. This can take a few minutes, or much longer if your wallet is old or you use Tor. You can lock or close the app, the scan goes on where it stopped.
- Until the scan is finished you see your last known balance, and you can't send or swap.
- If the app says that your balance is lower than before the scan, use Rescan in Settings and choose an earlier block. Your coins are not lost.
- Your coins, your addresses, your seed phrase and your PIN stay the same. The files of the old version stay on your computer until you delete the wallet.
- Have your seed phrase on paper before you update, as always.

**Good to know**
- An incoming payment shows up once it is in a block, about two minutes after it was sent, no longer before.
- If a node refuses a payment or does not answer, the app says that it may have gone out. Your coins are free again after about 20 minutes if it did not.
- The setting "History from Wallet Records" is gone, the history always comes from the wallet now.

To update, quit the old app first (right-click its tray icon and choose Quit), then run the new installer. Your wallet stays.

## Which file do I download?
For 64-bit Windows 10 (1809 or later) and Windows 11.
- **The app:** Aeolus-Wallet-v1.4.0-Setup-x64.exe
- **Source code:** Aeolus-Wallet-v1.4.0-Windows-source.zip

The app isn't signed yet, so Windows may warn you. Click More info, then Run anyway.

## SHA-256
