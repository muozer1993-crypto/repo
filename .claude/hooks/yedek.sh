#!/usr/bin/env bash
# Bulut oturumunun kapsayıcısı silinince iş kaybolmasın diye her turun sonunda
# GitHub'da olmayan her şeyi yedek/<oturum>/... dallarına gönderir:
#   1. gönderilmemiş yerel dallar (alt ajanların worktree dalları dahil)
#   2. commit'lenmemiş değişiklikler (çalışma klasörüne dokunmadan)
#   3. oturumun geçici klasöründeki .md devam notları
# Hiçbir yedeğin üstüne yazmaz, hiçbir şeyi birleştirmez ya da silmez.
# Kullanım: yedek.sh stop | alt | start   (alt: alt ajan bitince, hiç durdurmaz; Claude Code hook'u; stdin'de hook JSON'u)
set -uo pipefail
mode=${1:-stop}
input=$([ -t 0 ] || cat)
field() { printf '%s' "$input" | grep -oE "\"$1\"[[:space:]]*:[[:space:]]*(\"[^\"]*\"|true|false)" | head -1 | sed -E 's/^[^:]*:[[:space:]]*//; s/^"//; s/"$//'; }
sid=$(field session_id); sid=${sid:-elle}; short=${sid:0:8}
cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null && git rev-parse --git-dir >/dev/null 2>&1 || exit 0
git remote get-url origin >/dev/null 2>&1 || exit 0
export GIT_TERMINAL_PROMPT=0
ns="yedek/$short"

if [ "$mode" = start ]; then
  # Yeni kapsayıcı: GitHub'da bekleyen, henüz birleşmemiş yedekleri göster.
  git fetch -q origin '+refs/heads/yedek/*:refs/remotes/origin/yedek/*' 2>/dev/null || exit 0
  list=$(git for-each-ref --no-merged HEAD --sort=-committerdate --count=20 \
    --format='- %(refname:lstrip=3) (%(committerdate:short)) %(subject)' refs/remotes/origin/yedek 2>/dev/null)
  [ -n "$list" ] && printf 'GitHub yedeğinde birleşmemiş iş var. Kaldığın yer için önce bunlara bak:\n%s\n' "$list"
  exit 0
fi

# Aynı anda biten alt ajanlar birbirini beklesin.
exec 9>"$(git rev-parse --git-common-dir)/yedek.lock" && { flock -w 120 9 2>/dev/null || true; }

SECRET='(-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{24,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,})'
errors=''; stamp=$(date -u +%Y%m%d-%H%M%S)
name() { git config user.name >/dev/null || export GIT_AUTHOR_NAME=yedek GIT_COMMITTER_NAME=yedek; git config user.email >/dev/null || export GIT_AUTHOR_EMAIL=yedek@localhost GIT_COMMITTER_EMAIL=yedek@localhost; }
name

send() { # commit, hedef dal
  local c=$1 dst=$2 new
  new=$(git rev-list "$c" --not --remotes=origin | wc -l)
  [ "$new" -eq 0 ] && return 0
  if git log -p --no-color --format= -m "$c" --not --remotes=origin | grep -E '^\+' | grep -qE -- "$SECRET"; then
    errors+="$dst gönderilmedi: içinde anahtar ya da şifreye benzeyen bir satır var."$'\n'; return 1
  fi
  if git push -q origin "$c:refs/heads/$dst" 2>/tmp/yedek-err.$$; then :
  elif git push -q origin "$c:refs/heads/$dst-$stamp" 2>/tmp/yedek-err.$$; then dst="$dst-$stamp"
  else errors+="$dst gönderilemedi: $(tail -1 /tmp/yedek-err.$$)"$'\n'; rm -f /tmp/yedek-err.$$; return 1; fi
  rm -f /tmp/yedek-err.$$
  git update-ref "refs/remotes/origin/$dst" "$c"
}

snap() { # ağaç, üst commit (boş olabilir), hedef, mesaj: önceki yedeğin üstüne eklenir
  local tree=$1 parent=$2 dst=$3 msg=$4 prev c
  prev=$(git rev-parse -q --verify "refs/yedek/$dst" || true)
  [ -n "$prev" ] && [ "$(git rev-parse "$prev^{tree}")" = "$tree" ] && c=$prev \
    || c=$(git commit-tree "$tree" ${prev:+-p "$prev"} ${parent:+-p "$parent"} -m "$msg")
  git update-ref "refs/yedek/$dst" "$c" && send "$c" "$dst"
}

# 1. Dallar
while read -r b; do send "refs/heads/$b" "$ns/$b"; done < <(git for-each-ref --format='%(refname:lstrip=2)' refs/heads)

# 2. Commit'lenmemiş değişiklikler, her worktree için
skip=(':(exclude,top).claude/worktrees')  # onların her biri zaten ayrı yedekleniyor
while read -r w; do
  [ -d "$w" ] && [ -n "$(git -C "$w" status --porcelain -- . "${skip[@]}" 2>/dev/null | head -1)" ] || continue
  idx=$(mktemp -u); head=$(git -C "$w" rev-parse HEAD) || continue
  GIT_INDEX_FILE=$idx git -C "$w" read-tree HEAD && GIT_INDEX_FILE=$idx git -C "$w" add -A -- . "${skip[@]}" 2>/dev/null
  tree=$(GIT_INDEX_FILE=$idx git -C "$w" write-tree); rm -f "$idx"
  label=$(git -C "$w" symbolic-ref -q --short HEAD || basename "$w")
  snap "$tree" "$head" "$ns/acik/$label" "Yarım iş yedeği: $label"
done < <(git worktree list --porcelain | sed -n 's/^worktree //p')

# 3. Devam notları
for d in ${YEDEK_NOT_KLASORU:-/tmp/claude-*/*/"$sid"/scratchpad}; do
  [ -d "$d" ] || continue
  idx=$(mktemp -u); n=0
  while IFS= read -r -d '' f; do
    GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$(git hash-object -w "$f"),notlar/${f#"$d"/}" && n=1
  done < <(find "$d" -maxdepth 2 -name '*.md' -size -300k -type f -print0)
  if [ "$n" = 1 ]; then tree=$(GIT_INDEX_FILE=$idx git write-tree); snap "$tree" '' "$ns/notlar" 'Devam notları yedeği'; fi
  rm -f "$idx"
done

if [ -n "$errors" ]; then
  printf 'YEDEK EKSİK, bu iş yalnız bu kapsayıcıda duruyor:\n%s' "$errors" >&2
  [ "$mode" = alt ] || [ "$(field stop_hook_active)" = true ] && exit 0   # aynı uyarıyla döngüye girme
  exit 2
fi
exit 0
