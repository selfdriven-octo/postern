#!/bin/sh
# Needs Node 20+, openssl, Python with playwright, and optionally keri 1.1.17.
cd "$(dirname "$0")" || exit 1
if [ ! -f tls/srv.pem ]; then mkdir -p tls; ( cd tls
  openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 3650 -subj "/CN=Test CA"
  openssl req -newkey rsa:2048 -nodes -keyout srv.key -out srv.csr -subj "/CN=localhost"
  printf "subjectAltName=DNS:localhost" > ext
  openssl x509 -req -in srv.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3650 -extfile ext -out srv.pem ) 2>/dev/null; fi
node servers.mjs & S=$!
trap 'kill $S 2>/dev/null' EXIT
sleep 2
node door.mjs && node post.mjs && python3 post_ui.py && python3 e2e.py && python3 more.py || exit 1
python3 -c "import keri" 2>/dev/null && python3 -W ignore keripy.py 2>/dev/null
