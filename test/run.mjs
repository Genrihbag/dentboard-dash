#!/usr/bin/env node
// Тесты табло dash.dentboard.ru — без сети и без браузера. Вход гейта: `pnpm run check:dash`;
// в открытом репозитории табло — шаг «Тесты табло» перед каждой публикацией.
//   · проверяльщик на заглушках: всё живо, часть мертва, всё мертво, предел времени, повтор,
//     сеть проверяльщика лежит, балансировщики по адресам, база по сводке готовности;
//   · логика страницы (lib/view.mjs) без браузера: свежо, устарело, всё красное, граница 15 минут;
//   · публикуемое: нет адресов и внутренних имён — с положительным контролем каждой порчи;
//   · workflow без секретов; права — по заданию, ровно заданный набор (с положительным контролем).
// Ноль прошедших — отказ; число тестов не меньше MIN (пропавший блок не выглядит зелёным).
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG, CONTROL_URL } from "../lib/catalog.mjs";
import { problems, textProblems } from "../lib/sanitize.mjs";
import { nextState, FEED_MAX } from "../lib/state.mjs";
import { view, STALE_MS } from "../lib/view.mjs";
import { runOnce, EXIT } from "../check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DASH = join(HERE, "..");
const MIN = 50;
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok ${name}`);
  } catch (e) {
    failed++;
    console.log(`  !! ${name}\n       ${e.message}`);
  }
}
function eq(a, b, what = "") {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${what}: получено ${sa}, ожидалось ${sb}`);
}
function yes(v, what) {
  if (!v) throw new Error(what);
}

/* ── заглушечный мир ─────────────────────────────────────────────────────────────────────── */
const IPS = ["203.0.113.10", "203.0.113.20"];
const okBody = (url) => {
  if (url.endsWith("/api/v1/health")) return '{"status":"ok","service":"bff"}';
  if (url.endsWith("/api/v1/health/ready")) return '{"status":"ok","service":"bff","checks":{"redis":{"up":true},"postgres":{"up":true}}}';
  // Так отвечает Grafana с hide_version (ревью 28.11.2026): без version и commit.
  if (url.endsWith("/api/health")) return '{"database":"ok"}';
  return "<!doctype html><title>x</title>";
};
/**
 * pages: url → "dead" | "hang" | {status, body} | [последовательность ответов по попыткам]
 * doors: ip → false (мёртв); ips: список | "dead"; control: false — сеть проверяльщика лежит.
 */
