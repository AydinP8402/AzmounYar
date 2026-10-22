// اکسپرس ۴ خطای توابع async رو خودش نمی‌گیره؛ اگه داخل یه route خطایی بیاد و
// try/catch نداشته باشیم، یا درخواست معلق می‌مونه یا برنامه می‌افته.
// این تابع کوچیک هر route رو می‌پیچه و خطا رو می‌فرسته به error handler آخر server.js
module.exports = function asyncHandler(fn) {
  return function (req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};
