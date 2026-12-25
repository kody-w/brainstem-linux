#!/bin/sh
# ptest.sh 'words' : the browser checks whose name holds those words (all of them without any)
cd "$(dirname "$0")"
export PLAYWRIGHT="${PLAYWRIGHT:-$(ls -dt ~/.npm/_npx/*/node_modules/playwright-core | head -1)}" CHROME="${CHROME:-$(ls -d ~/Library/Caches/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell | tail -1)}" ONLY="$1"
out=$(node test_page.mjs ${2:-}); echo "$out"; ! echo "$out" | grep -q '^FAIL\|no check is called'
