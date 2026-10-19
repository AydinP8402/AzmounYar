// =======================================================================
// routes/auth.js
// -----------------------------------------------------------------------
// ورود و خروج. چون مدل دیتابیسمون الان MySQL هست (نه SQLite سینک قبلی)،
// همه کوئری‌ها رو با async/await می‌نویسیم -- pool.query یک Promise
// برمی‌گردونه که باید منتظرش بمونیم.
// =======================================================================

const express = require("express");
const router = express.Router();
const pool = require("../db/pool");
const { verifyPassword } = require("../db/password");

router.get("/login", (req, res) => {
  if (req.session.user) return res.redirect("/");
  res.render("login", { error: null, pageTitle: "ورود" });
});

router.post("/login", async (req, res) => {
  const { username, password } = req.body;

  try {
    // pool.query با mysql2/promise همیشه یک آرایه دو عضوی برمی‌گردونه:
    // [ردیف‌های نتیجه, اطلاعات فیلدها]. ما فقط ردیف‌ها رو لازم داریم.
    const [rows] = await pool.query("SELECT * FROM users WHERE username = ?", [username]);
    const user = rows[0]; // اگه کاربری پیدا نشه، rows یه آرایه خالیه و user میشه undefined

    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      return res.render("login", {
        error: "نام کاربری یا رمز عبور اشتباه است.",
        pageTitle: "ورود",
      });
    }

    // فقط اطلاعات غیرحساس رو توی سشن نگه می‌داریم (نه هش رمز عبور!)
    req.session.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      fullName: user.full_name,
    };

    res.redirect("/");
  } catch (err) {
    // اگه مثلاً MySQL روشن نباشه یا دیتابیس ساخته نشده باشه، به‌جای کرش
    // کردن سرور، یه پیام قابل‌فهم نشون میدیم
    console.error("خطا در ورود:", err.message);
    res.render("login", {
      error: "مشکلی در اتصال به دیتابیس پیش اومد. مطمئن شو MySQL روشنه.",
      pageTitle: "ورود",
    });
  }
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.redirect("/login");
  });
});

module.exports = router;
