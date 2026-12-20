#!/usr/bin/env bash
# Clone the benchmark corpus (bench/corpus.txt) into ./corpus, pinned to bench/corpus.lock when present.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:-$ROOT/corpus}"
mkdir -p "$DEST"
while read -r repo; do
  [[ -z "$repo" || "$repo" == \#* ]] && continue
  name="${repo##*/}"
  if [[ ! -d "$DEST/$name/.git" ]]; then
    git clone -q "https://github.com/$repo.git" "$DEST/$name"
  fi
  pin="$(awk -v n="$name" '$1 == n { print $2 }' "$ROOT/bench/corpus.lock" 2>/dev/null || true)"
  if [[ -n "$pin" ]]; then
    git -C "$DEST/$name" fetch -q origin "$pin" 2>/dev/null || true
    git -C "$DEST/$name" -c advice.detachedHead=false checkout -q "$pin"
  fi
  printf '%s %s\n' "$name" "$(git -C "$DEST/$name" rev-parse --short HEAD)"
done < "$ROOT/bench/corpus.txt"
