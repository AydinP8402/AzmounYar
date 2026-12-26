const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { requireRole } = require("../middleware/auth");
const { parseJalaliDateTime, formatJalaliDateTime } = require("../utils/jalali");
const sourceRoutes = require("./sources");

const router = express.Router();

router.use(requireRole("teacher"));

const questionImagesDir = path.join(__dirname, "..", "public", "uploads", "questions");
fs.mkdirSync(questionImagesDir, { recursive: true });

const allowedImageMimes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const questionUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, questionImagesDir),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase() || ".png";
      const safeExt = [".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(ext) ? ext : ".png";
      const rand = crypto.randomBytes(12).toString("hex");
      cb(null, `${Date.now()}-${rand}${safeExt}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!allowedImageMimes.has(file.mimetype)) {
      return cb(new Error("فقط فایل‌های تصویری (JPG, PNG, WEBP, GIF) مجاز هستند."));
    }
    cb(null, true);
  },
});

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 && String(id) === String(value) ? id : null;
}

function parseJsonArray(rawVal) {
  if (Array.isArray(rawVal)) return rawVal;
  try {
    const parsed = JSON.parse(rawVal || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

async function loadTeacherDashboardData(teacherId) {
  const [rows] = await pool.query(
    "SELECT status, COUNT(*) AS count FROM sources WHERE teacher_id = ? GROUP BY status",
    [teacherId]
  );

  const stats = { total: 0, ready: 0, processing: 0, needs_ocr: 0, failed: 0 };
  for (const row of rows) {
    stats[row.status] = Number(row.count);
    stats.total += Number(row.count);
  }

  let assignedCourses = [];
  try {
    const [cRows] = await pool.query(
      `SELECT c.id, c.code, c.title, c.description,
              COUNT(DISTINCT ce.student_id) AS student_count
         FROM course_teachers ct
         JOIN courses c ON c.id = ct.course_id
         LEFT JOIN course_enrollments ce ON ce.course_id = c.id
        WHERE ct.teacher_id = ? AND c.is_active = 1
        GROUP BY c.id
        ORDER BY c.title ASC`,
      [teacherId]
    );
    assignedCourses = cRows;
  } catch (err) {
    assignedCourses = [];
  }

  const [approvedRows] = await pool.query(
    `SELECT q.id, q.source_id, q.question_text, q.question_image, q.options_json,
            q.option_images_json, q.correct_index, q.explanation, q.source_page,
            q.created_at, s.title AS source_title
       FROM generated_questions q
       LEFT JOIN sources s ON s.id = q.source_id
      WHERE q.teacher_id = ? AND q.status = 'approved'
      ORDER BY q.id DESC
      LIMIT 100`,
    [teacherId]
  );

  const approvedQuestions = approvedRows.map((q) => ({
    ...q,
    options: parseJsonArray(q.options_json),
    optionImages: parseJsonArray(q.option_images_json),
  }));

  const [sourcesList] = await pool.query(
    "SELECT id, title FROM sources WHERE teacher_id = ? ORDER BY id DESC",
    [teacherId]
  );

  let examsList = [];
  try {
    const [examRows] = await pool.query(
      `SELECT e.id, e.title, e.course_id, e.starts_at, e.ends_at, e.duration_minutes, e.is_active,
              e.created_at, s.title AS source_title, c.title AS course_title,
              COUNT(DISTINCT eq.id) AS question_count
         FROM exams e
         LEFT JOIN sources s ON s.id = e.source_id
         LEFT JOIN courses c ON c.id = e.course_id
         LEFT JOIN exam_questions eq ON eq.exam_id = e.id
        WHERE e.teacher_id = ?
        GROUP BY e.id
        ORDER BY e.id DESC`,
      [teacherId]
    );
    examsList = examRows.map((ex) => ({
      ...ex,
      startsAtJalali: ex.starts_at ? formatJalaliDateTime(ex.starts_at) : "بلافاصله",
      endsAtJalali: ex.ends_at ? formatJalaliDateTime(ex.ends_at) : "بدون مهلت پایان",
    }));
  } catch (err) {
    examsList = [];
  }

  return {
    stats,
    assignedCourses,
    approvedQuestions,
    sourcesList,
    examsList,
  };
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const data = await loadTeacherDashboardData(req.session.user.id);
    res.render("teacher/dashboard", {
      pageTitle: "داشبورد استاد",
      ...data,
      examError: null,
      examSuccess: req.query.created === "1" ? "آزمون جدید با موفقیت ساخته شد." : null,
      manualError: null,
      manualSuccess:
        req.query.q_added === "1" ? "سؤال جدید با موفقیت به بانک سؤالات تأییدشده اضافه شد." : null,
    });
  })
);

// افزودن دستی سؤال توسط استاد (با پشتیبانی از تصویر سؤال و تصویر گزینه‌ها)
router.post(
  "/questions/manual",
  (req, res, next) => {
    const uploadFields = questionUpload.fields([
      { name: "question_image", maxCount: 1 },
      { name: "option_image_0", maxCount: 1 },
      { name: "option_image_1", maxCount: 1 },
      { name: "option_image_2", maxCount: 1 },
      { name: "option_image_3", maxCount: 1 },
    ]);

    uploadFields(req, res, async (err) => {
      if (err) {
        const data = await loadTeacherDashboardData(req.session.user.id);
        return res.status(400).render("teacher/dashboard", {
          pageTitle: "داشبورد استاد",
          ...data,
          examError: null,
          examSuccess: null,
          manualError: err.message || "خطا در آپلود تصویر سؤال یا گزینه‌ها.",
          manualSuccess: null,
        });
      }
      next();
    });
  },
  asyncHandler(async (req, res) => {
    const teacherId = req.session.user.id;
    const files = req.files || {};

    const questionText = String(req.body.question_text || "").trim();
    const questionImageFile = files.question_image && files.question_image[0];
    const questionImageUrl = questionImageFile
      ? `/uploads/questions/${questionImageFile.filename}`
      : null;

    const options = [
      String(req.body.option_0 || "").trim(),
      String(req.body.option_1 || "").trim(),
      String(req.body.option_2 || "").trim(),
      String(req.body.option_3 || "").trim(),
    ];

    const optionImages = [0, 1, 2, 3].map((idx) => {
      const f = files[`option_image_${idx}`] && files[`option_image_${idx}`][0];
      return f ? `/uploads/questions/${f.filename}` : null;
    });

    const correctIndex = Number(req.body.correct_index);
    const explanation = String(req.body.explanation || "").trim() || null;
    const sourceIdRaw = String(req.body.source_id || "").trim();
    const sourceId = sourceIdRaw ? parseId(sourceIdRaw) : null;
    const sourcePageRaw = String(req.body.source_page || "").trim();
    const sourcePage = sourcePageRaw ? Math.max(1, Number(sourcePageRaw)) : null;

    const hasQuestionContent = Boolean(questionText || questionImageUrl);
    const allOptionsValid = [0, 1, 2, 3].every((idx) => Boolean(options[idx] || optionImages[idx]));

    if (
      !hasQuestionContent ||
      !allOptionsValid ||
      !Number.isInteger(correctIndex) ||
      correctIndex < 0 ||
      correctIndex > 3
    ) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: null,
        examSuccess: null,
        manualError:
          "صورت سؤال (متن یا تصویر)، هر ۴ گزینه (متن یا تصویر برای هر گزینه) و گزینه صحیح باید کامل مشخص شوند.",
        manualSuccess: null,
      });
    }

    const finalQuestionText = questionText || "سؤال تصویری";
    const finalOptions = options.map((opt, idx) => opt || `گزینه ${idx + 1} (تصویری)`);

    await pool.query(
      `INSERT INTO generated_questions
         (source_id, chunk_id, teacher_id, question_type, question_text, question_image,
          options_json, option_images_json, correct_index, explanation, source_page, status)
       VALUES (?, NULL, ?, 'mcq', ?, ?, ?, ?, ?, ?, ?, 'approved')`,
      [
        sourceId,
        teacherId,
        finalQuestionText,
        questionImageUrl,
        JSON.stringify(finalOptions),
        JSON.stringify(optionImages),
        correctIndex,
        explanation,
        sourcePage,
      ]
    );

    res.redirect("/teacher?q_added=1");
  })
);

// ساخت آزمون از سؤالات تأییدشده (با پشتیبانی از درس منتصب‌شده)
router.post(
  "/exams",
  asyncHandler(async (req, res) => {
    const teacherId = req.session.user.id;
    const title = String(req.body.title || "").trim();
    const courseIdRaw = String(req.body.course_id || "").trim();
    const sourceIdRaw = String(req.body.source_id || "").trim();
    const questionCount = Math.min(Math.max(Number(req.body.question_count) || 5, 1), 50);
    const durationMinutes = Math.min(Math.max(Number(req.body.duration_minutes) || 15, 1), 300);

    if (!title || title.length < 2) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: "لطفاً یک عنوان معتبر برای آزمون وارد کن.",
        examSuccess: null,
        manualError: null,
        manualSuccess: null,
      });
    }

    let courseId = null;
    if (courseIdRaw) {
      courseId = parseId(courseIdRaw);
      if (!courseId) {
        const data = await loadTeacherDashboardData(teacherId);
        return res.status(400).render("teacher/dashboard", {
          pageTitle: "داشبورد استاد",
          ...data,
          examError: "درس انتخاب‌شده نامعتبر است.",
          examSuccess: null,
          manualError: null,
          manualSuccess: null,
        });
      }

      const [assignedRows] = await pool.query(
        "SELECT id FROM course_teachers WHERE course_id = ? AND teacher_id = ?",
        [courseId, teacherId]
      );
      if (assignedRows.length === 0) {
        const data = await loadTeacherDashboardData(teacherId);
        return res.status(403).render("teacher/dashboard", {
          pageTitle: "داشبورد استاد",
          ...data,
          examError: "شما به این درس منتصب نشده‌اید؛ از ادمین درخواست انتساب بدهید.",
          examSuccess: null,
          manualError: null,
          manualSuccess: null,
        });
      }
    }

    let startsAt = null;
    let endsAt = null;

    try {
      startsAt = parseJalaliDateTime(req.body.starts_at_jalali);
      endsAt = parseJalaliDateTime(req.body.ends_at_jalali);
    } catch (err) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: err.message,
        examSuccess: null,
        manualError: null,
        manualSuccess: null,
      });
    }

    if (startsAt && endsAt && endsAt <= startsAt) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: "زمان پایان آزمون باید بعد از زمان شروع آزمون باشد.",
        examSuccess: null,
        manualError: null,
        manualSuccess: null,
      });
    }

    let sourceId = null;
    let sql = `SELECT id FROM generated_questions WHERE teacher_id = ? AND status = 'approved'`;
    const params = [teacherId];

    if (sourceIdRaw) {
      sourceId = parseId(sourceIdRaw);
      if (sourceId) {
        sql += " AND source_id = ?";
        params.push(sourceId);
      }
    }

    sql += " ORDER BY RAND() LIMIT ?";
    params.push(questionCount);

    const [selectedQuestions] = await pool.query(sql, params);

    if (!selectedQuestions.length) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: "سؤال تأییدشده‌ای برای ساخت این آزمون پیدا نشد. ابتدا سؤالات را تأیید یا دستی اضافه کن.",
        examSuccess: null,
        manualError: null,
        manualSuccess: null,
      });
    }

    const [examResult] = await pool.query(
      `INSERT INTO exams (teacher_id, course_id, source_id, title, starts_at, ends_at, duration_minutes, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [teacherId, courseId, sourceId || null, title, startsAt, endsAt, durationMinutes]
    );

    const examId = examResult.insertId;
    for (let i = 0; i < selectedQuestions.length; i++) {
      await pool.query(
        "INSERT INTO exam_questions (exam_id, question_id, question_order) VALUES (?, ?, ?)",
        [examId, selectedQuestions[i].id, i + 1]
      );
    }

    res.redirect("/teacher?created=1");
  })
);