function world({ pages = {}, doors = {}, ips = IPS, control = true } = {}) {
  const calls = new Map();
  const answer = (spec, url, signal) => {
    if (spec === "dead") return Promise.reject(new Error(`connect ECONNREFUSED ${IPS[0]}:443`));
    if (spec === "hang") return new Promise((_, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
    const { status = 200, body = okBody(url) } = spec || {};
    return Promise.resolve({ status, text: async () => body });
  };
  return {
    calls,
    timeoutMs: 40,
    retryDelayMs: 0,
    fetch: (url, { signal } = {}) => {
      const n = (calls.get(url) || 0) + 1;
      calls.set(url, n);
      if (url === CONTROL_URL) return control ? Promise.resolve({ status: 200, text: async () => "" }) : Promise.reject(new Error("ENETUNREACH"));
      let spec = pages[url];
      if (Array.isArray(spec)) spec = spec[Math.min(n, spec.length) - 1];
      return answer(spec, url, signal);
    },
    resolve4: async () => {
      if (ips === "dead") throw new Error("queryA ETIMEOUT app.dentboard.ru");
      return ips;
    },
    fetchAt: async (ip) => {
      if (doors[ip] === false) throw new Error(`connect ECONNREFUSED ${ip}:443`);
      if (doors[ip] === "hang") return new Promise(() => {});
      return { status: 200, text: async () => '{"status":"ok"}' };
    },
  };
}
const url = (id) => CATALOG.find((c) => c.id === id).url;
const allPages = (spec) => Object.fromEntries(CATALOG.filter((c) => c.url).map((c) => [c.url, spec]));
const T0 = Date.parse("2026-11-28T09:00:00.000Z"); // 12:00 МСК
const tmp = mkdtempSync(join(tmpdir(), "dash-test-"));
let fileNo = 0;
async function round(w, prev = null, now = T0) {
  const p = join(tmp, `s${++fileNo}.json`);
  if (prev) writeFileSync(p, JSON.stringify(prev));
  const r = await runOnce({ deps: w, statePath: p, outPath: p, now });
  return { ...r, path: p, written: existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null };
}
const byId = (s) => Object.fromEntries(s.nodes.map((n) => [n.id, n]));

console.log("табло dash.dentboard.ru:");

/* ── проверяльщик ────────────────────────────────────────────────────────────────────────── */
await test("всё живо: все узлы зелёные, записано, лента пуста", async () => {
  const r = await round(world());
  eq(r.code, EXIT.written, "код");
  eq(r.written.nodes.map((n) => n.ok), CATALOG.map(() => true), "узлы");
  eq(r.written.nodes.length, CATALOG.length, "число узлов");
  eq(byId(r.written).balancers.detail, "2 из 2", "балансировщики");
  eq(r.written.feed, [], "лента");
});
await test("часть мертва: портал 502 и резервная площадка молчит — красные только они", async () => {
  const r = await round(world({ pages: { [url("portal")]: { status: 502 }, [url("home")]: "dead" } }));
  const n = byId(r.written);
  eq([n.portal.ok, n.home.ok], [false, false], "мёртвые");
  eq(CATALOG.filter((c) => !["portal", "home"].includes(c.id)).map((c) => n[c.id].ok), Array(CATALOG.length - 2).fill(true), "живые");
});
await test("всё мертво при живой сети проверяльщика: все красные, записано", async () => {
  const r = await round(world({ pages: allPages("dead"), ips: "dead" }));
  eq(r.code, EXIT.written, "код");
  eq(r.written.nodes.every((x) => !x.ok), true, "все красные");
  eq(byId(r.written).balancers.detail, "0 из 0", "балансировщики без DNS");
});
await test("предел времени: висящий запрос — красный узел, круг не висит", async () => {
  const t = Date.now();
  const r = await round(world({ pages: { [url("cabinet")]: "hang" }, doors: { [IPS[1]]: "hang" } }));
  yes(Date.now() - t < 2000, `круг шёл ${Date.now() - t} мс`);
  eq(byId(r.written).cabinet.ok, false, "кабинет");
  eq(byId(r.written).balancers, { ...byId(r.written).balancers, ok: false, detail: "1 из 2" }, "балансировщики");
  eq(byId(r.written).site.ok, true, "сайт не задет");
});
await test("повтор: разовый сбой не красит узел, запросов два", async () => {
  const w = world({ pages: { [url("site")]: ["dead", { status: 200 }] } });
  const r = await round(w);
  eq(byId(r.written).site.ok, true, "сайт");
  eq(w.calls.get(url("site")), 2, "попыток");
});
await test("повтор не прячет настоящий отказ: два сбоя подряд — красный", async () => {
  const r = await round(world({ pages: { [url("site")]: ["dead", "dead"] } }));
  eq(byId(r.written).site.ok, false, "сайт");
});
await test("живой узел опрашивается ОДИН раз (повтор только после отказа)", async () => {
  const w = world();
  await round(w);
  eq(w.calls.get(url("site")), 1, "попыток");
});
await test("сеть проверяльщика лежит: НЕ записано, прежний файл не тронут", async () => {
  const prev = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: true })), T0 - 300_000);
  const r = await round(world({ control: false, pages: allPages("dead") }), prev);
  eq(r.code, EXIT.networkDown, "код");
  eq(r.written, prev, "файл");
});
await test("база по сводке: 503 с живой базой (лёг Redis) — база ЗЕЛЁНАЯ", async () => {
  const body = '{"status":"degraded","checks":{"redis":{"up":false},"postgres":{"up":true}}}';
  const r = await round(world({ pages: { [url("database")]: { status: 503, body } } }));
  eq(byId(r.written).database.ok, true, "база");
});
await test("база по сводке: postgres.up=false — база красная, сервер приложения зелёный", async () => {
  const body = '{"status":"degraded","checks":{"redis":{"up":true},"postgres":{"up":false}}}';
  const r = await round(world({ pages: { [url("database")]: { status: 503, body } } }));
  eq([byId(r.written).database.ok, byId(r.written).api.ok], [false, true], "база, сервер");
});
await test("база: ответ не JSON (страница ошибки балансировщика) — красная", async () => {
  const r = await round(world({ pages: { [url("database")]: { status: 502, body: "<html>bad gateway</html>" } } }));
  eq(byId(r.written).database.ok, false, "база");
});
await test("сервер приложения: 200, но не {status:ok} — красный", async () => {
  const r = await round(world({ pages: { [url("api")]: { status: 200, body: '{"status":"starting"}' } } }));
  eq(byId(r.written).api.ok, false, "сервер");
});
await test("резервная площадка: Grafana без базы — красная", async () => {
  const r = await round(world({ pages: { [url("home")]: { status: 503, body: '{"database":"failing"}' } } }));
  eq(byId(r.written).home.ok, false, "площадка");
});
await test("страница: переадресация 301 — узел жив", async () => {
  const r = await round(world({ pages: { [url("site")]: { status: 301, body: "" } } }));
  eq(byId(r.written).site.ok, true, "сайт");
});
await test("балансировщик: один из двух мёртв — красный «1 из 2»", async () => {
  const r = await round(world({ doors: { [IPS[0]]: false } }));
  eq([byId(r.written).balancers.ok, byId(r.written).balancers.detail], [false, "1 из 2"], "балансировщики");
});
await test("ошибки с адресами в публикацию не попадают", async () => {
  const r = await round(world({ pages: allPages("dead"), doors: { [IPS[0]]: false } }));
  const text = readFileSync(r.path, "utf8");
  yes(!text.includes("203.0.113") && !/ECONNREFUSED|ETIMEOUT/.test(text), `в файле: ${text.slice(0, 200)}`);
});

