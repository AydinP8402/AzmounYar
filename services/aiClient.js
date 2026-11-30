// کلاینت ارتباط با هوش مصنوعی. با هر سرویسی کار می‌کنه که API سازگار با OpenAI
// داشته باشه (AvalAI، لیارا، متیس، خود OpenAI و ...) چون فقط آدرس پایه و کلید
// و اسم مدل از فایل .env خونده میشه. یعنی عوض کردن سرویس = عوض کردن چند خط .env.
//
// چند اصل که رعایت کردم:
//  - زمان انتظار (timeout) داریم تا سایت پشت یه درخواست معلق نمونه
//  - خطاهای موقتی (۴۲۹، ۵xx، قطعی شبکه) چندبار با فاصله تکرار میشن
//  - اگه سرویس اصلی کلاً جواب نداد، میریم سراغ سرویس پشتیبان (اگه تنظیم شده باشه)
//  - برای embedding هرگز سراغ سرویس دیگه نمیریم (توضیحش پایین‌تر هست)
//  - کلید API هیچ‌وقت توی پیام خطا یا لاگ نمیاد

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

class AiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "AiError";
    Object.assign(this, details); // status, provider, retryable, retryAfterMs, detail, attempts, kind
  }
}

// تنظیمات از .env: سرویس اصلی با پیشوند AI_ و سرویس پشتیبان (اختیاری) با AI2_
function loadProviders(env = process.env) {
  const providers = [];
  for (const [prefix, label] of [["AI", "اصلی"], ["AI2", "پشتیبان"]]) {
    const baseUrl = (env[`${prefix}_BASE_URL`] || "").trim();
    const apiKey = (env[`${prefix}_API_KEY`] || "").trim();
    if (!baseUrl || !apiKey) continue;

    let host = baseUrl;
    try {
      host = new URL(baseUrl).hostname;
    } catch (err) {
      // آدرس نامعتبر؛ همون رشته رو برای نمایش نگه می‌داریم و موقع درخواست خطا میده
    }

    providers.push({
      name: `${label} (${host})`,
      baseUrl: baseUrl.replace(/\/+$/, ""),
      apiKey,
      chatModel: (env[`${prefix}_CHAT_MODEL`] || "").trim(),
      embedModel: (env[`${prefix}_EMBED_MODEL`] || "").trim(),
      // مدل مخصوص خوندن تصویر (OCR). اگه خالی باشه از همون مدل چت استفاده میشه
      visionModel: (env[`${prefix}_VISION_MODEL`] || "").trim(),
    });
  }
  return providers;
}

function settings(env = process.env) {
  const num = (v, fallback) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
  return {
    timeoutMs: num(env.AI_TIMEOUT_MS, 60000),
    maxRetries: num(env.AI_MAX_RETRIES, 2),
    retryDelayMs: num(env.AI_RETRY_DELAY_MS, 1000),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseRetryAfter(value) {
  if (value === null || value === undefined || value === "") return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1000, 30000) : null;
}

// یک درخواست HTTP به یک سرویس، بدون تکرار. خطاها به AiError تبدیل میشن.
async function callOnce(provider, path, { method = "GET", body, timeoutMs }) {
  let res;
  try {
    res = await fetch(provider.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    const code = (err && err.cause && err.cause.code) || (err && err.message) || "نامشخص";
    throw new AiError(timedOut ? "زمان انتظار پاسخ تمام شد." : `اتصال به سرویس برقرار نشد (${code}).`, {
      provider: provider.name,
      retryable: true,
      kind: timedOut ? "timeout" : "network",
    });
  }

  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch (err) {
      // بدنه خطا قابل خوندن نبود؛ مهم نیست
    }
    throw new AiError(`سرویس خطای HTTP ${res.status} داد.`, {
      provider: provider.name,
      status: res.status,
      retryable: RETRYABLE_STATUS.has(res.status),
      retryAfterMs: parseRetryAfter(res.headers && res.headers.get ? res.headers.get("retry-after") : null),
      detail,
      kind: "http",
    });
  }

  try {
    return await res.json();
  } catch (err) {
    throw new AiError("پاسخ سرویس JSON معتبر نبود.", { provider: provider.name, retryable: false, kind: "bad-response" });
  }
}

// درخواست با تکرار برای خطاهای موقتی (فاصله بین تلاش‌ها: ۱ ثانیه، ۲ ثانیه، ...)
async function callWithRetries(provider, path, options, cfg) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callOnce(provider, path, { ...options, timeoutMs: cfg.timeoutMs });
    } catch (err) {
      err.attempts = attempt + 1;
      if (!(err instanceof AiError) || !err.retryable || attempt >= cfg.maxRetries) throw err;
      await sleep(err.retryAfterMs ?? cfg.retryDelayMs * 2 ** attempt);
    }
  }
}

