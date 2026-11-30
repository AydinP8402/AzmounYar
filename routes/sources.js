// مدیریت منابع آموزشی استاد: لیست، آپلود، مشاهده متن استخراج‌شده، حذف،
// پردازش مجدد، تولید سؤال با هوش مصنوعی و بازبینی سؤالات (فاز ۳).
// نقش «teacher» قبلاً توی routes/teacher.js چک شده.
//
// نکته امنیتی: توی همه کوئری‌ها شرط teacher_id هست، یعنی هر استاد فقط منبع‌های
// خودش رو می‌بینه و حتی اگه id منبع یه استاد دیگه رو توی URL بزنه، «پیدا نشد» می‌گیره.
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");

const pool = require("../db/pool");
const config = require("../config");
const asyncHandler = require("../utils/asyncHandler");
const { setFlash } = require("../middleware/flash");
const { fixFilenameEncoding } = require("../utils/textCleaner");
const { looksLikePdf, looksLikeText, removeQuietly } = require("../utils/fileChecks");
const { enqueueProcessing, ensureSourceChunks } = require("../services/sourceProcessor");
const { generateQuestionsFromChunk } = require("../services/aiClient");

const router = express.Router();

const ALLOWED_EXTENSIONS = new Set([".pdf", ".txt"]);

// فایل رو با یه اسم تصادفی ذخیره می‌کنیم؛ اسم اصلی (که ممکنه فارسی یا حتی
// مشکوک باشه) فقط توی دیتابیس می‌مونه. هم تداخل اسم پیش نمیاد، هم مسیر امن‌تره.
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, crypto.randomUUID() + ext);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) return cb(new Error("INVALID_TYPE"));
    cb(null, true);
  },
});

// multer با callback کار می‌کنه؛ اینجا به Promise تبدیلش می‌کنیم که بشه await کرد
function runUpload(req, res) {
  return new Promise((resolve, reject) => {
    upload.single("file")(req, res, (err) => (err ? reject(err) : resolve()));
  });
}

function uploadErrorMessage(err) {
  if (err.message === "INVALID_TYPE") return "فقط فایل PDF یا TXT قابل آپلود است.";
  if (err.code === "LIMIT_FILE_SIZE") return `حجم فایل نباید بیشتر از ${config.maxUploadMb} مگابایت باشد.`;
  console.error("خطای ناشناخته آپلود:", err);
  return "آپلود فایل با مشکل مواجه شد. دوباره امتحان کنید.";
}

function renderNewForm(res, error, formData) {
  return res.status(400).render("teacher/sources/new", {
    pageTitle: "آپلود منبع جدید",
    error,
    formData: formData || {},
  });
}

async function findOwnedSource(id, teacherId) {
  const [rows] = await pool.query("SELECT * FROM sources WHERE id = ? AND teacher_id = ?", [id, teacherId]);
  return rows[0] || null;
}

// id توی URL باید عدد صحیح مثبت باشه، وگرنه این route رد میشه و ۴۰۴ میاد
function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 && String(id) === String(value) ? id : null;
}

// ---------- لیست منابع ----------
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const [sources] = await pool.query(
      `SELECT id, title, course_name, file_type, file_size, status, page_count, error_message, created_at
         FROM sources
        WHERE teacher_id = ?
        ORDER BY id DESC`,
      [req.session.user.id]
    );
    const hasProcessing = sources.some((s) => s.status === "processing");
    res.render("teacher/sources/list", { pageTitle: "منابع آموزشی", sources, hasProcessing });
  })
);

// ---------- فرم آپلود (باید قبل از /:id تعریف بشه، وگرنه "new" به‌عنوان id خونده میشه) ----------
router.get("/new", (req, res) => {
  res.render("teacher/sources/new", { pageTitle: "آپلود منبع جدید", error: null, formData: {} });
});

