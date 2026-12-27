#!/bin/sh
# Run from a trusted network.
set -eu
for hp in remote-node.zephyrprotocol.com:17767 nodes.hashvault.pro:17767; do
  host=${hp%:*}
  pin=$(openssl s_client -connect "$hp" -servername "$host" </dev/null 2>/dev/null \
    | openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | openssl base64)
  echo "'$hp': ['$pin'],"
done
