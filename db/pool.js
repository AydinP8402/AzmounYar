// =======================================================================
// pool.js
// -----------------------------------------------------------------------
// اینجا یک "connection pool" به MySQL می‌سازیم. به‌جای اینکه هر بار یک
// اتصال جدید به دیتابیس باز و بسته کنیم (که کند و پرهزینه است)، یک
// استخر (pool) از چند اتصال آماده نگه می‌داریم و هر درخواست یکی از
// آن‌ها را قرض می‌گیرد و بعد پس می‌دهد. این الگوی استاندارد در تقریباً
// همه برنامه‌های Node.js که با MySQL کار می‌کنند است.
//
// Here we create a MySQL connection pool instead of opening/closing a
// fresh connection on every request — this is the standard pattern for
// Node apps talking to MySQL.
// =======================================================================

require("dotenv").config();
const mysql = require("mysql2/promise");

const pool = mysql.createPool({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "examgen_db",
  charset: "utf8mb4",

  // تنظیمات استخر اتصال
  waitForConnections: true,
  connectionLimit: 10, // حداکثر ۱۰ اتصال همزمان - برای یه پروژه دانشجویی زیاده‌روی نیست
  queueLimit: 0,
});

module.exports = pool;
