#!/bin/bash
# Every check on the new-look worktree. Usage: checks.sh <tag>. One status line per step.
S=/tmp/claude-0/s/553709533056/scratchpad
W=$S/wt-gorunus
T=${1:-base}
L=$S/gorunus/checks-$T
mkdir -p $L
ST=$L/status
: > $ST
cd $W || exit 1
echo "worktree: $(git branch --show-current) $(git rev-parse --short HEAD) dirty=$(git status --short | grep -v '^?? node_modules' | wc -l)" >> $ST
npm run typecheck > $L/typecheck.log 2>&1; echo "typecheck rc=$?" >> $ST
(cd apps/mobile && npx tsc --noEmit > $L/mobile-tsc.log 2>&1); echo "mobile tsc rc=$?" >> $ST
(cd apps/mobile && npx eslint src > $L/eslint.log 2>&1); echo "eslint rc=$?" >> $ST
(cd packages/shared && npx vitest run > $L/shared.log 2>&1); echo "shared rc=$? $(grep -E '^\s*Tests' $L/shared.log | tr -s ' ')" >> $ST
(cd apps/server && npx vitest run > $L/server.log 2>&1); echo "server rc=$? $(grep -E '^\s*Tests' $L/server.log | tr -s ' ')" >> $ST
(cd apps/mobile && npx jest --testTimeout=60000 > $L/mobile.log 2>&1); echo "mobile jest rc=$? $(grep -E '^Tests:' $L/mobile.log) / $(grep -E '^Test Suites:' $L/mobile.log)" >> $ST
rm -rf $L/web $L/metro; mkdir -p $L/metro
(cd apps/mobile && TMPDIR=$L/metro npx expo export --platform web --output-dir $L/web > $L/export.log 2>&1); echo "web export rc=$? pages=$(find $L/web -name '*.html' 2>/dev/null | wc -l) untitled=$(grep -L '<title data-rh="true">KOYDUM</title>' $(find $L/web -name '*.html' 2>/dev/null) 2>/dev/null | wc -l)" >> $ST
rm -rf $L/metro
echo "done" >> $ST
cat $ST
