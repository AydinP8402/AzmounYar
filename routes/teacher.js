// پنل استاد. داشبورد آمار منابع رو نشون میده و بخش منابع (routes/sources.js)
// زیر مسیر /teacher/sources سوار میشه.
const express = require("express");
const pool = require("../db/pool");
const asyncHandler = require("../utils/asyncHandler");
const { requireRole } = require("../middleware/auth");
const sourceRoutes = require("./sources");

const router = express.Router();

router.use(requireRole("teacher"));

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query(
      "SELECT status, COUNT(*) AS count FROM sources WHERE teacher_id = ? GROUP BY status",
      [req.session.user.id]
    );

    const stats = { total: 0, ready: 0, processing: 0, needs_ocr: 0, failed: 0 };
    for (const row of rows) {
      stats[row.status] = Number(row.count);
      stats.total += Number(row.count);
    }

    res.render("teacher/dashboard", { pageTitle: "داشبورد استاد", stats });
  })
);

router.use("/sources", sourceRoutes);

module.exports = router;
