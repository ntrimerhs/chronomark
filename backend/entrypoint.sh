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
  # Metadata directories are written *through* subdirectories: a conversation
  # lands in chats/general/, a summary in documents/summaries/, the video
  # registry in documents/videos/. Owning only the top level left the app able to
  # read its history but not extend it -- POST /api/conversations answered 500
  # with "Permission denied" on the .tmp file, so new chats stopped saving their
  # turns and every answer lost the context of the ones before it.
  for dir in /app/chats /app/documents /app/jobs /app/queue /app/uploads /app/state; do
    [ -d "$dir" ] && chown -R 10001:10001 "$dir" 2>/dev/null || true
  done
  # Media directories: large, and only new files are created in them, so the
  # directory itself is enough. Recursing over frames/ at every start would cost
  # seconds for nothing.
  for dir in /app/audio /app/frames /app/normalized /app/secrets \
             /cache /cache/huggingface; do
    [ -d "$dir" ] && chown 10001:10001 "$dir" 2>/dev/null || true
  done
  exec setpriv --reuid=10001 --regid=10001 --clear-groups "$@"
fi

exec "$@"