// ---------- ثبت منبع جدید ----------
router.post(
  "/",
  asyncHandler(async (req, res) => {
    try {
      await runUpload(req, res);
    } catch (err) {
      return renderNewForm(res, uploadErrorMessage(err), req.body);
    }

    if (!req.file) {
      return renderNewForm(res, "هیچ فایلی انتخاب نشده است.", req.body);
    }

    const originalName = fixFilenameEncoding(req.file.originalname).slice(0, 255);
    const ext = path.extname(originalName).toLowerCase();
    const fileType = ext === ".pdf" ? "pdf" : "txt";
    const title = (req.body.title || "").trim() || path.basename(originalName, path.extname(originalName));
    const courseName = (req.body.course_name || "").trim();

    if (title.length > 200 || courseName.length > 150) {
      await removeQuietly(req.file.path);
      return renderNewForm(res, "عنوان یا نام درس بیش از حد طولانی است.", req.body);
    }

    // اعتبارسنجی خود محتوا، نه فقط پسوند
    const validContent = fileType === "pdf" ? await looksLikePdf(req.file.path) : await looksLikeText(req.file.path);
    if (!validContent) {
      await removeQuietly(req.file.path);
      return renderNewForm(res, "محتوای فایل با فرمت آن نمی‌خواند یا فایل خراب است.", req.body);
    }

    let sourceId;
    try {
      const [result] = await pool.query(
        `INSERT INTO sources
           (teacher_id, title, course_name, original_filename, stored_filename, file_type, file_size, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'processing')`,
        [
          req.session.user.id,
          title,
          courseName || null,
          originalName,
          path.basename(req.file.path),
          fileType,
          req.file.size,
        ]
      );
      sourceId = result.insertId;
    } catch (err) {
      await removeQuietly(req.file.path); // فایل بی‌صاحب روی دیسک نمونه
      throw err;
    }

    enqueueProcessing(sourceId); // عمداً await نمی‌کنیم؛ پردازش پس‌زمینه‌ست
    setFlash(req, "success", "فایل آپلود شد و پردازش آن شروع شد.");
    res.redirect("/teacher/sources");
  })
);

// ---------- جزئیات یک منبع + نمایش متن استخراج‌شده صفحه به صفحه ----------
router.get(
  "/:id",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    const source = await findOwnedSource(id, req.session.user.id);
    if (!source) return next();

    let pageNo = 1;
    let pageText = "";
    if ((source.status === "ready" || source.status === "needs_ocr") && source.page_count > 0) {
      const wanted = Number.parseInt(req.query.page, 10) || 1;
      pageNo = Math.min(Math.max(wanted, 1), source.page_count);
      const [rows] = await pool.query("SELECT content FROM source_pages WHERE source_id = ? AND page_number = ?", [
        source.id,
        pageNo,
      ]);
      pageText = rows[0] ? rows[0].content : "";
    }

    const [chunkRows] = await pool.query(
      "SELECT COUNT(*) AS cnt FROM source_chunks WHERE source_id = ?",
      [source.id]
    );
    const chunkCount = chunkRows[0] ? Number(chunkRows[0].cnt) : 0;

    const [questionRows] = await pool.query(
      `SELECT id, question_text, options_json, correct_index, explanation, source_page, status, created_at
         FROM generated_questions
        WHERE source_id = ? AND teacher_id = ?
        ORDER BY id DESC
        LIMIT 20`,
      [source.id, req.session.user.id]
    );

    const questions = questionRows.map((q) => {
      let options = [];
      try {
        options = Array.isArray(q.options_json) ? q.options_json : JSON.parse(q.options_json || "[]");
      } catch (err) {
        options = [];
      }
      return { ...q, options };
    });

    res.render("teacher/sources/show", {
      pageTitle: source.title,
      source,
      pageNo,
      pageText,
      chunkCount,
      questions,
    });
  })
);

