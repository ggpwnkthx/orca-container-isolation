#!/bin/sh
# Chromium, in a box.
#
# The image has one browser: Playwright's Chromium Headless Shell. It is
# the only Chromium binary in the image, and this wrapper is the only way
# to start it: the `chromium` command is this script, and the browser
# variables (IMPECCABLE_BROWSER, CHROME_PATH, PUPPETEER_EXECUTABLE_PATH)
# point at it too.
#
# The headless shell is headless by nature: it has no window to show, so
# the switches that ask for one are dropped (it does not know the new
# headless mode, and refuses the value). A headed run needs a Chromium of
# its own, which the image does not have.
#
# The boxes drop every capability, so Chromium's own sandbox cannot
# start: it wants either a setuid helper or user namespaces that the
# container does not have. The container is the sandbox here, so the
# browser runs without one of its own.
#
# The profile is a temporary folder of this run's own: the boxes share
# one home folder, and two browsers with one profile refuse to start.
set -eu

browser=/usr/local/lib/chromium/chrome
if [ ! -x "$browser" ]; then
  echo "chromium: this image was built without a browser" >&2
  exit 127
fi

# The headless switches are dropped: the shell is headless already.
count=$#
index=0
while [ "$index" -lt "$count" ]; do
  arg="$1"
  shift
  case "$arg" in
    --headless | --headless=*) ;;
    *) set -- "$@" "$arg" ;;
  esac
  index=$((index + 1))
done

profile="$(mktemp -d)"
child=""
cleanup() {
  if [ -n "$child" ]; then
    kill "$child" 2>/dev/null || true
  fi
  rm -rf "$profile"
}
trap cleanup INT TERM HUP

# The flags come first, so a caller that wants one of them can still
# have one: the last one wins.
set -- --no-sandbox --disable-setuid-sandbox --disable-dev-shm-usage \
  "--user-data-dir=$profile" "$@"

"$browser" "$@" &
child=$!
status=0
wait "$child" || status=$?
rm -rf "$profile"
exit "$status"
