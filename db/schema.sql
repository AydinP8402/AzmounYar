-- =====================================================================
-- schema.sql
-- ---------------------------------------------------------------------
-- هر فاز جدول‌های خودش رو اضافه می‌کنه تا فقط چیزی که واقعاً لازم داریم ساخته بشه:
--   فاز ۱: users          (احراز هویت و نقش‌ها)
--   فاز ۲: sources و source_pages  (منابع آموزشی و متن استخراج‌شده)
-- جدول‌های سؤال و آزمون توی فازهای بعدی میان.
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


-- ---------------------------------------------------------------------
-- فاز ۲ - منابع آموزشی
-- ---------------------------------------------------------------------

-- هر ردیف یک فایل (جزوه/کتاب) که استاد آپلود کرده.
-- status مراحل پردازش فایل رو نشون میده:
--   processing = در حال استخراج متن
--   ready      = متن با موفقیت استخراج شد
--   needs_ocr  = فایل احتمالاً اسکنه (عکس)، متن قابل‌استخراج نداره
--   failed     = پردازش خطا داد (علتش توی error_message)
CREATE TABLE IF NOT EXISTS sources (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  teacher_id        INT NOT NULL,
  title             VARCHAR(200) NOT NULL,
  course_name       VARCHAR(150) NULL,
  original_filename VARCHAR(255) NOT NULL,
  -- اسم فایل روی دیسک (تصادفی)؛ اسم اصلی فقط برای نمایش نگه‌داری میشه
  stored_filename   VARCHAR(100) NOT NULL UNIQUE,
  file_type         ENUM('pdf', 'txt') NOT NULL,
  file_size         INT UNSIGNED NOT NULL,
  status            ENUM('processing', 'ready', 'needs_ocr', 'failed') NOT NULL DEFAULT 'processing',
  page_count        INT NOT NULL DEFAULT 0,
  char_count        INT UNSIGNED NOT NULL DEFAULT 0,
  error_message     VARCHAR(500) NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at      DATETIME NULL,

  INDEX idx_sources_teacher (teacher_id),
  CONSTRAINT fk_sources_teacher FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- متن هر صفحه جدا ذخیره میشه، چون:
--   ۱) بعداً می‌خوایم برای هر سؤال بنویسیم «منبع: صفحه X»
--   ۲) متن کل یه کتاب ممکنه از سقف حجم کوئری MySQL بزرگ‌تر باشه
CREATE TABLE IF NOT EXISTS source_pages (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  source_id   INT NOT NULL,
  page_number INT NOT NULL,
  content     MEDIUMTEXT NOT NULL,

  UNIQUE KEY uq_source_page (source_id, page_number),
  CONSTRAINT fk_pages_source FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
