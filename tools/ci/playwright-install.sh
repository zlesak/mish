#!/usr/bin/env bash
# `playwright install --with-deps <browser>` of the e2e jobs, with limits and one repetition: it takes under a minute,
# but the package mirror can deliver the system packages at 100 kB/s, or apt or the download can hang.
# The repetition takes the packages from another mirror and has more time: apt keeps the archives it has, also partial
# ones. At most 11.5 minutes in all, which the jobs' own limits still hold.
#   tools/ci/playwright-install.sh chromium|firefox|webkit
set -uo pipefail

# The mirror list of GitHub's runners; apt asks the lowest priority number first.
mirrors="${APT_MIRRORS:-/etc/apt/apt-mirrors.txt}"

install() {
  timeout --kill-after=10 "$1" pnpm --filter @mish/e2e exec playwright install --with-deps "${@:2}"
}

install 180 "$@" && exit 0
echo "::warning title=playwright install::attempt 1 failed or took over 3 minutes"
# apt runs as root under sudo, out of reach of `timeout`, and would keep the package lock.
sudo pkill -KILL -x 'apt-get|dpkg'
sudo timeout --kill-after=10 60 dpkg --configure -a
# apt leaves a mirror only when it fails, not when it is slow: put the runner's first one behind the Ubuntu archive.
if grep -q '//archive\.ubuntu\.com/' "$mirrors" 2>/dev/null; then
  reordered="$(sed '\#//azure\.archive\.ubuntu\.com/#s/priority:[0-9]*/priority:9/' "$mirrors")"
  printf '%s\n' "$reordered" | sudo tee "$mirrors" >/dev/null
fi

install 420 "$@" && exit 0
message="$* was not installed: both attempts failed or ran out of time (3 and 7 minutes). No test ran."
echo "::error title=Playwright browser not installed::$message"
echo "**Playwright browser not installed: $message**" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
exit 1
