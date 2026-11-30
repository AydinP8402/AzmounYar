// پردازش یه منبع آپلودشده: متن رو درمیاره، تمیز می‌کنه و صفحه‌به‌صفحه
// توی دیتابیس می‌ریزه. وضعیت منبع (processing / ready / needs_ocr / failed)
// هم همین‌جا تعیین میشه. در فاز ۳ قابلیت تکه‌بندی (Chunking) برای ارسال
// بهینه به هوش مصنوعی هم اضافه شده است.
const fs = require("fs/promises");
const path = require("path");
const pool = require("../db/pool");
const config = require("../config");
// عمداً کل ماژول رو نگه می‌داریم (نه destructure) تا توی تست‌ها بشه عوضش کرد
const pdfExtractor = require("./pdfExtractor");
const { cleanText, decodeTextFile, splitPlainTextIntoPages, looksScanned } = require("../utils/textCleaner");

// صفحه‌ها رو دسته‌دسته insert می‌کنیم. MySQL (مخصوصاً XAMPP) سقف حجم هر
// کوئری داره (max_allowed_packet) و یه کتاب ۵۰۰ صفحه‌ای رو با یه کوئری نمیشه ریخت.
const PAGE_INSERT_BATCH = 50;
const CHUNK_INSERT_BATCH = 50;
const DEFAULT_MAX_CHUNK_CHARS = 1800;

async function loadRawPages(source) {
  // basename برای اینکه حتی اگه یه روز اسم فایل دستکاری شد، از پوشه آپلود بیرون نزنیم
  const filePath = path.join(config.uploadDir, path.basename(source.stored_filename));

  if (source.file_type === "pdf") {
    return pdfExtractor.extractPdfPages(filePath);
  }
  const buffer = await fs.readFile(filePath);
  return splitPlainTextIntoPages(cleanText(decodeTextFile(buffer)));
}

// خطاهای فنی رو به پیام قابل‌فهم برای استاد تبدیل می‌کنه
function friendlyError(err) {
  if (err && err.name === "PasswordException") return "فایل PDF رمزگذاری شده و قابل پردازش نیست.";
  if (err && err.name === "InvalidPDFException") return "فایل PDF معتبر نیست یا خراب است.";
  if (err && err.code === "ENOENT") return "فایل روی سرور پیدا نشد.";
  return "خطای ناشناخته در پردازش فایل. جزئیات توی ترمینال سرور ثبت شد.";
}

async function markFailed(sourceId, message) {
  await pool.query(
    "UPDATE sources SET status = 'failed', error_message = ?, processed_at = NOW() WHERE id = ?",
    [message.slice(0, 500), sourceId]
  );
}

