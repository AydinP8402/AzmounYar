-- =====================================================================
-- schema.sql
-- ---------------------------------------------------------------------
-- فعلاً فقط جدول users رو داریم چون هنوز توی فاز ۱ هستیم (احراز هویت +
-- پنل‌های پایه). جدول‌های بعدی (منابع آموزشی، سؤالات، آزمون‌ها و...) رو
-- توی فازهای بعدی که بهشون می‌رسیم اضافه می‌کنیم، تا هر بار فقط چیزی که
-- واقعاً لازم داریم رو بسازیم و قاطی نشه.
--
-- این فایل با IF NOT EXISTS نوشته شده، یعنی اگه چندبار اجراش کنی
-- (مثلاً بعد اضافه کردن جدول جدید توی فاز بعد) داده‌های قبلی پاک نمیشه.
-- =====================================================================

CREATE TABLE IF NOT EXISTS users (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  username        VARCHAR(100) NOT NULL UNIQUE,

  -- رمز عبور هیچ‌وقت خام ذخیره نمیشه، فقط هش + نمک (salt) جداگانه
  password_hash   VARCHAR(255) NOT NULL,
  password_salt   VARCHAR(255) NOT NULL,

  -- سه نقش اصلی سیستم طبق چیزی که برای استاد توضیح دادیم
  role            ENUM('admin', 'teacher', 'student') NOT NULL DEFAULT 'student',

  full_name       VARCHAR(150),
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP

-- utf8mb4 رو صریح مشخص کردیم چون utf8 معمولی توی MySQL قدیمی بعضی
-- کاراکترها (و بعضی وقتا حتی بعضی حروف فارسی خاص/ایموجی) رو درست ذخیره
-- نمی‌کنه. utf8mb4 همون UTF-8 واقعیه.
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
