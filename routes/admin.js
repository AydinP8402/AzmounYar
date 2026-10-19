// =======================================================================
// routes/admin.js
// -----------------------------------------------------------------------
// پنل ادمین. فعلاً فقط یک داشبورد خیلی ساده داره که تعداد کاربران هر
// نقش رو نشون میده -- در فازهای بعدی مدیریت کاربران (ساخت/حذف/تغییر
// نقش) رو اینجا اضافه می‌کنیم.
// =======================================================================

const express = require("express");
const router = express.Router();
const pool = require("../db/pool");
const { requireRole } = require("../middleware/auth");

// این خط یعنی: "هر مسیری که زیر /admin تعریف میشه، اول باید از این
// میدل‌ور رد بشه" -- پس نیازی نیست توی هر route جدا requireRole بنویسیم
router.use(requireRole("admin"));

router.get("/", async (req, res) => {
  try {
    // GROUP BY role بهمون میده هر نقش چندتا کاربر داره، توی یه کوئری
    const [roleCounts] = await pool.query(
      "SELECT role, COUNT(*) AS count FROM users GROUP BY role"
    );

    // تبدیل نتیجه به یه شکل راحت‌تر برای استفاده توی EJS، مثلاً:
    // { admin: 1, teacher: 3, student: 12 }
    const counts = { admin: 0, teacher: 0, student: 0 };
    for (const row of roleCounts) {
      counts[row.role] = row.count;
    }

    res.render("admin/dashboard", { pageTitle: "داشبورد ادمین", counts });
  } catch (err) {
    console.error(err);
    res.status(500).send("خطا در بارگذاری داشبورد ادمین.");
  }
});

module.exports = router;
