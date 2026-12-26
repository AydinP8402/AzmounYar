// نقطه شروع برنامه: اپ Express رو می‌سازه، میدل‌ورها و مسیرها رو وصل می‌کنه
// و سرور رو بالا میاره.   اجرا: npm start
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");

const config = require("./config");
const viewHelpers = require("./utils/viewHelpers");
const { requireLogin, attachUserToLocals } = require("./middleware/auth");
const { flashMiddleware } = require("./middleware/flash");
const { resetStuckSources } = require("./services/sourceProcessor");

const authRoutes = require("./routes/auth");
const dashboardRoutes = require("./routes/dashboard");
const adminRoutes = require("./routes/admin");
const teacherRoutes = require("./routes/teacher");
const studentRoutes = require("./routes/student");

const app = express();
const PORT = process.env.PORT || 3000;

// پوشه آپلود اگه نبود می‌سازیمش
fs.mkdirSync(config.uploadDir, { recursive: true });

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// توابع کمکی (تاریخ شمسی، حجم فایل، ...) توی همه قالب‌ها در دسترسن
Object.assign(app.locals, viewHelpers);
app.locals.maxUploadMb = config.maxUploadMb;

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "azmoonyar-dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 8, // ۸ ساعت
      httpOnly: true,
      // کوکی فقط توی درخواست‌هایی فرستاده میشه که از خود سایت میان. این
      // ساده‌ترین محافظ در برابر CSRF هست (سایت دیگه نمی‌تونه از طرف کاربر فرم بفرسته)
      sameSite: "lax",
    },
  })
);

app.use(attachUserToLocals);
app.use(flashMiddleware);

// صفحات ورود/خروج - نیازی به لاگین بودن ندارن
app.use("/", authRoutes);

// از این‌جا به بعد، همه مسیرها نیاز به لاگین دارن
app.use(requireLogin);

app.use("/", dashboardRoutes);
app.use("/admin", adminRoutes);
app.use("/teacher", teacherRoutes);
app.use("/student", studentRoutes);

app.use((req, res) => {
  res.status(404).send("صفحه‌ای که دنبالش بودی پیدا نشد.");
});

// آخرین خط دفاع: هر خطایی که جای دیگه گرفته نشد میاد اینجا
app.use((err, req, res, next) => {
  console.error("خطای پیش‌بینی‌نشده:", err);
  if (res.headersSent) return next(err);
  res.status(500).send("مشکلی توی سرور پیش اومد. جزئیاتش توی ترمینال ثبت شد.");
});

async function start() {
  try {
    await resetStuckSources();
  } catch (err) {
    // معمولاً یعنی هنوز npm run db:migrate رو بعد از به‌روزرسانی نزدی
    console.warn("هشدار: بررسی منبع‌های ناتمام انجام نشد (" + err.message + ")");
    console.warn("اگه جدول sources ساخته نشده، یک بار  npm run db:migrate  رو اجرا کن.");
  }

  app.listen(PORT, () => {
    console.log(`آزمون‌یار در حال اجراست: http://localhost:${PORT}`);
  });
}

start();

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled Rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
});