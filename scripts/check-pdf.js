// ابزار کمکی برای امتحان استخراج متن روی یه PDF، بدون بالا آوردن سایت و دیتابیس.
// وقتی یه جزوه واقعی خروجی عجیب داد، اول با این بررسیش می‌کنیم.
//
// استفاده:  npm run check:pdf -- "C:\مسیر\فایل.pdf"
//
// خروجی کامل داخل فایل extract-output.txt نوشته میشه (توی VS Code باز کن،
// چون ترمینال ویندوز متن فارسی رو وارونه نشون میده).
const fs = require("fs");
const path = require("path");
const { extractPdfPages } = require("../services/pdfExtractor");
const { cleanText } = require("../utils/textCleaner");

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.log('مسیر فایل رو بده:  npm run check:pdf -- "مسیر\\فایل.pdf"');
    process.exit(1);
  }

  const rawPages = await extractPdfPages(file);
  const pages = rawPages.map(cleanText);
  const chars = pages.reduce((n, p) => n + p.replace(/\s/g, "").length, 0);

  console.log("تعداد صفحه:", pages.length);
  console.log("مجموع کاراکتر (بدون فاصله):", chars);
  console.log("میانگین کاراکتر هر صفحه:", pages.length ? Math.round(chars / pages.length) : 0);
  pages.slice(0, 5).forEach((p, i) => console.log(`  صفحه ${i + 1}: ${p.length} کاراکتر`));

  const out = path.join(__dirname, "..", "extract-output.txt");
  const body = pages.map((p, i) => `----- صفحه ${i + 1} -----\n${p}`).join("\n\n");
  fs.writeFileSync(out, body, "utf8");
  console.log("خروجی کامل نوشته شد:", out);
}

main().catch((err) => {
  console.error("استخراج با خطا مواجه شد:", err);
  process.exit(1);
});
