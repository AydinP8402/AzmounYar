// پیام‌های یک‌بارمصرف (مثلاً «منبع با موفقیت حذف شد») که بعد از redirect
// فقط یک بار نشون داده می‌شن. پیام رو توی سشن می‌ذاریم، درخواست بعدی
// برمی‌داره، به قالب‌ها میده و از سشن پاکش می‌کنه.

function flashMiddleware(req, res, next) {
  res.locals.flash = (req.session && req.session.flash) || null;
  if (req.session) delete req.session.flash;
  next();
}

// type: "success" | "error" | "warning"
function setFlash(req, type, text) {
  req.session.flash = { type, text };
}

module.exports = { flashMiddleware, setFlash };
