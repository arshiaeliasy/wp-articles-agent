#!/usr/bin/env node
/* =============================================================================
 * تست واحد منطق گره‌های Code
 *
 * هر تست، رشتهٔ jsCode داخل فایل واقعی ورک‌فلو را با یک شبیه‌ساز کوچک
 * ($input / $ / $getWorkflowStaticData) اجرا می‌کند و ورودی‌های خصمانه
 * (ناقص، بلند، خراب، تکراری، منقضی) را می‌آزماید.
 *
 * اجرا:
 *   node tools/unit-checks.mjs
 * ========================================================================== */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WORKFLOW_FILE = path.join(ROOT, 'n8n', 'articles-agent.workflow.json');

const workflow = JSON.parse(fs.readFileSync(WORKFLOW_FILE, 'utf8'));

let checks = 0;
let failures = 0;
const lines = [];

function ok(condition, label, detail) {
  checks += 1;
  if (condition) {
    lines.push('  ✓ ' + label);
  } else {
    failures += 1;
    lines.push('  ✗ ' + label + (detail ? ' — ' + detail : ''));
  }
}

function eq(actual, expected, label) {
  ok(
    JSON.stringify(actual) === JSON.stringify(expected),
    label,
    'انتظار ' + JSON.stringify(expected) + ' ولی ' + JSON.stringify(actual)
  );
}

function throwsWith(fn, pattern, label) {
  try {
    fn();
    ok(false, label, 'انتظار خطا بود ولی هیچ خطایی رخ نداد');
  } catch (error) {
    ok(new RegExp(pattern).test(String(error.message)), label, 'پیام خطا: ' + error.message);
  }
}

function codeOf(nodeName) {
  const node = workflow.nodes.find((candidate) => candidate.name === nodeName);
  if (!node || !node.parameters || typeof node.parameters.jsCode !== 'string') {
    throw new Error('گرهٔ Code پیدا نشد: ' + nodeName);
  }
  return node.parameters.jsCode;
}

const SNIPPETS = {
  validate: codeOf('Code · Validate input'),
  prompt: codeOf('Code · Build prompt'),
  parse: codeOf('Code · Parse LLM'),
  approval: codeOf('Code · Build approval email'),
  decision: codeOf('Code · Resolve decision'),
  confirmPage: codeOf('Code · Build confirmation page'),
  payloads: codeOf('Code · Build WP payloads'),
  collect: codeOf('Code · Collect results'),
};

/**
 * اجرای یک گره با شبیه‌سازی محیط n8n.
 * `nodes` برای پاسخ‌دادن به $('نام گره') استفاده می‌شود.
 */
function runNode(source, items, staticData, nodes = {}) {
  const inputApi = {
    all: () => items,
    first: () => items[0],
    last: () => items[items.length - 1],
    item: items[0],
  };
  const dollar = (name) => {
    if (!(name in nodes)) {
      throw new Error('گرهٔ «' + name + '» در این اجرا داده‌ای ندارد');
    }
    const output = nodes[name];
    return {
      all: () => output,
      first: () => output[0],
      last: () => output[output.length - 1],
      isExecuted: () => true,
    };
  };
  const fn = new Function('$input', '$getWorkflowStaticData', '$', source);
  return fn(inputApi, (scope) => {
    if (scope !== 'global') throw new Error('scope نامعتبر: ' + scope);
    return staticData;
  }, dollar);
}

function section(title) {
  lines.push('');
  lines.push(title);
}

const ARTICLE = {
  title: 'رشد نیروگاه‌های خورشیدی در مازندران',
  content: 'ظرفیت نصب‌شدهٔ نیروگاه‌های خورشیدی مازندران به ۴۲ مگاوات رسیده است. این رشد ۳۸ درصدی است.',
  source_url: '',
  image_url: '',
  category: 'انرژی',
};

function draftFixture(overrides = {}) {
  return Object.assign(
    {
      title_fa: 'رشد نیروگاه‌های خورشیدی مازندران',
      summary_fa: 'خلاصهٔ فارسی.',
      body_fa: '<p>متن فارسی</p>',
      title_en: 'Mazandaran solar power capacity grows 38 percent',
      summary_en: 'English summary.',
      body_en: '<p>English body</p>',
      title_ar: 'نمو قدرة محطات الطاقة الشمسية في مازندران',
      summary_ar: 'ملخص عربي.',
      body_ar: '<p>نص عربي</p>',
      slug: 'mazandaran-solar-power-growth',
      tags: ['solar', 'mazandaran', 'energy'],
    },
    overrides
  );
}

function configFixture(overrides = {}) {
  return Object.assign(
    {
      adminEmail: 'you@example.com',
      fromEmail: 'agent@example.com',
      publicBaseUrl: 'https://n8n.example.com',
      siteUrl: 'https://example.com',
      wpPostsEndpoint: '/wp-json/wp/v2/posts',
      publishStatus: 'publish',
      multilingualPlugin: 'none',
      tokenTtlHours: 72,
      draftRetentionDays: 30,
      languages: ['fa', 'en', 'ar'],
      slugLanguageSuffix: { fa: '', en: '-en', ar: '-ar' },
    },
    overrides
  );
}

