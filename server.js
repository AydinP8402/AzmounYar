// =======================================================================
// server.js
// -----------------------------------------------------------------------
// نقطه شروع برنامه. اپ Express رو می‌سازه، میدل‌ورهای عمومی رو وصل
// می‌کنه، همه مسیرها رو معرفی می‌کنه و سرور رو بالا میاره.
//
// اجرا: npm start
// =======================================================================

require("dotenv").config();
const path = require("path");
const express = require("express");
const session = require("express-session");

const { requireLogin, attachUserToLocals } = require("./middleware/auth");

const authRoutes = require("./routes/auth");
const dashboardRoutes = require("./routes/dashboard");
const adminRoutes = require("./routes/admin");
const teacherRoutes = require("./routes/teacher");
const studentRoutes = require("./routes/student");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "examgen-dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 8, // ۸ ساعت
    },
  })
);

app.use(attachUserToLocals);

// صفحات ورود/خروج - نیازی به لاگین بودن ندارن
app.use("/", authRoutes);

// از این‌جا به بعد، همه مسیرها نیاز به لاگین دارن
app.use(requireLogin);

app.use("/", dashboardRoutes);
app.use("/admin", adminRoutes);
app.use("/teacher", teacherRoutes);
app.use("/student", studentRoutes);

app.listen(PORT, () => {
  console.log(`آزمون‌یار در حال اجراست: http://localhost:${PORT}`);
});
