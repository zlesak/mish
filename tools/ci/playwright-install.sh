#!/usr/bin/env bash
# `playwright install --with-deps <browser>` of the e2e jobs, with a limit and one repetition: it takes under a minute,
# but the download or apt can hang for the rest of the job.
#   tools/ci/playwright-install.sh chromium|firefox|webkit
set -uo pipefail

for attempt in 1 2; do
  timeout --kill-after=10 180 pnpm --filter @mish/e2e exec playwright install --with-deps "$@" && exit 0
  echo "::warning title=playwright install::attempt $attempt failed or took over 3 minutes"
  [ "$attempt" = 2 ] && break
  # apt runs as root under sudo, out of reach of `timeout`, and would keep the package lock.
  sudo pkill -KILL -x 'apt-get|dpkg'
  sudo dpkg --configure -a
done
exit 1