// ---------- تولید سؤال با هوش مصنوعی از روی قطعات منبع آماده (فاز ۳) ----------
router.post(
  "/:id/generate-questions",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    const source = await findOwnedSource(id, req.session.user.id);
    if (!source) return next();

    if (source.status !== "ready") {
      setFlash(req, "warning", "تولید سؤال فقط برای منابع در وضعیت «آماده» امکان‌پذیر است.");
      return res.redirect("/teacher/sources/" + id);
    }

    const chunks = await ensureSourceChunks(source.id);
    if (chunks.length === 0) {
      setFlash(req, "warning", "متن کافی برای تکه‌بندی و تولید سؤال در این منبع پیدا نشد.");
      return res.redirect("/teacher/sources/" + id);
    }

    // برای کنترل هزینه توکن و سرعت، در هر بار کلیک حداکثر ۳ قطعه اول پردازش می‌شوند
    const targetChunks = chunks.slice(0, 3);
    const perChunkCount = Math.min(Math.max(Number.parseInt(req.body.count, 10) || 2, 1), 4);

    let insertedCount = 0;
    try {
      for (const chunk of targetChunks) {
        const result = await generateQuestionsFromChunk({
          chunkText: chunk.content,
          courseName: source.course_name || "",
          sourceTitle: source.title,
          pageStart: chunk.page_start,
          pageEnd: chunk.page_end,
          count: perChunkCount,
        });

        for (const q of result.questions) {
          await pool.query(
            `INSERT INTO generated_questions
               (source_id, chunk_id, teacher_id, question_type, question_text, options_json, correct_index, explanation, source_page, status)
             VALUES (?, ?, ?, 'mcq', ?, ?, ?, ?, ?, 'pending')`,
            [
              source.id,
              chunk.id,
              req.session.user.id,
              q.question_text,
              JSON.stringify(q.options),
              q.correct_index,
              q.explanation || null,
              q.source_page,
            ]
          );
          insertedCount += 1;
        }
      }

      setFlash(
        req,
        "success",
        `${insertedCount} سؤال جدید از روی ${targetChunks.length} قطعه منبع تولید و در وضعیت «در انتظار بازبینی» ذخیره شد.`
      );
    } catch (err) {
      console.error(`خطا در تولید سؤال برای منبع ${source.id}:`, err);
      setFlash(req, "error", err && err.message ? err.message : "تولید سؤال با هوش مصنوعی ناموفق بود.");
    }

    res.redirect("/teacher/sources/" + id);
  })
);

// ---------- تایید سؤال برای ورود به بانک سؤال ----------
router.post(
  "/:id/questions/:questionId/approve",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    const questionId = parseId(req.params.questionId);
    if (!id || !questionId) return next();

    const source = await findOwnedSource(id, req.session.user.id);
    if (!source) return next();

    await pool.query(
      "UPDATE generated_questions SET status = 'approved' WHERE id = ? AND source_id = ? AND teacher_id = ?",
      [questionId, source.id, req.session.user.id]
    );
    setFlash(req, "success", "سؤال تایید و به بانک سؤال اضافه شد.");
    res.redirect("/teacher/sources/" + id);
  })
);

// ---------- رد سؤال تولیدشده ----------
router.post(
  "/:id/questions/:questionId/reject",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    const questionId = parseId(req.params.questionId);
    if (!id || !questionId) return next();

    const source = await findOwnedSource(id, req.session.user.id);
    if (!source) return next();

    await pool.query(
      "UPDATE generated_questions SET status = 'rejected' WHERE id = ? AND source_id = ? AND teacher_id = ?",
      [questionId, source.id, req.session.user.id]
    );
    setFlash(req, "success", "سؤال رد شد.");
    res.redirect("/teacher/sources/" + id);
  })
);

// ---------- حذف ----------
router.post(
  "/:id/delete",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    const source = await findOwnedSource(id, req.session.user.id);
    if (!source) return next();

    // صفحه‌های استخراج‌شده و قطعات/سؤالات با ON DELETE CASCADE خودکار پاک میشن
    await pool.query("DELETE FROM sources WHERE id = ? AND teacher_id = ?", [id, req.session.user.id]);
    await removeQuietly(path.join(config.uploadDir, path.basename(source.stored_filename)));

    setFlash(req, "success", "منبع حذف شد.");
    res.redirect("/teacher/sources");
  })
);

// ---------- پردازش مجدد (برای منبع ناموفق یا اسکن‌شده) ----------
router.post(
  "/:id/reprocess",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    // شرط status <> 'processing' جلوی اجرای دوبار همزمان رو می‌گیره
    const [result] = await pool.query(
      "UPDATE sources SET status = 'processing', error_message = NULL WHERE id = ? AND teacher_id = ? AND status <> 'processing'",
      [id, req.session.user.id]
    );

    if (result.affectedRows === 0) {
      setFlash(req, "warning", "این منبع پیدا نشد یا همین الان در حال پردازش است.");
    } else {
      enqueueProcessing(id);
      setFlash(req, "success", "پردازش مجدد شروع شد.");
    }
    res.redirect("/teacher/sources/" + id);
  })
);

module.exports = router;
