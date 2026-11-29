// Публикуемое табло — ПУБЛИЧНО (открытый репозиторий, GitHub Pages). Перед каждой записью
// status.json проверяется целиком; любая находка — отказ записи (прежняя публикация остаётся и
// стареет до серого, то есть видна, а не молчит).
//
// Два слоя, оба обязательны:
//   1. форма — только известные ключи и виды значений (лишнее поле вроде `error` с текстом ошибки
//      не пройдёт, даже если в нём сейчас нет ничего опасного);
//   2. содержимое — ни в одной строке нет адреса машины (IPv4/IPv6), версии, внутреннего имени.
// Моменты времени проверяются строгим ISO и в поиск адресов не идут: «10:05:00» похоже на IPv6.

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const SHAPE = {
  top: { schema: "number", checkedAt: "iso", nodes: "array", feed: "array" },
  node: { id: "id", name: "text", ok: "boolean", since: "iso", detail: "detail" },
  feed: { at: "iso", id: "id", name: "text", ok: "boolean" },
};
const REQUIRED = { top: ["schema", "checkedAt", "nodes", "feed"], node: ["id", "name", "ok", "since"], feed: ["at", "id", "name", "ok"] };

export const FORBIDDEN = [
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "адрес IPv4"],
  [/(?:^|[^\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/i, "адрес IPv6"],
  [/\bv?\d+\.\d+\.\d+\b/i, "версия"],
  [/\b(?:door|db-y|kube|obs|wg|vm|pve|proxmox|bff|redis|postgres|haproxy|nginx|grafana|prometheus|docker|selectel|yandex|timeweb)\b/i, "внутреннее имя"],
  [/\b(?:localhost|[\w-]+\.(?:internal|local|lan))\b/i, "внутреннее имя"],
  [/https?:\/\//i, "адрес ссылки"],
];

export function problems(obj) {
  const out = [];
  const text = (where, v) => {
    if (typeof v !== "string") return out.push(`${where}: не строка`);
    if (v.length > 120) out.push(`${where}: длиннее 120 знаков`);
    for (const [re, what] of FORBIDDEN) if (re.test(v)) out.push(`${where}: ${what} в «${v}»`);
  };
  const kind = (where, k, v) => {
    switch (k) {
      case "number":
        if (typeof v !== "number") out.push(`${where}: не число`);
        break;
      case "boolean":
        if (typeof v !== "boolean") out.push(`${where}: не да/нет`);
        break;
      case "iso":
        if (typeof v !== "string" || !ISO.test(v)) out.push(`${where}: не момент ISO`);
        break;
      case "id":
        if (typeof v !== "string" || !/^[a-z]{2,16}$/.test(v)) out.push(`${where}: id не из букв`);
        break;
      case "detail":
        if (typeof v !== "string" || !/^\d{1,2} из \d{1,2}$/.test(v)) out.push(`${where}: подробность не вида «N из M»`);
        break;
      case "text":
        text(where, v);
        break;
      case "array":
        if (!Array.isArray(v)) out.push(`${where}: не список`);
        break;
    }
  };
  const record = (where, o, shape, required) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return out.push(`${where}: не запись`);
    for (const k of Object.keys(o)) {
      if (!(k in shape)) out.push(`${where}: лишнее поле «${k}»`);
      else kind(`${where}.${k}`, shape[k], o[k]);
    }
    for (const k of required) if (!(k in o)) out.push(`${where}: нет поля «${k}»`);
  };
  record("табло", obj, SHAPE.top, REQUIRED.top);
  if (Array.isArray(obj?.nodes)) obj.nodes.forEach((n, i) => record(`узел ${i}`, n, SHAPE.node, REQUIRED.node));
  if (Array.isArray(obj?.feed)) obj.feed.forEach((f, i) => record(`лента ${i}`, f, SHAPE.feed, REQUIRED.feed));
  return out;
}

/** Текст страницы/файла, который публикуется как есть: только слой содержимого. */
export function textProblems(where, s, allow = []) {
  const out = [];
  for (const [re, what] of FORBIDDEN) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const m of s.matchAll(g)) {
      if (allow.some((a) => a.test(m[0]))) continue;
      out.push(`${where}: ${what} «${m[0].trim()}»`);
    }
  }
  return out;
}
