// =======================================================================
// password.js
// -----------------------------------------------------------------------
// هش کردن و بررسی رمز عبور با ماژول داخلی crypto (الگوریتم scrypt)،
// بدون نیاز به هیچ پکیج خارجی مثل bcrypt.
// =======================================================================

const crypto = require("crypto");

function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(plainPassword, salt, 64).toString("hex");
  return { hash, salt };
}

function verifyPassword(plainPassword, storedHash, storedSalt) {
  const hashToCheck = crypto.scryptSync(plainPassword, storedSalt, 64).toString("hex");
  const a = Buffer.from(hashToCheck, "hex");
  const b = Buffer.from(storedHash, "hex");
  // طول‌ها رو اول چک می‌کنیم چون timingSafeEqual اگه طولشون فرق کنه ارور میده
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { hashPassword, verifyPassword };