/* ── смены и лента ───────────────────────────────────────────────────────────────────────── */
await test("смена состояния: запись в ленте, since обновлён; без смены since сохраняется", async () => {
  const a = await round(world(), null, T0);
  const b = await round(world({ pages: { [url("portal")]: "dead" } }), a.written, T0 + 300_000);
  const n = byId(b.written);
  eq(n.portal.since, new Date(T0 + 300_000).toISOString(), "since портала");
  eq(n.site.since, new Date(T0).toISOString(), "since сайта");
  eq(b.written.feed.map((f) => [f.id, f.ok]), [["portal", false]], "лента");
  const c = await round(world(), b.written, T0 + 600_000);
  eq(c.written.feed.map((f) => [f.id, f.ok]), [["portal", true], ["portal", false]], "лента после возврата");
});
await test("лента не длиннее FEED_MAX, новое сверху", async () => {
  let s = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: true })), T0);
  for (let i = 1; i <= FEED_MAX + 10; i++) s = nextState(s, CATALOG.map((c) => ({ id: c.id, ok: c.id !== "site" || i % 2 === 0 })), T0 + i * 300_000);
  eq(s.feed.length, FEED_MAX, "длина");
  eq(s.feed[0].at, new Date(T0 + (FEED_MAX + 10) * 300_000).toISOString(), "новое сверху");
});
await test("порченый прежний файл — начало с чистого листа, не падение", async () => {
  const p = join(tmp, "broken.json");
  writeFileSync(p, "{не json");
  const r = await runOnce({ deps: world(), statePath: p, outPath: p, now: T0 });
  eq(r.code, EXIT.written, "код");
  eq(JSON.parse(readFileSync(p, "utf8")).feed, [], "лента");
});
await test("чужое в прежней ленте (лишний узел, подменённое имя) в публикацию не проходит", async () => {
  const prev = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: true })), T0);
  prev.feed = [
    { at: new Date(T0).toISOString(), id: "evil", name: "сервер 10.0.0.5", ok: false },
    { at: new Date(T0).toISOString(), id: "site", name: "bff на 10.0.0.5", ok: false },
  ];
  const s = nextState(prev, CATALOG.map((c) => ({ id: c.id, ok: true })), T0 + 300_000);
  eq(s.feed.map((f) => [f.id, f.name]), [["site", "Сайт"]], "лента");
  eq(problems(s), [], "проверка публикации");
});
await test("узел без результата пробы — красный, а не пропавший", async () => {
  const s = nextState(null, CATALOG.filter((c) => c.id !== "home").map((c) => ({ id: c.id, ok: true })), T0);
  eq(byId(s).home.ok, false, "площадка");
  eq(s.nodes.length, CATALOG.length, "число узлов");
});