/* =============================================================================
 * ۰۱ — اعتبارسنجی ورودی
 * ========================================================================== */

section('Code · Validate input');
{
  const staticData = {};
  const out = runNode(
    SNIPPETS.validate,
    [{ json: { body: ARTICLE } }],
    staticData
  );
  eq(out.length, 1, 'ورودی معتبر یک آیتم تولید می‌کند');
  ok(/^req_/.test(out[0].json.request_id), 'شناسهٔ درخواست با req_ شروع می‌شود');
  ok(Boolean(staticData.config), 'تنظیمات در حافظهٔ پایدار ذخیره می‌شود');
  eq(out[0].json.article.category, 'انرژی', 'دسته‌بندی حفظ می‌شود');
}
{
  throwsWith(
    () => runNode(SNIPPETS.validate, [{ json: { body: { title: 'x' } } }], {}),
    'ورودی نامعتبر',
    'بدون content و بدون source_url خطا می‌دهد'
  );
}
{
  throwsWith(
    () => runNode(SNIPPETS.validate, [{ json: { body: { source_url: 'https://example.com/a' } } }], {}),
    'لینک',
    'ورودی فقط-لینک صریحاً رد می‌شود'
  );
}
{
  const long = { content: 'x'.repeat(12001) };
  throwsWith(
    () => runNode(SNIPPETS.validate, [{ json: { body: long } }], {}),
    'سقف',
    'متن بیش از سقف کاراکتر رد می‌شود'
  );
}
{
  const withKey = runNode(SNIPPETS.validate, [{ json: { body: ARTICLE } }], {}).map((item) => {
    // کلید را از خود تنظیمات برمی‌داریم تا مطمئن شویم پیش‌فرض خالی است
    return item.json.config.submitApiKey;
  });
  eq(withKey[0], '', 'محافظت وب‌هوک به‌صورت پیش‌فرض خاموش است');
}
{
  // حالت روشن گارد: مقدار CONFIG را در متن همان نود جایگزین می‌کنیم
  const guarded = SNIPPETS.validate.replace("submitApiKey: ''", "submitApiKey: 'secret-key-123'");
  ok(guarded !== SNIPPETS.validate, 'متن گارد وب‌هوک برای تست پیدا شد');

  throwsWith(
    () => runNode(guarded, [{ json: { body: ARTICLE, headers: {} } }], {}),
    'x-agent-key',
    'با کلید تنظیم‌شده، درخواست بدون هدر رد می‌شود'
  );
  throwsWith(
    () => runNode(guarded, [{ json: { body: ARTICLE, headers: { 'x-agent-key': 'wrong' } } }], {}),
    'x-agent-key',
    'با کلید تنظیم‌شده، هدر اشتباه رد می‌شود'
  );
  const accepted = runNode(
    guarded,
    [{ json: { body: ARTICLE, headers: { 'x-agent-key': 'secret-key-123' } } }],
    {}
  );
  eq(accepted.length, 1, 'با کلید تنظیم‌شده و هدر درست، درخواست پذیرفته می‌شود');
}
{
  // قرارداد API: همهٔ فیلدها داخل body می‌آیند (n8n بدنهٔ درخواست را در body می‌گذارد)
  const out = runNode(
    SNIPPETS.validate,
    [{ json: { body: { content: 'متن کافی برای عبور از اعتبارسنجی.', title: 'تیتر' } } }],
    {}
  );
  eq(out[0].json.article.title, 'تیتر', 'عنوان از بدنه خوانده می‌شود');
}

/* =============================================================================
 * ۰۲ — ساخت پرامپت
 * ========================================================================== */

section('Code · Build prompt');
{
  const config = configFixture();
  const out = runNode(
    SNIPPETS.prompt,
    [{ json: { config, article: ARTICLE } }],
    {}
  );
  ok(Boolean(out[0].json.config), 'config در خروجی پاس داده می‌شود (رگرسیون باگ HTTP · LLM)');
  eq(out[0].json.config.llmModel, undefined, 'config همان آبجکت ورودی است');
  ok(/title_fa/.test(out[0].json.prompt.system), 'پرامپت سیستمی کلیدهای خروجی را می‌خواهد');
  ok(out[0].json.prompt.user.includes(ARTICLE.content), 'متن مقاله در پرامپت کاربر هست');
  ok(!/<\/script>/i.test(out[0].json.prompt.user), 'پرامپت خودش HTML تزریق نمی‌کند');
}

/* =============================================================================
 * ۰۳ — خواندن پاسخ مدل
 * ========================================================================== */

