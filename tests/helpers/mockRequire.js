// کمک‌ابزار تست: جای بعضی ماژول‌ها (مثل اتصال واقعی دیتابیس) نسخه‌ی ساختگی می‌ذاره
// تا بتونیم منطق خودمون رو بدون MySQL و بدون اینترنت تست کنیم.
const Module = require("module");

function mockModules(mocks) {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return originalLoad.apply(this, arguments);
  };
  return function restore() {
    Module._load = originalLoad;
  };
}

// یه pool ساختگی که همه کوئری‌ها رو ثبت می‌کنه. handler می‌تونه برای هر کوئری
// جواب دلخواه بده (آرایه‌ی [rows] مثل mysql2) یا خطا پرت کنه.
function createFakePool(handler = () => [[]]) {
  const log = { queries: [], events: [] };

  const run = async (sql, params) => {
    log.queries.push({ sql: sql.replace(/\s+/g, " ").trim(), params });
    return handler(sql, params, log);
  };

  const conn = {
    query: run,
    beginTransaction: async () => log.events.push("begin"),
    commit: async () => log.events.push("commit"),
    rollback: async () => log.events.push("rollback"),
    release: () => log.events.push("release"),
  };

  return { query: run, getConnection: async () => conn, log };
}

module.exports = { mockModules, createFakePool };
