const test = require("node:test");
const assert = require("node:assert");
const zlib = require("zlib");
const { makeSolidPng, crc32 } = require("../utils/tinyPng");

test("PNG ساخته‌شده ساختار معتبر دارد: امضا، ابعاد، CRC هر بخش و رنگ پیکسل", () => {
  const png = makeSolidPng(8, 4, [255, 0, 0]);
  assert.deepStrictEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  let offset = 8;
  const types = [];
  let idat;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const crc = png.readUInt32BE(offset + 8 + length);
    assert.strictEqual(crc, crc32(png.subarray(offset + 4, offset + 8 + length)), `CRC بخش ${type}`);
    if (type === "IHDR") {
      assert.strictEqual(data.readUInt32BE(0), 8);
      assert.strictEqual(data.readUInt32BE(4), 4);
    }
    if (type === "IDAT") idat = data;
    types.push(type);
    offset += 12 + length;
  }
  assert.deepStrictEqual(types, ["IHDR", "IDAT", "IEND"]);

  const raw = zlib.inflateSync(idat);
  assert.strictEqual(raw.length, 4 * (1 + 8 * 3));
  assert.deepStrictEqual([...raw.subarray(1, 4)], [255, 0, 0]); // اولین پیکسل قرمز
});

test("CRC32 مقدار استاندارد رشته 123456789 را می‌دهد", () => {
  assert.strictEqual(crc32(Buffer.from("123456789")), 0xcbf43926);
});