section('Code · Parse LLM');
function llmResponse(content) {
  return [{ json: { choices: [{ message: { content } }], usage: { total_tokens: 10 }, model: 'stub' } }];
}
{
  const out = runNode(SNIPPETS.parse, llmResponse(JSON.stringify(draftFixture())), {});
  eq(out[0].json.draft.slug, 'mazandaran-solar-power-growth', 'JSON سالم خوانده می‌شود');
  eq(out[0].json.model, 'stub', 'نام مدل حفظ می‌شود');
}
{
  const fenced = '```json\n' + JSON.stringify(draftFixture()) + '\n```';
  const out = runNode(SNIPPETS.parse, llmResponse(fenced), {});
  eq(out[0].json.draft.title_en, 'Mazandaran solar power capacity grows 38 percent', 'JSON داخل بلوک کد نجات داده می‌شود');
}
{
  throwsWith(() => runNode(SNIPPETS.parse, llmResponse('متأسفانه نمی‌توانم.'), {}), 'JSON', 'پاسخ غیر JSON رد می‌شود');
}
{
  const broken = Object.assign(draftFixture(), { body_ar: '' });
  throwsWith(
    () => runNode(SNIPPETS.parse, llmResponse(JSON.stringify(broken)), {}),
    'فیلدهای ناقص',
    'فیلد خالی باعث خطا می‌شود'
  );
}
{
  const manyTags = draftFixture({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] });
  const out = runNode(SNIPPETS.parse, llmResponse(JSON.stringify(manyTags)), {});
  eq(out[0].json.draft.tags.length, 6, 'برچسب‌ها به شش مورد محدود می‌شوند');
}
{
  const noTags = draftFixture();
  delete noTags.tags;
  const out = runNode(SNIPPETS.parse, llmResponse(JSON.stringify(noTags)), {});
  eq(out[0].json.draft.tags, [], 'نبود برچسب، آرایهٔ خالی می‌دهد نه خطا');
}
{
  throwsWith(() => runNode(SNIPPETS.parse, [{ json: {} }], {}), 'پاسخ مدل', 'پاسخ کاملاً خالی رد می‌شود');
}

/* =============================================================================
 * ۰۴ — ساخت توکن و ایمیل تأیید
 * ========================================================================== */

section('Code · Build approval email');
function approvalRun(staticData, draft = draftFixture(), config = configFixture()) {
  staticData.config = config;
  return runNode(SNIPPETS.approval, [{ json: { draft, usage: { total_tokens: 5 }, model: 'stub' } }], staticData);
}
{
  const staticData = {};
  const out = approvalRun(staticData);
  const token = out[0].json.token;
  ok(token.length === 40, 'طول توکن ۴۰ کاراکتر است', 'طول: ' + token.length);
  ok(/^[a-z0-9]{40}$/.test(token), 'توکن فقط از حروف کوچک و رقم است');
  eq(staticData.drafts[token].status, 'pending', 'پیش‌نویس با وضعیت pending ساخته می‌شود');
  ok(out[0].json.approveUrl.includes(token) && out[0].json.approveUrl.endsWith('action=approve'), 'لینک تأیید درست ساخته می‌شود');
  ok(out[0].json.rejectUrl.endsWith('action=reject'), 'لینک رد درست ساخته می‌شود');
  const expectedExpiry = Date.now() + 72 * 3600 * 1000;
  ok(Math.abs(out[0].json.expiresAt - expectedExpiry) < 5000, 'مهلت ۷۲ ساعته درست محاسبه می‌شود');
}
{
  const staticData = {};
  const first = approvalRun(staticData)[0].json.token;
  const second = approvalRun(staticData)[0].json.token;
  ok(first !== second, 'دو اجرا توکن یکسان نمی‌سازند');
}
{
  const staticData = {};
  const draft = draftFixture({ title_fa: '<script>alert(1)</script>عنوان' });
  const out = approvalRun(staticData, draft);
  ok(!out[0].json.html.includes('<script>'), 'HTML عنوان در ایمیل escape می‌شود');
  ok(out[0].json.html.includes('&lt;script&gt;'), 'کاراکترهای خطرناک به‌درستی تبدیل می‌شوند');
}
{
  const staticData = { drafts: {} };
  const oldToken = 'a'.repeat(40);
  staticData.drafts[oldToken] = { createdAt: Date.now() - 40 * 24 * 3600 * 1000, status: 'rejected' };
  approvalRun(staticData);
  ok(!(oldToken in staticData.drafts), 'پیش‌نویس قدیمی‌تر از بازهٔ نگهداری پاک می‌شود');
  eq(Object.keys(staticData.drafts).length, 1, 'فقط پیش‌نویس تازه باقی می‌ماند');
}
{
  throwsWith(() => runNode(SNIPPETS.approval, [{ json: { draft: draftFixture() } }], {}), 'تنظیمات', 'بدون تنظیمات، خطای روشن می‌دهد');
}
{
  const out = approvalRun({}, draftFixture(), configFixture({ tokenTtlHours: 1 }));
  ok(out[0].json.html.includes('۱'), 'مهلت در ایمیل با رقم فارسی نوشته می‌شود');
}

