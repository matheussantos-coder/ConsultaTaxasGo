#!/bin/sh
set -eu

export DISPLAY="${DISPLAY:-:99}"
export NOVNC_PORT="${NOVNC_PORT:-6080}"
export VNC_PORT="${VNC_PORT:-5900}"
export XVFB_WHD="${XVFB_WHD:-1440x960x24}"
export FLUXBOX_INIT="${FLUXBOX_INIT:-/tmp/fluxbox-init}"

DISPLAY_NUMBER="${DISPLAY#:}"

# Clean up stale Xvfb artifacts left by a previous failed start before launching.
if ! xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
  rm -f "/tmp/.X${DISPLAY_NUMBER}-lock" "/tmp/.X11-unix/X${DISPLAY_NUMBER}"
fi

Xvfb "$DISPLAY" -screen 0 "$XVFB_WHD" >/tmp/xvfb.log 2>&1 &
XVFB_PID=$!

DISPLAY_READY=0
for _ in $(seq 1 30); do
  if xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
    DISPLAY_READY=1
    break
  fi
  sleep 1
done

if [ "$DISPLAY_READY" -ne 1 ]; then
  echo "X display $DISPLAY did not become ready" >&2
  exit 1
fi

cat >"$FLUXBOX_INIT" <<'EOF'
session.screen0.rootCommand: /bin/true
EOF

fluxbox -rc "$FLUXBOX_INIT" >/tmp/fluxbox.log 2>&1 &
FLUXBOX_PID=$!

x11vnc -display "$DISPLAY" -forever -shared -nopw -rfbport "$VNC_PORT" >/tmp/x11vnc.log 2>&1 &
X11VNC_PID=$!

websockify --web=/usr/share/novnc/ 0.0.0.0:"$NOVNC_PORT" 127.0.0.1:"$VNC_PORT" >/tmp/websockify.log 2>&1 &
WEBSOCKIFY_PID=$!

cleanup() {
  kill "$WEBSOCKIFY_PID" "$X11VNC_PID" "$FLUXBOX_PID" "$XVFB_PID" 2>/dev/null || true
}

trap cleanup INT TERM EXIT

exec node apps/fiscal-worker/dist/main.js
