// Пробы узлов табло. Все внешние действия — через deps, чтобы тест подставил заглушки:
//   deps.fetch(url, {signal, redirect}) → {status, text()}       (по умолчанию — глобальный fetch)
//   deps.resolve4(host)                 → [ipv4]                   (node:dns/promises)
//   deps.fetchAt(ip, url, {signal})     → {status, text()}         (HTTPS на адрес с именем url)
//   deps.timeoutMs, deps.retryDelayMs
// Результат пробы — только {id, ok, detail?}: текст ошибки (в нём бывают адреса) не выходит наружу.
import { CATALOG, CONTROL_URL } from "./catalog.mjs";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_RETRY_DELAY_MS = 3_000;
const UA = "dentboard-dash/1";

/** fn(signal) с пределом времени; по пределу — отмена запроса и null. Любая ошибка — null. */
async function bounded(fn, ms) {
  const ac = new AbortController();
  let timer;
  try {
    return await Promise.race([
      fn(ac.signal),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          ac.abort();
          resolve(null);
        }, ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function get(deps, url) {
  return bounded(async (signal) => {
    const r = await deps.fetch(url, { signal, redirect: "manual", headers: { "user-agent": UA } });
    return { status: r.status, body: await r.text() };
  }, deps.timeoutMs);
}

const json = (body) => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};

async function evaluate(node, deps) {
  switch (node.kind) {
    case "page": {
      const r = await get(deps, node.url);
      return { ok: !!r && r.status >= 200 && r.status < 400 };
    }
    case "json": {
      const r = await get(deps, node.url);
      return { ok: !!r && r.status === 200 && node.pred(json(r.body)) === true };
    }
    case "ready-db": {
      const r = await get(deps, node.url);
      return { ok: !!r && json(r.body)?.checks?.postgres?.up === true };
    }
    case "doors": {
      const ips = await bounded(() => deps.resolve4(node.host), deps.timeoutMs);
      if (!Array.isArray(ips) || ips.length === 0) return { ok: false, detail: "0 из 0" };
      const url = `https://${node.host}${node.path}`;
      const answers = await Promise.all(
        ips.map((ip) =>
          bounded(async (signal) => {
            const r = await deps.fetchAt(ip, url, { signal });
            return r.status === 200 && json(await r.text())?.status === "ok";
          }, deps.timeoutMs),
        ),
      );
      const good = answers.filter((a) => a === true).length;
      return { ok: good === ips.length, detail: `${good} из ${ips.length}` };
    }
    default:
      throw new Error(`неизвестный вид пробы ${node.kind}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Узел — с одним повтором: разовый сбой сети не красит табло на 5 минут. */
export async function probeNode(node, deps) {
  let r = await evaluate(node, deps);
  if (!r.ok) {
    await sleep(deps.retryDelayMs);
    r = await evaluate(node, deps);
  }
  return { id: node.id, ...r };
}

export async function networkOk(deps) {
  const r = await get(deps, CONTROL_URL);
  return !!r && r.status >= 200 && r.status < 500;
}

export async function probeAll(deps, catalog = CATALOG) {
  return Promise.all(catalog.map((n) => probeNode(n, deps)));
}

/* ── настоящие зависимости ─────────────────────────────────────────────────────────────────── */

export async function realDeps() {
  const { resolve4 } = await import("node:dns/promises");
  const https = await import("node:https");
  const fetchAt = (ip, url, { signal }) => {
    const u = new URL(url);
    return new Promise((resolve, reject) => {
      const req = https.request(
        // servername — имя для TLS: сертификат проверяется по имени кабинета, а не по адресу.
        { host: ip, port: 443, servername: u.hostname, path: u.pathname + u.search, method: "GET", headers: { host: u.hostname, "user-agent": UA }, signal },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => {
            if (body.length < 65_536) body += c;
          });
          res.on("end", () => resolve({ status: res.statusCode, text: async () => body }));
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });
  };
  return { fetch: globalThis.fetch, resolve4, fetchAt, timeoutMs: DEFAULT_TIMEOUT_MS, retryDelayMs: DEFAULT_RETRY_DELAY_MS };
}