/* =============================================================================
 * ۰۵ — ماشین وضعیت تصمیم
 * ========================================================================== */

section('Code · Resolve decision');
function decisionRun(staticData, query) {
  return runNode(SNIPPETS.decision, [{ json: { query } }], staticData)[0].json;
}
function seedRecord(status, extra = {}) {
  const staticData = { config: configFixture(), drafts: {} };
  const token = 'b'.repeat(40);
  staticData.drafts[token] = Object.assign(
    {
      token,
      createdAt: Date.now(),
      expiresAt: Date.now() + 3600 * 1000,
      status,
      draft: draftFixture(),
    },
    extra
  );
  return { staticData, token };
}
{
  const res = decisionRun({ drafts: {} }, { token: 'nope', action: 'approve' });
  eq(res.decision, 'invalid', 'توکن ناشناس → invalid');
}
{
  const res = decisionRun({ drafts: {} }, { action: 'approve' });
  eq(res.decision, 'invalid', 'توکن غایب → invalid');
}
{
  const { staticData, token } = seedRecord('pending');
  const res = decisionRun(staticData, { token, action: 'maybe' });
  eq(res.decision, 'invalid', 'action نامعتبر → invalid');
  eq(staticData.drafts[token].status, 'pending', 'وضعیت با action نامعتبر تغییر نمی‌کند');
}
{
  const { staticData, token } = seedRecord('pending');
  const res = decisionRun(staticData, { token, action: 'approve' });
  eq(res.decision, 'approve', 'تأیید پیش‌نویس → approve');
  eq(staticData.drafts[token].status, 'publishing', 'وضعیت به publishing می‌رود');
  ok(typeof staticData.drafts[token].publishingSince === 'number', 'زمان قفل ثبت می‌شود');
}
{
  const { staticData, token } = seedRecord('publishing', { publishingSince: Date.now() - 1000 });
  const res = decisionRun(staticData, { token, action: 'approve' });
  eq(res.decision, 'already', 'کلیک دوباره در حین انتشار → already');
  eq(staticData.drafts[token].status, 'publishing', 'وضعیت دست نمی‌خورد');
}
{
  const { staticData, token } = seedRecord('publishing', { publishingSince: Date.now() - 11 * 60 * 1000 });
  const res = decisionRun(staticData, { token, action: 'approve' });
  eq(res.decision, 'approve', 'قفل کهنه (بیش از ۱۰ دقیقه) اجازهٔ تلاش دوباره می‌دهد');
}
{
  const { staticData, token } = seedRecord('pending');
  decisionRun(staticData, { token, action: 'reject' });
  eq(staticData.drafts[token].status, 'rejected', 'رد → وضعیت rejected');
  const again = decisionRun(staticData, { token, action: 'approve' });
  eq(again.decision, 'already', 'تأیید بعد از رد مسدود است');
  eq(staticData.drafts[token].status, 'rejected', 'وضعیت rejected عوض نمی‌شود');
}
{
  const { staticData, token } = seedRecord('pending', { expiresAt: Date.now() - 1000 });
  const res = decisionRun(staticData, { token, action: 'approve' });
  eq(res.decision, 'invalid', 'لینک منقضی → invalid');
  eq(staticData.drafts[token].status, 'expired', 'وضعیت expired ثبت می‌شود');
  const second = decisionRun(staticData, { token, action: 'approve' });
  eq(second.decision, 'invalid', 'کلیک دوم روی لینک منقضی هم مسدود است (رگرسیون)');
  eq(staticData.drafts[token].status, 'expired', 'وضعیت expired باقی می‌ماند');
}
{
  const { staticData, token } = seedRecord('published');
  eq(decisionRun(staticData, { token, action: 'approve' }).decision, 'already', 'مقالهٔ منتشرشده دوباره منتشر نمی‌شود');
}
{
  const { staticData, token } = seedRecord('partially_published', {
    published: [{ language: 'fa', id: 1 }, { language: 'en', id: 2 }],
  });
  const res = decisionRun(staticData, { token, action: 'approve' });
  eq(res.decision, 'approve', 'انتشار نیمه‌کاره قابل ادامه است');
  ok(/ادامهٔ انتشار/.test(res.message), 'پیام به ادامهٔ انتشار اشاره می‌کند');
}

/* =============================================================================
 * ۰۶ — ساخت درخواست‌های انتشار
 * ========================================================================== */

