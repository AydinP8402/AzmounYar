// =======================================================================
// password.js
// هش کردن و بررسی رمز عبور با ماژول داخلی crypto (الگوریتم scrypt)
// =======================================================================

const crypto = require("crypto");

function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(plainPassword || ""), salt, 64).toString("hex");
  return { hash, salt };
}

function verifyPassword(plainPassword, storedHash, storedSalt) {
  const plain = String(plainPassword || "");
  let hashHex = String(storedHash || "").trim();
  let saltHex = String(storedSalt || "").trim();

  if (!hashHex) return false;

  if (hashHex.includes(":")) {
    const parts = hashHex.split(":");
    if (parts.length === 2) {
      if (!saltHex) saltHex = parts[0].trim();
      hashHex = parts[1].trim();
    }
  }

  if (!saltHex) return false;

  const hashToCheck = crypto.scryptSync(plain, saltHex, 64).toString("hex");
  const a = Buffer.from(hashToCheck, "hex");
  const b = Buffer.from(hashHex, "hex");

  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { hashPassword, verifyPassword };

