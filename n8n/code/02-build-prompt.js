/* =============================================================================
 * گام ۲ — ساخت پرامپت مدل زبانی
 *
 * خروجی مدل باید یک شیء JSON با کلیدهای ثابت باشد تا گام‌های بعدی بتوانند
 * بدون حدس‌زدن روی آن کار کنند.
 * ========================================================================== */

// نکته: config باید در خروجی این گام هم پاس داده شود، چون گرهٔ HTTP بعدی
// در عبارت خود به $json.config تکیه می‌کند. اگر اینجا حذف شود، اجرای واقعی
// در n8n با خطای «Cannot read properties of undefined» متوقف می‌شود.
const input = $input.first().json;
const article = input.article;

const system = [
  'You are the editorial engine of a multilingual news website.',
  'You receive one article, usually written in Persian.',
  'You summarize it and you translate it into English and Arabic.',
  '',
  'Hard rules:',
  '- Keep every proper noun, number, date, quotation and attribution factually identical to the source.',
  '- Never add facts that are not present in the source. Never editorialize or add opinion.',
  '- body_* must be clean semantic HTML using only <p>, <h2>, <h3>, <ul>, <ol>, <li>, <strong>, <em> and <blockquote>.',
  '  Do not emit <html>, <head>, <body>, <script>, <style>, class attributes or inline style attributes.',
  '- summary_* is 2 to 3 plain-text sentences with no HTML.',
  '- title_* is a real headline of at most 70 characters, not a label or a category name.',
  '- title_fa, summary_fa and body_fa are the Persian version: if the source is already Persian, keep its wording and only clean it up.',
  '- slug is Latin, lowercase, hyphen-separated, transliterated from the English title, at most 60 characters.',
  '- tags is an array of 3 to 6 short English keyword strings.',
  '- reading_minutes is an integer. detected_language is a short ISO-ish code such as "fa".',
  '',
  'Answer with a single JSON object and nothing else. Exactly these keys:',
  '{"title_fa","summary_fa","body_fa","title_en","summary_en","body_en","title_ar","summary_ar","body_ar","slug","tags","reading_minutes","detected_language"}',
].join('\n');

const user = [
  'ARTICLE TITLE (may be empty): ' + (article.title || ''),
  'SOURCE URL (may be empty): ' + (article.source_url || ''),
  'CATEGORY HINT (may be empty): ' + (article.category || ''),
  '',
  'ARTICLE:',
  '"""',
  article.content,
  '"""',
].join('\n');

return [{ json: { config: input.config, article: article, prompt: { system, user } } }];
