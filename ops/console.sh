#!/usr/bin/env bash
set -euo pipefail
[[ $EUID = 0 ]]
case "${1:-}" in pair|list|inspect|reset-test) ;; *) echo 'Expected pair, list, inspect or reset-test'; exit 2;; esac
if systemctl is-active --quiet aisociety-join; then echo 'Stop the daemon before opening a second session.'; exit 2; fi
cd /opt/aisociety-join/current
exec runuser -u aisociety -- env STATE_DIR=/var/lib/aisociety-join /usr/bin/node --env-file=/etc/aisociety-join/service.env --import tsx apps/rotator/main.ts "$@"
