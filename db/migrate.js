// مهاجرت ساختار دیتابیس آزمون‌یار (شامل معماری درس‌محور و انتساب استاد/دانشجو)
require("dotenv").config();
const pool = require("./pool");

async function columnExists(tableName, columnName) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?`,
    [tableName, columnName]
  );
  return Number(rows[0] && rows[0].cnt) > 0;
}

async function tableExists(tableName) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?`,
    [tableName]
  );
  return Number(rows[0] && rows[0].cnt) > 0;
}

async function indexExists(tableName, indexName) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND INDEX_NAME = ?`,
    [tableName, indexName]
  );
  return Number(rows[0] && rows[0].cnt) > 0;
}

async function getUsersIdColumnType(conn) {
  const [rows] = await conn.query(
    `SELECT COLUMN_TYPE
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'users'
        AND COLUMN_NAME = 'id'
      LIMIT 1`
  );
  const colType = rows[0] && rows[0].COLUMN_TYPE ? String(rows[0].COLUMN_TYPE).toUpperCase() : "";
  return colType || "INT UNSIGNED";
}

async function addForeignKeySafe(conn, tableName, fkName, alterSql) {
  try {
    const [rows] = await conn.query(
      `SELECT COUNT(*) AS cnt
         FROM information_schema.TABLE_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = DATABASE()
          AND TABLE_NAME = ?
          AND CONSTRAINT_NAME = ?
          AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
      [tableName, fkName]
    );
    if (Number(rows[0] && rows[0].cnt) === 0) {
      await conn.query(alterSql);
    }
  } catch (err) {
    console.warn(`هشدار: ایجاد کلید خارجی ${fkName} روی ${tableName} رد شد (${err.code || err.message})`);
  }
}

