const express = require("express");
const router = express.Router();
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { requireRole } = require("../middleware/auth");
const { formatJalaliDateTime } = require("../utils/jalali");

router.use(requireRole("student"));

function parseJsonArray(rawVal) {
  if (Array.isArray(rawVal)) return rawVal;
  try {
    const parsed = JSON.parse(rawVal || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

async function hasCourseSchema() {
  try {
    const [cols] = await pool.query(
      `SELECT COUNT(*) AS cnt
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'exams'
          AND COLUMN_NAME = 'course_id'`
    );
    const [tbls] = await pool.query(
      `SELECT COUNT(*) AS cnt
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'course_enrollments'`
    );
    return Number(cols[0] && cols[0].cnt) > 0 && Number(tbls[0] && tbls[0].cnt) > 0;
  } catch (err) {
    return false;
  }
}

async function isStudentEnrolledInCourse(studentId, courseId) {
  if (!courseId) return true;
  const schemaReady = await hasCourseSchema();
  if (!schemaReady) return true;

  const [rows] = await pool.query(
    "SELECT id FROM course_enrollments WHERE course_id = ? AND student_id = ? LIMIT 1",
    [courseId, studentId]
  );
  return rows.length > 0;
}

function getExamAvailability(exam, now = new Date()) {
  const startsAt = exam.starts_at ? new Date(exam.starts_at) : null;
  const endsAt = exam.ends_at ? new Date(exam.ends_at) : null;

  if (startsAt && now < startsAt) {
    return { status: "upcoming", label: "هنوز شروع نشده", canEnter: false };
  }
  if (endsAt && now > endsAt) {
    return { status: "expired", label: "مهلت آزمون تمام شده", canEnter: false };
  }
  return { status: "open", label: "در حال برگزاری", canEnter: true };
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const studentId = req.session.user.id;
    let approvedQuestionsCount = 0;
    let availableExams = [];
    let resultsHistory = [];
    let enrolledCourses = [];

    try {
      const courseSchemaReady = await hasCourseSchema();

      if (courseSchemaReady) {
        const [courseRows] = await pool.query(
          `SELECT c.id, c.code, c.title, c.description
             FROM course_enrollments ce
             INNER JOIN courses c ON c.id = ce.course_id
            WHERE ce.student_id = ? AND c.is_active = 1
            ORDER BY c.title ASC`,
          [studentId]
        );
        enrolledCourses = courseRows;
      }

      const [qRows] = await pool.query(
        "SELECT COUNT(*) AS count FROM generated_questions WHERE status = 'approved'"
      );
      approvedQuestionsCount = Number((qRows[0] && qRows[0].count) || 0);

      const now = new Date();
      const examSql = courseSchemaReady
        ? `SELECT e.id, e.title, e.course_id, e.starts_at, e.ends_at, e.duration_minutes, e.created_at,
                  s.title AS source_title, c.title AS course_title, COUNT(DISTINCT eq.id) AS questionCount
             FROM exams e
             LEFT JOIN sources s ON s.id = e.source_id
             LEFT JOIN courses c ON c.id = e.course_id
             LEFT JOIN exam_questions eq ON eq.exam_id = e.id
            WHERE e.is_active = 1
              AND (
                e.course_id IS NULL
                OR EXISTS (
                  SELECT 1 FROM course_enrollments ce
                   WHERE ce.course_id = e.course_id AND ce.student_id = ?
                )
              )
            GROUP BY e.id
            ORDER BY e.id DESC`
        : `SELECT e.id, e.title, NULL AS course_id, e.starts_at, e.ends_at, e.duration_minutes, e.created_at,
                  s.title AS source_title, NULL AS course_title, COUNT(DISTINCT eq.id) AS questionCount
             FROM exams e
             LEFT JOIN sources s ON s.id = e.source_id
             LEFT JOIN exam_questions eq ON eq.exam_id = e.id
            WHERE e.is_active = 1
            GROUP BY e.id
            ORDER BY e.id DESC`;

      const examParams = courseSchemaReady ? [studentId] : [];
      const [examRows] = await pool.query(examSql, examParams);

      availableExams = examRows.map((exam) => {
        const availability = getExamAvailability(exam, now);
        return {
          ...exam,
          startsAtJalali: exam.starts_at ? formatJalaliDateTime(exam.starts_at) : "هم‌اکنون",
          endsAtJalali: exam.ends_at ? formatJalaliDateTime(exam.ends_at) : "بدون محدودیت پایان",
          availability,
        };
      });

      const [attemptRows] = await pool.query(
        `SELECT a.id, a.score_percent, a.correct_count, a.total_count, a.submitted_at,
                e.title AS examTitle
           FROM exam_attempts a
           INNER JOIN exams e ON e.id = a.exam_id
          WHERE a.student_id = ? AND a.submitted_at IS NOT NULL
          ORDER BY a.id DESC`,
        [studentId]
      );

      resultsHistory = attemptRows.map((item) => ({
        ...item,
        submittedAtJalali: formatJalaliDateTime(item.submitted_at),
      }));
    } catch (err) {
      console.error("خطا در بارگذاری داشبورد دانشجو:", err);
      availableExams = [];
      resultsHistory = [];
    }

    res.render("student/dashboard", {
      pageTitle: "داشبورد دانشجو",
      enrolledCourses,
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
    const studentId = req.session.user.id;
    if (!examId) return res.status(400).send("شناسه آزمون نامعتبر است.");

    const courseSchemaReady = await hasCourseSchema();
    const [exams] = await pool.query(
      courseSchemaReady
        ? `SELECT e.id, e.title, e.course_id, e.starts_at, e.ends_at, e.duration_minutes,
                  s.title AS source_title, c.title AS course_title
             FROM exams e
             LEFT JOIN sources s ON s.id = e.source_id
             LEFT JOIN courses c ON c.id = e.course_id
            WHERE e.id = ? AND e.is_active = 1`
        : `SELECT e.id, e.title, NULL AS course_id, e.starts_at, e.ends_at, e.duration_minutes,
                  s.title AS source_title, NULL AS course_title
             FROM exams e
             LEFT JOIN sources s ON s.id = e.source_id
            WHERE e.id = ? AND e.is_active = 1`,
      [examId]
    );
    if (!exams.length) return res.status(404).send("آزمون پیدا نشد.");

    const exam = exams[0];
    const enrolled = await isStudentEnrolledInCourse(studentId, exam.course_id);
    if (!enrolled) {
      return res.status(403).send("شما در درس مربوط به این آزمون ثبت‌نام نشده‌اید.");
    }

    const now = new Date();
    const availability = getExamAvailability(exam, now);
    if (!availability.canEnter) {
      return res.status(403).send(`امکان ورود به این آزمون وجود ندارد (${availability.label}).`);
    }

    const [openAttempts] = await pool.query(
      `SELECT id, started_at
         FROM exam_attempts
        WHERE exam_id = ? AND student_id = ? AND submitted_at IS NULL
        ORDER BY id DESC
        LIMIT 1`,
      [examId, studentId]
    );

    let attemptId;
    let startedAt;

    if (openAttempts.length) {
      attemptId = openAttempts[0].id;
      startedAt = new Date(openAttempts[0].started_at);
    } else {
      const [insertRes] = await pool.query(
        `INSERT INTO exam_attempts (exam_id, student_id, started_at)
         VALUES (?, ?, NOW())`,
        [examId, studentId]
      );
      attemptId = insertRes.insertId;
      startedAt = now;
    }

    const durationSeconds = Math.max(Number(exam.duration_minutes || 15), 1) * 60;
    const deadlineByDuration = new Date(startedAt.getTime() + durationSeconds * 1000);
    const effectiveDeadline =
      exam.ends_at && new Date(exam.ends_at) < deadlineByDuration
        ? new Date(exam.ends_at)
        : deadlineByDuration;

    const remainingSeconds = Math.max(
      0,
      Math.floor((effectiveDeadline.getTime() - now.getTime()) / 1000)
    );

    const [questionRows] = await pool.query(
      `SELECT q.id, q.question_text, q.question_image, q.options_json, q.option_images_json,
              q.source_page, s.title AS source_title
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
      question_image: q.question_image,
      source_page: q.source_page,
      source_title: q.source_title,
      options: parseJsonArray(q.options_json),
      optionImages: parseJsonArray(q.option_images_json),
    }));

    res.render("student/exam", {
      pageTitle: exam.title,
      exam,
      attemptId,
      remainingSeconds,
      endsAtJalali: exam.ends_at ? formatJalaliDateTime(exam.ends_at) : null,
      questions,
    });
  })
);

router.post(
  "/exams/:examId/submit",
  asyncHandler(async (req, res) => {
    const examId = Number(req.params.examId);
    const studentId = req.session.user.id;
    const attemptIdFromForm = Number(req.body.attempt_id || 0);
    if (!examId) return res.status(400).send("شناسه آزمون نامعتبر است.");

    const courseSchemaReady = await hasCourseSchema();
    const [exams] = await pool.query(
      courseSchemaReady
        ? "SELECT id, course_id, starts_at, ends_at, duration_minutes FROM exams WHERE id = ? AND is_active = 1"
        : "SELECT id, NULL AS course_id, starts_at, ends_at, duration_minutes FROM exams WHERE id = ? AND is_active = 1",
      [examId]
    );
    if (!exams.length) return res.status(404).send("آزمون پیدا نشد.");

    const enrolled = await isStudentEnrolledInCourse(studentId, exams[0].course_id);
    if (!enrolled) {
      return res.status(403).send("شما مجاز به ثبت پاسخ در این آزمون نیستید.");
    }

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
        selectedIndex !== null &&
        Number.isInteger(selectedIndex) &&
        selectedIndex === Number(q.correct_index)
          ? 1
          : 0;

      if (isCorrect) correctCount += 1;

      answersToSave.push({
        questionId: q.id,
        selectedIndex: Number.isInteger(selectedIndex) ? selectedIndex : null,
        isCorrect,
      });
    }

    const scorePercent =
      totalCount > 0 ? Number(((correctCount / totalCount) * 100).toFixed(2)) : 0;

    let attemptId = attemptIdFromForm;
    const [existingAttempt] = attemptId
      ? await pool.query(
          "SELECT id FROM exam_attempts WHERE id = ? AND exam_id = ? AND student_id = ? AND submitted_at IS NULL",
          [attemptId, examId, studentId]
        )
      : [[]];

    if (existingAttempt.length) {
      await pool.query(
        `UPDATE exam_attempts
            SET score_percent = ?, correct_count = ?, total_count = ?, submitted_at = NOW()
          WHERE id = ?`,
        [scorePercent, correctCount, totalCount, attemptId]
      );
    } else {
      const [attemptResult] = await pool.query(
        `INSERT INTO exam_attempts (exam_id, student_id, started_at, submitted_at, score_percent, correct_count, total_count)
         VALUES (?, ?, NOW(), NOW(), ?, ?, ?)`,
        [examId, studentId, scorePercent, correctCount, totalCount]
      );
      attemptId = attemptResult.insertId;
    }

    for (const ans of answersToSave) {
      await pool.query(
        `INSERT INTO exam_answers (attempt_id, question_id, selected_index, is_correct)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE selected_index = VALUES(selected_index), is_correct = VALUES(is_correct)`,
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
        WHERE a.id = ? AND a.student_id = ? AND a.submitted_at IS NOT NULL`,
      [attemptId, studentId]
    );
    if (!attempts.length) return res.status(404).send("کارنامه پیدا نشد.");

    const [detailRows] = await pool.query(
      `SELECT q.id AS question_id, q.question_text, q.question_image, q.options_json,
              q.option_images_json, q.correct_index, q.explanation, q.source_page,
              s.title AS source_title, ea.selected_index, ea.is_correct
         FROM exam_answers ea
         INNER JOIN generated_questions q ON q.id = ea.question_id
         LEFT JOIN sources s ON s.id = q.source_id
        WHERE ea.attempt_id = ?
        ORDER BY ea.id ASC`,
      [attemptId]
    );

    const weaknessMap = new Map();
    const details = detailRows.map((row) => {
      const options = parseJsonArray(row.options_json);
      const optionImages = parseJsonArray(row.option_images_json);
      const isCorrect = Number(row.is_correct) === 1;

      if (!isCorrect) {
        const sourceLabel = row.source_title || "سؤالات عمومی / دستی";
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
        questionImage: row.question_image,
        options,
        optionImages,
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
