// =======================================================================
// routes/student.js
// -----------------------------------------------------------------------
// پنل دانشجو: لیست آزمون‌های فعال، برگزاری آزمون بدون نشت پاسخ صحیح،
// نمره‌دهی خودکار و کارنامه همراه با تحلیل نقاط ضعف.
// =======================================================================

const express = require("express");
const router = express.Router();
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { requireRole } = require("../middleware/auth");

router.use(requireRole("student"));

function parseOptions(rawOptions) {
  if (Array.isArray(rawOptions)) return rawOptions;
  try {
    const parsed = JSON.parse(rawOptions || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const studentId = req.session.user.id;
    let approvedQuestionsCount = 0;
    let availableExams = [];
    let resultsHistory = [];

    try {
      const [qRows] = await pool.query(
        "SELECT COUNT(*) AS count FROM generated_questions WHERE status = 'approved'"
      );
      approvedQuestionsCount = Number((qRows[0] && qRows[0].count) || 0);

      const [examRows] = await pool.query(
        `SELECT e.id, e.title, e.created_at, s.title AS source_title,
                COUNT(eq.id) AS questionCount
           FROM exams e
           LEFT JOIN sources s ON s.id = e.source_id
           LEFT JOIN exam_questions eq ON eq.exam_id = e.id
          WHERE e.is_active = 1
          GROUP BY e.id
          ORDER BY e.id DESC`
      );
      availableExams = examRows;

      const [attemptRows] = await pool.query(
        `SELECT a.id, a.score_percent, a.correct_count, a.total_count, a.submitted_at,
                e.title AS examTitle
           FROM exam_attempts a
           INNER JOIN exams e ON e.id = a.exam_id
          WHERE a.student_id = ?
          ORDER BY a.id DESC`,
        [studentId]
      );
      resultsHistory = attemptRows;
    } catch (err) {
      availableExams = [];
      resultsHistory = [];
    }

    res.render("student/dashboard", {
      pageTitle: "داشبورد دانشجو",
      approvedQuestionsCount,
      availableExams,
      resultsHistory,
    });
  })
);

router.get(
  "/exams/:examId",
  asyncHandler(async (req, res) => {
    const examId = Number(req.params.examId);
    if (!examId) return res.status(400).send("شناسه آزمون نامعتبر است.");

    const [exams] = await pool.query(
      `SELECT e.id, e.title, s.title AS source_title
         FROM exams e
         LEFT JOIN sources s ON s.id = e.source_id
        WHERE e.id = ? AND e.is_active = 1`,
      [examId]
    );
    if (!exams.length) return res.status(404).send("آزمون پیدا نشد.");

    // عمداً correct_index و explanation را انتخاب نمی‌کنیم تا در حین آزمون لو نروند
    const [questionRows] = await pool.query(
      `SELECT q.id, q.question_text, q.options_json, q.source_page, s.title AS source_title
         FROM exam_questions eq
         INNER JOIN generated_questions q ON q.id = eq.question_id
         LEFT JOIN sources s ON s.id = q.source_id
        WHERE eq.exam_id = ?
        ORDER BY eq.question_order ASC, eq.id ASC`,
      [examId]
    );

    const questions = questionRows.map((q) => ({
      id: q.id,
      question_text: q.question_text,
      source_page: q.source_page,
      source_title: q.source_title,
      options: parseOptions(q.options_json),
    }));

    res.render("student/exam", {
      pageTitle: exams[0].title,
      exam: exams[0],
      questions,
    });
  })
);

