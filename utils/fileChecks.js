// چک‌های ساده روی خود محتوای فایل آپلودشده. به پسوند و mimetype که مرورگر
// می‌فرسته نمیشه اعتماد کرد (هر کسی می‌تونه اسم فایل رو عوض کنه)، برای همین
// چندتا بایت اول فایل رو هم نگاه می‌کنیم.
const fs = require("fs/promises");

async function readHead(filePath, size) {
  const handle = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buf, 0, size, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// هر PDF واقعی توی ۱۰۲۴ بایت اول «%PDF-» داره
async function looksLikePdf(filePath) {
  const head = await readHead(filePath, 1024);
  return head.indexOf("%PDF-") !== -1;
}

// فایل متنی واقعی بایت صفر (NUL) نداره؛ اگه داشت یعنی باینریه
async function looksLikeText(filePath) {
  const head = await readHead(filePath, 4096);
  return head.length > 0 && !head.includes(0);
}

async function removeQuietly(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (err) {
    if (err.code !== "ENOENT") console.warn("حذف فایل ناموفق بود:", filePath, err.message);
  }
}

module.exports = { looksLikePdf, looksLikeText, removeQuietly };
