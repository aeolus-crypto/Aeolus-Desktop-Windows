# Aeolus Wallet for Windows, BETA

**Support development:** Aeolus Wallet is free. If you'd like to tip the developer, send ZPH to:

```
ZEPHYR3E2UhHa4tqXWs3DBHpRbQBDrX8p4eK6F3R4iozWH4zBJeG2LicLtejgizbMW3tMvemM3X6iFTnsE61mSFrFnttJDVM5uR5D
```

A non-custodial Zephyr wallet for 64-bit Windows 10 (1809 or later) and Windows 11: PIN or passphrase unlock,
Windows Hello, encrypted storage backed by Windows data protection (DPAPI), a fixed list of nodes over TLS,
and optional Tor.

## Build it

1. Install [Node.js LTS](https://nodejs.org) (22.12 or newer), [Python 3](https://www.python.org/downloads/)
   and [Git](https://git-scm.com).
2. Install WSL with `wsl --install`, then [Docker Desktop](https://www.docker.com/products/docker-desktop/)
   with WSL integration on. They compile the wallet engine and Tor.
   In WSL, install [rustup](https://rustup.rs).
3. Clone this repository, open PowerShell in it and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
   ```

The first build compiles everything from source and takes a while. The installer is saved as
`app\dist\Aeolus-Wallet-v1.4.1-Setup-x64.exe`. If the build stops with "Cannot create symbolic link", turn on
Developer Mode in Windows Settings and run it again.

On a Windows drive the engine is compiled in `~/.cache/aeolus-windows-build` inside WSL, because Git can't set
file permissions there, and the result is copied back. The build downloads its packages over HTTPS and needs the
`ca-certificates` package in WSL (`sudo apt install ca-certificates`). If a build with an older copy of this code
failed, start again from a fresh copy.

On Linux with Docker, `./windows/build_windows.sh` compiles only the engine and Tor, into `app/resources/bin-win/`.

## Run it

Double-click the installer. The app isn't signed, so Windows may say "Windows protected your PC": choose
More info, then Run anyway. Uninstalling keeps your wallet.

To run from source after a build: `cd app`, then `npm start`.

## What's inside

| Folder | What it is |
|---|---|
| `app/` | The Electron app, its tests and packaging |
| `engine/` | `aeolus-engine`, the helper process that holds the keys. It links zephyr-wallet-ffi, built from the commits in `windows/engine-win.env` |
| `windows/` | Build scripts for the engine and Tor, and the release signing script. Its GPG key is in `%APPDATA%\gnupg`: back that up offline and never upload it. Raise `DEPS_RECIPE` in `build_windows.sh` when the steps for the libraries change |

Run the tests with `cd app`, `npm ci` and `npm test`. `app/tests/real` runs the app's main process with the real engine
on a private stagenet, see the Build workflow. Its helper is built with `-DAEOLUS_TEST_STAGENET=ON`, which a release never has.