/* ── логика страницы (без браузера) ──────────────────────────────────────────────────────── */
const good = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: true })), T0);
await test("страница: свежо и всё живо — зелёное «Всё работает»", () => {
  const v = view(good, T0 + 60_000);
  eq([v.mode, v.color, v.headline], ["fresh", "green", "Всё работает"], "вид");
  eq(v.nodes.every((n) => n.color === "green"), true, "узлы");
  eq(v.checked, "12:00", "время проверки по Москве");
});
await test("страница: 14 минут 59 секунд — ещё свежо (здесь НЕ должно сереть)", () => {
  eq(view(good, T0 + STALE_MS - 1000).mode, "fresh", "режим");
});
await test("страница: 16 минут — серое «Табло не обновлялось с 12:00», узлы серые", () => {
  const v = view(good, T0 + 16 * 60_000);
  eq([v.mode, v.color, v.headline], ["stale", "grey", "Табло не обновлялось с 12:00"], "вид");
  eq(v.nodes.every((n) => n.color === "grey"), true, "все серые");
});
await test("страница: устарело на сутки — время проверки с датой «28.11 12:00»", () => {
  const v = view(good, T0 + 26 * 3600_000);
  eq(v.headline, "Табло не обновлялось с 28.11 12:00", "заголовок");
});
const red = (() => {
  let s = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: true })), T0);
  s = nextState(s, CATALOG.map((c) => ({ id: c.id, ok: c.id !== "site" })), T0 + 300_000); // 12:05 — сайт
  s = nextState(s, CATALOG.map((c) => ({ id: c.id, ok: false })), T0 + 600_000); // 12:10 — всё
  return s;
})();
await test("страница: всё красное — «Не отвечает ничего с 12:10» (когда погас последний)", () => {
  const v = view(red, T0 + 660_000);
  eq([v.mode, v.color, v.headline], ["allred", "red", "Не отвечает ничего с 12:10"], "вид");
  eq(v.nodes.every((n) => n.color === "red"), true, "узлы");
});
await test("страница: красное почти всё, но один жив — НЕ «ничего», а перечень", () => {
  const s = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: c.id === "status" })), T0);
  const v = view(s, T0 + 60_000);
  eq(v.mode, "fresh", "режим");
  yes(v.headline.startsWith("Не отвечает: Сайт, "), `заголовок «${v.headline}»`);
  yes(!v.headline.includes("Страница состояния"), "живой узел в перечне мёртвых");
});
await test("страница: всё красное И устарело — серое (старые красные данные тоже не правда)", () => {
  eq(view(red, T0 + 600_000 + 16 * 60_000).mode, "stale", "режим");
});
await test("страница: нет данных / чужой вид — серое «ещё не получило данных»", () => {
  for (const d of [null, {}, { schema: 2, checkedAt: good.checkedAt, nodes: good.nodes }, { ...good, checkedAt: "вчера" }, { ...good, nodes: [] }]) {
    eq(view(d, T0).mode, "nodata", `данные ${JSON.stringify(d)?.slice(0, 40)}`);
  }
});
await test("страница: лента словами и временем по Москве", () => {
  const v = view(red, T0 + 660_000);
  eq(v.feed[v.feed.length - 1], { when: "12:05", text: "Сайт не отвечает", ok: false }, "первая смена");
});
await test("страница: подпись узла — с какого времени и «N из M»", () => {
  const s = nextState(null, CATALOG.map((c) => ({ id: c.id, ok: c.id !== "balancers", detail: c.id === "balancers" ? "1 из 2" : undefined })), T0);
  const b = view(s, T0).nodes.find((n) => n.name === "Балансировщики");
  eq([b.color, b.note], ["red", "не отвечает с 12:00 · 1 из 2"], "балансировщики");
});

