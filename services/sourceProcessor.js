const fs = require("fs/promises");
const fsSync = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const pool = require("../db/pool");
const config = require("../config");
const pdfExtractor = require("./pdfExtractor");
const aiClient = require("./aiClient");
const { cleanText, decodeTextFile, splitPlainTextIntoPages, looksScanned } = require("../utils/textCleaner");

const execFileAsync = promisify(execFile);

const PAGE_INSERT_BATCH = 50;
const CHUNK_INSERT_BATCH = 50;
const DEFAULT_MAX_CHUNK_CHARS = 1800;
const MIN_PAGE_TEXT_CHARS = 25;

function getTesseractBin() {
  const configured = String(process.env.OCR_API_URL || "").trim();
  if (configured && configured.toLowerCase() !== "tesseract") {
    return configured;
  }
  const defaultWinPath = "C:\\Program Files\\Tesseract-OCR\\tesseract.exe";
  if (process.platform === "win32" && fsSync.existsSync(defaultWinPath)) {
    return defaultWinPath;
  }
  return "tesseract";
}

function getPdftoppmBin() {
  const configured = String(process.env.PDFTOPPM_PATH || "").trim();
  return configured || "pdftoppm";
}

async function runNativeTesseractOnFile(filePath) {
  const binPath = getTesseractBin();
  const lang = String(process.env.OCR_LANG || "fas+eng").trim() || "fas+eng";
  const timeoutMs = Number(process.env.OCR_TIMEOUT_MS) || 90000;

  const { stdout } = await execFileAsync(binPath, [filePath, "stdout", "-l", lang], {
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
    encoding: "utf8",
  });

  return cleanText(String(stdout || ""));
}

