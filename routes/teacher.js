// پنل استاد: آمار منابع، بانک سؤالات تأییدشده و ساخت آزمون
const express = require("express");
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { requireRole } = require("../middleware/auth");
const sourceRoutes = require("./sources");

const router = express.Router();

router.use(requireRole("teacher"));

function parseOptions(rawOptions) {
  if (Array.isArray(rawOptions)) return rawOptions;
  try {
    const parsed = JSON.parse(rawOptions || "[]");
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

  const [approvedRows] = await pool.query(
    `SELECT q.id, q.source_id, q.question_text, q.options_json, q.correct_index,
            q.explanation, q.source_page, q.created_at, s.title AS source_title
       FROM generated_questions q
       LEFT JOIN sources s ON s.id = q.source_id
      WHERE q.teacher_id = ? AND q.status = 'approved'
      ORDER BY q.id DESC
      LIMIT 100`,
    [teacherId]
  );

  const approvedQuestions = approvedRows.map((q) => ({
    ...q,
    options: parseOptions(q.options_json),
  }));

  const [sourcesList] = await pool.query(
    "SELECT id, title FROM sources WHERE teacher_id = ? ORDER BY id DESC",
    [teacherId]
  );

  let examsList = [];
  try {
    const [examRows] = await pool.query(
      `SELECT e.id, e.title, e.is_active, e.created_at, s.title AS source_title,
              COUNT(eq.id) AS question_count
         FROM exams e
         LEFT JOIN sources s ON s.id = e.source_id
         LEFT JOIN exam_questions eq ON eq.exam_id = e.id
        WHERE e.teacher_id = ?
        GROUP BY e.id
        ORDER BY e.id DESC`,
      [teacherId]
    );
    examsList = examRows;
  } catch (err) {
    examsList = [];
  }

  return { stats, approvedQuestions, sourcesList, examsList };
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
    });
  })
);

router.post(
  "/exams",
  asyncHandler(async (req, res) => {
    const teacherId = req.session.user.id;
    const title = String(req.body.title || "").trim();
    const sourceIdRaw = String(req.body.source_id || "").trim();
    const questionCount = Math.min(Math.max(Number(req.body.question_count) || 5, 1), 50);

    if (!title || title.length < 2) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: "لطفاً یک عنوان معتبر برای آزمون وارد کن.",
        examSuccess: null,
      });
    }

    let sourceId = null;
    let sql = `SELECT id FROM generated_questions WHERE teacher_id = ? AND status = 'approved'`;
    const params = [teacherId];

    if (sourceIdRaw) {
      sourceId = Number(sourceIdRaw);
      sql += " AND source_id = ?";
      params.push(sourceId);
    }

    sql += " ORDER BY RAND() LIMIT ?";
    params.push(questionCount);

    const [selectedQuestions] = await pool.query(sql, params);

    if (!selectedQuestions.length) {
      const data = await loadTeacherDashboardData(teacherId);
      return res.status(400).render("teacher/dashboard", {
        pageTitle: "داشبورد استاد",
        ...data,
        examError: "سؤال تأییدشده‌ای برای ساخت این آزمون پیدا نشد. ابتدا سؤالات را تأیید کن.",
        examSuccess: null,
      });
    }

    const [examResult] = await pool.query(
      "INSERT INTO exams (teacher_id, source_id, title, is_active) VALUES (?, ?, ?, 1)",
      [teacherId, sourceId || null, title]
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

router.use("/sources", sourceRoutes);

module.exports = router;