async function migrate() {
  const conn = await pool.getConnection();
  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        full_name VARCHAR(150) NOT NULL,
        username VARCHAR(100) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('admin', 'teacher', 'student') NOT NULL DEFAULT 'student',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const userIdType = await getUsersIdColumnType(conn);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS courses (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        code VARCHAR(40) NULL,
        title VARCHAR(180) NOT NULL,
        description TEXT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_courses_code (code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS course_teachers (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        course_id INT UNSIGNED NOT NULL,
        teacher_id ${userIdType} NOT NULL,
        assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_course_teacher (course_id, teacher_id),
        KEY idx_ct_course (course_id),
        KEY idx_ct_teacher (teacher_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS course_enrollments (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        course_id INT UNSIGNED NOT NULL,
        student_id ${userIdType} NOT NULL,
        enrolled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_course_student (course_id, student_id),
        KEY idx_ce_course (course_id),
        KEY idx_ce_student (student_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await addForeignKeySafe(
      conn,
      "course_teachers",
      "fk_ct_course",
      "ALTER TABLE course_teachers ADD CONSTRAINT fk_ct_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE"
    );
    await addForeignKeySafe(
      conn,
      "course_teachers",
      "fk_ct_teacher",
      "ALTER TABLE course_teachers ADD CONSTRAINT fk_ct_teacher FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE"
    );
    await addForeignKeySafe(
      conn,
      "course_enrollments",
      "fk_ce_course",
      "ALTER TABLE course_enrollments ADD CONSTRAINT fk_ce_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE"
    );
    await addForeignKeySafe(
      conn,
      "course_enrollments",
      "fk_ce_student",
      "ALTER TABLE course_enrollments ADD CONSTRAINT fk_ce_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE"
    );

    await conn.query(`
      CREATE TABLE IF NOT EXISTS sources (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        teacher_id ${userIdType} NOT NULL,
        course_id INT UNSIGNED NULL,
        title VARCHAR(200) NOT NULL,
        course_name VARCHAR(150) NULL,
        original_filename VARCHAR(255) NOT NULL,
        stored_filename VARCHAR(255) NOT NULL,
        file_type ENUM('pdf', 'txt') NOT NULL,
        file_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
        status ENUM('processing', 'ready', 'needs_ocr', 'failed') NOT NULL DEFAULT 'processing',
        page_count INT UNSIGNED NOT NULL DEFAULT 0,
        char_count INT UNSIGNED NOT NULL DEFAULT 0,
        error_message VARCHAR(500) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        processed_at TIMESTAMP NULL,
        KEY idx_sources_teacher (teacher_id),
        KEY idx_sources_course (course_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    if (await tableExists("sources")) {
      if (!(await columnExists("sources", "course_id"))) {
        await conn.query("ALTER TABLE sources ADD COLUMN course_id INT UNSIGNED NULL AFTER teacher_id");
      }
      if (!(await indexExists("sources", "idx_sources_course"))) {
        await conn.query("ALTER TABLE sources ADD KEY idx_sources_course (course_id)");
      }
    }

    await conn.query(`
      CREATE TABLE IF NOT EXISTS source_pages (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        source_id INT UNSIGNED NOT NULL,
        page_number INT UNSIGNED NOT NULL,
        content MEDIUMTEXT NOT NULL,
        UNIQUE KEY uq_source_page (source_id, page_number)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS source_chunks (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        source_id INT UNSIGNED NOT NULL,
        chunk_index INT UNSIGNED NOT NULL,
        page_start INT UNSIGNED NOT NULL DEFAULT 1,
        page_end INT UNSIGNED NOT NULL DEFAULT 1,
        char_count INT UNSIGNED NOT NULL DEFAULT 0,
        content MEDIUMTEXT NOT NULL,
        UNIQUE KEY uq_source_chunk (source_id, chunk_index)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS generated_questions (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        source_id INT UNSIGNED NULL,
        chunk_id BIGINT UNSIGNED NULL,
        teacher_id ${userIdType} NOT NULL,
        question_type VARCHAR(32) NOT NULL DEFAULT 'mcq',
        question_text TEXT NOT NULL,
        question_image VARCHAR(255) NULL,
        options_json JSON NOT NULL,
        option_images_json JSON NULL,
        correct_index TINYINT UNSIGNED NOT NULL DEFAULT 0,
        explanation TEXT NULL,
        source_page INT UNSIGNED NULL,
        status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_gq_teacher_status (teacher_id, status),
        KEY idx_gq_source (source_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS exams (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        teacher_id ${userIdType} NOT NULL,
        course_id INT UNSIGNED NULL,
        source_id INT UNSIGNED NULL,
        title VARCHAR(200) NOT NULL,
        starts_at DATETIME NULL,
        ends_at DATETIME NULL,
        duration_minutes INT UNSIGNED NOT NULL DEFAULT 15,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_exams_teacher (teacher_id),
        KEY idx_exams_course (course_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    if (await tableExists("exams")) {
      if (!(await columnExists("exams", "course_id"))) {
        await conn.query("ALTER TABLE exams ADD COLUMN course_id INT UNSIGNED NULL AFTER teacher_id");
      }
      if (!(await indexExists("exams", "idx_exams_course"))) {
        await conn.query("ALTER TABLE exams ADD KEY idx_exams_course (course_id)");
      }
    }

    await conn.query(`
      CREATE TABLE IF NOT EXISTS exam_questions (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        exam_id INT UNSIGNED NOT NULL,
        question_id BIGINT UNSIGNED NOT NULL,
        question_order INT UNSIGNED NOT NULL DEFAULT 1,
        UNIQUE KEY uq_exam_question (exam_id, question_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS exam_attempts (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        exam_id INT UNSIGNED NOT NULL,
        student_id ${userIdType} NOT NULL,
        started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        submitted_at DATETIME NULL,
        correct_count INT UNSIGNED NOT NULL DEFAULT 0,
        total_count INT UNSIGNED NOT NULL DEFAULT 0,
        score_percent DECIMAL(5,2) NOT NULL DEFAULT 0.00,
        KEY idx_ea_exam_student (exam_id, student_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS exam_answers (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        attempt_id BIGINT UNSIGNED NOT NULL,
        question_id BIGINT UNSIGNED NOT NULL,
        selected_index TINYINT NULL,
        is_correct TINYINT(1) NOT NULL DEFAULT 0,
        UNIQUE KEY uq_attempt_question (attempt_id, question_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    console.log("مهاجرت دیتابیس با موفقیت انجام شد.");
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error("خطا در مهاجرت دیتابیس:", err);
  process.exit(1);
});
