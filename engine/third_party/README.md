- `zephyr_wallet_ffi.h`: C interface of zephyr-wallet-ffi 0.9.5 (MIT), unchanged from the signed release.
- `rapidjson/`: the headers used here, unchanged from github.com/Tencent/rapidjson commit
  129d19ba7f496df5e33658527a7158c79b99c21c (MIT, see license.txt).

`libzephyr_wallet_ffi.a` is not in this folder. The build makes it from these commits, pinned in `windows/engine-win.env`,
from git.parnote.org/zephyr-ng:

| Repository | Tag | Commit |
|---|---|---|
| zephyr-wallet-ffi | v0.9.5 | fb444ecf8f76ce5d03f8a914adeff7aea099e5ce |
| zephyr-wallet-rs | v0.9.4 | 7bcca29c50b4fc95ec700174a8780a7ba16b1b13 |
| zephyr-rs | v0.9.3 | d3f4a48562eabdd9576da652bac56910c1fab211 |