section('Code · Build WP payloads');
function payloadRun(record, config = configFixture()) {
  const staticData = { config };
  return runNode(SNIPPETS.payloads, [{ json: { record } }], staticData);
}
{
  const record = { token: 't', draft: draftFixture(), published: [] };
  const out = payloadRun(record);
  eq(out.length, 3, 'سه درخواست برای سه زبان ساخته می‌شود');
  eq(out[0].json.request.body.slug, 'mazandaran-solar-power-growth', 'نامک فارسی بدون پسوند است (رگرسیون)');
  eq(out[1].json.request.body.slug, 'mazandaran-solar-power-growth-en', 'نامک انگلیسی پسوند en دارد');
  eq(out[2].json.request.body.slug, 'mazandaran-solar-power-growth-ar', 'نامک عربی پسوند ar دارد');
  eq(out[0].json.request.method, 'POST', 'متد POST است');
  eq(out[0].json.request.body.status, 'publish', 'وضعیت پیش‌فرض publish است');
  ok(!('lang' in out[0].json.request.body), 'در حالت بدون افزونه، فیلد lang فرستاده نمی‌شود');
}
{
  const record = { token: 't', draft: draftFixture(), published: [] };
  const out = payloadRun(record, configFixture({ multilingualPlugin: 'polylang' }));
  eq(out[0].json.request.body.lang, 'fa', 'در حالت polylang فیلد lang ست می‌شود');
}
{
  const record = { token: 't', draft: draftFixture(), published: [] };
  const out = payloadRun(record, configFixture({ publishStatus: 'draft' }));
  eq(out[0].json.request.body.status, 'draft', 'publishStatus رعایت می‌شود');
}
{
  const record = {
    token: 't',
    draft: draftFixture(),
    published: [{ language: 'fa', id: 1 }, { language: 'en', id: 2 }],
  };
  const out = payloadRun(record);
  eq(out.length, 1, 'زبان‌های منتشرشده دوباره فرستاده نمی‌شوند');
  eq(out[0].json.language, 'ar', 'فقط زبان باقی‌مانده فرستاده می‌شود');
}
{
  const record = {
    token: 't',
    draft: draftFixture(),
    published: [{ language: 'fa' }, { language: 'en' }, { language: 'ar' }],
  };
  throwsWith(() => payloadRun(record), 'چیزی برای انتشار', 'وقتی همه منتشر شده‌اند خطا می‌دهد');
}
{
  const draft = draftFixture({ body_ar: '' });
  throwsWith(
    () => payloadRun({ token: 't', draft, published: [] }),
    'محتوای زبان',
    'نبود متن یک زبان باعث خطا می‌شود'
  );
}
{
  const draft = draftFixture({ slug: '', title_en: '!!! ???' });
  const out = payloadRun({ token: 't', draft, published: [] });
  ok(/^article-/.test(out[0].json.request.body.slug), 'نامک خالی با مقدار جایگزین ساخته می‌شود', out[0].json.request.body.slug);
}
{
  const record = { token: 't', draft: draftFixture(), published: [] };
  const out = payloadRun(record, configFixture({ languages: ['fa', 'en'], slugLanguageSuffix: { fa: '' } }));
  eq(out.length, 2, 'تعداد زبان‌ها از تنظیمات پیروی می‌کند');
  eq(out[1].json.request.body.slug, 'mazandaran-solar-power-growth-en', 'زبان بدون پسوند تعریف‌شده، -lang می‌گیرد');
}

/* =============================================================================
 * ۰۷ — جمع‌بندی و ایمیل اطلاع‌رسانی
 * ========================================================================== */

