// =======================================================================
// routes/admin.js
// -----------------------------------------------------------------------
// پنل ادمین: نمایش آمار کاربران و ساخت کاربر جدید (ادمین / استاد / دانشجو)
// مستقیماً از داخل سایت با هش و salt خودکار.
// =======================================================================

const express = require("express");
const router = express.Router();
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { setFlash } = require("../middleware/flash");
const { hashPassword } = require("../db/password");
const { requireRole } = require("../middleware/auth");

const ALLOWED_ROLES = new Set(["admin", "teacher", "student"]);

// هر مسیری که زیر /admin تعریف می‌شود فقط برای نقش admin مجاز است
router.use(requireRole("admin"));

async function getRoleCounts() {
  const [roleCounts] = await pool.query(
    "SELECT role, COUNT(*) AS count FROM users GROUP BY role"
  );
  const counts = { admin: 0, teacher: 0, student: 0 };
  for (const row of roleCounts) {
    if (Object.prototype.hasOwnProperty.call(counts, row.role)) {
      counts[row.role] = Number(row.count) || 0;
    }
  }
  return counts;
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const counts = await getRoleCounts();
    res.render("admin/dashboard", {
      pageTitle: "داشبورد ادمین",
      counts,
      formError: null,
      formData: {},
    });
  })
);

router.post(
  "/users",
  asyncHandler(async (req, res) => {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    const role = String(req.body.role || "").trim();
    const fullName = String(req.body.full_name || "").trim();

    const formData = { username, role, full_name: fullName };

    if (!username || username.length < 3 || username.length > 100) {
      const counts = await getRoleCounts();
      return res.status(400).render("admin/dashboard", {
        pageTitle: "داشبورد ادمین",
        counts,
        formError: "نام کاربری باید بین ۳ تا ۱۰۰ کاراکتر باشد.",
        formData,
      });
    }

    if (password.length < 6) {
      const counts = await getRoleCounts();
      return res.status(400).render("admin/dashboard", {
        pageTitle: "داشبورد ادمین",
        counts,
        formError: "رمز عبور باید حداقل ۶ کاراکتر باشد.",
        formData,
      });
    }

    if (!ALLOWED_ROLES.has(role)) {
      const counts = await getRoleCounts();
      return res.status(400).render("admin/dashboard", {
        pageTitle: "داشبورد ادمین",
        counts,
        formError: "نقش انتخاب‌شده معتبر نیست.",
        formData,
      });
    }

    if (fullName.length > 150) {
      const counts = await getRoleCounts();
      return res.status(400).render("admin/dashboard", {
        pageTitle: "داشبورد ادمین",
        counts,
        formError: "نام کامل نباید بیشتر از ۱۵۰ کاراکتر باشد.",
        formData,
      });
    }

    const [existing] = await pool.query("SELECT id FROM users WHERE username = ?", [username]);
    if (existing.length > 0) {
      const counts = await getRoleCounts();
      return res.status(400).render("admin/dashboard", {
        pageTitle: "داشبورد ادمین",
        counts,
        formError: `نام کاربری «${username}» قبلاً ثبت شده است.`,
        formData,
      });
    }

    const { hash, salt } = hashPassword(password);

    await pool.query(
      "INSERT INTO users (username, password_hash, password_salt, role, full_name) VALUES (?, ?, ?, ?, ?)",
      [username, hash, salt, role, fullName || null]
    );

    setFlash(req, "success", `کاربر «${username}» با موفقیت ساخته شد. کاربر می‌تواند با همان رمز وارد شود.`);
    res.redirect("/admin");
  })
);

module.exports = router;
