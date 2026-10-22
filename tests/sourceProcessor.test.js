const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { mockModules, createFakePool } = require("./helpers/mockRequire");

// پوشه آپلود موقت، قبل از لود شدن config
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "azmoon-"));
process.env.UPLOAD_DIR = tmpDir;

let pool;
const poolProxy = {
  query: (...a) => pool.query(...a),
  getConnection: (...a) => pool.getConnection(...a),
};
// dotenv رو هم ساختگی می‌کنیم تا تست به هیچ پکیج نصب‌شده‌ای وابسته نباشه
const restore = mockModules({ "../db/pool": poolProxy, dotenv: { config() {} } });

const pdfExtractor = require("../services/pdfExtractor");
const { processSource, resetStuckSources } = require("../services/sourceProcessor");
restore();

function writeUpload(name, content) {
  fs.writeFileSync(path.join(tmpDir, name), content);
}

function sourceRow(overrides = {}) {
  return { id: 7, stored_filename: "a.txt", file_type: "txt", ...overrides };
}

// فقط کوئری‌های UPDATE sources که بعد از پردازش اجرا میشن
const updates = (pool) => pool.log.queries.filter((q) => q.sql.startsWith("UPDATE sources"));

test("فایل متنی: صفحه‌ها ذخیره میشن و وضعیت ready میشه", async () => {
  writeUpload("a.txt", "این یک متن آزمایشی است. ".repeat(100));
  pool = createFakePool((sql) => (sql.startsWith("SELECT") ? [[sourceRow()]] : [{}]));

  await processSource(7);

  assert.deepStrictEqual(pool.log.events, ["begin", "commit", "release"]);
  const insert = pool.log.queries.find((q) => q.sql.startsWith("INSERT INTO source_pages"));
  assert.ok(insert, "باید صفحه‌ها ثبت بشن");
  assert.strictEqual(insert.params[0][0][1], 1, "شماره صفحه از ۱ شروع میشه");
  const upd = updates(pool).pop();
  assert.strictEqual(upd.params[0], "ready");
});

test("PDF بدون متن (اسکن) به وضعیت needs_ocr میره", async () => {
  pool = createFakePool((sql) => (sql.startsWith("SELECT") ? [[sourceRow({ file_type: "pdf", stored_filename: "s.pdf" })]] : [{}]));
  const original = pdfExtractor.extractPdfPages;
  pdfExtractor.extractPdfPages = async () => ["", " ", "\n"];
  try {
    await processSource(7);
  } finally {
    pdfExtractor.extractPdfPages = original;
  }
  const upd = updates(pool).pop();
  assert.strictEqual(upd.params[0], "needs_ocr");
  assert.strictEqual(upd.params[1], 3, "تعداد صفحه ثبت میشه");
});

test("PDF رمزدار: وضعیت failed با پیام فارسی، بدون تراکنش", async () => {
  pool = createFakePool((sql) => (sql.startsWith("SELECT") ? [[sourceRow({ file_type: "pdf", stored_filename: "p.pdf" })]] : [{}]));
  const original = pdfExtractor.extractPdfPages;
  pdfExtractor.extractPdfPages = async () => {
    const e = new Error("password");
    e.name = "PasswordException";
    throw e;
  };
  const origError = console.error;
  console.error = () => {};
  try {
    await processSource(7);
  } finally {
    pdfExtractor.extractPdfPages = original;
    console.error = origError;
  }
  assert.deepStrictEqual(pool.log.events, []);
  const upd = updates(pool).pop();
  assert.ok(upd.sql.includes("status = 'failed'"));
  assert.match(upd.params[0], /رمزگذاری/);
});

test("خطا هنگام ذخیره: rollback میشه و منبع failed علامت می‌خوره", async () => {
  writeUpload("b.txt", "متن کوتاه ولی معتبر برای تست ".repeat(30));
  pool = createFakePool((sql) => {
    if (sql.startsWith("SELECT")) return [[sourceRow({ stored_filename: "b.txt" })]];
    if (sql.startsWith("INSERT INTO source_pages")) throw new Error("db down");
    return [{}];
  });
  const origError = console.error;
  console.error = () => {};
  try {
    await processSource(7);
  } finally {
    console.error = origError;
  }
  assert.ok(pool.log.events.includes("rollback"));
  assert.ok(!pool.log.events.includes("commit"));
  assert.ok(updates(pool).some((q) => q.sql.includes("status = 'failed'")));
});

test("منبعی که حذف شده باشه بی‌صدا رد میشه", async () => {
  pool = createFakePool(() => [[]]);
  await processSource(999);
  assert.strictEqual(pool.log.queries.length, 1);
});

test("فایل خالی: failed", async () => {
  writeUpload("e.txt", "   \n\n  ");
  pool = createFakePool((sql) => (sql.startsWith("SELECT") ? [[sourceRow({ stored_filename: "e.txt" })]] : [{}]));
  await processSource(7);
  const upd = updates(pool).pop();
  assert.match(upd.params[0], /خالی/);
});

test("بعد از ری‌استارت، منبع‌های ناتمام failed میشن", async () => {
  pool = createFakePool(() => [{}]);
  await resetStuckSources();
  assert.ok(pool.log.queries[0].sql.includes("WHERE status = 'processing'"));
});