section('Code · Collect results');
function collectRun({ record, requests, responses, config = configFixture() }) {
  const staticData = { config, drafts: { t: record } };
  const payloadItems = requests.map((language) => ({
    json: {
      config,
      language,
      token: 't',
      request: { body: { title: 'عنوان ' + language, slug: 's-' + language } },
    },
  }));
  const responseItems = responses.map((response) => ({ json: response }));
  return {
    staticData,
    out: runNode(SNIPPETS.collect, responseItems, staticData, {
      'Code · Build WP payloads': payloadItems,
    })[0].json,
  };
}
{
  const record = { token: 't', draft: draftFixture(), status: 'publishing', published: [] };
  const { staticData, out } = collectRun({
    record,
    requests: ['fa', 'en', 'ar'],
    responses: [
      { id: 1, link: 'https://example.com/a', status: 'publish' },
      { id: 2, link: 'https://example.com/b', status: 'publish' },
      { id: 3, link: 'https://example.com/c', status: 'publish' },
    ],
  });
  eq(staticData.drafts.t.status, 'published', 'انتشار کامل → published');
  eq(out.published.length, 3, 'هر سه زبان در گزارش می‌آیند');
  ok(/منتشر شد/.test(out.subject), 'موضوع ایمیل موفقیت درست است');
}
{
  const record = { token: 't', draft: draftFixture(), status: 'publishing', published: [] };
  const { staticData, out } = collectRun({
    record,
    requests: ['fa', 'en', 'ar'],
    responses: [
      { id: 1, link: 'https://example.com/a', status: 'publish' },
      { code: 'rest_error', message: 'stub' },
      { id: 3, link: 'https://example.com/c', status: 'publish' },
    ],
  });
  eq(staticData.drafts.t.status, 'partially_published', 'خطای یک زبان → partially_published');
  eq(out.failed.length, 1, 'یک زبان ناموفق شمرده می‌شود');
  eq(out.failed[0].language, 'en', 'زبان ناموفق درست شناسایی می‌شود');
  ok(/خطا مواجه شد/.test(out.subject), 'موضوع ایمیل خطا درست است');
  ok(out.html.includes('انتشار کامل نشد'), 'بدنهٔ ایمیل هشدار را نشان می‌دهد');
  ok(out.published.length === 2, 'دو زبان موفق در گزارش می‌آیند');
}
{
  // تلاش دوباره: fa و en قبلاً منتشر شده‌اند، حالا فقط ar
  const record = {
    token: 't',
    draft: draftFixture(),
    status: 'publishing',
    published: [{ language: 'fa', id: 1 }, { language: 'en', id: 2 }],
  };
  const { staticData, out } = collectRun({
    record,
    requests: ['ar'],
    responses: [{ id: 3, link: 'https://example.com/c', status: 'publish' }],
  });
  eq(staticData.drafts.t.status, 'published', 'پس از ادامهٔ موفق، وضعیت published می‌شود');
  eq(staticData.drafts.t.published.length, 3, 'فهرست انتشارهای قبلی حفظ و ادغام می‌شود');
  ok(!out.html.includes('انتشار کامل نشد'), 'ایمیل موفقیت ارسال می‌شود');
  ok(out.html.includes(draftFixture().title_fa), 'عنوان از پیش‌نویس خوانده می‌شود نه از درخواست');
}
{
  const record = { token: 't', draft: draftFixture({ title_fa: 'تیتر واقعی' }), status: 'publishing', published: [] };
  const { out } = collectRun({
    record,
    requests: ['fa'],
    responses: [{ id: 1, link: 'https://example.com/a', status: 'publish' }],
  });
  ok(out.subject.includes('تیتر واقعی'), 'عنوان فارسی در موضوع ایمیل استفاده می‌شود');
}

/* =============================================================================
 * پاک‌سازی خروجی مدل (ضد XSS)
 * ========================================================================== */

section('Code · Parse LLM — پاک‌سازی HTML');
function parseDraft(overrides) {
  return runNode(
    SNIPPETS.parse,
    llmResponse(JSON.stringify(draftFixture(overrides))),
    {}
  )[0].json.draft;
}
{
  const draft = parseDraft({ body_fa: '<script>alert(1)</script><p>متن سالم</p>' });
  ok(!/<script/i.test(draft.body_fa), 'تگ script حذف می‌شود');
  ok(draft.body_fa.includes('<p>متن سالم</p>'), 'محتوای سالم حفظ می‌شود');
}
{
  const draft = parseDraft({ body_fa: '<p onclick="evil()">متن</p>' });
  eq(draft.body_fa, '<p>متن</p>', 'ویژگی‌های تگ (onclick) حذف می‌شوند');
}
{
  const draft = parseDraft({ body_fa: '<img src=x onerror=alert(1)>متن' });
  ok(!/<img/i.test(draft.body_fa), 'تگ img حذف می‌شود');
  ok(draft.body_fa.includes('متن'), 'متن بیرون تگ حفظ می‌شود');
}
{
  const draft = parseDraft({ body_fa: '<style>body{display:none}</style><h2>عنوان</h2>' });
  ok(!/<style/i.test(draft.body_fa), 'بلوک style با محتوایش حذف می‌شود');
  eq(draft.body_fa, '<h2>عنوان</h2>', 'بقیهٔ محتوا سالم می‌ماند');
}
{
  const draft = parseDraft({ body_fa: '<a href="javascript:alert(1)">لینک</a>' });
  ok(!/javascript:/i.test(draft.body_fa) || !/href/i.test(draft.body_fa), 'لینک javascript باقی نمی‌ماند');
  ok(!/href/i.test(draft.body_fa), 'ویژگی href کلاً حذف می‌شود');
}
{
  const draft = parseDraft({ body_fa: '<!-- comment --><p>متن</p>' });
  ok(!draft.body_fa.includes('comment'), 'کامنت HTML حذف می‌شود');
}
{
  const draft = parseDraft({ body_fa: '<p>a < b و c > d</p>' });
  ok(draft.body_fa.includes('&lt;') && draft.body_fa.includes('&gt;'), 'کاراکترهای متنی escape می‌شوند');
}
{
  const draft = parseDraft({ body_fa: '<p>متن &nbsp; با موجودیت</p>' });
  ok(draft.body_fa.includes('&nbsp;'), 'موجودیت‌های موجود دوبار escape نمی‌شوند');
  ok(!draft.body_fa.includes('&amp;nbsp;'), 'دوبار escape رخ نمی‌دهد');
}
{
  const draft = parseDraft({ title_fa: 'عنوان\u202E معکوس' });
  ok(!/[\u202A-\u202E\u2066-\u2069]/.test(draft.title_fa), 'کاراکتر بازنویسی جهت (bidi) حذف می‌شود');
}
{
  const draft = parseDraft({ title_fa: 'می\u200Cخواهم' });
  ok(draft.title_fa.includes('\u200C'), 'نیم‌فاصلهٔ فارسی حفظ می‌شود');
}
{
  throwsWith(
    () => parseDraft({ title_fa: '\u202E\u200B' }),
    'فیلدهای ناقص',
    'فیلدی که پس از پاک‌سازی خالی شود، خطا می‌دهد'
  );
}
{
  // مدل ممکن است نامک را فارسی برگرداند؛ این نباید کل مقاله را رد کند.
  const draft = parseDraft({ slug: 'رشد-نیروگاه-خورشیدی' });
  ok(draft.title_en, 'مقاله با نامک فارسی رد نمی‌شود');
  const payloads = payloadRun({ token: 't', draft, published: [] });
  ok(
    /^[a-z0-9][a-z0-9-]*$/.test(payloads[0].json.request.body.slug),
    'نامک لاتین از عنوان انگلیسی ساخته می‌شود',
    payloads[0].json.request.body.slug
  );
}

