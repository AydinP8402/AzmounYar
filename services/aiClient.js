const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

class AiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "AiError";
    Object.assign(this, details);
  }
}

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
      // آدرس نامعتبر
    }

    providers.push({
      name: `${label} (${host})`,
      baseUrl: baseUrl.replace(/\/+$/, ""),
      apiKey,
      chatModel: (env[`${prefix}_CHAT_MODEL`] || "").trim(),
      embedModel: (env[`${prefix}_EMBED_MODEL`] || "").trim(),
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

async function callOnce(provider, apiPath, { method = "GET", body, timeoutMs }) {
  let res;
  try {
    res = await fetch(provider.baseUrl + apiPath, {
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
      // بدنه خطا قابل خواندن نبود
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

async function callWithRetries(provider, apiPath, options, cfg) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callOnce(provider, apiPath, { ...options, timeoutMs: cfg.timeoutMs });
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

async function listModelsOn(provider, cfg = settings()) {
  const data = await callWithRetries(provider, "/models", {}, cfg);
  return ((data && data.data) || []).map((m) => m.id).filter(Boolean);
}

async function chatOn(provider, messages, { model, extraBody } = {}, cfg = settings()) {
  const usedModel = model || provider.chatModel;
  if (!usedModel) {
    throw new AiError("اسم مدل چت تنظیم نشده (AI_CHAT_MODEL).", { provider: provider.name, retryable: false, kind: "config" });
  }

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
  const vectors = [...items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((i) => i.embedding);
  return { vectors, model: usedModel, provider: provider.name };
}

async function chat(messages, options = {}) {
  const providers = loadProviders();
  if (providers.length === 0) throw noProviderError();
  const cfg = settings();

  const errors = [];
  for (let i = 0; i < providers.length; i++) {
    try {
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

async function embed(inputs, options = {}) {
  const providers = loadProviders();
  if (providers.length === 0) throw noProviderError();
  return embedOn(providers[0], inputs, options, settings());
}

async function recognizeTextFromImage(imageBuffer, mimeType = "image/png") {
  const providers = loadProviders();
  if (providers.length === 0) throw noProviderError();

  const cfg = settings();
  const base64 = Buffer.from(imageBuffer).toString("base64");
  const dataUrl = `data:${mimeType};base64,${base64}`;

  const messages = [
    {
      role: "system",
      content:
        "شما موتور دقیق OCR برای جزوه‌های آموزشی و درسی هستید. تمام متن فارسی، انگلیسی، اعداد و فرمول‌ها/نمادهای ریاضی تصویر را با دقت استخراج کنید. هیچ توضیح اضافی ننویسید و فقط متن استخراج‌شده را برگردانید.",
    },
    {
      role: "user",
      content: [
        { type: "text", text: "متن و فرمول‌های این صفحه آموزشی را دقیقاً استخراج کن:" },
        { type: "image_url", image_url: { url: dataUrl } },
      ],
    },
  ];

  const errors = [];
  for (let i = 0; i < providers.length; i++) {
    const prov = providers[i];
    const targetModel = prov.visionModel || prov.chatModel;
    if (!targetModel) {
      errors.push(new AiError("مدل Vision یا Chat تنظیم نشده است.", { provider: prov.name, kind: "config" }));
      continue;
    }
    try {
      const res = await chatOn(prov, messages, { model: targetModel, extraBody: optionsExtra(i) }, cfg);
      return { text: res.text, model: res.model, provider: res.provider };
    } catch (err) {
      errors.push(err);
    }
  }

  throw new AiError("استخراج OCR با هوش مصنوعی ناموفق بود:\n" + summarize(errors), {
    retryable: false,
    kind: "all-failed",
    errors,
  });
}

function optionsExtra() {
  return {};
}

function isFormulaHeavySubject(courseName = "", sourceTitle = "") {
  const combined = `${courseName} ${sourceTitle}`.toLowerCase();
  return /ریاضی|گسسته|منطق|گراف|ترکیبیات|جبر|احتمال|آمار|discrete|math|logic|graph|formula|proof/.test(combined);
}

function repairJsonEscapes(text) {
  let out = "";
  let inString = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (ch === "\\") {
      const next = text[i + 1];
      if (next === undefined) {
        out += "\\\\";
        continue;
      }
      if (next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
        out += text.slice(i, i + 6);
        i += 5;
        continue;
      }
      if (['"', "\\", "/", "b", "f", "n", "r", "t"].includes(next)) {
        out += "\\" + next;
        i += 1;
        continue;
      }
      out += "\\\\" + next;
      i += 1;
      continue;
    }

    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += " ";
      continue;
    }

    out += ch;
  }

  return out.replace(/,\s*([\]}])/g, "$1");
}

function parseJsonFlexible(candidate) {
  try {
    return JSON.parse(candidate);
  } catch (err) {
    return JSON.parse(repairJsonEscapes(candidate));
  }
}

function extractJsonArray(rawText) {
  const trimmed = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;

  try {
    const parsed = parseJsonFlexible(candidate);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.questions)) return parsed.questions;
  } catch (err) {
    // تلاش دوم
  }

  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start !== -1 && end > start) {
    const sliced = candidate.slice(start, end + 1);
    const parsed = parseJsonFlexible(sliced);
    if (Array.isArray(parsed)) return parsed;
  }

  throw new AiError("مدل نتوانست خروجی JSON معتبر برای سؤالات برگرداند.", {
    retryable: false,
    kind: "bad-response",
    detail: trimmed.slice(0, 300),
  });
}

async function generateQuestionsFromChunk({
  chunkText,
  courseName = "",
  sourceTitle = "",
  pageStart = 1,
  pageEnd = 1,
  count = 3,
}) {
  const safeCount = Math.min(Math.max(Number(count) || 3, 1), 6);
  const formulaHint = isFormulaHeavySubject(courseName, sourceTitle)
    ? [
        "این درس ماهیت فرمول‌دار، منطقی یا تحلیلی دارد؛ نمادها، روابط، مجموعه‌ها، گزاره‌ها یا گام‌های استدلال را با نهایت دقت و شفافیت بنویس و گزینه‌های انحرافی را طوری طراحی کن که خطاهای رایج مفهومی را بسنجند.",
        "در بخش explanation دلیل علمی/محاسباتی درست بودن گزینه صحیح را به‌صورت کوتاه و دقیق توضیح بده.",
      ].join("\n")
    : "گزینه‌ها هم‌سطح، روشن و بدون ابهام باشند و explanation کوتاه و مفید ارائه شود.";

  const systemPrompt = [
    "شما طراح سؤال آزمون دانشگاهی هستید.",
    "فقط و فقط بر اساس متن داده‌شده سؤال چندگزینه‌ای (۴ گزینه‌ای) به زبان فارسی استاندارد طرح کنید.",
    "هیچ اطلاعات بیرونی یا حدسی که در متن نیست وارد نکنید.",
    formulaHint,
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
  recognizeTextFromImage,
  generateQuestionsFromChunk,
};
