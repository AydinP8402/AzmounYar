// =======================================================================
// seed.js
// -----------------------------------------------------------------------
// ساخت یک کاربر ادمین پیش‌فرض تا بار اول بتونی وارد پنل بشی.
// اگه کاربری با همین یوزرنیم از قبل باشه، دوباره نمی‌سازتش.
//
// اجرا: npm run db:seed
// =======================================================================

const pool = require("./pool");
const { hashPassword } = require("./password");

const DEFAULT_USERNAME = "admin";
const DEFAULT_PASSWORD = "admin123"; // بعد از اولین ورود حتماً از پنل عوضش کن

async function seed() {
  const [existingRows] = await pool.query(
    "SELECT id FROM users WHERE username = ?",
    [DEFAULT_USERNAME]
  );

  if (existingRows.length > 0) {
    console.log("کاربر ادمین از قبل وجود داره؛ کاری انجام نشد.");
    process.exit(0);
  }

  const { hash, salt } = hashPassword(DEFAULT_PASSWORD);

  await pool.query(
    `INSERT INTO users (username, password_hash, password_salt, role, full_name)
     VALUES (?, ?, ?, 'admin', ?)`,
    [DEFAULT_USERNAME, hash, salt, "مدیر سیستم"]
  );

  console.log("کاربر ادمین ساخته شد:");
  console.log("  نام کاربری: " + DEFAULT_USERNAME);
  console.log("  رمز عبور:  " + DEFAULT_PASSWORD);
  console.log("(بعد از اولین ورود، این رمز رو عوض کن)");
  process.exit(0);
}

seed().catch((err) => {
  console.error("❌ ساخت کاربر ادمین با خطا مواجه شد:");
  console.error(err.message);
  process.exit(1);
});
