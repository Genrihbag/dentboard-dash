#!/usr/bin/env bash
# Петля табло (workflow/dash.yml): круг проверки на каждой 5-минутной границе, публикация в ветку
# `data` ОДНИМ коммитом (история не копится: лента смен живёт в самом status.json), в конце — вызов
# себя заново. Ничего секретного: GH_TOKEN — встроенный github.token запуска.
#
# Коды check.mjs: 0 — записано; 3 — сеть проверяльщика лежит, 4 — публикация отвергнута
# (адрес или внутреннее имя): в обоих случаях НЕ публикуем, прежняя стареет до серого.
set -Eeuo pipefail
trap 'echo "!! ОТКАЗ: строка $LINENO: $BASH_COMMAND" >&2' ERR
: "${GH_TOKEN:?нужен встроенный github.token}" "${GITHUB_REPOSITORY:?}"
LOOP_SECONDS="${DASH_LOOP_SECONDS:-20400}" # 5 ч 40 мин: запуск GitHub живёт до 6 ч
END=$(($(date +%s) + LOOP_SECONDS))
D="${RUNNER_TEMP:-/tmp}/dash-data"
URL="https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"

rm -rf "$D"
if git ls-remote --exit-code --heads "$URL" data > /dev/null 2>&1; then
  git clone -q --depth 1 --branch data "$URL" "$D"
else
  git init -q -b data "$D"
  git -C "$D" remote add origin "$URL"
fi
git -C "$D" config user.name "dash-bot"
git -C "$D" config user.email "41898282+github-actions[bot]@users.noreply.github.com"

publish() {
  git -C "$D" add status.json
  git -C "$D" diff --cached --quiet && return 0
  if git -C "$D" rev-parse -q --verify HEAD > /dev/null; then
    git -C "$D" commit -q --amend -m "табло: проверка $(date -u +%FT%TZ)"
  else
    git -C "$D" commit -q -m "табло: проверка $(date -u +%FT%TZ)"
  fi
  git -C "$D" push -q -f origin HEAD:data
}

rounds=0
published=0
while :; do
  rounds=$((rounds + 1))
  code=0
  node check.mjs --state "$D/status.json" --out "$D/status.json" || code=$?
  case "$code" in
    0) publish && published=$((published + 1)) || echo "!! публикация в ветку data не удалась — следующий круг повторит" ;;
    3) echo "сеть проверяльщика не отвечает — круг $rounds не опубликован" ;;
    4) echo "!! публикация отвергнута проверкой на адреса — круг $rounds не опубликован" ;;
    *) echo "!! check.mjs: код $code — круг $rounds не опубликован" ;;
  esac
  [ "$(date +%s)" -lt "$END" ] || break
  sleep $((300 - $(date +%s) % 300))
done
echo "петля: кругов $rounds, опубликовано $published"
# Следующая петля. Если вызов не прошёл — поднимет расписание (cron в dash.yml).
gh workflow run dash.yml --ref "${GITHUB_REF_NAME:-main}" || echo "!! перезапуск петли не удался — поднимет расписание"
# Ни одной публикации за всю петлю — запуск красный: это видно во вкладке Actions.
[ "$published" -gt 0 ]
