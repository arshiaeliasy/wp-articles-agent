/* =============================================================================
 * گام ۵-الف — صفحهٔ تأیید دو مرحله‌ای
 *
 * چرا این صفحه وجود دارد:
 * لینک داخل ایمیل یک درخواست GET است، و اسکنرهای امنیتی ایمیل (مثل
 * Microsoft Defender Safe Links یا پیش‌نمایش لینک برخی کلاینت‌ها) هر لینک را
 * خودشان باز می‌کنند. اگر همان لینک مقاله را منتشر کند، مقاله می‌تواند
 * «بدون کلیک کارفرما» منتشر شود — دقیقاً خلاف خواستهٔ اصلی پروژه.
 *
 * راه‌حل: لینک ایمیل فقط این صفحه را نشان می‌دهد و هیچ وضعیتی را عوض نمی‌کند.
 * انتشار فقط با کلیک روی دکمهٔ همین صفحه انجام می‌شود که به وب‌هوک
 * /webhook/article-agent/confirm می‌رود. اسکنر، دکمه را نمی‌زند.
 *
 * (اگر کارفرما یک‌کلیکی بودن را ترجیح داد، با requireConfirmationPage: false
 * در تنظیمات، لینک ایمیل مستقیم به همان /confirm می‌رود.)
 * ========================================================================== */

const staticData = $getWorkflowStaticData('global');

const FALLBACK_CONFIG = {
  publicBaseUrl: 'https://n8n.example.com',
};

const CONFIG = staticData.config || FALLBACK_CONFIG;

const incoming = $input.first().json || {};
const query = incoming.query || {};

const token = String(query.token || '').trim();
const requested = String(query.action || '').trim().toLowerCase();
const action = requested === 'reject' ? 'reject' : 'approve';

const record = token && staticData.drafts ? staticData.drafts[token] : null;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STATUS_LABELS = {
  pending: 'در انتظار تأیید',
  publishing: 'در حال انتشار',
  published: 'منتشر شده',
  partially_published: 'انتشار نیمه‌کاره',
  rejected: 'رد شده',
  expired: 'مهلت تمام شده',
};

const base = String(CONFIG.publicBaseUrl || '').replace(/\/$/, '');
const confirmUrl =
  base +
  '/webhook/article-agent/confirm?token=' +
  encodeURIComponent(token) +
  '&action=' +
  action;

let heading = 'تأیید انتشار مقاله';
let content = '';

if (!token) {
  heading = 'لینک نامعتبر';
  content = '<p>این لینک توکن تأیید ندارد. لطفاً از لینک داخل ایمیل استفاده کنید.</p>';
} else if (!record) {
  heading = 'لینک نامعتبر';
  content =
    '<p>این لینک معتبر نیست، یا پیش‌نویس مربوط به آن پاک شده است.</p>';
} else if (record.status !== 'pending' && record.status !== 'partially_published') {
  // وضعیت‌های پایانی: اینجا هیچ دکمه‌ای نشان نمی‌دهیم تا کلیک گمراه‌کننده نباشد.
  const label = STATUS_LABELS[record.status] || record.status;
  heading = 'این مقاله دیگر در انتظار تأیید نیست';
  content =
    '<p>وضعیت فعلی این مقاله: <strong>' +
    escapeHtml(label) +
    '</strong></p>' +
    (record.draft && record.draft.title_fa
      ? '<p style="color:#666">عنوان: ' + escapeHtml(record.draft.title_fa) + '</p>'
      : '');
} else {
  const articleTitle = record.draft && record.draft.title_fa ? record.draft.title_fa : '';
  heading = action === 'reject' ? 'رد این مقاله' : 'تأیید و انتشار این مقاله';
  const buttonLabel =
    action === 'reject' ? 'بله، این مقاله را رد کن' : 'بله، تأیید و انتشار';
  const buttonColor = action === 'reject' ? '#c53030' : '#1f9d55';

  content =
    (articleTitle
      ? '<p style="margin:0 0 6px;">عنوان: <strong>' + escapeHtml(articleTitle) + '</strong></p>'
      : '') +
    '<p style="color:#666;margin:0 0 24px;">' +
    (action === 'reject'
      ? 'با کلیک روی دکمهٔ زیر، این مقاله منتشر نمی‌شود.'
      : 'با کلیک روی دکمهٔ زیر، نسخه‌های فارسی، انگلیسی و عربی منتشر می‌شوند.') +
    '</p>' +
    '<p style="margin:0 0 20px;"><a href="' +
    escapeHtml(confirmUrl) +
    '" style="display:inline-block;padding:14px 28px;border-radius:8px;background:' +
    buttonColor +
    ';color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;">' +
    buttonLabel +
    '</a></p>' +
    '<p style="color:#999;font-size:13px;">تا وقتی روی دکمه کلیک نکنید، هیچ چیزی روی سایت تغییر نمی‌کند. ' +
    'این صفحه فقط برای مطمئن‌شدن از تصمیم شماست و باز شدن خودکار آن توسط برنامه‌های بررسی لینک، مقاله را منتشر نمی‌کند.</p>';
}

const html =
  '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<meta name="robots" content="noindex,nofollow">' +
  '<title>' +
  escapeHtml(heading) +
  '</title></head>' +
  '<body style="font-family:Tahoma,Arial,sans-serif;line-height:2;color:#222;padding:40px 20px;text-align:center">' +
  '<div style="max-width:520px;margin:0 auto">' +
  '<h2 style="margin:0 0 18px">' +
  escapeHtml(heading) +
  '</h2>' +
  content +
  '</div></body></html>';

return [{ json: { config: CONFIG, token: token, action: action, html: html } }];