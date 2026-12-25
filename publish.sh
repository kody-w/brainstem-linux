#!/bin/sh
# Put site/ on the gh-pages branch. The one-file version goes along once site/config.json names a relay.
set -eu
cd "$(dirname "$0")"
rm -f site/brainstem.html
if grep -q '"relay": "wss://' site/config.json; then node build_onefile.mjs; fi
rm -rf build/pages && mkdir -p build/pages && cp -R site/. build/pages/ && rm -f build/pages/libv86.mjs && mkdir build/pages/deck && cp deck/index.html deck/show.json deck/match.json deck/kit/match.html build/pages/deck/ && { [ ! -f build/deck.card.html ] || cp build/deck.card.html build/pages/deck/brainstem-in-a-tab.card.html; } && touch build/pages/.nojekyll
cd build/pages && git init -q -b gh-pages && git add -A
git commit -qm "Site for $(git -C ../.. rev-parse --short HEAD)

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
Copilot-Session: a2fb8ac6-65a0-4a52-971c-af79949be346"
git push -q -f https://github.com/kody-w/brainstem-linux.git gh-pages
