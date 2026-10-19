// =======================================================================
// routes/dashboard.js
// -----------------------------------------------------------------------
// وقتی کاربر به آدرس اصلی سایت (/) میره، بسته به نقشش به داشبورد مخصوص
// همون نقش هدایت میشه. این یعنی هیچ‌وقت یه دانشجو و یه استاد یه صفحه
// یکسان نمی‌بینن -- هرکدوم پنل خودشون رو دارن.
// =======================================================================

const express = require("express");
const router = express.Router();

router.get("/", (req, res) => {
  const role = req.session.user.role;

  if (role === "admin") return res.redirect("/admin");
  if (role === "teacher") return res.redirect("/teacher");
  return res.redirect("/student");
});

module.exports = router;