// ذخیره صفحه‌ها و به‌روزرسانی منبع داخل یه تراکنش: یا همه‌چی ثبت میشه یا هیچی.
// (DELETE اول برای حالت «پردازش مجدد» هست که صفحه‌های قبلی نمونه)
async function savePages(sourceId, pages, status, charCount) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("DELETE FROM source_pages WHERE source_id = ?", [sourceId]);

    for (let i = 0; i < pages.length; i += PAGE_INSERT_BATCH) {
      const rows = pages
        .slice(i, i + PAGE_INSERT_BATCH)
        .map((text, j) => [sourceId, i + j + 1, text]);
      await conn.query("INSERT INTO source_pages (source_id, page_number, content) VALUES ?", [rows]);
    }

    await conn.query(
      `UPDATE sources
          SET status = ?, page_count = ?, char_count = ?, error_message = NULL, processed_at = NOW()
        WHERE id = ?`,
      [status, pages.length, charCount, sourceId]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// برش متن طولانی در مرز مناسب (خط جدید یا فاصله) تا جمله‌ها نصفه نشوند
function splitBlockBySize(text, maxChars) {
  const parts = [];
  let remaining = text.trim();

  while (remaining.length > maxChars) {
    let cutAt = remaining.lastIndexOf("\n", maxChars);
    if (cutAt < Math.floor(maxChars * 0.5)) {
      cutAt = remaining.lastIndexOf(" ", maxChars);
    }
    if (cutAt <= 0) {
      cutAt = maxChars;
    }
    const piece = remaining.slice(0, cutAt).trim();
    if (piece) parts.push(piece);
    remaining = remaining.slice(cutAt).trim();
  }

  if (remaining) parts.push(remaining);
  return parts;
}

// تبدیل صفحه‌های استخراج‌شده به قطعات استاندارد با حفظ بازه شماره صفحه
function buildChunksFromPages(pages, maxChars = DEFAULT_MAX_CHUNK_CHARS) {
  const chunks = [];
  let currentText = "";
  let pageStart = null;
  let pageEnd = null;

  for (const row of pages) {
    const pageNum = Number(row.page_number) || 1;
    const cleanedPage = cleanText(row.content || "");
    if (!cleanedPage) continue;

    const pieces = splitBlockBySize(cleanedPage, maxChars);

    for (const piece of pieces) {
      const candidate = currentText ? `${currentText}\n\n${piece}` : piece;

      if (currentText && candidate.length > maxChars) {
        chunks.push({
          chunk_index: chunks.length + 1,
          page_start: pageStart,
          page_end: pageEnd,
          content: currentText,
          char_count: currentText.replace(/\s/g, "").length,
        });
        currentText = piece;
        pageStart = pageNum;
        pageEnd = pageNum;
      } else {
        if (pageStart === null) pageStart = pageNum;
        pageEnd = pageNum;
        currentText = candidate;
      }
    }
  }

  if (currentText) {
    chunks.push({
      chunk_index: chunks.length + 1,
      page_start: pageStart || 1,
      page_end: pageEnd || pageStart || 1,
      content: currentText,
      char_count: currentText.replace(/\s/g, "").length,
    });
  }

  return chunks;
}

// ساخت و ذخیره قطعات یک منبع در جدول source_chunks
async function ensureSourceChunks(sourceId, maxChars = DEFAULT_MAX_CHUNK_CHARS) {
  const [existing] = await pool.query(
    `SELECT id, chunk_index, page_start, page_end, char_count, content
       FROM source_chunks
      WHERE source_id = ?
      ORDER BY chunk_index ASC`,
    [sourceId]
  );
  if (existing.length > 0) return existing;

  const [pages] = await pool.query(
    `SELECT page_number, content
       FROM source_pages
      WHERE source_id = ?
      ORDER BY page_number ASC`,
    [sourceId]
  );

  const chunks = buildChunksFromPages(pages, maxChars);
  if (chunks.length === 0) return [];

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("DELETE FROM source_chunks WHERE source_id = ?", [sourceId]);

    for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
      const rows = chunks.slice(i, i + CHUNK_INSERT_BATCH).map((c) => [
        sourceId,
        c.chunk_index,
        c.page_start,
        c.page_end,
        c.char_count,
        c.content,
      ]);
      await conn.query(
        "INSERT INTO source_chunks (source_id, chunk_index, page_start, page_end, char_count, content) VALUES ?",
        [rows]
      );
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const [saved] = await pool.query(
    `SELECT id, chunk_index, page_start, page_end, char_count, content
       FROM source_chunks
      WHERE source_id = ?
      ORDER BY chunk_index ASC`,
    [sourceId]
  );
  return saved;
}

async function processSource(sourceId) {
  try {
    const [rows] = await pool.query("SELECT id, stored_filename, file_type FROM sources WHERE id = ?", [sourceId]);
    const source = rows[0];
    if (!source) return; // بین صف شدن و پردازش، استاد حذفش کرده

    const pages = (await loadRawPages(source)).map(cleanText);

    if (pages.length === 0) {
      await markFailed(sourceId, "فایل خالی است و متنی در آن پیدا نشد.");
      return;
    }

    const charCount = pages.reduce((sum, p) => sum + p.replace(/\s/g, "").length, 0);
    const status = looksScanned(charCount, pages.length) ? "needs_ocr" : "ready";

    await savePages(sourceId, pages, status, charCount);
  } catch (err) {
    console.error(`پردازش منبع ${sourceId} ناموفق بود:`, err);
    try {
      await markFailed(sourceId, friendlyError(err));
    } catch (innerErr) {
      console.error("ثبت وضعیت ناموفق هم خطا داد:", innerErr.message);
    }
  }
}

// صف ساده: منبع‌ها یکی‌یکی پردازش میشن. اگه استاد چند فایل بزرگ پشت‌سرهم
// آپلود کنه، چندتا PDF همزمان حافظه رو پر نمی‌کنن.
let queueTail = Promise.resolve();
function enqueueProcessing(sourceId) {
  queueTail = queueTail.then(() => processSource(sourceId));
  return queueTail;
}

// اگه سرور وسط پردازش خاموش شده باشه، اون منبع‌ها برای همیشه «در حال
// پردازش» می‌مونن. موقع بالا اومدن سرور، اینا رو ناموفق علامت می‌زنیم تا
// استاد بتونه دوباره امتحانشون کنه.
async function resetStuckSources() {
  await pool.query(
    "UPDATE sources SET status = 'failed', error_message = ? WHERE status = 'processing'",
    ["پردازش به‌دلیل توقف سرور ناتمام ماند؛ دکمه «پردازش مجدد» را بزنید."]
  );
}

module.exports = {
  processSource,
  enqueueProcessing,
  resetStuckSources,
  buildChunksFromPages,
  ensureSourceChunks,
};
