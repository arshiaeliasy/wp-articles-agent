/* =============================================================================
 * گام ۵ — خواندن تصمیم کارفرما از لینک ایمیل
 *
 * ماشین وضعیت پیش‌نویس:
 *
 *   pending ──(approve)──▶ publishing ──▶ published | partially_published
 *      │                        │
 *      │                        └─ اگر اجرا وسط کار از بین برود، قفل «publishing»
 *      │                           بعد از ۱۰ دقیقه کهنه می‌شود و تلاش دوباره آزاد است.
 *      │
 *      └──(reject)──▶ rejected
 *      └──(مهلت تمام شود)──▶ expired
 *
 * خروجی این گام یکی از این مقادیر را در فیلد decision می‌گذارد:
 *   approve  → انتشار (یا ادامهٔ انتشار ناتمام)
 *   reject   → رد
 *   already  → قبلاً انجام شده یا همین حالا در جریان است
 *   invalid  → توکن نامعتبر، منقضی یا ورودی خراب
 * ========================================================================== */

const staticData = $getWorkflowStaticData('global');

// این نسخهٔ پیش‌فرض فقط برای حالتی است که فلو دستی و بدون اجرای قبلی تست شود.
const FALLBACK_CONFIG = {
  adminEmail: 'you@example.com',
  fromEmail: 'agent@example.com',
  publicBaseUrl: 'https://n8n.example.com',
  siteUrl: 'https://example.com',
  wpPostsEndpoint: '/wp-json/wp/v2/posts',
  publishStatus: 'publish',
  multilingualPlugin: 'none',
  languages: ['fa', 'en', 'ar'],
  slugLanguageSuffix: { fa: '', en: '-en', ar: '-ar' },
};

// قفل انتشار: اگر اجرایی وسط انتشار از بین برود، بعد از این مدت می‌توان دوباره تلاش کرد.
const PUBLISHING_LEASE_MS = 10 * 60 * 1000;

const CONFIG = staticData.config || FALLBACK_CONFIG;

const incoming = $input.first().json || {};
// هم درخواست GET (query در آدرس) و هم فرم POST (body) پشتیبانی می‌شود.
const query = Object.assign({}, incoming.body || {}, incoming.query || {});

const token = String(query.token || '').trim();
const action = String(query.action || 'approve').trim().toLowerCase();

const drafts = staticData.drafts || {};
const record = drafts[token];

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ایمیل اطلاع وضعیت برای حالت‌هایی که انتشار انجام نمی‌شود:
// رد شدن، لینک منقضی، توکن نامعتبر، کلیک دوباره یا انتشار در جریان.
function respond(payload) {
  const title = record && record.draft ? record.draft.title_fa : '';
  const message = payload.message || '';

  const html = [
    '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.9;color:#222222;max-width:640px;">',
    '<h2 style="margin:0 0 10px;">وضعیت مقاله</h2>',
    title ? '<p style="margin:0 0 8px;">عنوان: <strong>' + escapeHtml(title) + '</strong></p>' : '',
    '<p style="margin:0 0 8px;">' + escapeHtml(message) + '</p>',
    '<p style="color:#888888;font-size:13px;">اگر می‌خواهید مقاله منتشر شود، نسخهٔ اصلاح‌شده را دوباره برای ایجنت بفرستید.</p>',
    '</div>',
  ].join('\n');

  return [
    {
      json: Object.assign(
        {
          config: CONFIG,
          token: token,
          title: title,
          record: record || null,
          subject: 'وضعیت مقاله: ' + (title || 'بدون عنوان'),
          html: html,
        },
        payload
      ),
    },
  ];
}

if (!token) {
  return respond({ ok: false, decision: 'invalid', message: 'توکن در لینک وجود ندارد.' });
}

if (!record) {
  return respond({
    ok: false,
    decision: 'invalid',
    message: 'این لینک معتبر نیست، یا پیش‌نویس مربوط به آن پاک شده است.',
  });
}

if (action !== 'approve' && action !== 'reject') {
  return respond({ ok: false, decision: 'invalid', message: 'مقدار action در لینک نامعتبر است.' });
}

// --- وضعیت‌های پایانی -------------------------------------------------------
if (record.status === 'published') {
  return respond({ ok: true, decision: 'already', message: 'این مقاله قبلاً منتشر شده است.' });
}

if (record.status === 'rejected') {
  return respond({ ok: true, decision: 'already', message: 'این مقاله قبلاً رد شده است.' });
}

// بدون این بررسی، کلیک دوم روی یک لینک منقضی از فیلتر مهلت رد می‌شد
// (چون وضعیت دیگر pending نیست) و مقاله منتشر می‌شد.
if (record.status === 'expired') {
  return respond({
    ok: false,
    decision: 'invalid',
    message: 'مهلت این لینک تمام شده است. لطفاً درخواست تأیید را دوباره ارسال کنید.',
  });
}

// --- مهلت لینک --------------------------------------------------------------
// انقضا فقط تا وقتی معنا دارد که هنوز تأییدی گرفته نشده باشد. اگر کارفرما یک‌بار
// تأیید کرده و انتشار نیمه‌کاره مانده، مهلت لینک نباید جلوی ادامهٔ کار را بگیرد.
if (record.status === 'pending' && Date.now() > record.expiresAt) {
  record.status = 'expired';
  return respond({
    ok: false,
    decision: 'invalid',
    message: 'مهلت این لینک تمام شده است. لطفاً درخواست تأیید را دوباره ارسال کنید.',
  });
}

// --- قفل انتشار --------------------------------------------------------------
if (record.status === 'publishing') {
  const age = Date.now() - (record.publishingSince || 0);
  if (age < PUBLISHING_LEASE_MS) {
    return respond({
      ok: true,
      decision: 'already',
      message: 'همین حالا در حال انتشار این مقاله هستیم؛ چند لحظه بعد نتیجه به ایمیل شما می‌رسد.',
    });
  }
  // قفل کهنه شده است: اجرای قبلی وسط انتشار از بین رفته. اجازهٔ تلاش دوباره می‌دهیم.
}

// --- رد ---------------------------------------------------------------------
if (action === 'reject') {
  record.status = 'rejected';
  record.decidedAt = record.decidedAt || Date.now();
  record.rejectedAt = Date.now();
  return respond({ ok: true, decision: 'reject', message: 'مقاله رد شد و روی سایت منتشر نشد.' });
}

// --- تأیید (یا ادامهٔ انتشار نیمه‌کاره) ---------------------------------------
const wasPartial = record.status === 'partially_published';
record.status = 'publishing';
record.publishingSince = Date.now();
record.decidedAt = record.decidedAt || Date.now();

return respond({
  ok: true,
  decision: 'approve',
  message: wasPartial
    ? 'ادامهٔ انتشار آغاز شد؛ فقط زبان‌هایی که قبلاً منتشر نشده بودند دوباره فرستاده می‌شوند.'
    : 'تأیید شد؛ نسخه‌های سه‌زبانه در حال انتشار روی سایت هستند و نتیجهٔ نهایی به ایمیل شما ارسال می‌شود.',
});