/* =============================================================================
 * ۰۵-الف — صفحهٔ تأیید (ضد اسکنر ایمیل)
 * ========================================================================== */

section('Code · Build confirmation page');
function pageRun(staticData, query) {
  return runNode(SNIPPETS.confirmPage, [{ json: { query } }], staticData)[0].json;
}
{
  const { staticData, token } = seedRecord('pending');
  const out = pageRun(staticData, { token, action: 'approve' });
  ok(out.html.includes('تأیید و انتشار'), 'صفحه، عنوان تأیید را نشان می‌دهد');
  ok(out.html.includes('/webhook/article-agent/confirm'), 'دکمه به آدرس confirm اشاره می‌کند');
  ok(out.html.includes('token=' + token), 'توکن در لینک دکمه هست');
  ok(out.html.includes(draftFixture().title_fa), 'عنوان مقاله در صفحه دیده می‌شود');
  ok(!out.html.includes('<script'), 'صفحه تگ اسکریپت ندارد');
}
{
  const { staticData, token } = seedRecord('pending');
  const out = pageRun(staticData, { token, action: 'reject' });
  ok(out.html.includes('رد'), 'صفحهٔ رد، متن رد را نشان می‌دهد');
  ok(out.html.includes('action=reject'), 'اکشن رد در لینک دکمه هست');
  ok(!out.html.includes('منتشر می‌شوند'), 'صفحهٔ رد وعدهٔ انتشار نمی‌دهد');
}
{
  // تلاش برای تزریق از طریق خود آدرس (توکنی که وجود ندارد ولی متن خطرناک دارد)
  const { staticData } = seedRecord('pending');
  const out = pageRun(staticData, { token: '"><script>alert(1)</script>', action: 'approve' });
  ok(!out.html.includes('<script>'), 'توکن خطرناک در صفحه تزریق نمی‌شود');
  // در حالت توکن ناشناس، توکن اصلاً در صفحه بازتاب داده نمی‌شود (امن‌تر از escape).
  ok(!out.html.includes('alert(1)'), 'محتوای خطرناک آدرس در صفحه بازتاب نمی‌شود');
  ok(out.html.includes('لینک نامعتبر'), 'توکن ناشناس صفحهٔ خطا می‌گیرد');
}
{
  const out = pageRun({ drafts: {} }, { action: 'approve' });
  ok(out.html.includes('لینک نامعتبر'), 'نبود توکن صفحهٔ خطا می‌دهد');
  ok(!out.html.includes('article-agent/confirm'), 'صفحهٔ خطا دکمهٔ تأیید ندارد');
}
{
  const { staticData, token } = seedRecord('published');
  const out = pageRun(staticData, { token, action: 'approve' });
  ok(out.html.includes('دیگر در انتظار تأیید نیست'), 'مقالهٔ منتشرشده دکمهٔ تأیید نمی‌گیرد');
  ok(!out.html.includes('article-agent/confirm'), 'برای وضعیت پایانی، دکمه ساخته نمی‌شود');
}
{
  const { staticData, token } = seedRecord('pending');
  const out = pageRun(staticData, { token, action: 'approve' });
  ok(
    /<a href="[^"]*confirm\?token=[^"]*&amp;action=approve"/.test(out.html),
    'آدرس دکمه به‌درستی HTML-escape شده است'
  );
}

/* =============================================================================
 * اعتبار نامک
 * ========================================================================== */

