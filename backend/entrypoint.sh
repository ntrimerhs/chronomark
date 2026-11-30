#!/bin/sh
# Start as root only long enough to hand the mounted directories to the app user,
# then run the real process as that user.
#
# The container is created as root by compose (the bind mounts are owned by the
# host's root), so `USER` alone would leave the service unable to write its first
# upload. Dropping here keeps the property that matters: ffmpeg, yt-dlp and the
# parsers never run as root.
set -e

if [ "$(id -u)" = "0" ]; then
  for dir in /app/uploads /app/audio /app/frames /app/documents /app/chats \
             /app/jobs /app/queue /app/state /app/normalized /app/secrets \
             /cache /cache/huggingface; do
    [ -d "$dir" ] && chown 10001:10001 "$dir" 2>/dev/null || true
  done
  exec setpriv --reuid=10001 --regid=10001 --clear-groups "$@"
fi

exec "$@"
