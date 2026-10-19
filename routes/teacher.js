// =======================================================================
// routes/teacher.js
// -----------------------------------------------------------------------
// پنل استاد. فعلاً فقط یک صفحه خوش‌آمد ساده‌ست؛ تو فاز ۲ که ماژول آپلود
// منبع رو می‌سازیم، اینجا لیست منابع آپلودشده و دکمه آپلود جدید اضافه
// میشه.
// =======================================================================

const express = require("express");
const router = express.Router();
const { requireRole } = require("../middleware/auth");

router.use(requireRole("teacher"));

router.get("/", (req, res) => {
  res.render("teacher/dashboard", { pageTitle: "داشبورد استاد" });
});

module.exports = router;
