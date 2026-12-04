#!/usr/bin/env bash
# Agent Hub の DB バックアップ（pg_dump のカスタム形式）。
# 毎日の実行は ops/systemd/agenthub-backup.timer（手順は docs/deployment.md の「本番のバックアップ」）。
#
# 接続は libpq の既定（ローカルは Unix ソケットの peer 認証）。パスワードや接続文字列は引数に取らない。
# 環境変数:
#   AGENTHUB_BACKUP_DB         対象DB名（既定 agenthub_prod。英小文字・数字・_ のみ）
#   AGENTHUB_BACKUP_DIR        保存先の絶対パス（既定 ~/.local/state/agenthub/backups。700 で作る）
#   AGENTHUB_BACKUP_KEEP_DAYS  この日数より古いものを消す（既定 14）
#   AGENTHUB_BACKUP_KEEP_MIN   新しい順にこの数は日数に関係なく残す（既定 7）
set -euo pipefail

DB="${AGENTHUB_BACKUP_DB:-agenthub_prod}"
DIR="${AGENTHUB_BACKUP_DIR:-$HOME/.local/state/agenthub/backups}"
KEEP_DAYS="${AGENTHUB_BACKUP_KEEP_DAYS:-14}"
KEEP_MIN="${AGENTHUB_BACKUP_KEEP_MIN:-7}"

fail() {
  echo "backup failed: $*" >&2
  exit 1
}

# DB名に接続文字列（key=value や URI）を渡せないようにする。
[[ "$DB" =~ ^[a-z0-9_]+$ ]] || fail "AGENTHUB_BACKUP_DB must match ^[a-z0-9_]+\$"
[[ "$DIR" == /* ]] || fail "AGENTHUB_BACKUP_DIR must be an absolute path"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ && "$KEEP_MIN" =~ ^[0-9]+$ ]] || fail "KEEP_DAYS / KEEP_MIN must be integers"
((KEEP_MIN >= 1)) || fail "KEEP_MIN must be at least 1"

umask 077
mkdir -p "$DIR"
chmod 700 "$DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$DIR/$DB-$stamp.dump"
tmp="$out.partial"
trap 'rm -f -- "$tmp"' EXIT

# クライアントの版を DB サーバの版と揃える。新しい版の pg_dump で取ると、同じ版の pg_restore でしか戻せず、
# 復元時に未知の設定（transaction_timeout 等）で失敗する。Debian 系では PGCLUSTER=<版>/<クラスタ> で選ぶ。
server_major="$(psql -X -d "$DB" -Atc 'show server_version_num')"
server_major="$((server_major / 10000))"
client_major="$(pg_dump --version | grep -oE '[0-9]+' | head -1)"
[[ "$client_major" == "$server_major" ]] ||
  fail "pg_dump is version $client_major but the server is $server_major (set PGCLUSTER=$server_major/<cluster> or PATH)"

pg_dump -d "$DB" -Fc -f "$tmp"
[[ -s "$tmp" ]] || fail "dump is empty"
# 読み戻せる形式かを確かめてから正式な名前にする（途中で失敗したものは .partial のまま消える）。
pg_restore --list "$tmp" >/dev/null || fail "dump is not readable by pg_restore"
mv -- "$tmp" "$out"
trap - EXIT
echo "backup ok: $out ($(stat -c %s "$out") bytes, $(pg_dump --version))"

# 古いものを消す。ただし新しい順に KEEP_MIN 個は残す（失敗が続いても手元に残るように）。
mapfile -t files < <(find "$DIR" -maxdepth 1 -type f -name "$DB-*.dump" -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
for f in "${files[@]:KEEP_MIN}"; do
  if [[ -n "$(find "$f" -maxdepth 0 -mtime +"$KEEP_DAYS" -print)" ]]; then
    rm -f -- "$f"
    echo "removed old backup: $f"
  fi
done
