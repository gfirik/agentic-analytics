#!/bin/sh
# Runs the engine as the owner of /data, so the files it writes in ./data belong to the person, not to root. A folder
# Docker made itself is root's: it is handed to the image's `node` user (1000, the first user on most Linux desktops).
set -e
if [ "$(id -u)" = 0 ]; then
  uid=$(stat -c %u /data)
  gid=$(stat -c %g /data)
  if [ "$uid" = 0 ]; then
    uid=1000
    gid=1000
  fi
  # Earlier versions wrote as root. A volume that refuses (some network shares) is used as it is.
  find /data ! -uid "$uid" -exec chown -h "$uid:$gid" {} + 2>/dev/null || true
  export HOME=/tmp
  exec setpriv --reuid "$uid" --regid "$gid" --clear-groups "$@"
fi
exec "$@"
