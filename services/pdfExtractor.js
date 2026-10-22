// استخراج متن از PDF با pdfjs-dist (همون موتور pdf.js فایرفاکس).
//
// چرا pdfjs-dist؟ چون صفحه‌به‌صفحه متن می‌ده و برای ما شماره صفحه مهمه
// (می‌خوایم بعداً بنویسیم «منبع: صفحه ۱۲۵»). pdf-parse که قبلاً بین
// بچه‌ها رایجه خیلی قدیمیه و فارسی رو بدتر می‌خونه.
//
// pdfjs-dist نسخه ۴ فقط ESM هست و پروژه ما CommonJS، برای همین با import()
// پویا لودش می‌کنیم. یه بار لود میشه و توی متغیر نگه داشته میشه.
const fs = require("fs/promises");

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return pdfjsPromise;
}

// خروجی: آرایه‌ای از رشته‌ها، یکی برای هر صفحه (ایندکس ۰ = صفحه ۱)
async function extractPdfPages(filePath) {
  const pdfjs = await loadPdfjs();
  const buffer = await fs.readFile(filePath);

  const loadingTask = pdfjs.getDocument({
    // pdfjs Buffer نمی‌خواد، Uint8Array می‌خواد
    data: new Uint8Array(buffer),
    // اجرای کد داخل فونت‌های PDF رو خاموش می‌کنیم (مسئله امنیتی شناخته‌شده)
    isEvalSupported: false,
    // هشدارهای ریز فونت رو توی ترمینال نمی‌خوایم
    verbosity: 0,
  });

  const pdf = await loadingTask.promise;
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();

      // هر آیتم یه تکه متنه؛ hasEOL یعنی بعد از این تکه خط تموم میشه
      const text = content.items
        .map((item) => (typeof item.str === "string" ? item.str + (item.hasEOL ? "\n" : "") : ""))
        .join("");

      pages.push(text);
      page.cleanup(); // حافظه صفحه رو آزاد کن، برای PDF های بزرگ مهمه
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

module.exports = { extractPdfPages };
