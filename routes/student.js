// =======================================================================
// routes/student.js
// -----------------------------------------------------------------------
// پنل دانشجو. فعلاً فقط خوش‌آمدگویی؛ در فاز ماژول آزمون‌گیری، اینجا
// لیست آزمون‌های در دسترس و کارنامه نمرات اضافه میشه.
// =======================================================================

const express = require("express");
const router = express.Router();
const { requireRole } = require("../middleware/auth");

router.use(requireRole("student"));

router.get("/", (req, res) => {
  res.render("student/dashboard", { pageTitle: "داشبورد دانشجو" });
});

module.exports = router;
