/* =============================================================================
 * گام ۳ — خواندن، پاک‌سازی و اعتبارسنجی پاسخ مدل
 *
 * دو کار مهم اینجا انجام می‌شود:
 *
 * ۱) اعتبارسنجی: اگر مدل JSON معتبر برنگرداند یا فیلدی را جا بیندازد، با پیام
 *    روشن متوقف می‌شویم؛ بهتر از انتشار مقالهٔ ناقص روی سایت است.
 *
 * ۲) پاک‌سازی: خروجی مدل هرگز نباید خام روی سایت کارفرما برود. مدل روی متنی
 *    کار می‌کند که ممکن است از بیرون کنترل شود (متن مقالهٔ منبع)، پس فرض
 *    «مدل فقط <p> تولید می‌کند» امن نیست. اینجا یک فهرست سفید از تگ‌ها اعمال
 *    می‌شود و هر تگ/ویژگی دیگر حذف می‌گردد.
 * ========================================================================== */

const response = $input.first().json;
const raw = response && response.choices && response.choices[0] && response.choices[0].message
  ? response.choices[0].message.content
  : null;

if (!raw) {
  throw new Error('پاسخ مدل قابل خواندن نبود: ' + JSON.stringify(response).slice(0, 500));
}

let draft;
try {
  draft = JSON.parse(raw);
} catch (parseError) {
  // بعضی مدل‌ها JSON را داخل بلوک ```json برمی‌گردانند؛ آخرین تلاش برای نجات پاسخ.
  const match = String(raw).match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('مدل JSON برنگرداند. پاسخ خام: ' + String(raw).slice(0, 300));
  }
  draft = JSON.parse(match[0]);
}

/* -----------------------------------------------------------------------------
 * پاک‌سازی
 * -------------------------------------------------------------------------- */

// تنها تگ‌هایی که اجازهٔ انتشار دارند.
const ALLOWED_TAGS = ['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'blockquote', 'br'];

// کاراکترهای کنترلی و «بازنویسی جهت متن» (bidi override). کاراکتر دوم اجازه
// می‌دهد متنی در ایمیل یا صفحهٔ سایت، برعکسِ ظاهرش خوانده شود.
// نکته: نیم‌فاصلهٔ فارسی (U+200C) عمداً حفظ می‌شود.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const BIDI_OVERRIDES = /[\u202A-\u202E\u2066-\u2069]/g;
const ZERO_WIDTH = /\u200B/g;

function stripUnsafeChars(value, collapseWhitespace) {
  let text = String(value == null ? '' : value)
    .replace(CONTROL_CHARS, '')
    .replace(BIDI_OVERRIDES, '')
    .replace(ZERO_WIDTH, '');
  if (collapseWhitespace) {
    text = text.replace(/[ \t]+/g, ' ');
  }
  return text.trim();
}

function escapeText(value) {
  // موجودیت‌های شناخته‌شده (&amp; &nbsp; &#8230;) را دست نمی‌زنیم.
  return String(value)
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * فهرست سفید تگ‌ها.
 * بلوک‌های خطرناک با محتوایشان حذف می‌شوند، هر تگ دیگری بدون استثنا برداشته
 * می‌شود (فقط متنش می‌ماند) و همهٔ ویژگی‌ها حذف می‌شوند تا onerror و
 * style و javascript: راه ورود نداشته باشند.
 */
function sanitizeHtml(value) {
  const cleaned = stripUnsafeChars(value, false)
    .replace(
      /<(script|style|iframe|object|embed|form|svg|math|template|link|meta|base)\b[\s\S]*?<\/\1\s*>/gi,
      ''
    )
    .replace(/<!--[\s\S]*?-->/g, '');

  const parts = cleaned.split(/(<\/?[a-zA-Z][^>]*>)/g);
  const out = [];

  for (const part of parts) {
    if (!part) continue;

    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)[^>]*>$/.exec(part);
    if (tag) {
      const name = tag[2].toLowerCase();
      if (ALLOWED_TAGS.indexOf(name) === -1) continue; // تگ حذف، متن داخلش می‌ماند
      out.push(tag[1] ? '</' + name + '>' : '<' + name + '>');
      continue;
    }

    out.push(escapeText(part));
  }

  return out.join('').trim();
}

/* -----------------------------------------------------------------------------
 * اعمال پاک‌سازی روی همهٔ فیلدهای متنی
 * -------------------------------------------------------------------------- */

const TITLE_FIELDS = ['title_fa', 'title_en', 'title_ar'];
const SUMMARY_FIELDS = ['summary_fa', 'summary_en', 'summary_ar'];
const BODY_FIELDS = ['body_fa', 'body_en', 'body_ar'];

for (const field of TITLE_FIELDS) {
  draft[field] = stripUnsafeChars(draft[field], true);
}
for (const field of SUMMARY_FIELDS) {
  draft[field] = stripUnsafeChars(draft[field], true);
}
for (const field of BODY_FIELDS) {
  draft[field] = sanitizeHtml(draft[field]);
}
draft.slug = stripUnsafeChars(draft.slug, true)
  .toLowerCase()
  .replace(/[^a-z0-9-]/g, '')
  .replace(/-+/g, '-');

if (Array.isArray(draft.tags)) {
  draft.tags = draft.tags
    .map(function (tag) {
      return stripUnsafeChars(tag, true);
    })
    .filter(function (tag) {
      return tag.length > 0;
    })
    .slice(0, 6);
} else {
  draft.tags = [];
}

/* -----------------------------------------------------------------------------
 * اعتبارسنجی
 * -------------------------------------------------------------------------- */

// slug عمداً در فهرست الزامی نیست: اگر مدل نامک فارسی برگرداند پس از پاک‌سازی
// خالی می‌شود، و گام ۶ در آن حالت نامک لاتین را از عنوان انگلیسی می‌سازد.
// الزام‌کردنش باعث می‌شد مقالهٔ کاملاً سالم به‌خاطر نامک رد شود.
const required = [
  'title_fa', 'summary_fa', 'body_fa',
  'title_en', 'summary_en', 'body_en',
  'title_ar', 'summary_ar', 'body_ar',
];

const missing = required.filter(function (key) {
  return !draft[key] || String(draft[key]).trim() === '';
});

if (missing.length) {
  throw new Error('فیلدهای ناقص در پاسخ مدل (پس از پاک‌سازی): ' + missing.join(', '));
}

return [
  {
    json: {
      draft: draft,
      usage: response.usage || {},
      model: response.model || '',
    },
  },
];