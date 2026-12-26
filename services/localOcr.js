// استخراج متن به صورت محلی با Tesseract OCR و تبدیل PDF با pdftoppm
const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");
const os = require("os");

const execFileAsync = promisify(execFile);

function getTesseractBin() {
  const configured = String(process.env.OCR_API_URL || "").trim();
  if (configured && configured.toLowerCase() !== "tesseract") {
    return configured;
  }
  const defaultWinPath = "C:\\Program Files\\Tesseract-OCR\\tesseract.exe";
  if (process.platform === "win32" && fs.existsSync(defaultWinPath)) {
    return defaultWinPath;
  }
  return "tesseract";
}

function getPdftoppmBin() {
  const configured = String(process.env.PDFTOPPM_PATH || "").trim();
  if (configured) return configured;
  return "pdftoppm";
}

async function runTesseractOnImage(imagePath, options = {}) {
  const binPath = options.binPath || getTesseractBin();
  const lang = options.lang || process.env.OCR_LANG || "fas+eng";
  const timeoutMs = Number(process.env.OCR_TIMEOUT_MS) || 90000;

  if (!fs.existsSync(imagePath)) {
    throw new Error(`فایل تصویر برای OCR یافت نشد: ${imagePath}`);
  }

  const { stdout } = await execFileAsync(binPath, [imagePath, "stdout", "-l", lang], {
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
    encoding: "utf8",
  });

  return String(stdout || "").trim();
}

async function renderPdfPagesToImages(pdfPath, outDir, maxPages = 30) {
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

  const files = fs
    .readdirSync(outDir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort();

  return files.map((f) => path.join(outDir, f));
}

async function extractTextWithLocalOcr(filePath, fileType = "image", options = {}) {
  const provider = String(process.env.OCR_PROVIDER || "tesseract").trim().toLowerCase();
  if (provider !== "tesseract" && provider !== "local") {
    throw new Error(`مقدار OCR_PROVIDER نامعتبر است: ${provider}`);
  }

  const ext = path.extname(filePath || "").toLowerCase();
  const isPdf = fileType === "pdf" || ext === ".pdf";

  if (!isPdf) {
    const text = await runTesseractOnImage(filePath, options);
    return [{ pageNumber: 1, content: text }];
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "azmoonyar-ocr-"));
  try {
    const maxPages = Number(process.env.OCR_MAX_PDF_PAGES) || 30;
    let pageImages = [];
    try {
      pageImages = await renderPdfPagesToImages(filePath, tempDir, maxPages);
    } catch (err) {
      throw new Error(
        `تبدیل صفحات PDF به تصویر با pdftoppm انجام نشد: ${err.message}`
      );
    }

    if (!pageImages.length) {
      throw new Error("هیچ صفحه‌ای از فایل PDF برای OCR استخراج نشد.");
    }

    const pagesResult = [];
    for (let i = 0; i < pageImages.length; i++) {
      try {
        const txt = await runTesseractOnImage(pageImages[i], options);
        pagesResult.push({
          pageNumber: i + 1,
          content: txt,
        });
      } catch (pageErr) {
        // در صورت خطا در یک صفحه، بقیه صفحه‌ها را از کار نمی‌اندازیم
        pagesResult.push({
          pageNumber: i + 1,
          content: "",
          pageError: pageErr.message,
        });
      }
    }

    return pagesResult;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

module.exports = {
  getTesseractBin,
  getPdftoppmBin,
  runTesseractOnImage,
  extractTextWithLocalOcr,
};