/* ── публикуемое: без адресов и внутренних имён ───────────────────────────────────────────── */
await test("настоящая публикация проходит проверку (здесь НЕ должно сработать)", async () => {
  for (const s of [good, red, (await round(world({ doors: { [IPS[0]]: false } }))).written]) eq(problems(s), [], "находки");
});
const spoil = [
  ["IPv4 в имени", (s) => (s.nodes[0].name = "Сайт 203.0.113.10")],
  ["IPv6 в имени", (s) => (s.nodes[0].name = "Сайт 2001:db8::1")],
  ["версия", (s) => (s.nodes[0].name = "Сервер v2.54.1")],
  ["внутреннее имя двери", (s) => (s.nodes[0].name = "door-1")],
  ["внутреннее имя службы", (s) => (s.nodes[0].name = "bff отвечает")],
  ["внутренний хост", (s) => (s.nodes[0].name = "db.internal")],
  ["ссылка", (s) => (s.nodes[0].name = "см. https://grafana.dentboard.ru")],
  ["лишнее поле с текстом ошибки", (s) => (s.nodes[0].error = "ECONNREFUSED")],
  ["подробность не вида «N из M»", (s) => (s.nodes[5].detail = "203.0.113.10 мёртв")],
  ["лишнее поле верхнего уровня", (s) => (s.addrs = ["x"])],
  ["имя в ленте с адресом", (s) => s.feed.push({ at: s.checkedAt, id: "site", name: "10.88.0.6", ok: false })],
  ["момент не ISO", (s) => (s.checkedAt = "12:00")],
];
for (const [name, f] of spoil) {
  await test(`публикация отвергнута: ${name} (положительный контроль)`, () => {
    const s = structuredClone(good);
    f(s);
    yes(problems(s).length > 0, "порча прошла проверку");
  });
}
await test("отвергнутая публикация не записывается (код 4, файл не тронут)", async () => {
  const bad = CATALOG.map((c) => (c.id === "site" ? { ...c, name: "Сайт на 203.0.113.10" } : c));
  const p = join(tmp, "unsafe.json");
  writeFileSync(p, JSON.stringify(good));
  const r = await runOnce({ deps: world(), statePath: p, outPath: p, now: T0, catalog: bad });
  eq(r.code, EXIT.unsafe, "код");
  eq(JSON.parse(readFileSync(p, "utf8")), good, "файл");
});
await test("каталог: имена по-русски и без адресов и внутренних имён", () => {
  for (const c of CATALOG) {
    yes(/[А-Яа-яЁё]/.test(c.name), `${c.id}: имя не по-русски`);
    eq(textProblems(c.id, c.name), [], c.id);
  }
});
await test("публикуемые файлы страницы (index.html, lib/view.mjs) — без адресов и внутренних имён", () => {
  let seen = 0;
  for (const f of ["site/index.html", "lib/view.mjs"]) {
    const s = readFileSync(join(DASH, f), "utf8");
    yes(s.length > 500, `${f}: пуст`);
    eq(textProblems(f, s), [], f);
    seen++;
  }
  eq(seen, 2, "осмотрено файлов");
});
await test("проверка текста ловит адрес в странице (положительный контроль)", () => {
  const s = readFileSync(join(DASH, "site/index.html"), "utf8").replace("</main>", "<!-- 192.168.1.68 --></main>");
  yes(textProblems("index.html", s).length > 0, "адрес не пойман");
});

/* ── workflow ─────────────────────────────────────────────────────────────────────────────── */
const wf = readFileSync(join(DASH, "workflow/dash.yml"), "utf8");
const secretRefs = (s) => [...s.matchAll(/\bsecrets\.\w+/g)].map((m) => m[0]);
await test("workflow без секретов, только встроенный github.token", () => {
  eq(secretRefs(wf), [], "ссылки на секреты");
  yes(/\$\{\{\s*github\.token\s*\}\}/.test(wf), "нет github.token для записи в ветку data");
});
await test("поиск секретов ловит `secrets.X` (положительный контроль)", () => {
  eq(secretRefs(wf + "\n        env: { T: ${{ secrets.DASH_TOKEN }} }\n"), ["secrets.DASH_TOKEN"], "найдено");
});
await test("workflow: расписание каждые 5 минут, петля, тесты до публикации", () => {
  yes(/cron:\s*"\*\/5 \* \* \* \*"/.test(wf), "нет cron */5");
  yes(/workflow_dispatch:/.test(wf), "нет workflow_dispatch (перезапуск петли)");
  yes(wf.indexOf("node test/run.mjs") > 0 && wf.indexOf("node test/run.mjs") < wf.indexOf("bash workflow/loop.sh"), "тесты не до петли");
  const loop = readFileSync(join(DASH, "workflow/loop.sh"), "utf8");
  yes(/gh workflow run dash\.yml/.test(loop), "петля себя не перезапускает");
  yes(/set -Eeuo pipefail/.test(loop), "петля без set -Eeuo pipefail");
});

