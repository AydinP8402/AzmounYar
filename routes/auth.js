const express = require("express");
const router = express.Router();
const pool = require("../db/pool");
const { verifyPassword } = require("../db/password");

router.get("/login", (req, res) => {
  if (req.session.user) return res.redirect("/");
  res.render("login", { error: null, pageTitle: "ورود" });
});

router.post("/login", async (req, res) => {
  const cleanUsername = String(req.body.username || "").trim();
  const password = String(req.body.password || "");

  try {
    const [rows] = await pool.query("SELECT * FROM users WHERE username = ?", [cleanUsername]);
    const user = rows[0];

    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      return res.render("login", {
        error: "نام کاربری یا رمز عبور اشتباه است.",
        pageTitle: "ورود",
      });
    }

    req.session.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      fullName: user.full_name,
    };

    res.redirect("/");
  } catch (err) {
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
