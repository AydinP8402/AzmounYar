const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { mockModules, createFakePool } = require("./helpers/mockRequire");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azmoon-routes-"));
process.env.UPLOAD_DIR = tmpDir;

// ---- express و multer و pool ساختگی: فقط به اندازه‌ای که روت‌ها رو ثبت و صدا بزنیم ----
const routes = [];
function FakeRouter() {
  const r = {};
  for (const method of ["get", "post"]) {
    r[method] = (p, ...handlers) => routes.push({ method, path: p, handler: handlers[handlers.length - 1] });
  }
  return r;
}
const fakeExpress = () => ({});
fakeExpress.Router = FakeRouter;

let uploadBehavior = (req) => {}; // هر تست تعیین می‌کنه multer چی کار کنه
const fakeMulter = () => ({ single: () => (req, res, cb) => { try { uploadBehavior(req); cb(); } catch (e) { cb(e); } } });
fakeMulter.diskStorage = () => ({});

let pool;
const poolProxy = { query: (...a) => pool.query(...a), getConnection: (...a) => pool.getConnection(...a) };
let enqueued = [];

const restore = mockModules({
  express: fakeExpress,
  multer: fakeMulter,
  dotenv: { config() {} },
  "../db/pool": poolProxy,
  "../services/sourceProcessor": { enqueueProcessing: (id) => enqueued.push(id) },
});
require("../routes/sources");
restore();

const find = (method, p) => routes.find((r) => r.method === method && r.path === p).handler;