section('Code · Build WP payloads — نامک');
{
  ok(
    /^[a-z0-9][a-z0-9-]*$/.test(
      payloadRun({ token: 't', draft: draftFixture({ slug: '---', title_en: '!!!' }), published: [] })[0]
        .json.request.body.slug
    ),
    'نامک از عنوان بی‌حرف، مقدار جایگزین معتبر می‌گیرد'
  );
}
{
  ok(
    /^[a-z0-9][a-z0-9-]*$/.test(
      payloadRun({ token: 't', draft: draftFixture({ slug: '-leading-and-trailing-' }), published: [] })[0]
        .json.request.body.slug
    ),
    'خط تیرهٔ ابتدا و انتهای نامک حذف می‌شود'
  );
}
{
  const out = payloadRun({ token: 't', draft: draftFixture(), published: [] });
  const slugs = out.map((item) => item.json.request.body.slug);
  eq(new Set(slugs).size, 3, 'نامک سه زبان با هم یکتا است');
  ok(
    slugs.every((slug) => /^[a-z0-9][a-z0-9-]*$/.test(slug)),
    'همهٔ نامک‌ها الگوی معتبر دارند'
  );
}

/* =============================================================================
 * فازینگ با بذر ثابت — خروجی مدل با کاراکترهای خصمانه
 * ========================================================================== */

section('فازینگ خروجی مدل (۲۰۰ مورد، بذر ثابت)');
{
  function mulberry32(seed) {
    return function () {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const NASTY = [
    '<', '>', '/', '"', "'", '&', ';', '=', '`', '\\', '\n', '\t',
    '\u200C', '\u200E', '\u200F', '\u202A', '\u202E', '\u200B', '\u0000', '\u0007',
    'a', 'Z', '9', '-', ' ', '.', ':', '(', ')', '{', '}', '%', '#', '@', '*', '+',
    'پ', 'ر', 'ی', 'س', '\u064B', '\uD83D\uDE00', 'onerror=', 'javascript:',
    '<script>', '</p>', '<img ', '&nbsp;',
  ];

  const ALLOWED = new Set(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'blockquote', 'br']);
  const random = mulberry32(20261210);

  function randomString(maxLength) {
    const length = Math.floor(random() * maxLength);
    let text = '';
    for (let i = 0; i < length; i++) {
      text += NASTY[Math.floor(random() * NASTY.length)];
    }
    return text;
  }

  function tagNames(html) {
    const names = [];
    const pattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)/g;
    let match;
    while ((match = pattern.exec(html)) !== null) names.push(match[1].toLowerCase());
    return names;
  }

  let accepted = 0;
  let rejected = 0;
  let violations = 0;
  let violationSample = '';

  for (let iteration = 0; iteration < 200; iteration++) {
    const overrides = {};
    for (const field of ['title_fa', 'title_en', 'title_ar', 'summary_fa', 'summary_en', 'summary_ar', 'body_fa', 'body_en', 'body_ar']) {
      overrides[field] = randomString(30);
    }
    overrides.slug = randomString(20);

    let draft;
    try {
      draft = parseDraft(overrides);
      accepted += 1;
    } catch (error) {
      if (!/فیلدهای ناقص/.test(error.message)) {
        violations += 1;
        violationSample = 'خطای غیرمنتظره: ' + error.message;
        continue;
      }
      rejected += 1;
      continue;
    }

    const problems = [];
    for (const field of ['body_fa', 'body_en', 'body_ar']) {
      for (const name of tagNames(draft[field])) {
        if (!ALLOWED.has(name)) problems.push('تگ غیرمجاز ' + name);
      }
      if (/<[a-zA-Z][^>]*\s[a-zA-Z-]+\s*=/i.test(draft[field])) problems.push('ویژگی روی تگ');
    }
    for (const field of ['title_fa', 'title_en', 'title_ar', 'summary_fa', 'summary_en', 'summary_ar']) {
      if (/[\u202A-\u202E\u2066-\u2069]/.test(draft[field])) problems.push('bidi در ' + field);
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(draft[field])) problems.push('کنترل در ' + field);
    }
    if (draft.slug && !/^[a-z0-9-]*$/.test(draft.slug)) problems.push('نامک نامعتبر');

    if (problems.length) {
      violations += 1;
      if (!violationSample) violationSample = problems.slice(0, 3).join(' / ');
    }
  }

  eq(violations, 0, 'هیچ‌کدام از ۲۰۰ نمونه نقض امنیتی نداشتند' + (violationSample ? ' — ' + violationSample : ''));
  ok(accepted > 0, 'بخشی از نمونه‌ها پذیرفته شدند', String(accepted));
  ok(rejected > 0, 'نمونه‌های خالی پس از پاک‌سازی رد شدند', String(rejected));
  lines.push('    (پذیرفته: ' + accepted + ' — ردشده: ' + rejected + ')');
}

/* =============================================================================
 * نتیجه
 * ========================================================================== */

process.stdout.write(lines.join('\n') + '\n\n');
process.stdout.write(
  'بررسی‌ها: ' + checks + ' — ناموفق: ' + failures + '\n'
);
if (failures) {
  process.stdout.write('تست واحد شکست خورد.\n');
  process.exit(1);
}
process.stdout.write('همهٔ تست‌های واحد گذشتند.\n');
process.exit(0);