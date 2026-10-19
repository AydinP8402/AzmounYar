// =======================================================================
// migrate.js
// -----------------------------------------------------------------------
// این اسکریپت رو فقط یک‌بار (یا هر بار که به schema.sql چیز جدیدی اضافه
// کردیم) اجرا می‌کنیم. وظیفه‌اش ساختن جدول‌هاست.
//
// چرا از یک اتصال جدا (نه از pool.js) استفاده می‌کنیم؟ چون برای اجرای
// چند دستور SQL پشت سر هم که با ; از هم جدا شدن، باید گزینه
// multipleStatements روشن باشه. این گزینه رو فقط همین‌جا و موقتاً روشن
// می‌کنیم، نه روی pool اصلی برنامه (که برای کوئری‌های معمولی استفاده
// میشه) -- چون روشن‌گذاشتنش همیشه کمی ریسک امنیتی داره.
//
// اجرا: npm run db:migrate
// =======================================================================

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

async function migrate() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "examgen_db",
    multipleStatements: true,
  });

  const schemaSql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");

  await connection.query(schemaSql);
  console.log("✅ جدول‌ها با موفقیت ساخته شدند (یا از قبل وجود داشتند).");

  await connection.end();
}

migrate().catch((err) => {
  console.error("❌ ساخت جدول‌ها با خطا مواجه شد:");
  console.error(err.message);
  process.exit(1);
});