function noProviderError() {
  return new AiError(
    "هیچ سرویس هوش مصنوعی‌ای تنظیم نشده. AI_BASE_URL و AI_API_KEY رو توی فایل .env بگذار.",
    { retryable: false, kind: "config" }
  );
}

function summarize(errors) {
  return errors.map((e) => `${e.provider || "؟"}: ${e.message}${e.detail ? " | " + e.detail : ""}`).join("\n");
}

// ---------- توابع روی «یک» سرویس مشخص (اسکریپت check-ai هم ازشون استفاده می‌کنه) ----------

async function listModelsOn(provider, cfg = settings()) {
  const data = await callWithRetries(provider, "/models", {}, cfg);
  return ((data && data.data) || []).map((m) => m.id).filter(Boolean);
}

async function chatOn(provider, messages, { model, extraBody } = {}, cfg = settings()) {
  const usedModel = model || provider.chatModel;
  if (!usedModel) {
    throw new AiError("اسم مدل چت تنظیم نشده (AI_CHAT_MODEL).", { provider: provider.name, retryable: false, kind: "config" });
  }

  // عمداً temperature و max_tokens نمی‌فرستیم: بعضی مدل‌های جدید فقط مقدار پیش‌فرض
  // رو قبول می‌کنن و پارامتر دیگه خطا میده. اگه لازم شد از extraBody میدیم.
  const data = await callWithRetries(
    provider,
    "/chat/completions",
    { method: "POST", body: { model: usedModel, messages, ...extraBody } },
    cfg
  );

  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof text !== "string" || text.trim() === "") {
    throw new AiError("سرویس پاسخ خالی یا نامعتبر برگردوند.", { provider: provider.name, retryable: false, kind: "bad-response" });
  }
  return { text, model: usedModel, provider: provider.name, usage: data.usage || null };
}

async function embedOn(provider, inputs, { model } = {}, cfg = settings()) {
  const usedModel = model || provider.embedModel;
  if (!usedModel) {
    throw new AiError("اسم مدل embedding تنظیم نشده (AI_EMBED_MODEL).", { provider: provider.name, retryable: false, kind: "config" });
  }

  const list = Array.isArray(inputs) ? inputs : [inputs];
  const data = await callWithRetries(provider, "/embeddings", { method: "POST", body: { model: usedModel, input: list } }, cfg);

  const items = (data && data.data) || [];
  if (items.length !== list.length || items.some((i) => !Array.isArray(i.embedding))) {
    throw new AiError("پاسخ embedding با ورودی‌ها نمی‌خونه.", { provider: provider.name, retryable: false, kind: "bad-response" });
  }
  // ترتیب نتیجه‌ها رو با index تضمین می‌کنیم
  const vectors = [...items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((i) => i.embedding);
  return { vectors, model: usedModel, provider: provider.name };
}

// ---------- توابع اصلی برای بقیه برنامه ----------

// چت با زنجیره‌ی سرویس‌ها: اول اصلی، اگه کامل شکست خورد پشتیبان.
async function chat(messages, options = {}) {
  const providers = loadProviders();
  if (providers.length === 0) throw noProviderError();
  const cfg = settings();

  const errors = [];
  for (let i = 0; i < providers.length; i++) {
    try {
      // اسم مدلِ پاس‌داده‌شده فقط برای سرویس اصلیه؛ اسم مدل‌ها بین سرویس‌ها فرق داره
      return await chatOn(providers[i], messages, i === 0 ? options : { extraBody: options.extraBody }, cfg);
    } catch (err) {
      errors.push(err);
      if (i < providers.length - 1) {
        console.warn(`سرویس ${providers[i].name} جواب نداد؛ رفتن سراغ سرویس بعدی. (${err.message})`);
      }
    }
  }
  throw new AiError("هیچ‌کدوم از سرویس‌های هوش مصنوعی جواب ندادن:\n" + summarize(errors), {
    retryable: false,
    kind: "all-failed",
    errors,
  });
}

// embedding فقط با سرویس اصلی. چرا بدون جایگزین؟ چون بردارهای دو مدل مختلف
// با هم قابل مقایسه نیستن (بعد و فضای متفاوت)؛ اگه نصف متن‌ها با یه مدل و نصفش با
// مدل دیگه embed بشه، جست‌وجوی معنایی خراب میشه. پس بهتره صریح خطا بدیم و بعداً دوباره امتحان کنیم.
async function embed(inputs, options = {}) {
  const providers = loadProviders();
  if (providers.length === 0) throw noProviderError();
  return embedOn(providers[0], inputs, options, settings());
}

// استخراج آرایه JSON از متن پاسخ مدل حتی اگر داخل ```json ... ``` باشد
function extractJsonArray(rawText) {
  const trimmed = String(rawText || "").trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.questions)) return parsed.questions;
  } catch (err) {
    // تلاش دوم برای پیدا کردن محدوده [...]
  }

  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start !== -1 && end > start) {
    const sliced = candidate.slice(start, end + 1);
    const parsed = JSON.parse(sliced);
    if (Array.isArray(parsed)) return parsed;
  }

  throw new AiError("مدل نتوانست خروجی JSON معتبر برای سؤالات برگرداند.", {
    retryable: false,
    kind: "bad-response",
    detail: trimmed.slice(0, 300),
  });
}