async function renderPdfPagesWithPdftoppm(pdfPath, outDir, maxPages = 30) {
  const pdftoppmBin = getPdftoppmBin();
  const prefix = path.join(outDir, "page");
  const args = ["-png", "-r", "150"];
  if (Number.isInteger(maxPages) && maxPages > 0) {
    args.push("-l", String(maxPages));
  }
  args.push(pdfPath, prefix);

  await execFileAsync(pdftoppmBin, args, {
    timeout: 120000,
    maxBuffer: 15 * 1024 * 1024,
  });

  return fsSync
    .readdirSync(outDir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort()
    .map((f) => path.join(outDir, f));
}

async function loadRawPages(source) {
  const filePath = path.join(config.uploadDir, path.basename(source.stored_filename));

  if (source.file_type === "pdf") {
    return pdfExtractor.extractPdfPages(filePath);
  }
  const buffer = await fs.readFile(filePath);
  return splitPlainTextIntoPages(cleanText(decodeTextFile(buffer)));
}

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

async function savePages(sourceId, pages, status, charCount, errorMessage = null) {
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
          SET status = ?, page_count = ?, char_count = ?, error_message = ?, processed_at = NOW()
        WHERE id = ?`,
      [status, pages.length, charCount, errorMessage, sourceId]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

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

async function tryTesseractBuffer(imageBuffer) {
  try {
    const tesseract = require("tesseract.js");
    const lang = (process.env.OCR_LANG || "fas+eng").trim();
    const { data } = await tesseract.recognize(imageBuffer, lang);
    return data && typeof data.text === "string" ? data.text : "";
  } catch (err) {
    return null;
  }
}

async function extractTextFromImageBuffer(imageBuffer, mimeType = "image/png") {
  const provider = String(process.env.OCR_PROVIDER || "tesseract").trim().toLowerCase();

  if (provider === "tesseract" || provider === "local") {
    const tempDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "azmoonyar-img-"));
    const ext = mimeType.includes("jpeg") || mimeType.includes("jpg") ? ".jpg" : ".png";
    const tempImgPath = path.join(tempDir, `page${ext}`);
    try {
      fsSync.writeFileSync(tempImgPath, imageBuffer);
      const nativeText = await runNativeTesseractOnFile(tempImgPath);
      if (nativeText) return nativeText;
    } catch (err) {
      console.warn("هشدار OCR محلی با tesseract.exe:", err.message);
    } finally {
      try {
        fsSync.rmSync(tempDir, { recursive: true, force: true });
      } catch (_) {}
    }
  }

  const providers = aiClient.loadProviders();
  const hasVisionConfig = providers.some((p) => Boolean(p.visionModel || p.chatModel));

  if (hasVisionConfig) {
    try {
      const aiRes = await aiClient.recognizeTextFromImage(imageBuffer, mimeType);
      const cleanedAiText = cleanText(aiRes.text);
      if (cleanedAiText) return cleanedAiText;
    } catch (err) {
      console.warn("هشدار AI Vision در OCR:", err.message);
    }
  }

  const tessText = await tryTesseractBuffer(imageBuffer);
  if (tessText !== null) {
    return cleanText(tessText);
  }

  throw new Error(
    "موتور OCR محلی یا سرویس Vision پاسخی نداد. نصب Tesseract و Poppler را بررسی کنید."
  );
}

// اجرای OCR روی صفحه‌های بدون متن یا کم‌متن یک منبع PDF
async function runOcrOnSource(sourceId) {
  const [rows] = await pool.query(
    "SELECT id, stored_filename, file_type, page_count FROM sources WHERE id = ?",
    [sourceId]
  );
  const source = rows[0];
  if (!source) throw new Error("منبع پیدا نشد.");

  const filePath = path.join(config.uploadDir, path.basename(source.stored_filename));
  const [existingPages] = await pool.query(
    "SELECT page_number, content FROM source_pages WHERE source_id = ? ORDER BY page_number ASC",
    [sourceId]
  );

  if (source.file_type !== "pdf" && existingPages.length > 0) {
    const cleanedPages = existingPages.map((p) => cleanText(p.content || ""));
    const charCount = cleanedPages.reduce((sum, p) => sum + p.replace(/\s/g, "").length, 0);
    await savePages(sourceId, cleanedPages, "ready", charCount);
    return { pageCount: cleanedPages.length, charCount };
  }

  const rawFallbackPages =
    existingPages.length > 0
      ? existingPages.map((p) => cleanText(p.content || ""))
      : (await loadRawPages(source)).map(cleanText);

  const maxPages = Number(process.env.OCR_MAX_PDF_PAGES) || 30;
  let renderedImages = [];
  const tempDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "azmoonyar-pdf-"));
  let pdftoppmError = null;

  try {
    try {
      const imgPaths = await renderPdfPagesWithPdftoppm(filePath, tempDir, maxPages);
      renderedImages = imgPaths.map((p) => fsSync.readFileSync(p));
    } catch (err) {
      pdftoppmError = err.message;
      try {
        const pdfToImg = require("pdf-to-img");
        const doc = await pdfToImg.pdf(filePath, { scale: 1.5 });
        let count = 0;
        for await (const pageImg of doc) {
          renderedImages.push(pageImg);
          count += 1;
          if (count >= maxPages) break;
        }
        pdftoppmError = null;
      } catch (_) {}
    }

    const totalPages = Math.max(renderedImages.length, rawFallbackPages.length, 1);
    const finalPages = [];
    let lastOcrError = null;

    for (let i = 0; i < totalPages; i++) {
      const existingText = rawFallbackPages[i] || "";
      if (existingText.replace(/\s/g, "").length >= MIN_PAGE_TEXT_CHARS) {
        finalPages.push(existingText);
        continue;
      }

      if (renderedImages[i]) {
        try {
          const ocrText = await extractTextFromImageBuffer(renderedImages[i], "image/png");
          finalPages.push(ocrText || existingText);
        } catch (pageErr) {
          lastOcrError = pageErr.message;
          finalPages.push(existingText);
        }
      } else {
        finalPages.push(existingText);
      }
    }

    const charCount = finalPages.reduce((sum, p) => sum + p.replace(/\s/g, "").length, 0);
    if (charCount === 0) {
      const errMsg =
        pdftoppmError ||
        lastOcrError ||
        "متنی با OCR استخراج نشد؛ کیفیت صفحات اسکن‌شده یا مسیر Tesseract/Poppler را بررسی کنید.";
      await savePages(sourceId, finalPages, "needs_ocr", 0, errMsg);
      return { pageCount: finalPages.length, charCount: 0, stillNeedsOcr: true };
    }

    const partialNotice =
      rawFallbackPages.length > maxPages
        ? `تا صفحه ${maxPages} از ${rawFallbackPages.length} صفحه با OCR پردازش شد (برای تغییر سقف، OCR_MAX_PDF_PAGES را در .env تنظیم کنید).`
        : null;

    await savePages(sourceId, finalPages, "ready", charCount, partialNotice);
    await pool.query("DELETE FROM source_chunks WHERE source_id = ?", [sourceId]);
    return { pageCount: finalPages.length, charCount, stillNeedsOcr: false };
  } finally {
    try {
      fsSync.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

async function processSource(sourceId) {
  try {
    const [rows] = await pool.query("SELECT id, stored_filename, file_type FROM sources WHERE id = ?", [sourceId]);
    const source = rows[0];
    if (!source) return;

    const pages = (await loadRawPages(source)).map(cleanText);

    if (pages.length === 0) {
      await markFailed(sourceId, "فایل خالی است و متنی در آن پیدا نشد.");
      return;
    }

    const charCount = pages.reduce((sum, p) => sum + p.replace(/\s/g, "").length, 0);
    const hasSparsePages = pages.some((p) => p.replace(/\s/g, "").length < MIN_PAGE_TEXT_CHARS);
    let status = looksScanned(charCount, pages.length) ? "needs_ocr" : "ready";
    let finalPages = pages;
    let finalCharCount = charCount;
    let noticeMessage = null;

    // اگر PDF اسکن‌شده باشد یا صفحه‌های بدون متن/عکس‌دار داشته باشد، OCR محلی را روی صفحات کم‌متن اجرا می‌کنیم
    if (source.file_type === "pdf" && (status === "needs_ocr" || hasSparsePages)) {
      try {
        await savePages(sourceId, pages, status, charCount, null);
        const ocrRes = await runOcrOnSource(sourceId);
        if (ocrRes && !ocrRes.stillNeedsOcr && ocrRes.charCount > 0) {
          const [updatedPages] = await pool.query(
            "SELECT content FROM source_pages WHERE source_id = ? ORDER BY page_number ASC",
            [sourceId]
          );
          finalPages = updatedPages.map((p) => cleanText(p.content || ""));
          finalCharCount = ocrRes.charCount;
          status = "ready";
          noticeMessage =
            pages.length > (Number(process.env.OCR_MAX_PDF_PAGES) || 30)
              ? `تا صفحه ${Number(process.env.OCR_MAX_PDF_PAGES) || 30} از ${pages.length} صفحه با OCR محلی خوانده شد.`
              : null;
        }
      } catch (ocrErr) {
        noticeMessage = "در اجرای خودکار OCR خطایی رخ داد؛ می‌توانید دکمه پردازش مجدد را بزنید.";
      }
    }

    await savePages(sourceId, finalPages, status, finalCharCount, noticeMessage);
    await pool.query("DELETE FROM source_chunks WHERE source_id = ?", [sourceId]);
  } catch (err) {
    console.error(`پردازش منبع ${sourceId} ناموفق بود:`, err);
    try {
      await markFailed(sourceId, friendlyError(err));
    } catch (innerErr) {
      console.error("ثبت وضعیت ناموفق هم خطا داد:", innerErr.message);
    }
  }
}

let queueTail = Promise.resolve();
function enqueueProcessing(sourceId) {
  queueTail = queueTail.then(() => processSource(sourceId));
  return queueTail;
}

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
  runOcrOnSource,
  extractTextFromImageBuffer,
};
