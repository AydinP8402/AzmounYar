// چندتا تابع کوچیک که توی قالب‌های EJS لازم داریم (در server.js روی app.locals
// ثبت می‌شن، پس همه view ها بدون import مستقیم بهشون دسترسی دارن).

const STATUS_LABELS = {
  processing: "در حال پردازش",
  ready: "آماده",
  needs_ocr: "نیازمند OCR",
  failed: "ناموفق",
};

function statusLabel(status) {
  return STATUS_LABELS[status] || status;
}

function faNum(n) {
  return Number(n).toLocaleString("fa-IR");
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return faNum(n) + " بایت";
  if (n < 1024 * 1024) return faNum(Math.round(n / 1024)) + " کیلوبایت";
  return faNum(Math.round((n / 1024 / 1024) * 10) / 10) + " مگابایت";
}

// تاریخ شمسی. fa-IR توی Node به‌طور پیش‌فرض تقویم جلالی استفاده می‌کنه.
const dateFormatter = new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" });

function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : dateFormatter.format(d);
}

module.exports = { statusLabel, faNum, formatBytes, formatDateTime };