// تولید سؤال چندگزینه‌ای دقیقاً بر اساس متن یک قطعه از جزوه
async function generateQuestionsFromChunk({
  chunkText,
  courseName = "",
  sourceTitle = "",
  pageStart = 1,
  pageEnd = 1,
  count = 3,
}) {
  const safeCount = Math.min(Math.max(Number(count) || 3, 1), 6);
  const systemPrompt = [
    "شما طراح سؤال آزمون دانشگاهی هستید.",
    "فقط و فقط بر اساس متن داده‌شده سؤال چندگزینه‌ای (۴ گزینه‌ای) به زبان فارسی استاندارد طرح کنید.",
    "هیچ اطلاعات بیرونی یا حدسی که در متن نیست وارد نکنید.",
    "پاسخ را دقیقاً و فقط به صورت یک آرایه JSON معتبر بدون متن اضافی برگردانید.",
    'ساختار هر عنصر آرایه باید دقیقاً این کلیدها را داشته باشد: {"question_text":"...","options":["...","...","...","..."],"correct_index":0,"explanation":"...","source_page":1}',
    "مقدار correct_index باید عددی بین 0 تا 3 باشد.",
  ].join("\n");

  const userPrompt = [
    `عنوان منبع: ${sourceTitle || "نامشخص"}`,
    `نام درس: ${courseName || "نامشخص"}`,
    `بازه صفحات: ${pageStart} تا ${pageEnd}`,
    `تعداد سؤال درخواستی: ${safeCount}`,
    "متن منبع:",
    chunkText,
  ].join("\n");

  const response = await chat([
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ]);

  const rawList = extractJsonArray(response.text);
  const normalized = [];

  for (const item of rawList) {
    if (!item || typeof item.question_text !== "string" || !item.question_text.trim()) continue;
    const options = Array.isArray(item.options)
      ? item.options.map((o) => String(o || "").trim()).filter(Boolean)
      : [];
    if (options.length !== 4) continue;

    const idx = Number(item.correct_index);
    const correctIndex = Number.isInteger(idx) && idx >= 0 && idx <= 3 ? idx : 0;

    const rawPage = Number(item.source_page);
    const sourcePage =
      Number.isInteger(rawPage) && rawPage >= pageStart && rawPage <= pageEnd ? rawPage : pageStart;

    normalized.push({
      question_text: item.question_text.trim(),
      options,
      correct_index: correctIndex,
      explanation: typeof item.explanation === "string" ? item.explanation.trim() : "",
      source_page: sourcePage,
    });
  }

  if (normalized.length === 0) {
    throw new AiError("سؤالات برگشتی از هوش مصنوعی ساختار ۴ گزینه‌ای معتبر نداشتند.", {
      retryable: false,
      kind: "bad-response",
    });
  }

  return {
    questions: normalized.slice(0, safeCount),
    model: response.model,
    provider: response.provider,
    usage: response.usage,
  };
}

module.exports = {
  AiError,
  loadProviders,
  settings,
  listModelsOn,
  chatOn,
  embedOn,
  chat,
  embed,
  generateQuestionsFromChunk,
};