router.post(
  "/exams/:examId/submit",
  asyncHandler(async (req, res) => {
    const examId = Number(req.params.examId);
    const studentId = req.session.user.id;
    if (!examId) return res.status(400).send("شناسه آزمون نامعتبر است.");

    const [exams] = await pool.query(
      "SELECT id FROM exams WHERE id = ? AND is_active = 1",
      [examId]
    );
    if (!exams.length) return res.status(404).send("آزمون پیدا نشد.");

    const [questionRows] = await pool.query(
      `SELECT q.id, q.correct_index
         FROM exam_questions eq
         INNER JOIN generated_questions q ON q.id = eq.question_id
        WHERE eq.exam_id = ?
        ORDER BY eq.question_order ASC, eq.id ASC`,
      [examId]
    );

    const totalCount = questionRows.length;
    let correctCount = 0;
    const answersToSave = [];

    for (const q of questionRows) {
      const rawVal = req.body[`q_${q.id}`];
      const hasAnswer = rawVal !== undefined && rawVal !== null && String(rawVal) !== "";
      const selectedIndex = hasAnswer ? Number(rawVal) : null;
      const isCorrect =
        selectedIndex !== null && Number.isInteger(selectedIndex) && selectedIndex === Number(q.correct_index)
          ? 1
          : 0;

      if (isCorrect) correctCount += 1;

      answersToSave.push({
        questionId: q.id,
        selectedIndex: Number.isInteger(selectedIndex) ? selectedIndex : null,
        isCorrect,
      });
    }

    const scorePercent = totalCount > 0 ? Number(((correctCount / totalCount) * 100).toFixed(2)) : 0;

    const [attemptResult] = await pool.query(
      `INSERT INTO exam_attempts (exam_id, student_id, score_percent, correct_count, total_count)
       VALUES (?, ?, ?, ?, ?)`,
      [examId, studentId, scorePercent, correctCount, totalCount]
    );

    const attemptId = attemptResult.insertId;

    for (const ans of answersToSave) {
      await pool.query(
        `INSERT INTO exam_answers (attempt_id, question_id, selected_index, is_correct)
         VALUES (?, ?, ?, ?)`,
        [attemptId, ans.questionId, ans.selectedIndex, ans.isCorrect]
      );
    }

    res.redirect(`/student/results/${attemptId}`);
  })
);

router.get(
  "/results/:attemptId",
  asyncHandler(async (req, res) => {
    const attemptId = Number(req.params.attemptId);
    const studentId = req.session.user.id;
    if (!attemptId) return res.status(400).send("شناسه کارنامه نامعتبر است.");

    const [attempts] = await pool.query(
      `SELECT a.id, a.exam_id, a.student_id, a.score_percent, a.correct_count, a.total_count,
              a.submitted_at, e.title AS exam_title
         FROM exam_attempts a
         INNER JOIN exams e ON e.id = a.exam_id
        WHERE a.id = ? AND a.student_id = ?`,
      [attemptId, studentId]
    );
    if (!attempts.length) return res.status(404).send("کارنامه پیدا نشد.");

    const [detailRows] = await pool.query(
      `SELECT q.id AS question_id, q.question_text, q.options_json, q.correct_index,
              q.explanation, q.source_page, s.title AS source_title,
              ea.selected_index, ea.is_correct
         FROM exam_answers ea
         INNER JOIN generated_questions q ON q.id = ea.question_id
         LEFT JOIN sources s ON s.id = q.source_id
        WHERE ea.attempt_id = ?
        ORDER BY ea.id ASC`,
      [attemptId]
    );

    const weaknessMap = new Map();
    const details = detailRows.map((row) => {
      const options = parseOptions(row.options_json);
      const isCorrect = Number(row.is_correct) === 1;

      if (!isCorrect) {
        const sourceLabel = row.source_title || "منبع عمومی";
        const pageLabel = row.source_page ? `صفحه ${row.source_page}` : "بدون شماره صفحه";
        const key = `${sourceLabel} | ${pageLabel}`;
        const existing = weaknessMap.get(key) || {
          sourceTitle: sourceLabel,
          pageLabel,
          wrongCount: 0,
        };
        existing.wrongCount += 1;
        weaknessMap.set(key, existing);
      }

      return {
        questionId: row.question_id,
        questionText: row.question_text,
        options,
        correctIndex: Number(row.correct_index),
        selectedIndex: row.selected_index === null ? null : Number(row.selected_index),
        explanation: row.explanation,
        sourceTitle: row.source_title,
        sourcePage: row.source_page,
        isCorrect,
      };
    });

    const weaknesses = Array.from(weaknessMap.values()).sort((a, b) => b.wrongCount - a.wrongCount);

    res.render("student/result", {
      pageTitle: `کارنامه - ${attempts[0].exam_title}`,
      attempt: attempts[0],
      details,
      weaknesses,
    });
  })
);

module.exports = router;
