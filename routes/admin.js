const { hashPassword } = require("../db/password");

// مسیرهای پنل مدیریت (Admin): آمار، مدیریت کاربران، مدیریت درس‌ها و انتساب استاد/دانشجو
const express = require("express");
const crypto = require("crypto");
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { setFlash } = require("../middleware/flash");

const router = express.Router();

function createPasswordCredentials(plainPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString("hex");
  return {
    salt,
    hash: `${salt}:${derived}`,
  };
}

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 && String(id) === String(value) ? id : null;
}

async function renderDashboard(req, res, { formError = null, formData = {}, statusCode = 200 } = {}) {
  const [users] = await pool.query(
    "SELECT id, full_name, username, role, created_at FROM users ORDER BY id DESC"
  );

  const [[row]] = await pool.query(`
    SELECT
      COUNT(*) AS total_users,
      SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admin_count,
      SUM(CASE WHEN role = 'teacher' THEN 1 ELSE 0 END) AS teacher_count,
      SUM(CASE WHEN role = 'student' THEN 1 ELSE 0 END) AS student_count,
      (SELECT COUNT(*) FROM courses) AS course_count,
      (SELECT COUNT(*) FROM sources) AS source_count,
      (SELECT COUNT(*) FROM exams) AS exam_count
    FROM users
  `);

  const counts = {
    admin: Number(row && row.admin_count) || 0,
    teacher: Number(row && row.teacher_count) || 0,
    student: Number(row && row.student_count) || 0,
    total: Number(row && row.total_users) || users.length,
    courses: Number(row && row.course_count) || 0,
  };

  const stats = {
    total_users: counts.total,
    admin_count: counts.admin,
    teacher_count: counts.teacher,
    student_count: counts.student,
    course_count: counts.courses,
    source_count: Number(row && row.source_count) || 0,
    exam_count: Number(row && row.exam_count) || 0,
  };

  const [courses] = await pool.query(`
    SELECT c.id, c.code, c.title, c.description, c.is_active, c.created_at,
           COUNT(DISTINCT ct.teacher_id) AS teacher_count,
           COUNT(DISTINCT ce.student_id) AS student_count
      FROM courses c
      LEFT JOIN course_teachers ct ON ct.course_id = c.id
      LEFT JOIN course_enrollments ce ON ce.course_id = c.id
     GROUP BY c.id
     ORDER BY c.id DESC
  `);

  const teachers = users.filter((u) => u.role === "teacher");
  const students = users.filter((u) => u.role === "student");

  const [teacherAssignments] = await pool.query(`
    SELECT ct.id, ct.course_id, ct.teacher_id, c.title AS course_title, c.code AS course_code,
           u.full_name AS teacher_name, u.username AS teacher_username
      FROM course_teachers ct
      JOIN courses c ON c.id = ct.course_id
      JOIN users u ON u.id = ct.teacher_id
     ORDER BY c.title ASC, u.full_name ASC
  `);

  const [studentEnrollments] = await pool.query(`
    SELECT ce.id, ce.course_id, ce.student_id, c.title AS course_title, c.code AS course_code,
           u.full_name AS student_name, u.username AS student_username
      FROM course_enrollments ce
      JOIN courses c ON c.id = ce.course_id
      JOIN users u ON u.id = ce.student_id
     ORDER BY c.title ASC, u.full_name ASC
  `);

  return res.status(statusCode).render("admin/dashboard", {
    pageTitle: "پنل مدیریت",
    users,
    teachers,
    students,
    courses,
    teacherAssignments,
    studentEnrollments,
    counts,
    stats,
    formError,
    formData,
    currentUserId: req.session && req.session.user ? req.session.user.id : null,
  });
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    return renderDashboard(req, res);
  })
);

router.post(
  "/users",
  asyncHandler(async (req, res) => {
    const rawFullName = String(req.body.full_name || "").trim();
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    const role = ["admin", "teacher", "student"].includes(req.body.role) ? req.body.role : null;
    const formData = { full_name: rawFullName, username, role: req.body.role || "student" };

    if (!username || password.length < 6 || !role) {
      return renderDashboard(req, res, {
        formError: "نام کاربری، نقش معتبر و رمز عبور (حداقل ۶ کاراکتر) الزامی است.",
        formData,
        statusCode: 400,
      });
    }

    const [existing] = await pool.query("SELECT id FROM users WHERE username = ?", [username]);
    if (existing.length > 0) {
      return renderDashboard(req, res, {
        formError: "این نام کاربری قبلاً ثبت شده است.",
        formData,
        statusCode: 400,
      });
    }

    const fullNameToSave = rawFullName || username;
    const { hash, salt } = hashPassword(password);

    await pool.query(
      "INSERT INTO users (full_name, username, password_hash, password_salt, role) VALUES (?, ?, ?, ?, ?)",
      [fullNameToSave, username, hash, salt, role]
    );

    setFlash(req, "success", "کاربر جدید با موفقیت ایجاد شد.");
    return res.redirect("/admin");
  })
);

