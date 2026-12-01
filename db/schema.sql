CREATE TABLE IF NOT EXISTS users (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  username        VARCHAR(100) NOT NULL UNIQUE,
  password_hash   VARCHAR(255) NOT NULL,
  password_salt   VARCHAR(255) NOT NULL,
  role            ENUM('admin', 'teacher', 'student') NOT NULL DEFAULT 'student',
  full_name       VARCHAR(150),
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS sources (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  teacher_id        INT NOT NULL,
  title             VARCHAR(200) NOT NULL,
  course_name       VARCHAR(150) NULL,
  original_filename VARCHAR(255) NOT NULL,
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

CREATE TABLE IF NOT EXISTS source_pages (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  source_id   INT NOT NULL,
  page_number INT NOT NULL,
  content     MEDIUMTEXT NOT NULL,

  UNIQUE KEY uq_source_page (source_id, page_number),
  CONSTRAINT fk_pages_source FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS source_chunks (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  source_id   INT NOT NULL,
  chunk_index INT NOT NULL,
  page_start  INT NOT NULL DEFAULT 1,
  page_end    INT NOT NULL DEFAULT 1,
  char_count  INT UNSIGNED NOT NULL DEFAULT 0,
  content     MEDIUMTEXT NOT NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_source_chunk (source_id, chunk_index),
  INDEX idx_chunks_source (source_id),
  CONSTRAINT fk_chunks_source FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS generated_questions (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  source_id          INT NULL,
  chunk_id           INT NULL,
  teacher_id         INT NOT NULL,
  question_type      ENUM('mcq') NOT NULL DEFAULT 'mcq',
  question_text      TEXT NOT NULL,
  question_image     VARCHAR(255) NULL,
  options_json       JSON NOT NULL,
  option_images_json JSON NULL,
  correct_index      TINYINT UNSIGNED NOT NULL,
  explanation        TEXT NULL,
  source_page        INT NULL,
  status             ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_questions_source (source_id),
  INDEX idx_questions_teacher_status (teacher_id, status),
  CONSTRAINT fk_questions_source FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE SET NULL,
  CONSTRAINT fk_questions_chunk FOREIGN KEY (chunk_id) REFERENCES source_chunks(id) ON DELETE SET NULL,
  CONSTRAINT fk_questions_teacher FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS exams (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  teacher_id       INT NOT NULL,
  source_id        INT NULL,
  title            VARCHAR(200) NOT NULL,
  starts_at        DATETIME NULL,
  ends_at          DATETIME NULL,
  duration_minutes INT UNSIGNED NOT NULL DEFAULT 15,
  is_active        TINYINT(1) NOT NULL DEFAULT 1,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_exams_teacher (teacher_id),
  INDEX idx_exams_active (is_active),
  CONSTRAINT fk_exams_teacher FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_exams_source FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS exam_questions (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  exam_id        INT NOT NULL,
  question_id    INT NOT NULL,
  question_order INT NOT NULL DEFAULT 1,

  UNIQUE KEY uq_exam_question (exam_id, question_id),
  INDEX idx_eq_exam (exam_id),
  CONSTRAINT fk_eq_exam FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
  CONSTRAINT fk_eq_question FOREIGN KEY (question_id) REFERENCES generated_questions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS exam_attempts (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  exam_id       INT NOT NULL,
  student_id    INT NOT NULL,
  started_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_at  DATETIME NULL,
  score_percent DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  correct_count INT UNSIGNED NOT NULL DEFAULT 0,
  total_count   INT UNSIGNED NOT NULL DEFAULT 0,

  INDEX idx_attempts_student (student_id),
  INDEX idx_attempts_exam (exam_id),
  CONSTRAINT fk_attempts_exam FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
  CONSTRAINT fk_attempts_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS exam_answers (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  attempt_id     INT NOT NULL,
  question_id    INT NOT NULL,
  selected_index TINYINT NULL,
  is_correct     TINYINT(1) NOT NULL DEFAULT 0,

  UNIQUE KEY uq_attempt_question (attempt_id, question_id),
  CONSTRAINT fk_answers_attempt FOREIGN KEY (attempt_id) REFERENCES exam_attempts(id) ON DELETE CASCADE,
  CONSTRAINT fk_answers_question FOREIGN KEY (question_id) REFERENCES generated_questions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
