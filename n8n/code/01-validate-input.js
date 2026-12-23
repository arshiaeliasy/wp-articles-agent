/* =============================================================================
 * گام ۱ — اعتبارسنجی ورودی و بارگذاری تنظیمات
 *
 * همهٔ تنظیمات پروژه در همین بلوک CONFIG جمع شده است تا کارفرما بتواند بدون
 * دست‌زدن به منطق فلو، فقط این چند خط را ویرایش کند.
 * این تنظیمات در حافظهٔ پایدار فلو (workflow static data) ذخیره می‌شود و
 * گام‌های بعدی همان را می‌خوانند؛ پس تنها منبع حقیقت اینجاست.
 * ========================================================================== */

const CONFIG = {
  // --- مدل زبانی -----------------------------------------------------------
  // آدرس و نام مدل. کلید API در Credential ذخیره می‌شود، نه اینجا.
  llmBaseUrl: 'https://openrouter.ai/api/v1',
  llmModel: 'google/gemini-2.0-flash-001',
  llmMaxChars: 12000, // سقف طول مقاله؛ بالاتر از این باید chunking اضافه شود

  // --- ایمیل ---------------------------------------------------------------
  adminEmail: 'you@example.com', // ایمیل کارفرما برای دریافت درخواست تأیید
  fromEmail: 'agent@example.com',

  // --- سایت ----------------------------------------------------------------
  publicBaseUrl: 'https://n8n.example.com', // آدرس عمومی n8n، برای ساخت لینک تأیید
  siteUrl: 'https://example.com',
  wpPostsEndpoint: '/wp-json/wp/v2/posts',
  publishStatus: 'publish', // publish | draft — اگر می‌خواهید بعد از تأیید هم پیش‌نویس بماند: draft
  multilingualPlugin: 'none', // none | polylang | wpml

  // --- محافظت از وب‌هوک ------------------------------------------------------
  // اگر این مقدار پر شود، هر درخواست ثبت مقاله باید هدر x-agent-key با همان
  // مقدار داشته باشد. بدون آن، هر کسی که آدرس وب‌هوک را بداند می‌تواند برای
  // کارفرما ایمیل تأیید بفرستد و هزینهٔ مدل ایجاد کند.
  // پیش‌فرض خالی = محافظت خاموش. قبل از تحویل نهایی حتماً پرش کنید.
  submitApiKey: '',

  // --- چرخهٔ تأیید ---------------------------------------------------------
  tokenTtlHours: 72,
  draftRetentionDays: 30,
  // true = لینک ایمیل اول صفحهٔ تأیید را باز می‌کند و انتشار با کلیک دوم انجام
  // می‌شود (ضد اسکنرهای امنیتی ایمیل). false = یک‌کلیکی، برای وقتی که
  // کارفرما سرعت را به این محافظت ترجیح می‌دهد.
  requireConfirmationPage: true,

  // --- زبان‌ها --------------------------------------------------------------
  languages: ['fa', 'en', 'ar'],
  slugLanguageSuffix: { fa: '', en: '-en', ar: '-ar' },
};

const staticData = $getWorkflowStaticData('global');
staticData.config = CONFIG;

const out = [];

for (const item of $input.all()) {
  const payload = item.json || {};
  const body = payload.body || payload;

  const content = String(body.content || body.article || '').trim();
  const sourceUrl = String(body.source_url || body.url || '').trim();
  const titleHint = String(body.title || '').trim();
  const imageUrl = String(body.image_url || body.featured_image || '').trim();
  const category = String(body.category || '').trim();

  if (CONFIG.submitApiKey) {
    const headers = payload.headers || {};
    const provided = String(headers['x-agent-key'] || headers['X-Agent-Key'] || '');
    if (provided !== CONFIG.submitApiKey) {
      throw new Error('دسترسی رد شد: هدر x-agent-key نامعتبر یا غایب است.');
    }
  }

  if (!content && !sourceUrl) {
    throw new Error('ورودی نامعتبر: یکی از فیلدهای content یا source_url الزامی است.');
  }

  // در نسخهٔ پایه، متن مقاله باید مستقیماً فرستاده شود. استخراج خودکار متن از
  // لینک، گام جداگانه‌ای است که در نسخهٔ کامل اضافه می‌شود.
  if (!content) {
    throw new Error(
      'دریافت خودکار متن از لینک در نسخهٔ پایه فعال نیست. لطفاً متن مقاله را در فیلد content بفرستید. ' +
        '(گام «استخراج متن از URL» به‌عنوان قابلیت جداگانه قابل افزودن است.)'
    );
  }

  if (content.length > CONFIG.llmMaxChars) {
    throw new Error(
      'متن مقاله ' +
        content.length +
        ' کاراکتر است و از سقف ' +
        CONFIG.llmMaxChars +
        ' کاراکتر بیشتر است. برای مقاله‌های بلند باید گام «تکه‌تکه کردن» (chunking) فعال شود.'
    );
  }

  out.push({
    json: {
      config: CONFIG,
      request_id: 'req_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      received_at: new Date().toISOString(),
      article: {
        title: titleHint,
        content,
        source_url: sourceUrl,
        image_url: imageUrl,
        category,
      },
    },
  });
}

return out;
