// =======================================================================
// middleware/auth.js
// -----------------------------------------------------------------------
// دو میدل‌ور داریم:
//   requireLogin   -> فقط چک می‌کنه کاربر لاگین کرده یا نه
//   requireRole    -> چک می‌کنه کاربر لاگین کرده *و* نقشش با چیزی که
//                     این صفحه می‌خواد یکی هست یا نه (مثلاً پنل ادمین
//                     نباید دانشجو هم بتونه بره داخلش)
// =======================================================================

function requireLogin(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect("/login");
  }
  next();
}

// این یک "تابعی که تابع برمی‌گردونه" است (Higher-order function). دلیلش
// اینه که می‌خوایم بتونیم بنویسیم requireRole("admin") یا
// requireRole("teacher") و هر کدوم رفتار خودشون رو داشته باشن.
function requireRole(...allowedRoles) {
  return function (req, res, next) {
    if (!req.session || !req.session.user) {
      return res.redirect("/login");
    }
    if (!allowedRoles.includes(req.session.user.role)) {
      // کاربر لاگین کرده ولی نقشش اجازه این صفحه رو نمیده
      return res.status(403).send("دسترسی به این بخش برای نقش شما مجاز نیست.");
    }
    next();
  };
}

function attachUserToLocals(req, res, next) {
  res.locals.currentUser = (req.session && req.session.user) || null;
  next();
}

module.exports = { requireLogin, requireRole, attachUserToLocals };
