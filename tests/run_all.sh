#!/bin/bash
# One command for the whole test suite:  tests/run_all.sh  [--release]
# Builds Meowzter, makes small test libraries, starts a stand-in for the internet (mock.py) and two
# copies of Meowzter that become friends, then runs the API and browser tests against them.
set -u
cd "$(dirname "$0")/.."
PROFILE=fast; [ "${1:-}" = "--release" ] && PROFILE=release
T=$(mktemp -d /tmp/cdshelf-tests.XXXX)
echo "== building ($PROFILE)"; cargo build --profile $PROFILE --workspace --bins -q || exit 1
echo "== unit tests"; cargo test --profile $PROFILE -q 2>&1 | grep -E "test result|FAILED|panicked"
python3 tests/fixtures.py "$T" || exit 1
pkill -f "tests/mock.py" 2>/dev/null; (MOCK_DIR="$T" FLAKY=0 python3 tests/mock.py > "$T/mock.log" 2>&1 &)
for i in $(seq 1 40); do curl -s localhost:7799/ >/dev/null 2>&1 && break; sleep 0.25; done
start() { # port friends-port lib data
  CDSHELF_REMOTE_PORT=$(( $2 + 10 )) CDSHELF_NO_UPNP=1 CDSHELF_FRIENDS_PORT=$2 CDSHELF_NO_TOOLS=1 CDSHELF_DATA=$T/$4 CDSHELF_WEB_DIR=$PWD/web CDSHELF_NET_MOCK=http://127.0.0.1:7799 \
    ./target/$PROFILE/cdshelf "$T/$3" --port $1 --no-open > "$T/$4.log" 2>&1 &
  for i in $(seq 1 60); do curl -s localhost:$1/api/library >/dev/null && return; sleep 0.5; done; echo "server on $1 didn't start"; exit 1
}
start 7890 47991 lib a; start 7891 47992 lib2 b
cleanup() { pkill -f -- "--port 7890"; pkill -f -- "--port 7891"; pkill -f "tests/mock.py"; }
trap cleanup EXIT
FAIL=0
for t in tests/test_api.py tests/test_ui.py; do
  echo "== $t"; python3 "$t" || FAIL=1
done
echo "== tests/test_hub.py"; python3 tests/test_hub.py $PROFILE "$T" || FAIL=1
echo "== tests/test_web.py"; python3 tests/test_web.py $PROFILE "$T" || FAIL=1
echo "== tests/test_homeserver.py"; python3 tests/test_homeserver.py $PROFILE "$T" || FAIL=1
if [ -x /usr/sbin/sshd ]; then echo "== tests/test_hubsetup.py"; python3 tests/test_hubsetup.py $PROFILE "$T" || FAIL=1; else echo "== (skipping tests/test_hubsetup.py: needs openssh-server)"; fi
[ $FAIL = 0 ] && echo "ALL PASSED" || { echo "SOME FAILED (logs in $T)"; exit 1; }
