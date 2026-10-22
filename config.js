// تنظیمات مشترکی که چند جای پروژه لازم دارن (مسیر آپلود، سقف حجم فایل).
// اینجا جمعشون کردم که اگه خواستیم عوض کنیم فقط یه جا دست بزنیم.
require("dotenv").config();
const path = require("path");

// مسیر پوشه آپلود. عمداً داخل public نذاشتمش تا فایل‌های آپلودشده
// مستقیم از طریق URL قابل دانلود نباشن.
const uploadDir = path.resolve(__dirname, process.env.UPLOAD_DIR || "uploads");

// سقف حجم هر فایل به مگابایت (پیش‌فرض ۲۵). اگه توی .env عدد نامعتبر بود
// برمی‌گردیم به پیش‌فرض.
const maxMb = Number(process.env.MAX_UPLOAD_MB);
const maxUploadMb = Number.isFinite(maxMb) && maxMb > 0 ? maxMb : 25;

module.exports = {
  uploadDir,
  maxUploadMb,
  maxUploadBytes: maxUploadMb * 1024 * 1024,
};
