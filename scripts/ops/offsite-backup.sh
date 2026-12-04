#!/usr/bin/env bash
# Agent Hub の DB バックアップを暗号化して PC の外（Cloudflare R2）へ複製する。
# agenthub-backup.service の成功後に agenthub-offsite.service から起動する（docs/deployment.md「PC の外への複製」）。
#
# - 暗号化: age（公開鍵で暗号化。復号の秘密鍵は PC の外でも保管する）
# - 転送: wrangler r2 object put（Wrangler のログインを使い、新しい認証情報は作らない）
# - 確認: 送った物を取り直して SHA-256 を比べる。秘密鍵がある場合は復号して元と一致するかも確かめる
# - 保持: バケットのライフサイクル規則（14日で削除）
#
# 環境変数:
#   AGENTHUB_BACKUP_DB            対象DB名（既定 agenthub_prod）
#   AGENTHUB_BACKUP_DIR           バックアップの置き場（既定 ~/.local/state/agenthub/backups）
#   AGENTHUB_AGE_RECIPIENT_FILE   age の公開鍵のファイル（必須）
#   AGENTHUB_AGE_IDENTITY_FILE    age の秘密鍵のファイル（任意。あれば復号して確かめる）
#   AGENTHUB_OFFSITE_TARGET       送り先。r2:<バケット> または dir:<絶対パス>（dir は試験用）
#   AGENTHUB_OFFSITE_STATE        最後に送った記録（既定 ~/.local/state/agenthub/offsite.json）
#   WRANGLER                      wrangler の実行ファイル（既定 wrangler）
set -euo pipefail

DB="${AGENTHUB_BACKUP_DB:-agenthub_prod}"
DIR="${AGENTHUB_BACKUP_DIR:-$HOME/.local/state/agenthub/backups}"
RECIPIENT_FILE="${AGENTHUB_AGE_RECIPIENT_FILE:-}"
IDENTITY_FILE="${AGENTHUB_AGE_IDENTITY_FILE:-}"
TARGET="${AGENTHUB_OFFSITE_TARGET:-}"
STATE="${AGENTHUB_OFFSITE_STATE:-$HOME/.local/state/agenthub/offsite.json}"
WRANGLER="${WRANGLER:-wrangler}"

fail() {
  echo "offsite failed: $*" >&2
  exit 1
}

[[ "$DB" =~ ^[a-z0-9_]+$ ]] || fail "AGENTHUB_BACKUP_DB must match ^[a-z0-9_]+\$"
[[ -n "$RECIPIENT_FILE" && -s "$RECIPIENT_FILE" ]] || fail "AGENTHUB_AGE_RECIPIENT_FILE is missing"
case "$TARGET" in
  r2:*) BUCKET="${TARGET#r2:}"; [[ "$BUCKET" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || fail "invalid bucket name" ;;
  dir:/*) DEST_DIR="${TARGET#dir:}" ;;
  *) fail "AGENTHUB_OFFSITE_TARGET must be r2:<bucket> or dir:<absolute path>" ;;
esac
command -v age >/dev/null || fail "age not found"

src="$(find "$DIR" -maxdepth 1 -type f -name "$DB-*.dump" -printf '%T@ %p\n' | sort -rn | head -1 | cut -d' ' -f2-)"
[[ -n "$src" ]] || fail "no backup found in $DIR"
src_sha="$(sha256sum "$src" | cut -d' ' -f1)"

# 同じバックアップは送り直さない
if [[ -s "$STATE" ]] && grep -q "\"sourceSha256\":\"$src_sha\"" "$STATE"; then
  echo "offsite skip: already sent $(basename "$src")"
  exit 0
fi

umask 077
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
name="$(basename "$src").age"
enc="$work/$name"

age -R "$RECIPIENT_FILE" -o "$enc" "$src"
if [[ -n "$IDENTITY_FILE" ]]; then
  age -d -i "$IDENTITY_FILE" -o "$work/check.dump" "$enc"
  [[ "$(sha256sum "$work/check.dump" | cut -d' ' -f1)" == "$src_sha" ]] || fail "decrypted copy does not match the source"
  rm -f -- "$work/check.dump"
fi
enc_sha="$(sha256sum "$enc" | cut -d' ' -f1)"

if [[ -n "${BUCKET:-}" ]]; then
  "$WRANGLER" r2 object put "$BUCKET/$name" --file "$enc" --remote --content-type application/octet-stream >/dev/null
  "$WRANGLER" r2 object get "$BUCKET/$name" --file "$work/remote.age" --remote >/dev/null
  where="r2://$BUCKET/$name"
else
  mkdir -p "$DEST_DIR"
  cp -- "$enc" "$DEST_DIR/$name"
  cp -- "$DEST_DIR/$name" "$work/remote.age"
  where="$DEST_DIR/$name"
fi
[[ "$(sha256sum "$work/remote.age" | cut -d' ' -f1)" == "$enc_sha" ]] || fail "uploaded copy does not match"

mkdir -p "$(dirname "$STATE")"
printf '{"sentAt":"%s","object":"%s","sourceSha256":"%s","encryptedSha256":"%s","bytes":%s}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$where" "$src_sha" "$enc_sha" "$(stat -c %s "$enc")" >"$STATE"
echo "offsite ok: $where ($(stat -c %s "$enc") bytes)"
