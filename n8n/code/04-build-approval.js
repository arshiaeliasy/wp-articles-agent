/* =============================================================================
 * گام ۴ — ساخت توکن تأیید و ایمیل درخواست انتشار
 *
 * چرا لینک و نه «پاسخ ایمیل با بله»؟
 * پارس کردن متن آزادِ پاسخ ایمیل شکننده است (پاسخ خودکار مرخصی، «باشه ولی...»،
 * نقل‌قول‌های تودرتو). لینک یک‌بارمصرف رفتار قطعی دارد. پارس پاسخ ایمیل
 * می‌تواند به‌عنوان کانال دوم و اختیاری اضافه شود.
 * ========================================================================== */

const staticData = $getWorkflowStaticData('global');
const CONFIG = staticData.config;

if (!CONFIG) {
  throw new Error('تنظیمات پیدا نشد. اجرای فلو باید از وب‌هوک «Article in» شروع شود.');
}

const parsed = $input.first().json;
const draft = parsed.draft;

function randomToken(length) {
  // بدون require('crypto') نوشته شده تا فلو با تنظیمات امنیتی پیش‌فرض n8n هم کار کند
  // (n8n به‌صورت پیش‌فرض ماژول‌های داخلی Node را در Code node مسدود می‌کند).
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < length; i++) {
    token += chars[Math.floor(Math.random() * chars.length)];
  }
  return token;
}

const token = randomToken(40);
const now = Date.now();
const expiresAt = now + CONFIG.tokenTtlHours * 3600 * 1000;

staticData.drafts = staticData.drafts || {};

// پاک‌سازی پیش‌نویس‌های قدیمی تا حافظهٔ فلو بی‌نهایت رشد نکند.
// در نسخهٔ سنگین‌تر، این مخزن به Redis یا Postgres منتقل می‌شود.
const retentionMs = CONFIG.draftRetentionDays * 24 * 3600 * 1000;
Object.keys(staticData.drafts).forEach(function (key) {
  const rec = staticData.drafts[key];
  if (rec && now - rec.createdAt > retentionMs) {
    delete staticData.drafts[key];
  }
});

staticData.drafts[token] = {
  token: token,
  createdAt: now,
  expiresAt: expiresAt,
  status: 'pending',
  model: parsed.model,
  usage: parsed.usage,
  draft: draft,
};

const base = String(CONFIG.publicBaseUrl).replace(/\/$/, '');

// لینک ایمیل به‌صورت پیش‌فرض صفحهٔ تأیید را باز می‌کند، نه انتشار را؛ چون
// اسکنرهای امنیتی ایمیل هر لینک GET را خودشان باز می‌کنند. با
// requireConfirmationPage: false لینک مستقیم همان لحظه منتشر می‌کند.
const decisionPath =
  CONFIG.requireConfirmationPage === false
    ? '/webhook/article-agent/confirm'
    : '/webhook/article-agent/decision';

const decisionUrl = function (action) {
  return base + decisionPath + '?token=' + token + '&action=' + action;
};

const approvalUrl = decisionUrl('approve');
const rejectionUrl = decisionUrl('reject');

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// اعداد لاتین در متن فارسی ناهمخوان دیده می‌شوند؛ عدد را با رقم فارسی نشان می‌دهیم.
function faDigits(value) {
  const digits = '۰۱۲۳۴۵۶۷۸۹';
  return String(value).replace(/[0-9]/g, function (digit) {
    return digits[Number(digit)];
  });
}

function button(url, label, background) {
  return (
    '<a href="' + url + '" style="display:inline-block;padding:12px 22px;margin:0 6px 8px 0;' +
    'border-radius:6px;background:' + background + ';color:#ffffff;text-decoration:none;' +
    'font-weight:bold;font-family:Tahoma,Arial,sans-serif;">' + label + '</a>'
  );
}

const subject = 'تأیید انتشار مقاله: ' + draft.title_fa;

const html = [
  '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.9;color:#222222;max-width:640px;">',
  '<h2 style="margin:0 0 6px;">پیش‌نویس مقاله آمادهٔ تأیید است</h2>',
  '<p style="color:#666666;margin:0 0 18px;">عنوان فارسی: <strong>' + escapeHtml(draft.title_fa) + '</strong></p>',
  '<p style="margin:0 0 10px;"><strong>خلاصه:</strong><br>' + escapeHtml(draft.summary_fa) + '</p>',
  '<p style="margin:0 0 18px;color:#666666;">',
  'عنوان انگلیسی: ' + escapeHtml(draft.title_en) + '<br>',
  'عنوان عربی: ' + escapeHtml(draft.title_ar),
  '</p>',
  '<p style="margin:26px 0 10px;">',
  button(approvalUrl, 'تأیید و انتشار روی سایت', '#1f9d55'),
  button(rejectionUrl, 'رد این مقاله', '#c53030'),
  '</p>',
  '<p style="color:#888888;font-size:13px;">این لینک تا ' + faDigits(CONFIG.tokenTtlHours) + ' ساعت معتبر است و فقط یک‌بار اثر می‌کند. ' +
    (CONFIG.requireConfirmationPage === false
      ? ''
      : 'پس از کلیک، یک صفحهٔ تأیید باز می‌شود و انتشار فقط با کلیک دوم انجام می‌شود. ') +
    'برای ویرایش متن، ابتدا «رد» را بزنید و نسخهٔ اصلاح‌شده را دوباره بفرستید.</p>',
  '<p style="color:#bbbbbb;font-size:12px;">شناسهٔ پیش‌نویس: ' + token + '</p>',
  '</div>',
].join('\n');

return [
  {
    json: {
      config: CONFIG,
      token: token,
      expiresAt: expiresAt,
      approveUrl: approvalUrl,
      rejectUrl: rejectionUrl,
      subject: subject,
      html: html,
    },
  },
];
