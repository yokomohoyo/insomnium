#!/bin/sh
# Chromium keeps its singleton socket in TMPDIR; this one is shared by every
# instance of the app, so a second launch reaches the first.
export TMPDIR="${XDG_RUNTIME_DIR}/app/${FLATPAK_ID}"

# The sandbox has the Wayland socket or, without one, X11 (fallback-x11), so
# say which: Electron goes by XDG_SESSION_TYPE, which isn't always set.
if [ -n "${WAYLAND_DISPLAY}" ] && [ -e "${XDG_RUNTIME_DIR}/${WAYLAND_DISPLAY}" ]; then
  platform=wayland
else
  platform=x11
fi

exec zypak-wrapper /app/insomnium/insomnium --ozone-platform="${platform}" "$@"
