// تولید سؤال چهارگزینه‌ای از متن منبع با اتصال به API هوش مصنوعی (با تایم‌اوت و مدیریت خطای ایمن)
async function generateMcqFromText({ text, count = 5, sourceTitle = "", pageNumber = null }) {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    throw new Error("متن ورودی برای تولید سؤال خالی است.");
  }

  const apiKey = String(process.env.AI_API_KEY || "").trim();
  const baseUrl = String(process.env.AI_BASE_URL || "https://api.gapgpt.app/v1")
    .trim()
    .replace(/\/+$/, "");
  const model = String(process.env.AI_MODEL || "gpt-4o-mini").trim();
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS) || 35000;

  if (!apiKey) {
    throw new Error("کلید AI_API_KEY در فایل .env تنظیم نشده است.");
  }

  const safeCount = Math.min(Math.max(Number(count) || 5, 1), 15);
  const clippedText = cleanText.slice(0, 8000);

  const systemPrompt =
    "شما طراح سؤال‌های تستی استاندارد آموزشی هستید. فقط و فقط یک آرایه JSON معتبر برگردانید و هیچ متن اضافه یا markdown ننویسید. هر آیتم آرایه باید دقیقاً این کلیدها را داشته باشد: " +
    '{"question_text": "صورت سؤال", "options": ["گزینه ۱", "گزینه ۲", "گزینه ۳", "گزینه ۴"], "correct_index": 0, "explanation": "توضیح کوتاه پاسخ صحیح"}';

  const userPrompt =
    `بر اساس متن آموزشی زیر، دقیقاً ${safeCount} سؤال چهارگزینه‌ای دقیق و علمی به زبان متن طراحی کن.\n` +
    (sourceTitle ? `عنوان منبع: ${sourceTitle}\n` : "") +
    (pageNumber ? `شماره صفحه: ${pageNumber}\n` : "") +
    `متن:\n${clippedText}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`خطای سرویس هوش مصنوعی (${res.status}): ${errBody.slice(0, 200)}`);
    }

    const data = await res.json();
    const rawContent =
      data &&
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      data.choices[0].message.content
        ? String(data.choices[0].message.content).trim()
        : "";

    const jsonMatch = rawContent.match(/\[[\s\S]*\]/);
    const jsonStr = jsonMatch ? jsonMatch[0] : rawContent;
    const parsed = JSON.parse(jsonStr);

    if (!Array.isArray(parsed)) {
      throw new Error("خروجی هوش مصنوعی به صورت آرایه JSON نبود.");
    }

    const validQuestions = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const qText = String(item.question_text || "").trim();
      const opts = Array.isArray(item.options)
        ? item.options.map((o) => String(o || "").trim()).filter(Boolean)
        : [];
      const cIdx = Number(item.correct_index);

      if (qText && opts.length === 4 && Number.isInteger(cIdx) && cIdx >= 0 && cIdx <= 3) {
        validQuestions.push({
          question_text: qText,
          options: opts,
          correct_index: cIdx,
          explanation: item.explanation ? String(item.explanation).trim() : null,
          source_page: pageNumber || null,
        });
      }
    }

    if (!validQuestions.length) {
      throw new Error("هیچ سؤال معتبر چهارگزینه‌ای در پاسخ هوش مصنوعی یافت نشد.");
    }

    return validQuestions;
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("پاسخ‌گویی سرویس هوش مصنوعی بیش از حد طول کشید (تایم‌اوت).");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  generateMcqFromText,
};