function fakeReq(overrides = {}) {
  return { session: { user: { id: 5, role: "teacher" } }, params: {}, query: {}, body: {}, ...overrides };
}
function fakeRes() {
  const res = { rendered: null, redirected: null, statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.render = (view, data) => { res.rendered = { view, data }; return res; };
  res.redirect = (url) => { res.redirected = url; return res; };
  return res;
}
// handler های asyncHandler شده Promise برنمی‌گردونن؛ تا تموم شدن کارشون صبر می‌کنیم
const call = (handler, req, res) =>
  new Promise((resolve, reject) => {
    const next = (err) => (err ? reject(err) : resolve("next"));
    Promise.resolve(handler(req, res, next)).then(() => setTimeout(() => resolve("done"), 10), reject);
  });

test("ترتیب route ها: /new قبل از /:id ثبت شده", () => {
  const getPaths = routes.filter((r) => r.method === "get").map((r) => r.path);
  assert.ok(getPaths.indexOf("/new") < getPaths.indexOf("/:id"));
});

test("لیست فقط منبع‌های همین استاد رو می‌پرسه", async () => {
  pool = createFakePool(() => [[{ id: 1, status: "ready" }, { id: 2, status: "processing" }]]);
  const res = fakeRes();
  await call(find("get", "/"), fakeReq(), res);
  assert.deepStrictEqual(pool.log.queries[0].params, [5]);
  assert.strictEqual(res.rendered.data.hasProcessing, true);
});

test("id نامعتبر (متن یا ۰ یا ۱abc) به ۴۰۴ می‌رسه و کوئری اجرا نمیشه", async () => {
  pool = createFakePool();
  for (const bad of ["abc", "0", "1abc", "-3", "1.5"]) {
    const result = await call(find("get", "/:id"), fakeReq({ params: { id: bad } }), fakeRes());
    assert.strictEqual(result, "next", `id=${bad}`);
  }
  assert.strictEqual(pool.log.queries.length, 0);
});

test("منبع استاد دیگه دیده نمیشه (۴۰۴)", async () => {
  pool = createFakePool(() => [[]]); // با شرط teacher_id چیزی پیدا نمیشه
  const result = await call(find("get", "/:id"), fakeReq({ params: { id: "9" } }), fakeRes());
  assert.strictEqual(result, "next");
  assert.deepStrictEqual(pool.log.queries[0].params, [9, 5]);
});

test("شماره صفحه خارج از محدوده به بازه معتبر کشیده میشه", async () => {
  pool = createFakePool((sql) =>
    sql.includes("FROM sources") ? [[{ id: 3, status: "ready", page_count: 4 }]] : [[{ content: "متن" }]]
  );
  const res = fakeRes();
  await call(find("get", "/:id"), fakeReq({ params: { id: "3" }, query: { page: "99" } }), res);
  assert.strictEqual(res.rendered.data.pageNo, 4);
  const res2 = fakeRes();
  await call(find("get", "/:id"), fakeReq({ params: { id: "3" }, query: { page: "-5" } }), res2);
  assert.strictEqual(res2.rendered.data.pageNo, 1);
});

test("آپلود بدون فایل: خطا و ۴۰۰", async () => {
  pool = createFakePool();
  uploadBehavior = () => {};
  const res = fakeRes();
  await call(find("post", "/"), fakeReq(), res);
  assert.strictEqual(res.statusCode, 400);
  assert.match(res.rendered.data.error, /فایلی/);
});

test("پسوند غیرمجاز پیام مناسب می‌ده", async () => {
  uploadBehavior = () => { throw new Error("INVALID_TYPE"); };
  const res = fakeRes();
  await call(find("post", "/"), fakeReq(), res);
  assert.match(res.rendered.data.error, /PDF یا TXT/);
});

test("فایل با پسوند pdf ولی محتوای جعلی رد میشه و از دیسک پاک میشه", async () => {
  const fake = path.join(tmpDir, "fake.pdf");
  fs.writeFileSync(fake, "این اصلاً PDF نیست");
  uploadBehavior = (req) => { req.file = { originalname: "fake.pdf", path: fake, size: 10 }; };
  pool = createFakePool();
  const res = fakeRes();
  await call(find("post", "/"), fakeReq({ body: { title: "x" } }), res);
  assert.strictEqual(res.statusCode, 400);
  assert.ok(!fs.existsSync(fake), "فایل جعلی باید پاک بشه");
  assert.strictEqual(pool.log.queries.length, 0);
});

test("آپلود موفق: ردیف ثبت میشه، به صف میره و ریدایرکت میشه", async () => {
  const good = path.join(tmpDir, "good.pdf");
  fs.writeFileSync(good, "%PDF-1.4\n...");
  // اسم فارسی که busboy خراب (latin1) کرده
  const garbled = Buffer.from("جزوه.pdf", "utf8").toString("latin1");
  uploadBehavior = (req) => { req.file = { originalname: garbled, path: good, size: 12 }; };
  pool = createFakePool(() => [{ insertId: 42 }]);
  enqueued = [];
  const req = fakeReq({ body: { title: "", course_name: "شبکه" } });
  const res = fakeRes();
  await call(find("post", "/"), req, res);

  assert.strictEqual(res.redirected, "/teacher/sources");
  assert.deepStrictEqual(enqueued, [42]);
  const insert = pool.log.queries[0];
  assert.strictEqual(insert.params[0], 5, "teacher_id از سشن میاد");
  assert.strictEqual(insert.params[1], "جزوه", "عنوان خالی => اسم فایل (درست‌شده)");
  assert.strictEqual(insert.params[3], "جزوه.pdf");
  assert.strictEqual(req.session.flash.type, "success");
});

test("خطای دیتابیس موقع ثبت: فایل از دیسک پاک و خطا به error handler میره", async () => {
  const f = path.join(tmpDir, "orphan.pdf");
  fs.writeFileSync(f, "%PDF-1.4");
  uploadBehavior = (req) => { req.file = { originalname: "a.pdf", path: f, size: 8 }; };
  pool = createFakePool(() => { throw new Error("db down"); });
  await assert.rejects(() => call(find("post", "/"), fakeReq({ body: {} }), fakeRes()), /db down/);
  assert.ok(!fs.existsSync(f));
});

test("حذف: شرط مالکیت دارد و فایل را پاک می‌کند", async () => {
  const f = path.join(tmpDir, "stored.pdf");
  fs.writeFileSync(f, "x");
  pool = createFakePool((sql) => (sql.startsWith("SELECT") ? [[{ id: 8, stored_filename: "stored.pdf" }]] : [{}]));
  const req = fakeReq({ params: { id: "8" } });
  const res = fakeRes();
  await call(find("post", "/:id/delete"), req, res);
  const del = pool.log.queries.find((q) => q.sql.startsWith("DELETE"));
  assert.deepStrictEqual(del.params, [8, 5]);
  assert.ok(!fs.existsSync(f));
  assert.strictEqual(res.redirected, "/teacher/sources");
});

test("پردازش مجدد: اگر در حال پردازش باشد دوباره به صف نمی‌رود", async () => {
  enqueued = [];
  pool = createFakePool(() => [{ affectedRows: 0 }]);
  const req = fakeReq({ params: { id: "8" } });
  await call(find("post", "/:id/reprocess"), req, fakeRes());
  assert.deepStrictEqual(enqueued, []);
  assert.strictEqual(req.session.flash.type, "warning");

  pool = createFakePool(() => [{ affectedRows: 1 }]);
  await call(find("post", "/:id/reprocess"), fakeReq({ params: { id: "8" } }), fakeRes());
  assert.deepStrictEqual(enqueued, [8]);
});
