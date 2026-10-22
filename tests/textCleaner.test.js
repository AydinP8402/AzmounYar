const test = require("node:test");
const assert = require("node:assert");
const {
  cleanText,
  fixFilenameEncoding,
  decodeTextFile,
  splitPlainTextIntoPages,
  looksScanned,
} = require("../utils/textCleaner");

test("فرم‌های نمایشی عربی به حروف معمولی تبدیل میشن", () => {
  // «سلام» به شکل فرم‌های نمایشی (خروجی رایج بعضی PDFها)
  const presentation = "\uFEB3\uFEE0\uFE8E\uFEE1";
  assert.strictEqual(cleanText(presentation), "سلام");
});

test("ی و ک عربی به فارسی تبدیل میشن و کشیده حذف میشه", () => {
  assert.strictEqual(cleanText("كتاب علي"), "کتاب علی");
  assert.strictEqual(cleanText("ســلام"), "سلام");
});

test("ارقام عربی به فارسی تبدیل میشن", () => {
  assert.strictEqual(cleanText("صفحه ١٢٣"), "صفحه ۱۲۳");
});

test("نیم‌فاصله حفظ میشه ولی کاراکترهای جهت‌نما حذف میشن", () => {
  assert.strictEqual(cleanText("می\u200Cشود"), "می\u200Cشود");
  assert.strictEqual(cleanText("\u200Fسلام\u200E"), "سلام");
});

test("فاصله‌ها و خط‌های خالی اضافه جمع میشن", () => {
  assert.strictEqual(cleanText("الف    ب  \n\n\n\n ج \t د"), "الف ب\n\nج د");
});

test("ورودی نامعتبر خروجی خالی میده، نه خطا", () => {
  assert.strictEqual(cleanText(""), "");
  assert.strictEqual(cleanText(null), "");
  assert.strictEqual(cleanText(undefined), "");
});

test("اسم فایل فارسی که latin1 خونده شده درست میشه", () => {
  const garbled = Buffer.from("جزوه شبکه.pdf", "utf8").toString("latin1");
  assert.strictEqual(fixFilenameEncoding(garbled), "جزوه شبکه.pdf");
});

test("اسم فایل درست یا انگلیسی دست نمی‌خوره", () => {
  assert.strictEqual(fixFilenameEncoding("notes.pdf"), "notes.pdf");
  assert.strictEqual(fixFilenameEncoding("جزوه.pdf"), "جزوه.pdf");
});

test("فایل txt با UTF-8 و با ویندوز-۱۲۵۶ هر دو خونده میشن", () => {
  assert.strictEqual(decodeTextFile(Buffer.from("سلام", "utf8")), "سلام");
  // «سلام» توی ویندوز-۱۲۵۶: س=D3 ل=E1 ا=C7 م=E3
  assert.strictEqual(decodeTextFile(Buffer.from([0xd3, 0xe1, 0xc7, 0xe3])), "سلام");
});

test("متن بلند به صفحه‌های حدود سقف تقسیم میشه و چیزی گم نمیشه", () => {
  const paragraph = "کلمه ".repeat(100).trim(); // ~499 کاراکتر
  const text = Array.from({ length: 20 }, () => paragraph).join("\n\n");
  const pages = splitPlainTextIntoPages(text, 3000);

  assert.ok(pages.length > 1);
  pages.forEach((p) => assert.ok(p.length <= 3000, "هیچ صفحه‌ای نباید از سقف بزرگ‌تر باشه"));
  const wordCount = pages.join(" ").split(/\s+/).filter(Boolean).length;
  assert.strictEqual(wordCount, 2000);
});

test("یک پاراگراف خیلی بلند هم تکه‌تکه میشه", () => {
  const text = "کلمه ".repeat(2000).trim();
  const pages = splitPlainTextIntoPages(text, 3000);
  assert.ok(pages.length >= 3);
  pages.forEach((p) => assert.ok(p.length <= 3000));
});

test("متن خالی صفحه‌ای تولید نمی‌کنه", () => {
  assert.deepStrictEqual(splitPlainTextIntoPages(""), []);
});

test("تشخیص PDF اسکن‌شده", () => {
  assert.strictEqual(looksScanned(10, 10), true); // میانگین ۱ کاراکتر در صفحه
  assert.strictEqual(looksScanned(5000, 10), false);
  assert.strictEqual(looksScanned(0, 0), false);
});
