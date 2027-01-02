#!/usr/bin/env bash
# Certificates between the two machines: an authority of our own, one certificate for the receiver and one for the
# collector. Usage: infra/monitoring/make-certs.sh <name or IP the collector connects to>
set -euo pipefail
host="${1:?usage: make-certs.sh <DNS name or IP of the monitoring machine>}"
out="${MONITORING_CERTS:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/certs}"
[ ! -e "$out/ca.pem" ] || { echo "$out already holds certificates; move it away first" >&2; exit 1; }
if [[ "$host" =~ ^[0-9.]+$ || "$host" == *:* ]]; then san="IP:$host"; else san="DNS:$host"; fi
umask 077
mkdir -p "$out"
chmod 700 "$out"
cd "$out"
new() { openssl req -newkey rsa:2048 -nodes -keyout "$1.key" -out "$1.csr" -subj "/CN=$2" 2>/dev/null; }
sign() { openssl x509 -req -in "$1.csr" -CA ca.pem -CAkey ca.key -CAcreateserial -days 825 -extfile <(printf '%s\n' "$2") -out "$1.pem" 2>/dev/null; }
openssl req -x509 -newkey rsa:2048 -nodes -days 825 -keyout ca.key -out ca.pem -subj "/CN=mish-monitoring-ca" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" 2>/dev/null
new server "$host"
sign server "subjectAltName=$san
extendedKeyUsage=serverAuth"
new client mish-collector
sign client "extendedKeyUsage=clientAuth"
rm -f ./*.csr ./*.srl
# The containers read the files under other uids; on this machine the directory (0700) keeps them to their owner.
chmod 644 ca.pem server.pem server.key client.pem client.key
echo "$out: ca.pem, server.{pem,key} stay here; copy ca.pem and client.{pem,key} to the application's machine; keep ca.key offline"
