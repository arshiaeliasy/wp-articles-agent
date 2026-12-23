/* =============================================================================
 * گام ۶ — ساخت درخواست‌های انتشار (یک درخواست برای هر زبان)
 *
 * این گام عمداً «آداپتور» است: خروجی‌اش یک شیء request ساده است
 * (url / method / headers / body) و گرهٔ HTTP فقط آن را می‌فرستد.
 * برای وصل‌کردن به یک CMS اختصاصی، فقط همین گام عوض می‌شود.
 * ========================================================================== */

const staticData = $getWorkflowStaticData('global');

const FALLBACK_CONFIG = {
  siteUrl: 'https://example.com',
  wpPostsEndpoint: '/wp-json/wp/v2/posts',
  publishStatus: 'publish',
  multilingualPlugin: 'none',
  languages: ['fa', 'en', 'ar'],
  slugLanguageSuffix: { fa: '', en: '-en', ar: '-ar' },
};

const CONFIG = staticData.config || FALLBACK_CONFIG;

const record = $input.first().json.record;
if (!record || !record.draft) {
  throw new Error('پیش‌نویس متناظر با این توکن پیدا نشد؛ انتشار متوقف شد.');
}

const draft = record.draft;

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    // خط تیره در ابتدا/انتها نامک نامعتبر می‌سازد (مثلاً عنوان «!!!» یا «---»)
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

let baseSlug = slugify(draft.slug || draft.title_en);
if (!/^[a-z0-9][a-z0-9-]*$/.test(baseSlug)) {
  baseSlug = 'article-' + Date.now().toString(36);
}

const perLanguage = {
  fa: { title: draft.title_fa, content: draft.body_fa, excerpt: draft.summary_fa },
  en: { title: draft.title_en, content: draft.body_en, excerpt: draft.summary_en },
  ar: { title: draft.title_ar, content: draft.body_ar, excerpt: draft.summary_ar },
};

const endpoint = String(CONFIG.siteUrl).replace(/\/$/, '') + (CONFIG.wpPostsEndpoint || '/wp-json/wp/v2/posts');

// در تلاش دوباره پس از خطای جزئی، زبان‌هایی که قبلاً منتشر شده‌اند دوباره فرستاده
// نمی‌شوند؛ وگرنه روی سایت پست تکراری ساخته می‌شد.
const alreadyPublished = Array.isArray(record.published)
  ? record.published.map(function (item) {
      return item.language;
    })
  : [];

const pendingLanguages = CONFIG.languages.filter(function (lang) {
  return alreadyPublished.indexOf(lang) === -1;
});

if (!pendingLanguages.length) {
  throw new Error('همهٔ زبان‌ها قبلاً منتشر شده‌اند؛ چیزی برای انتشار نمانده است.');
}

return pendingLanguages.map(function (lang) {
  const parts = perLanguage[lang];
  // هم عنوان و هم متن لازم است؛ بررسی فقط یکی از آن‌ها باعث می‌شد پست خالی
  // روی سایت منتشر شود.
  if (!parts || !parts.title || !parts.content) {
    throw new Error('محتوای زبان «' + lang + '» در پیش‌نویس ناقص است (عنوان یا متن خالی).');
  }

  // نکته: نمی‌توان از `||` استفاده کرد. مقدار fa عمداً رشتهٔ خالی است تا نامک
  // فارسی بدون پسوند بماند، ولی '' در جاوااسکریپت falsy است و `'' || '-fa'`
  // به '-fa' می‌رسد. پس فقط undefined و null را جانشین می‌کنیم.
  const suffixMap = CONFIG.slugLanguageSuffix || {};
  const suffix =
    suffixMap[lang] === undefined || suffixMap[lang] === null ? '-' + lang : suffixMap[lang];

  const body = {
    title: parts.title,
    content: parts.content,
    excerpt: parts.excerpt,
    slug: baseSlug + suffix,
    status: CONFIG.publishStatus,
  };

  // نکته: وردپرس در REST API برای tags شناسهٔ عددی می‌خواهد نه نام.
  // اگر بستهٔ افزودنی «ساخت خودکار برچسب» فعال شود، اینجا tags ست می‌شود.
  // body.tags = draft.tag_ids;

  // در وردپرس چندزبانه، اگر Polylang نصب باشد همین یک فیلد کافی است.
  if (CONFIG.multilingualPlugin === 'polylang') {
    body.lang = lang;
  }

  return {
    json: {
      config: CONFIG,
      language: lang,
      token: record.token,
      request: {
        url: endpoint,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
      },
    },
  };
});