// Права workflow ПО ЗАДАНИЮ (ревью 28.11.2026): у петли проверок нет pages и id-token, у публикации —
// нет записи в репозиторий и перезапуска. Разбор — по строкам: YAML-библиотеки у табло нет.
const WANT_PERMS = {
  top: {},
  check: { contents: "write", actions: "write" },
  pages: { contents: "read", pages: "write", "id-token": "write" },
};
function workflowPermissions(text) {
  const out = { top: null, jobs: {} };
  let job = null;
  let block = null; // объект, куда пишутся строки «право: уровень»
  let blockIndent = -1;
  let inJobs = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    if (block && indent > blockIndent) {
      const m = line.match(/^\s*([\w-]+):\s*([\w-]+)\s*$/);
      if (m) block[m[1]] = m[2];
      continue;
    }
    block = null;
    if (indent === 0) {
      inJobs = /^jobs:\s*$/.test(line);
      job = null;
      const top = line.match(/^permissions:\s*(\{\s*\})?\s*$/);
      if (top) {
        out.top = {};
        if (!top[1]) [block, blockIndent] = [out.top, 0];
      }
      continue;
    }
    if (inJobs && indent === 2) {
      const j = line.match(/^ {2}([\w-]+):\s*$/);
      job = j ? j[1] : null;
      continue;
    }
    if (job && indent === 4) {
      const p = line.match(/^ {4}permissions:\s*(\{\s*\})?\s*$/);
      if (p) {
        out.jobs[job] = {};
        if (!p[1]) [block, blockIndent] = [out.jobs[job], 4];
      }
    }
  }
  return out;
}
const permProblems = (text) => {
  const got = workflowPermissions(text);
  const bad = [];
  if (JSON.stringify(got.top) !== JSON.stringify(WANT_PERMS.top)) bad.push(`верхний уровень: ${JSON.stringify(got.top)}`);
  for (const j of ["check", "pages"]) {
    if (JSON.stringify(got.jobs[j]) !== JSON.stringify(WANT_PERMS[j])) bad.push(`${j}: ${JSON.stringify(got.jobs[j])}`);
  }
  return bad;
};
await test("workflow: права по заданию — у петли нет pages и id-token, у публикации нет записи", () => {
  const got = workflowPermissions(wf);
  eq(Object.keys(got.jobs).sort(), ["check", "pages"], "задания с правами");
  eq(permProblems(wf), [], "права");
});
await test("сверка прав ловит id-token у петли и права на верхнем уровне (положительный контроль)", () => {
  const leak = wf.replace("      actions: write # перезапуск петли\n", "      actions: write # перезапуск петли\n      id-token: write\n");
  yes(leak !== wf, "порча не состоялась");
  yes(permProblems(leak).some((p) => p.startsWith("check:")), "id-token у петли не пойман");
  const top = wf.replace("permissions: {}\n", "permissions:\n  contents: write\n");
  yes(top !== wf, "порча верхнего уровня не состоялась");
  yes(permProblems(top).some((p) => p.startsWith("верхний уровень")), "права на верхнем уровне не пойманы");
});

rmSync(tmp, { recursive: true, force: true });
console.log(`табло: прошло ${passed}, упало ${failed}`);
if (failed || passed < MIN) {
  console.error(`!! табло: ${failed} упало${passed < MIN ? `, прошло ${passed} < ${MIN}` : ""}`);
  process.exit(1);
}