// تغییر وضعیت فعال/غیرفعال بودن آزمون
router.post(
  "/exams/:id/toggle",
  asyncHandler(async (req, res, next) => {
    const examId = parseId(req.params.id);
    if (!examId) return next();

    await pool.query(
      "UPDATE exams SET is_active = IF(is_active = 1, 0, 1) WHERE id = ? AND teacher_id = ?",
      [examId, req.session.user.id]
    );
    res.redirect("/teacher");
  })
);

// مشاهده سؤالات انتخاب‌شده در یک آزمون خاص
router.get(
  "/exams/:id",
  asyncHandler(async (req, res, next) => {
    const examId = parseId(req.params.id);
    if (!examId) return next();

    const [[exam]] = await pool.query(
      `SELECT e.id, e.title, e.starts_at, e.ends_at, e.duration_minutes, e.is_active,
              e.created_at, s.title AS source_title, c.title AS course_title
         FROM exams e
         LEFT JOIN sources s ON s.id = e.source_id
         LEFT JOIN courses c ON c.id = e.course_id
        WHERE e.id = ? AND e.teacher_id = ?`,
      [examId, req.session.user.id]
    );

    if (!exam) return next();

    const [qRows] = await pool.query(
      `SELECT q.id, q.question_text, q.question_image, q.options_json,
              q.option_images_json, q.correct_index, q.explanation, q.source_page,
              eq.question_order, s.title AS source_title
         FROM exam_questions eq
         JOIN generated_questions q ON q.id = eq.question_id
         LEFT JOIN sources s ON s.id = q.source_id
        WHERE eq.exam_id = ?
        ORDER BY eq.question_order ASC, q.id ASC`,
      [examId]
    );

    const questions = qRows.map((q) => ({
      ...q,
      options: parseJsonArray(q.options_json),
      optionImages: parseJsonArray(q.option_images_json),
    }));

    res.render("teacher/exam-questions", {
      pageTitle: `سؤالات آزمون: ${exam.title}`,
      exam: {
        ...exam,
        startsAtJalali: exam.starts_at ? formatJalaliDateTime(exam.starts_at) : "بلافاصله",
        endsAtJalali: exam.ends_at ? formatJalaliDateTime(exam.ends_at) : "بدون مهلت پایان",
      },
      questions,
    });
  })
);

