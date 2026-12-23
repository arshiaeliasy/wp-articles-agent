/* =============================================================================
 * گام ۷ — جمع‌بندی نتیجهٔ انتشار و ساخت ایمیل اطلاع‌رسانی
 *
 * گرهٔ HTTP برای هر زبان یک‌بار اجرا می‌شود. اینجا خروجی‌ها با درخواست‌های
 * متناظرشان جفت می‌شوند (ترتیب اجرا حفظ می‌شود) تا بدانیم کدام زبان منتشر شد.
 *
 * دو حالت را باید درست مدیریت کند:
 *   ۱. انتشار کامل → وضعیت published
 *   ۲. خطای یک زبان → وضعیت partially_published، و کلید اجازهٔ «تلاش دوباره»
 *      که در آن صورت فقط زبان‌های ناموفق دوباره فرستاده می‌شوند و فهرست
 *      انتشارهای قبلی باید حفظ (ادغام) شود، نه بازنویسی.
 * ========================================================================== */

const staticData = $getWorkflowStaticData('global');

const FALLBACK_CONFIG = {
  adminEmail: 'you@example.com',
  fromEmail: 'agent@example.com',
  siteUrl: 'https://example.com',
};

const CONFIG = staticData.config || FALLBACK_CONFIG;

const requests = $('Code · Build WP payloads').all();
const responses = $input.all();

const publishedNow = [];
const failed = [];

for (let i = 0; i < responses.length; i++) {
  const response = responses[i].json || {};
  const request = requests[i] ? requests[i].json : {};
  const lang = request.language || 'lang_' + i;
  const wanted = request.request && request.request.body ? request.request.body : {};

  if (response.id) {
    publishedNow.push({
      language: lang,
      id: response.id,
      title: wanted.title || response.title || '',
      link: response.link || '',
      status: response.status || '',
    });
  } else {
    failed.push({ language: lang, response: response });
  }
}

const token = requests.length && requests[0].json ? requests[0].json.token : null;
const record = token && staticData.drafts ? staticData.drafts[token] : null;

// ادغام با انتشارهای قبلی: در تلاش دوباره، فهرست قبلی نباید از دست برود.
const merged =
  record && Array.isArray(record.published) ? record.published.slice() : [];
for (const item of publishedNow) {
  const existing = merged.findIndex(function (entry) {
    return entry.language === item.language;
  });
  if (existing === -1) {
    merged.push(item);
  } else {
    merged[existing] = item;
  }
}

if (record) {
  record.published = merged;
  record.status = failed.length ? 'partially_published' : 'published';
  record.publishedAt = Date.now();
  if (!failed.length) {
    record.completedAt = Date.now();
  }
}

const title = record && record.draft ? record.draft.title_fa : '';

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// اعداد لاتین در متن فارسی ناهمخوان دیده می‌شوند.
function faDigits(value) {
  const digits = '۰۱۲۳۴۵۶۷۸۹';
  return String(value).replace(/[0-9]/g, function (digit) {
    return digits[Number(digit)];
  });
}

const rows = merged
  .map(function (item) {
    const link = item.link
      ? '<a href="' + item.link + '">' + escapeHtml(item.link) + '</a>'
      : '(بدون لینک)';
    return '<li>' + String(item.language).toUpperCase() + ' — شناسهٔ ' + item.id + ' — ' + link + '</li>';
  })
  .join('');

const subject = failed.length
  ? 'انتشار مقاله با خطا مواجه شد: ' + title
  : 'مقاله منتشر شد: ' + title;

const html = [
  '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.9;color:#222222;max-width:640px;">',
  failed.length
    ? '<h2 style="margin:0 0 10px;color:#c53030;">انتشار کامل نشد</h2>'
    : '<h2 style="margin:0 0 10px;color:#1f9d55;">مقاله منتشر شد</h2>',
  '<p style="margin:0 0 12px;">عنوان: <strong>' + escapeHtml(title) + '</strong></p>',
  '<p style="margin:0 0 12px;">در این اجرا ' +
    faDigits(publishedNow.length) +
    ' زبان منتشر شد؛ در مجموع ' +
    faDigits(merged.length) +
    ' زبان روی سایت منتشر است.</p>',
  merged.length ? '<ul style="margin:0 0 12px;">' + rows + '</ul>' : '',
  failed.length
    ? '<p style="color:#c53030;">انتشار این زبان‌ها ناموفق بود: ' +
      escapeHtml(
        failed
          .map(function (entry) {
            return entry.language;
          })
          .join(', ')
      ) +
      '</p><p style="color:#666666;">می‌توانید روی همان لینک تأیید دوباره کلیک کنید؛ فقط زبان‌های ناموفق دوباره فرستاده می‌شوند و پست‌های موجود دست نمی‌خورند.</p>'
    : '',
  '</div>',
].join('\n');

return [
  {
    json: {
      config: CONFIG,
      token: token,
      subject: subject,
      html: html,
      published: merged,
      publishedNow: publishedNow,
      failed: failed,
      message: failed.length
        ? 'انتشار کامل نشد؛ برای ' + faDigits(failed.length) + ' زبان خطا داشتیم. جزئیات به ایمیل شما ارسال شد.'
        : 'مقاله با موفقیت در ' + faDigits(merged.length) + ' زبان منتشر شد.',
    },
  },
];