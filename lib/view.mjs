// Что показать по status.json — ОДНА функция для страницы и для тестов (без браузера).
// Режимы:
//   nodata — данных нет или они не того вида: серое «табло ещё не получило данных»;
//   stale  — проверка старше 15 минут: ВСЁ серое, «табло не обновлялось с ЧЧ:ММ» (зелёное по старым
//            данным — ложь: проверяльщик мог умереть, а узлы — вместе с ним);
//   allred — свежо, и не отвечает ни один узел: «не отвечает ничего с ЧЧ:ММ»;
//   fresh  — обычный светофор.
// Время — по Москве (ЧЧ:ММ; если не сегодня — ДД.ММ ЧЧ:ММ).

export const STALE_MS = 15 * 60 * 1000;
const TZ = "Europe/Moscow";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

const fmt = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function parts(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.day}.${p.month}`, time: `${p.hour}:${p.minute}` };
}

/** ЧЧ:ММ по Москве; если день другой, чем nowMs, — ДД.ММ ЧЧ:ММ. */
export function moment(iso, nowMs) {
  const t = parts(Date.parse(iso));
  return parts(nowMs).day === t.day ? t.time : `${t.day} ${t.time}`;
}

export function isValid(data) {
  return (
    !!data &&
    typeof data === "object" &&
    data.schema === 1 &&
    ISO.test(data.checkedAt || "") &&
    Array.isArray(data.nodes) &&
    data.nodes.length > 0 &&
    data.nodes.every((n) => n && typeof n.name === "string" && typeof n.ok === "boolean" && ISO.test(n.since || ""))
  );
}

export function view(data, nowMs) {
  if (!isValid(data)) {
    return { mode: "nodata", color: "grey", headline: "Табло ещё не получило данных", nodes: [], feed: [], checked: "" };
  }
  const checkedMs = Date.parse(data.checkedAt);
  const checked = moment(data.checkedAt, nowMs);
  const feed = (Array.isArray(data.feed) ? data.feed : [])
    .filter((f) => f && typeof f.name === "string" && ISO.test(f.at || ""))
    .map((f) => ({ when: moment(f.at, nowMs), text: `${f.name} ${f.ok ? "снова отвечает" : "не отвечает"}`, ok: f.ok === true }));
  if (nowMs - checkedMs > STALE_MS) {
    return {
      mode: "stale",
      color: "grey",
      headline: `Табло не обновлялось с ${checked}`,
      nodes: data.nodes.map((n) => ({ name: n.name, color: "grey", note: "нет свежей проверки" })),
      feed,
      checked,
    };
  }
  const nodes = data.nodes.map((n) => ({
    name: n.name,
    color: n.ok ? "green" : "red",
    note: `${n.ok ? "отвечает" : "не отвечает"} с ${moment(n.since, nowMs)}${n.detail ? ` · ${n.detail}` : ""}`,
  }));
  const down = data.nodes.filter((n) => !n.ok);
  if (down.length === data.nodes.length) {
    // «С какого момента не отвечает НИЧЕГО» — когда погас последний.
    const last = down.map((n) => n.since).sort().at(-1);
    return { mode: "allred", color: "red", headline: `Не отвечает ничего с ${moment(last, nowMs)}`, nodes, feed, checked };
  }
  if (down.length === 0) return { mode: "fresh", color: "green", headline: "Всё работает", nodes, feed, checked };
  return { mode: "fresh", color: "red", headline: `Не отвечает: ${down.map((n) => n.name).join(", ")}`, nodes, feed, checked };
}
