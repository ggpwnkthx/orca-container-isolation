#!/bin/sh
# bubblewrap, in a box.
#
# The image has one bubblewrap, at /usr/bin/bwrap, and this wrapper is the
# only way to start it: the `bwrap` command is this script, so it is what
# the agents that look for bubblewrap on the PATH (Codex, for one) find.
#
# The wrapper drops the capabilities the box hands its processes before
# bubblewrap starts. Bubblewrap refuses to run when it holds capabilities
# and is not setuid, and the box's user does hold a few of them. Without
# the drop, every sandboxed command fails before it starts.
#
# The capabilities go away for good: bubblewrap makes a user namespace of
# its own and gets the capabilities it needs inside it.
set -eu

bubblewrap=/usr/bin/bwrap
if [ ! -x "$bubblewrap" ]; then
  echo "bwrap: this image was built without bubblewrap" >&2
  exit 127
fi

exec /usr/local/libexec/drop-caps "$bubblewrap" "$@"
