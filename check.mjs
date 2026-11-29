#!/usr/bin/env node
// Проверяльщик табло dash.dentboard.ru: один круг проб → status.json.
//
//   node check.mjs --state data/status.json --out data/status.json
//
// Коды возврата — РАЗНЫЕ, чтобы петля отличала «не опубликовано» от «опубликовано, и узлы лежат»:
//   0 — записано (лежащие узлы — это данные, а не ошибка проверяльщика);
//   3 — сеть самого проверяльщика не отвечает: НЕ записано, прежняя публикация стареет до серого;
//   4 — публикация не прошла проверку на адреса и внутренние имена: НЕ записано.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { networkOk, probeAll, realDeps } from "./lib/probe.mjs";
import { problems } from "./lib/sanitize.mjs";
import { nextState } from "./lib/state.mjs";
import { CATALOG } from "./lib/catalog.mjs";

export const EXIT = { written: 0, networkDown: 3, unsafe: 4 };

function readPrev(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Один круг. deps — как в lib/probe.mjs; now — мс. Возвращает {code, state?, problems?}. */
export async function runOnce({ deps, statePath, outPath, now = Date.now(), catalog = CATALOG }) {
  if (!(await networkOk(deps))) return { code: EXIT.networkDown };
  const results = await probeAll(deps, catalog);
  const state = nextState(readPrev(statePath), results, now, catalog);
  const bad = problems(state);
  if (bad.length) return { code: EXIT.unsafe, problems: bad };
  const tmp = `${outPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1) + "\n");
  renameSync(tmp, outPath);
  return { code: EXIT.written, state };
}

async function main(argv) {
  const arg = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const out = arg("--out");
  if (!out) {
    console.error("использование: node check.mjs --state FILE --out FILE");
    return 2;
  }
  const r = await runOnce({ deps: await realDeps(), statePath: arg("--state") ?? out, outPath: out });
  if (r.code === EXIT.networkDown) console.error("сеть проверяльщика не отвечает — круг не опубликован");
  else if (r.code === EXIT.unsafe) console.error(`публикация отвергнута (${r.problems.length}):\n  ${r.problems.join("\n  ")}`);
  else {
    const down = r.state.nodes.filter((n) => !n.ok).map((n) => n.id);
    console.log(`${r.state.checkedAt}: узлов ${r.state.nodes.length}, не отвечает ${down.length}${down.length ? ` (${down.join(", ")})` : ""}`);
  }
  return r.code;
}

if (process.argv[1] && basename(process.argv[1]) === basename(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
