// مدیریت منابع آموزشی استاد: لیست، آپلود، مشاهده متن استخراج‌شده، حذف
// و پردازش مجدد. نقش «teacher» قبلاً توی routes/teacher.js چک شده.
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
const { enqueueProcessing } = require("../services/sourceProcessor");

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

    res.render("teacher/sources/show", { pageTitle: source.title, source, pageNo, pageText });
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

    // صفحه‌های استخراج‌شده با ON DELETE CASCADE خودکار پاک میشن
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
