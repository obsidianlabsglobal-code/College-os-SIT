#!/bin/bash
# The browser that the tests run in, on a GitHub computer. Its system packages come from a public mirror that sometimes stands still for minutes
# (28 Dec: 22 MB in 15 minutes); a try that takes longer than two minutes is stopped and begun again, and goes on from what it already has.
set -uo pipefail
node_modules/.bin/playwright install chromium || exit 1
for try in 1 2 3 4 5; do
  sudo env "PATH=$PATH" timeout -k 10 120 node_modules/.bin/playwright install-deps chromium && exit 0
  echo "Try $try did not finish."
  sudo dpkg --configure -a
done
exit 1
