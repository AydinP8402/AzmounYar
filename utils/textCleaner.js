// توابع تمیزکاری متن استخراج‌شده از جزوه‌ها.
//
// چرا لازمه؟ متنی که از PDF فارسی درمیاد معمولاً تمیز نیست: گاهی حروف به شکل
// «فرم‌های نمایشی» عربی (مثل ﺳ ﻠ ﺎ ﻡ) درمیان، «ي» و «ك» عربی جای «ی» و «ک» فارسی
// میشن، و کاراکترهای نامرئی جهت‌نما قاطی متن میشن. اگه اینا رو درست نکنیم،
// توی فاز بعد (جست‌وجوی معنایی و تولید سؤال) متن‌های یکسان مثل هم دیده نمیشن.

// ارقام عربی-هندی (٠-٩) -> فارسی (۰-۹)
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

function cleanText(input) {
  if (typeof input !== "string" || input === "") return "";

  // NFKC فرم‌های نمایشی عربی رو به حروف معمولی برمی‌گردونه
  let text = input.normalize("NFKC");

  text = text
    .replace(/\u064A/g, "\u06CC") // ي عربی -> ی فارسی
    .replace(/\u0643/g, "\u06A9") // ك عربی -> ک فارسی
    .replace(/\u0640/g, "") // کشیده (تطویل)
    .replace(/[٠-٩]/g, (d) => PERSIAN_DIGITS[ARABIC_DIGITS.indexOf(d)]);

  // کاراکترهای جهت‌نما و نامرئی مزاحم. نیم‌فاصله (U+200C) رو عمداً نگه می‌داریم
  // چون توی نوشتار فارسی معنی داره (مثل «می‌شود»).
  text = text
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD\u200B\u200D]/g, "")
    // کاراکترهای کنترلی به‌جز تب و خط جدید
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

  text = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00A0]+/g, " ") // چند فاصله پشت‌سرهم -> یکی
    .replace(/ *\n */g, "\n") // فاصله‌های اطراف خط جدید
    .replace(/\n{3,}/g, "\n\n") // بیشتر از یه خط خالی نمی‌خوایم
    .trim();

  return text;
}

// اسم فایل توی آپلود multipart رو busboy به‌صورت latin1 می‌خونه، برای همین
// اسم فارسی خراب میشه (مثل "Ø¬Ø²ÙˆÙ‡"). اینجا بایت‌ها رو دوباره به‌عنوان utf8 تفسیر می‌کنیم.
function fixFilenameEncoding(name) {
  if (typeof name !== "string") return "";
  // اگه حرفی بالای ۲۵۵ داشته باشه یعنی از اول درست (یونیکد) بوده
  for (const ch of name) {
    if (ch.codePointAt(0) > 255) return name;
  }
  const fixed = Buffer.from(name, "latin1").toString("utf8");
  // اگه تبدیل کاراکتر خراب (�) تولید کرد، یعنی اسم از اول هم درست بوده
  return fixed.includes("\uFFFD") ? name : fixed;
}

// فایل txt ممکنه UTF-8 باشه یا (مخصوصاً فایل‌های قدیمی فارسی) ویندوز-۱۲۵۶.
// اول UTF-8 رو سخت‌گیرانه امتحان می‌کنیم، نشد با windows-1256 می‌خونیم.
function decodeTextFile(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch (err) {
    return new TextDecoder("windows-1256").decode(buffer);
  }
}

// تقسیم یه متن ساده (فایل txt) به «صفحه‌های» مجازی حدود ۳۰۰۰ کاراکتری، تا
// برای txt هم مثل PDF شماره بخش داشته باشیم. سعی می‌کنیم وسط پاراگراف نبُریم.
function splitPlainTextIntoPages(text, target = 3000) {
  if (!text) return [];

  const pages = [];
  let current = "";

  for (const paragraph of text.split(/\n{2,}/)) {
    const pieces = paragraph.length > target * 1.5 ? hardSplit(paragraph, target) : [paragraph];

    for (const piece of pieces) {
      if (current && current.length + piece.length + 2 > target) {
        pages.push(current);
        current = piece;
      } else {
        current = current ? current + "\n\n" + piece : piece;
      }
    }
  }
  if (current) pages.push(current);
  return pages;
}

// پاراگراف‌های خیلی بلند رو روی نزدیک‌ترین فاصله/خط جدید قبل از سقف می‌بُره
function hardSplit(str, size) {
  const parts = [];
  let rest = str;
  while (rest.length > size) {
    let cut = Math.max(rest.lastIndexOf(" ", size), rest.lastIndexOf("\n", size));
    if (cut < size * 0.5) cut = size; // فاصله مناسبی پیدا نشد، همون‌جا ببُر
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

// اگه میانگین کاراکتر (غیرفاصله) هر صفحه خیلی کم باشه، احتمالاً PDF اسکنه
// (صفحه‌ها عکسن، نه متن).
function looksScanned(charCount, pageCount) {
  if (pageCount <= 0) return false;
  return charCount / pageCount < 30;
}

module.exports = { cleanText, fixFilenameEncoding, decodeTextFile, splitPlainTextIntoPages, looksScanned };
