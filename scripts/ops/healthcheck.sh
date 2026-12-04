#!/usr/bin/env bash
# Agent Hub 本番の稼働確認（agenthub-healthcheck.timer から5分ごと）。
# - 本番API の health（production・DB 接続）、API と Tunnel のサービス、バックアップと PC 外への複製の新しさを確かめる
# - API のサービスが再起動の上限で止まっていたら、1回だけ起こし直す
# - 結果を状態ファイルに書き、停止・復旧の切り替わりを availability.log に残す（停止の記録）
# 問題があれば終了コード 1（systemctl --user status / journalctl で見える）。
#
# 環境変数（既定値は本番）:
#   AGENTHUB_HEALTH_URL          既定 http://127.0.0.1:19850/api/health
#   AGENTHUB_STATE_DIR           既定 ~/.local/state/agenthub
#   AGENTHUB_BACKUP_DB           既定 agenthub_prod
#   AGENTHUB_BACKUP_MAX_AGE_H    バックアップの許容する古さ（時間、既定 26）
#   AGENTHUB_UNITS               確かめるサービス（空白区切り、既定 "agenthub-prod-api agenthub-prod-tunnel"。空なら確かめない）
set -uo pipefail

URL="${AGENTHUB_HEALTH_URL:-http://127.0.0.1:19850/api/health}"
STATE_DIR="${AGENTHUB_STATE_DIR:-$HOME/.local/state/agenthub}"
DB="${AGENTHUB_BACKUP_DB:-agenthub_prod}"
MAX_AGE_H="${AGENTHUB_BACKUP_MAX_AGE_H:-26}"
UNITS="${AGENTHUB_UNITS-agenthub-prod-api agenthub-prod-tunnel}"
STATE="$STATE_DIR/healthcheck.json"
AVAIL_LOG="$STATE_DIR/availability.log"

umask 077
mkdir -p "$STATE_DIR"
now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
problems=()

# 1. サービス。再起動の上限で止まった API は、停止1回につき1度だけ起こし直す
#    （印は復旧したときに消す。起こし直しは待たずに投げ、結果は次回の確認で見る）
RESTART_MARK="$STATE_DIR/restart-attempted"
for unit in $UNITS; do
  state="$(systemctl --user is-active "$unit" 2>/dev/null || true)"
  if [[ "$state" != active ]]; then
    if [[ "$state" == failed && "$unit" == agenthub-prod-api && ! -e "$RESTART_MARK" ]]; then
      systemctl --user reset-failed "$unit" 2>/dev/null || true
      systemctl --user start --no-block "$unit" 2>/dev/null || true
      : >"$RESTART_MARK"
      echo "$now restart-attempt $unit (was failed)" >>"$AVAIL_LOG"
    fi
    problems+=("service $unit is $state")
  fi
done

# 2. API の health（production で DB に接続できていること）
# DB 停止時の health は 503 + JSON を返すため、応答コードではなく本文で判定する（届かないときだけ unreachable）
body="$(curl -sS --max-time 10 "$URL" 2>/dev/null || true)"
if [[ -z "$body" ]]; then
  problems+=("api health unreachable")
else
  grep -q '"status":"ok"' <<<"$body" || problems+=("api status is not ok")
  grep -q '"db":"ok"' <<<"$body" || problems+=("api db is not ok")
  grep -q '"mode":"production"' <<<"$body" || problems+=("api is not in production mode")
fi

# 3. バックアップと PC 外への複製の新しさ
newest="$(find "$STATE_DIR/backups" -maxdepth 1 -type f -name "$DB-*.dump" -mmin -"$((MAX_AGE_H * 60))" -print -quit 2>/dev/null)"
[[ -n "$newest" ]] || problems+=("no local backup within ${MAX_AGE_H}h")
offsite="$STATE_DIR/offsite.json"
if [[ ! -s "$offsite" ]] || [[ -z "$(find "$offsite" -mmin -"$((MAX_AGE_H * 60))" -print 2>/dev/null)" ]]; then
  problems+=("no offsite copy within ${MAX_AGE_H}h")
fi

# 4. 記録。停止（API に届かない）と復旧の切り替わりを残す
down=0
for p in "${problems[@]}"; do
  case "$p" in "api health unreachable" | "api status is not ok" | "api db is not ok") down=1 ;; esac
done
prev_down=0
[[ -s "$STATE" ]] && grep -q '"apiDown":true' "$STATE" && prev_down=1
((down)) || rm -f -- "$RESTART_MARK"
if ((down != prev_down)); then
  if ((down)); then echo "$now DOWN api unreachable or unhealthy" >>"$AVAIL_LOG"; else echo "$now UP api healthy" >>"$AVAIL_LOG"; fi
fi

json_problems=""
for p in "${problems[@]}"; do json_problems+="${json_problems:+,}\"$p\""; done
ok=true
((${#problems[@]} == 0)) || ok=false
apiDown=false
((down)) && apiDown=true
printf '{"checkedAt":"%s","ok":%s,"apiDown":%s,"problems":[%s]}\n' "$now" "$ok" "$apiDown" "$json_problems" >"$STATE.tmp"
mv -- "$STATE.tmp" "$STATE"

if [[ "$ok" == true ]]; then
  echo "health ok"
else
  printf 'health problem: %s\n' "${problems[@]}" >&2
  exit 1
fi
