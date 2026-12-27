/* Test program: each input line is a method, a tab and its JSON parameters; the reply is one line. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <io.h>
#include "zephyr_wallet_ffi.h"

int main(void) {
  static char line[1 << 20];
  _setmode(0, _O_BINARY);
  _setmode(1, _O_BINARY);
  uint64_t h = zephyr_wallet_new();
  printf("%s\n", zephyr_wallet_version());
  fflush(stdout);
  while (fgets(line, sizeof line, stdin)) {
    line[strcspn(line, "\n")] = 0;
    char *tab = strchr(line, '\t');
    if (!tab) return 2;
    ZephyrWalletBuf b = zephyr_wallet_dispatch(h, (const uint8_t *)line, (size_t)(tab - line),
                                               (const uint8_t *)tab + 1, strlen(tab + 1));
    fwrite(b.ptr, 1, b.len, stdout);
    fputc('\n', stdout);
    fflush(stdout);
    zephyr_wallet_buf_free(b);
  }
  zephyr_wallet_destroy(h);
  return 0;
}
