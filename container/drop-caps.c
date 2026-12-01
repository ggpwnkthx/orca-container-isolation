/* Drop every capability, then run the command that was asked for.
 *
 * The box's processes carry a few capabilities: the container hands its
 * user CAP_SETUID, CAP_SETGID, CAP_FSETID and CAP_SYS_CHROOT. bubblewrap
 * refuses to start when it holds capabilities and is not setuid ("Unexpected
 * capabilities but not setuid, old file caps config?"), so the capabilities
 * are dropped first and bubblewrap runs with none, which is what it expects.
 *
 * The ambient capabilities cannot be cleared on their own: that needs
 * CAP_SETPCAP, which the box does not have. Dropping them from the permitted
 * set is enough, though: the kernel takes a capability out of the ambient set
 * when it goes out of the permitted one, and the exec that follows clears
 * what is left.
 *
 * Root is left alone: bubblewrap expects root to have capabilities, and
 * handles them itself.
 *
 * Usage: drop-caps COMMAND [ARGS...]
 */

#include <errno.h>
#include <linux/capability.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef PR_CAP_AMBIENT
#define PR_CAP_AMBIENT 47
#endif
#ifndef PR_CAP_AMBIENT_CLEAR_ALL
#define PR_CAP_AMBIENT_CLEAR_ALL 4
#endif

int
main (int argc, char **argv)
{
  struct __user_cap_header_struct header;
  struct __user_cap_data_struct data[2];

  if (argc < 2)
    {
      fprintf (stderr, "usage: drop-caps COMMAND [ARGS...]\n");
      return 2;
    }

  if (geteuid () != 0)
    {
      /* Best effort: it needs CAP_SETPCAP, which the box does not have. */
      prctl (PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0);

      header.version = _LINUX_CAPABILITY_VERSION_3;
      header.pid = 0;
      data[0].effective = data[0].permitted = data[0].inheritable = 0;
      data[1].effective = data[1].permitted = data[1].inheritable = 0;
      if (syscall (SYS_capset, &header, data) < 0 && errno != EPERM)
        {
          fprintf (stderr, "drop-caps: capset: %s\n", strerror (errno));
          return 1;
        }
    }

  execvp (argv[1], argv + 1);
  fprintf (stderr, "drop-caps: %s: %s\n", argv[1], strerror (errno));
  return 127;
}
