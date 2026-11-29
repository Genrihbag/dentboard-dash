// Состояние табло: светофор узлов и лента смен. Публикуется целиком в status.json.
//   { schema: 1, checkedAt, nodes: [{id, name, ok, since, detail?}], feed: [{at, id, name, ok}] }
// `since` — с какого момента узел в нынешнем состоянии; лента — только СМЕНЫ (новое сверху).
import { CATALOG } from "./catalog.mjs";

export const SCHEMA = 1;
export const FEED_MAX = 50;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/** Прежнее состояние, если оно разумно; иначе null (порченый файл — не повод падать). */
export function validPrev(prev) {
  if (!prev || typeof prev !== "object" || prev.schema !== SCHEMA || !Array.isArray(prev.nodes)) return null;
  const nodes = prev.nodes.filter((n) => n && typeof n.id === "string" && typeof n.ok === "boolean" && ISO.test(n.since || ""));
  const feed = Array.isArray(prev.feed) ? prev.feed.filter((f) => f && typeof f.id === "string" && typeof f.ok === "boolean" && ISO.test(f.at || "")) : [];
  return { nodes, feed };
}

export function nextState(prevRaw, results, now, catalog = CATALOG) {
  const at = new Date(now).toISOString();
  const prev = validPrev(prevRaw);
  const before = new Map((prev?.nodes || []).map((n) => [n.id, n]));
  const got = new Map(results.map((r) => [r.id, r]));
  const fresh = [];
  const nodes = catalog.map((c) => {
    const r = got.get(c.id);
    const ok = r?.ok === true; // узел без результата — не отвечает, а не пропадает с табло
    const p = before.get(c.id);
    const changed = !p || p.ok !== ok;
    if (p && p.ok !== ok) fresh.push({ at, id: c.id, name: c.name, ok });
    const n = { id: c.id, name: c.name, ok, since: changed ? at : p.since };
    if (typeof r?.detail === "string") n.detail = r.detail;
    return n;
  });
  // Прежняя лента пересобирается по каталогу: в публикацию попадают только наши имена, а не то,
  // что лежало в файле (его мог изменить кто угодно с правом записи в ветку данных).
  const names = new Map(catalog.map((c) => [c.id, c.name]));
  const old = (prev?.feed || []).filter((f) => names.has(f.id)).map((f) => ({ at: f.at, id: f.id, name: names.get(f.id), ok: f.ok }));
  const feed = [...fresh, ...old].slice(0, FEED_MAX);
  return { schema: SCHEMA, checkedAt: at, nodes, feed };
}
