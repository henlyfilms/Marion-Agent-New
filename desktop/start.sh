#!/usr/bin/env bash
set -euo pipefail

Xtigervnc :0 -geometry 1280x800 -depth 24 -localhost yes -SecurityTypes None -nolisten tcp &
display_pid=$!
cleanup() {
  kill "$display_pid" 2>/dev/null || true
  wait "$display_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 0' TERM INT
for _ in {1..50}; do
  if xdotool getdisplaygeometry >/dev/null 2>&1; then
    dbus-run-session -- startxfce4 &
    wait "$display_pid"
    exit
  fi
  sleep 0.2
done
echo "The Marion Agent desktop display did not start" >&2
exit 1
