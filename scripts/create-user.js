// ساخت کاربر از خط فرمان، تا زمانی که پنل مدیریت کاربران (فاز ۶) ساخته نشده.
// استفاده:  npm run user:create -- <username> <password> <admin|teacher|student> ["نام کامل"]
const pool = require("../db/pool");
const { hashPassword } = require("../db/password");

const ROLES = ["admin", "teacher", "student"];

async function main() {
  const [username, password, role, fullName] = process.argv.slice(2);

  if (!username || !password || !ROLES.includes(role)) {
    console.log('استفاده:  npm run user:create -- <username> <password> <admin|teacher|student> ["نام کامل"]');
    process.exit(1);
  }
  if (password.length < 6) {
    console.log("رمز عبور باید حداقل ۶ کاراکتر باشد.");
    process.exit(1);
  }

  const [existing] = await pool.query("SELECT id FROM users WHERE username = ?", [username]);
  if (existing.length > 0) {
    console.log(`کاربری با نام «${username}» از قبل وجود دارد.`);
    process.exit(1);
  }

  const { hash, salt } = hashPassword(password);
  await pool.query(
    "INSERT INTO users (username, password_hash, password_salt, role, full_name) VALUES (?, ?, ?, ?, ?)",
    [username, hash, salt, role, fullName || null]
  );
  console.log(`کاربر «${username}» با نقش ${role} ساخته شد.`);
  process.exit(0);
}

main().catch((err) => {
  console.error("ساخت کاربر ناموفق بود:", err.message);
  process.exit(1);
});
