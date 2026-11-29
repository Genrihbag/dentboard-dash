// Что показывает табло dash.dentboard.ru. Только ПУБЛИЧНЫЕ входы: те же адреса, что открывает
// любой человек, и сводки, которые уже отдаются наружу без пароля (/api/v1/health, /health/ready,
// /api/health у Grafana). Внутренние узлы (база, балансировщики, резервная площадка) видны только
// через эти сводки — табло не ходит ни во что, куда нельзя зайти из браузера.
//
// Имена — продуктовые, по-русски: на табло не бывает адресов машин, имён служб, версий и внутренних
// имён (это проверяет lib/sanitize.mjs по каждой публикации и test/run.mjs по этому списку).

export const CATALOG = Object.freeze([
  { id: "site", name: "Сайт", kind: "page", url: "https://dentboard.ru/" },
  { id: "cabinet", name: "Кабинет лаборатории", kind: "page", url: "https://app.dentboard.ru/" },
  { id: "portal", name: "Кабинет заказчика", kind: "page", url: "https://portal.dentboard.ru/" },
  // Живость сервера приложения — без обращения к базе (ответ {status:"ok"}).
  { id: "api", name: "Сервер приложения", kind: "json", url: "https://app.dentboard.ru/api/v1/health", pred: (j) => j?.status === "ok" },
  // База — по уже публичной сводке готовности: checks.postgres.up. Код ответа не важен: при лежащем
  // Redis сводка отвечает 503, а база при этом жива.
  { id: "database", name: "База данных", kind: "ready-db", url: "https://app.dentboard.ru/api/v1/health/ready" },
  // Балансировщики — каждый адрес из DNS кабинета, запросом к нему с именем кабинета. Адреса в
  // публикацию не попадают: только «сколько из скольких».
  { id: "balancers", name: "Балансировщики", kind: "doors", host: "app.dentboard.ru", path: "/api/v1/health" },
  { id: "status", name: "Страница состояния", kind: "page", url: "https://status.dentboard.ru/" },
  // Наблюдение на резервной площадке — публичная сводка здоровья Grafana (без пароля; версию она не
  // отдаёт с ревью 28.11.2026 — GF_AUTH_ANONYMOUS_HIDE_VERSION в home/docker-compose.yml). Табло
  // смотрит только database === "ok": от поля версии оно не зависит.
  { id: "home", name: "Наблюдение на резервной площадке", kind: "json", url: "https://grafana.dentboard.ru/api/health", pred: (j) => j?.database === "ok" },
]);

// Контроль сети САМОГО проверяльщика: не ответил — публиковать нечего (иначе обрыв у GitHub
// нарисовал бы «не отвечает ничего»). Прежняя публикация стареет и через 15 минут станет серой.
export const CONTROL_URL = "https://github.com/";
