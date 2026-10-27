// بررسی اتصال به سرویس هوش مصنوعی، قبل از اینکه کدی بنویسیم که بهش وابسته باشه.
// اجرا:  npm run check:ai
//
// برای هر سرویسی که توی .env تنظیم کردی: لیست مدل‌ها، یک چت کوتاه فارسی و یک
// embedding رو امتحان می‌کنه و سرعت و خطاهای احتمالی رو نشون میده.
require("dotenv").config();
const { loadProviders, settings, listModelsOn, chatOn, embedOn } = require("../services/aiClient");

const HINTS = {
  401: "کلید API اشتباهه یا غیرفعال شده. کلید رو دوباره از پنل سرویس کپی کن (بدون فاصله اضافه).",
  402: "اعتبار حساب تموم شده؛ از پنل سرویس شارژ کن.",
  403: "این کلید به این مدل/سرویس دسترسی نداره، یا اکانت محدود شده.",
  404: "آدرس پایه یا اسم مدل اشتباهه. اسم دقیق مدل رو از لیست مدل‌ها بردار.",
  429: "محدودیت تعداد درخواست یا اعتبار. کمی صبر کن یا اعتبار رو بررسی کن.",
};

function explain(err) {
  if (err.status && HINTS[err.status]) return HINTS[err.status];
  if (err.kind === "timeout") return "پاسخی نیومد. اینترنت یا سرویس کنده؛ دوباره امتحان کن.";
  if (err.kind === "network") return "به سرویس وصل نشد. اینترنت، فیلترشکن یا آدرس AI_BASE_URL رو بررسی کن.";
  if (err.kind === "config") return "تنظیمات .env ناقصه.";
  return "";
}

async function step(title, fn) {
  const started = Date.now();
  try {
    const result = await fn();
    console.log(`  [OK]   ${title} (${Date.now() - started} میلی‌ثانیه)`);
    return { ok: true, result };
  } catch (err) {
    console.log(`  [خطا]  ${title}: ${err.message}`);
    if (err.detail) console.log(`         جزئیات سرویس: ${err.detail}`);
    const hint = explain(err);
    if (hint) console.log(`         راهنما: ${hint}`);
    return { ok: false };
  }
}

async function main() {
  const providers = loadProviders();
  if (providers.length === 0) {
    console.log("هیچ سرویسی تنظیم نشده. توی .env مقدار AI_BASE_URL و AI_API_KEY رو بگذار (نمونه توی .env.example).");
    process.exit(1);
  }

  // برای تست سریع‌تر، تکرار خودکار رو کم می‌کنیم
  const cfg = { ...settings(), maxRetries: 1 };
  let allOk = true;

  for (const p of providers) {
    console.log(`\nسرویس ${p.name}`);
    console.log(`  مدل چت: ${p.chatModel || "(تنظیم نشده)"} | مدل embedding: ${p.embedModel || "(تنظیم نشده)"}`);

    const models = await step("گرفتن لیست مدل‌ها", () => listModelsOn(p, cfg));
    if (models.ok) {
      console.log(`         ${models.result.length} مدل در دسترسه.`);
      for (const [label, name] of [["چت", p.chatModel], ["embedding", p.embedModel]]) {
        if (name && !models.result.includes(name)) {
          console.log(`         هشدار: مدل ${label} «${name}» توی لیست نیست؛ اسمش رو با لیست سرویس مقایسه کن.`);
        }
      }
    }

    const chatRes = await step("تست چت (فارسی)", () =>
      chatOn(p, [{ role: "user", content: "فقط کلمه «آماده» را بنویس." }], {}, cfg)
    );
    if (chatRes.ok) console.log(`         پاسخ مدل: ${chatRes.result.text.trim().slice(0, 80)}`);

    const embedRes = await step("تست embedding", () => embedOn(p, ["شبکه‌های کامپیوتری"], {}, cfg));
    if (embedRes.ok) console.log(`         ابعاد بردار: ${embedRes.result.vectors[0].length}`);

    allOk = allOk && models.ok && chatRes.ok && embedRes.ok;
  }

  console.log(allOk ? "\nهمه‌چیز درسته." : "\nبعضی بخش‌ها مشکل دارن؛ راهنماهای بالا رو ببین.");
  process.exit(allOk ? 0 : 1);
}

main();
