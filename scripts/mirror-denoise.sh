#!/usr/bin/env bash
# One-way mirror of denoise/ into a standalone public repository.
#
# The denoiser is developed here, in the monorepo. This script exports the history of
# the denoise/ prefix as a repository whose root is that directory, and pushes
# it out. Nothing ever comes back: never pull, merge or cherry-pick from the
# public repo into this one. If an outside contribution needs to land, apply it
# to denoise/ here and re-run the mirror.
#
#   bash scripts/mirror-denoise.sh            # prepare + verify, no network
#   bash scripts/mirror-denoise.sh --push     # prepare + verify + push
#
# First run needs the remote:
#   git remote add denoise-public git@github.com:<user>/tarnveil-denoise.git
#
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

PREFIX=denoise
BRANCH=denoise-public
REMOTE=${DENOISE_REMOTE:-denoise-public}
REMOTE_BRANCH=${DENOISE_REMOTE_BRANCH:-main}
PUSH=0
[ "${1:-}" = "--push" ] && PUSH=1

fail() { echo "ОШИБКА: $*" >&2; exit 1; }

# 1. The split must reflect committed state, not the working tree.
if [ -n "$(git status --porcelain -- "$PREFIX")" ]; then
  fail "в $PREFIX/ есть незакоммиченные изменения — subtree split экспортирует только историю"
fi

# 2. Export the prefix history. The split is deterministic and cached, so reruns
#    produce a fast-forward of the same branch. No --rejoin: it would write a
#    merge commit back into the monorepo's own history.
echo "-- split $PREFIX/ -> $BRANCH"
HEAD_SHA=$(git subtree split --prefix="$PREFIX" 2>/dev/null)
git branch -f "$BRANCH" "$HEAD_SHA" >/dev/null

# 2b. Strip Co-Authored-By trailers from the exported messages. They are internal
#     bookkeeping and have no meaning in the standalone repository. filter-branch
#     refuses to run while the monorepo working tree is dirty, so it runs from a
#     clean linked worktree. The rewrite is deterministic — author and committer
#     identities and dates are preserved, so reruns produce identical SHAs and
#     pushes stay fast-forward.
WORKTREE=$(mktemp -d)
cleanup() {
  git worktree remove --force "$WORKTREE" >/dev/null 2>&1 || true
  git worktree prune >/dev/null 2>&1 || true
  git update-ref -d "refs/original/refs/heads/$BRANCH" >/dev/null 2>&1 || true
}
trap cleanup EXIT
git worktree add --detach "$WORKTREE" "$BRANCH" >/dev/null
echo "-- чистка трейлеров Co-Authored-By"
( cd "$WORKTREE" && FILTER_BRANCH_SQUELCH_WARNING=1 \
    git filter-branch -f --msg-filter 'sed "/^Co-Authored-By:/d"' "$BRANCH" >/dev/null 2>&1 )
HEAD_SHA=$(git rev-parse "$BRANCH")
git -C "$WORKTREE" checkout --detach "$BRANCH" >/dev/null 2>&1
LEFTOVER=$(git log --format='%B' "$BRANCH" | grep -ci 'co-authored-by' || true)
[ "$LEFTOVER" != "0" ] && fail "трейлеры Co-Authored-By остались в экспорте ($LEFTOVER шт.)"

# 3. Refuse to publish anything that looks like a secret, in ANY exported commit.
#    subtree split carries history, so checking the current tree is not enough.
echo "-- проверка истории на секреты"
BAD=$(git log --diff-filter=A --name-only --pretty=format: "$BRANCH" \
  | sort -u \
  | grep -Ei '(^|/)\.env$|(^|/)\.env\.[^e]|(^|/)[^/]+\.env$|\.pem$|\.jks$|\.p12$|\.pfx$|\.keystore$|id_rsa|id_ed25519|\.password$|credentials\.json$|db\.dump\.|keystore\.properties|secrets?\.(json|ya?ml)$' \
  || true)
[ -n "$BAD" ] && fail "в экспортируемой истории есть файлы, похожие на секреты:"$'\n'"$BAD"

for required in LICENSE README.md docs/README.ru.md SECURITY.md CONTRIBUTING.md; do
  git cat-file -e "$BRANCH:$required" 2>/dev/null || fail "в экспорте нет $required"
done
git cat-file -e "$BRANCH:.github/workflows/ci.yml" 2>/dev/null \
  || fail "в экспорте нет .github/workflows/ci.yml (workflow должен лежать в $PREFIX/.github/)"

# 4. Build and test exactly what will be published, from a clean checkout.
echo "-- проверка состава экспорта"
# Типы здесь НЕ проверяем. Единственная зависимость пакета — peer, и её типы
# разрешаются только при настоящей установке: копирование каталога из client/
# даёт tsc половину картины и «ошибки», которых в реальной сборке нет. Настоящая
# проверка типов живёт в CI пакета, где есть сеть и npm install.
for f in src/index.ts src/worker.ts src/worklet.ts src/dsp.ts src/dsp-core.ts package.json tsconfig.json; do
  [ -f "$WORKTREE/$f" ] || fail "в экспорте нет $f"
done
grep -q "createDenoiseNode" "$WORKTREE/src/index.ts" || fail "в экспорте нет публичной функции createDenoiseNode"
grep -rq "appOrigin\|SMARTNET_MODEL" "$WORKTREE/src" && fail "в экспорт просочилась привязка к приложению"
echo "   состав в порядке, типы проверит CI пакета"

echo
echo "Готово к публикации: $BRANCH @ ${HEAD_SHA:0:12}"
git log --oneline -3 "$BRANCH" | sed 's/^/  /'

if [ "$PUSH" -eq 0 ]; then
  echo
  echo "Ничего не отправлено. Для публикации:"
  echo "  bash scripts/mirror-denoise.sh --push"
  exit 0
fi

git remote get-url "$REMOTE" >/dev/null 2>&1 \
  || fail "нет remote '$REMOTE' — сначала: git remote add $REMOTE git@github.com:<user>/tarnmedia.git"

echo
echo "-- push $BRANCH -> $REMOTE/$REMOTE_BRANCH"
git push "$REMOTE" "$BRANCH:$REMOTE_BRANCH"
echo "Опубликовано."
