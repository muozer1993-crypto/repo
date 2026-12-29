#!/bin/bash
# Applies one implementer's patch onto the new-look worktree with a three-way merge.
# Usage: integrate.sh <part>      (prints what applied cleanly and what conflicts)
S=/tmp/claude-0/s/553709533056/scratchpad
W=$S/wt-gorunus
P=$S/gorunus/out/$1/$1.patch
[ -s "$P" ] || { echo "no patch at $P"; exit 2; }
cd $W || exit 1
echo "== $1: $(grep -c '^diff --git' $P) files, $(wc -c < $P) bytes"
grep '^diff --git' $P | sed 's/^diff --git a\/\(.*\) b\/.*/   \1/' | head -60
git apply --3way --index "$P" 2>&1 | grep -v "^Applied patch .* cleanly\.$" | head -40
echo "== status after $1"
git status --short | grep -v '^?? node_modules' | grep -E '^(UU|AA|DU|UD|U.|.U)' | head -20
echo "conflicts: $(git diff --name-only --diff-filter=U | wc -l)"