router.post(
  "/users/:id/delete",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    if (req.session && req.session.user && Number(req.session.user.id) === id) {
      setFlash(req, "warning", "نمی‌توانید حساب کاربری فعال خود را حذف کنید.");
      return res.redirect("/admin");
    }

    await pool.query("DELETE FROM users WHERE id = ?", [id]);
    setFlash(req, "success", "کاربر حذف شد.");
    return res.redirect("/admin");
  })
);

router.post(
  "/courses",
  asyncHandler(async (req, res) => {
    const title = String(req.body.course_title || "").trim();
    const codeRaw = String(req.body.course_code || "").trim();
    const code = codeRaw || null;
    const description = String(req.body.course_description || "").trim() || null;

    if (!title || title.length < 2) {
      setFlash(req, "error", "عنوان درس باید حداقل ۲ کاراکتر باشد.");
      return res.redirect("/admin");
    }

    if (code) {
      const [dup] = await pool.query("SELECT id FROM courses WHERE code = ?", [code]);
      if (dup.length > 0) {
        setFlash(req, "error", "این کد درس قبلاً ثبت شده است.");
        return res.redirect("/admin");
      }
    }

    await pool.query(
      "INSERT INTO courses (code, title, description, is_active) VALUES (?, ?, ?, 1)",
      [code, title, description]
    );

    setFlash(req, "success", `درس «${title}» با موفقیت ایجاد شد.`);
    return res.redirect("/admin");
  })
);

router.post(
  "/courses/:id/delete",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    await pool.query("DELETE FROM courses WHERE id = ?", [id]);
    setFlash(req, "success", "درس حذف شد.");
    return res.redirect("/admin");
  })
);

router.post(
  "/courses/assign-teacher",
  asyncHandler(async (req, res) => {
    const courseId = parseId(req.body.course_id);
    const teacherId = parseId(req.body.teacher_id);

    if (!courseId || !teacherId) {
      setFlash(req, "error", "درس و استاد را به‌درستی انتخاب کنید.");
      return res.redirect("/admin");
    }

    const [[teacher]] = await pool.query("SELECT id FROM users WHERE id = ? AND role = 'teacher'", [teacherId]);
    if (!teacher) {
      setFlash(req, "error", "کاربر انتخاب‌شده استاد معتبر نیست.");
      return res.redirect("/admin");
    }

    await pool.query(
      "INSERT IGNORE INTO course_teachers (course_id, teacher_id) VALUES (?, ?)",
      [courseId, teacherId]
    );

    setFlash(req, "success", "انتساب استاد به درس ثبت شد.");
    return res.redirect("/admin");
  })
);

router.post(
  "/courses/assignments/teacher/:id/remove",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    await pool.query("DELETE FROM course_teachers WHERE id = ?", [id]);
    setFlash(req, "success", "انتساب استاد از درس حذف شد.");
    return res.redirect("/admin");
  })
);

router.post(
  "/courses/enroll-student",
  asyncHandler(async (req, res) => {
    const courseId = parseId(req.body.course_id);
    const studentId = parseId(req.body.student_id);

    if (!courseId || !studentId) {
      setFlash(req, "error", "درس و دانشجو را به‌درستی انتخاب کنید.");
      return res.redirect("/admin");
    }

    const [[student]] = await pool.query("SELECT id FROM users WHERE id = ? AND role = 'student'", [studentId]);
    if (!student) {
      setFlash(req, "error", "کاربر انتخاب‌شده دانشجو معتبر نیست.");
      return res.redirect("/admin");
    }

    await pool.query(
      "INSERT IGNORE INTO course_enrollments (course_id, student_id) VALUES (?, ?)",
      [courseId, studentId]
    );

    setFlash(req, "success", "دانشجو با موفقیت در درس ثبت‌نام شد.");
    return res.redirect("/admin");
  })
);

router.post(
  "/courses/enrollments/student/:id/remove",
  asyncHandler(async (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next();

    await pool.query("DELETE FROM course_enrollments WHERE id = ?", [id]);
    setFlash(req, "success", "ثبت‌نام دانشجو در درس لغو شد.");
    return res.redirect("/admin");
  })
);

module.exports = router;
