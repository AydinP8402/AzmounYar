const test = require("node:test");
const assert = require("node:assert");

// تکرار بدون فاصله، تا تست‌ها سریع باشن
process.env.AI_RETRY_DELAY_MS = "0";
process.env.AI_MAX_RETRIES = "2";

const { chat, embed, AiError } = require("../services/aiClient");

const originalFetch = global.fetch;
let calls;

// fetch ساختگی: handler بر اساس آدرس و شماره‌ی تماس، پاسخ یا خطا می‌سازه
function mockFetch(handler) {
  calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts, calls.length);
  };
}
const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const chatReply = (text) => json({ choices: [{ message: { content: text } }], usage: { total_tokens: 5 } });

function setEnv({ fallback = false } = {}) {
  process.env.AI_BASE_URL = "https://primary.example/v1/";
  process.env.AI_API_KEY = "SECRET-KEY-1";
  process.env.AI_CHAT_MODEL = "chat-a";
  process.env.AI_EMBED_MODEL = "embed-a";
  if (fallback) {
    process.env.AI2_BASE_URL = "https://backup.example/v1";
    process.env.AI2_API_KEY = "SECRET-KEY-2";
    process.env.AI2_CHAT_MODEL = "chat-b";
    process.env.AI2_EMBED_MODEL = "embed-b";
  } else {
    for (const k of ["AI2_BASE_URL", "AI2_API_KEY", "AI2_CHAT_MODEL", "AI2_EMBED_MODEL"]) delete process.env[k];
  }
}

test.afterEach(() => {
  global.fetch = originalFetch;
});

test("چت موفق: آدرس درست، هدر Authorization و مدل", async () => {
  setEnv();
  mockFetch(() => chatReply("سلام"));
  const result = await chat([{ role: "user", content: "hi" }]);
  assert.strictEqual(result.text, "سلام");
  assert.strictEqual(calls[0].url, "https://primary.example/v1/chat/completions", "اسلش آخر آدرس حذف میشه");
  assert.strictEqual(calls[0].opts.headers.Authorization, "Bearer SECRET-KEY-1");
  assert.strictEqual(JSON.parse(calls[0].opts.body).model, "chat-a");
});

test("خطای ۴۲۹ و ۵۰۰ تکرار میشن و در نهایت موفق", async () => {
  setEnv();
  mockFetch((url, opts, n) => (n === 1 ? json({}, 429) : n === 2 ? json({}, 500) : chatReply("ok")));
  const result = await chat([{ role: "user", content: "hi" }]);
  assert.strictEqual(result.text, "ok");
  assert.strictEqual(calls.length, 3);
});

test("کلید اشتباه (۴۰۱) روی همون سرویس تکرار نمیشه ولی میره سراغ پشتیبان", async () => {
  setEnv({ fallback: true });
  mockFetch((url) => (url.startsWith("https://primary") ? json({ error: "bad key" }, 401) : chatReply("از پشتیبان")));
  const warn = console.warn;
  console.warn = () => {};
  try {
    const result = await chat([{ role: "user", content: "hi" }]);
    assert.strictEqual(result.text, "از پشتیبان");
    assert.strictEqual(calls.filter((c) => c.url.startsWith("https://primary")).length, 1);
    assert.strictEqual(JSON.parse(calls[1].opts.body).model, "chat-b", "پشتیبان مدل خودش رو استفاده می‌کنه");
  } finally {
    console.warn = warn;
  }
});

test("وقتی همه سرویس‌ها خراب باشن خطای واضح میاد و کلید توش نیست", async () => {
  setEnv({ fallback: true });
  mockFetch(() => json({ error: "down" }, 503));
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(
      () => chat([{ role: "user", content: "hi" }]),
      (err) => {
        assert.ok(err instanceof AiError);
        assert.strictEqual(err.kind, "all-failed");
        assert.ok(!err.message.includes("SECRET-KEY"), "کلید نباید توی پیام خطا بیاد");
        assert.match(err.message, /primary\.example/);
        assert.match(err.message, /backup\.example/);
        return true;
      }
    );
  } finally {
    console.warn = warn;
  }
});

test("قطعی شبکه و timeout خطای قابل‌تکرار هستن", async () => {
  setEnv();
  mockFetch((url, opts, n) => {
    if (n === 1) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    if (n === 2) throw Object.assign(new Error("t"), { name: "TimeoutError" });
    return chatReply("برگشت");
  });
  const result = await chat([{ role: "user", content: "hi" }]);
  assert.strictEqual(result.text, "برگشت");
  assert.strictEqual(calls.length, 3);
});

test("پاسخ خالی از مدل خطا میده (نه متن خالی)", async () => {
  setEnv();
  mockFetch(() => json({ choices: [{ message: { content: null } }] }));
  await assert.rejects(() => chat([{ role: "user", content: "hi" }]), /هیچ‌کدوم|خالی/);
});

test("بدون تنظیمات، پیام راهنما میده", async () => {
  for (const k of ["AI_BASE_URL", "AI_API_KEY", "AI2_BASE_URL", "AI2_API_KEY"]) delete process.env[k];
  mockFetch(() => chatReply("x"));
  await assert.rejects(() => chat([{ role: "user", content: "hi" }]), /AI_BASE_URL/);
  assert.strictEqual(calls.length, 0);
});

test("embedding: ترتیب نتیجه‌ها با index درست میشه", async () => {
  setEnv();
  mockFetch(() =>
    json({ data: [{ index: 1, embedding: [2, 2] }, { index: 0, embedding: [1, 1] }] })
  );
  const result = await embed(["اول", "دوم"]);
  assert.deepStrictEqual(result.vectors, [[1, 1], [2, 2]]);
});

test("embedding هرگز سراغ سرویس پشتیبان نمیره", async () => {
  setEnv({ fallback: true });
  mockFetch(() => json({}, 500));
  await assert.rejects(() => embed(["متن"]));
  assert.ok(calls.every((c) => c.url.startsWith("https://primary")), "فقط سرویس اصلی صدا زده میشه");
});

test("تعداد بردارهای برگشتی با ورودی نمی‌خونه => خطا", async () => {
  setEnv();
  mockFetch(() => json({ data: [{ index: 0, embedding: [1] }] }));
  await assert.rejects(() => embed(["الف", "ب"]), /نمی‌خونه/);
});