// گزارش نتایج و تحلیل نقاط ضعف آزمون برای استاد
router.get(
  "/exams/:id/results",
  asyncHandler(async (req, res, next) => {
    const examId = parseId(req.params.id);
    if (!examId) return next();

    const [[exam]] = await pool.query(
      `SELECT e.id, e.title, e.starts_at, e.ends_at, e.duration_minutes, e.is_active,
              s.title AS source_title, c.title AS course_title
         FROM exams e
         LEFT JOIN sources s ON s.id = e.source_id
         LEFT JOIN courses c ON c.id = e.course_id
        WHERE e.id = ? AND e.teacher_id = ?`,
      [examId, req.session.user.id]
    );

    if (!exam) return next();

    let attempts = [];
    let weaknesses = [];

    try {
      const [attemptRows] = await pool.query(
        `SELECT a.id, a.student_id, a.score_percent, a.correct_count, a.total_count,
                a.submitted_at, u.full_name, u.username
           FROM exam_attempts a
           JOIN users u ON u.id = a.student_id
          WHERE a.exam_id = ? AND a.submitted_at IS NOT NULL
          ORDER BY a.score_percent DESC, a.submitted_at DESC`,
        [examId]
      );
      attempts = attemptRows.map((row) => ({
        ...row,
        submittedAtJalali: row.submitted_at ? formatJalaliDateTime(row.submitted_at) : "—",
      }));

      const [wrongRows] = await pool.query(
        `SELECT q.id AS question_id, q.question_text, q.source_page,
                COALESCE(s.title, 'بدون منبع مشخص') AS source_title,
                COUNT(*) AS wrong_count
           FROM exam_answers ans
           JOIN exam_attempts att ON att.id = ans.attempt_id
           JOIN generated_questions q ON q.id = ans.question_id
           LEFT JOIN sources s ON s.id = q.source_id
          WHERE att.exam_id = ? AND att.submitted_at IS NOT NULL AND ans.is_correct = 0
          GROUP BY q.id, q.question_text, q.source_page, s.title
          ORDER BY wrong_count DESC, q.id ASC`,
        [examId]
      );

      weaknesses = wrongRows.map((w) => ({
        ...w,
        pageLabel: w.source_page ? `صفحه ${w.source_page}` : "صفحه نامشخص",
      }));
    } catch (err) {
      attempts = [];
      weaknesses = [];
    }

    res.render("teacher/exam-results", {
      pageTitle: `نتایج آزمون: ${exam.title}`,
      exam: {
        ...exam,
        startsAtJalali: exam.starts_at ? formatJalaliDateTime(exam.starts_at) : "بلافاصله",
        endsAtJalali: exam.ends_at ? formatJalaliDateTime(exam.ends_at) : "بدون مهلت پایان",
      },
      attempts,
      weaknesses,
    });
  })
);

router.use("/sources", sourceRoutes);

module.exports = router;
