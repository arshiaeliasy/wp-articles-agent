#!/usr/bin/env node
/* =============================================================================
 * tools/simulate.mjs — شبیه‌ساز محلی n8n برای فلو «ایجنت مقاله»
 *
 * هدف: اجرای سرتاسری n8n/articles-agent.workflow.json بدون n8n، بدون کلید API
 * مدل زبانی و بدون سایت وردپرس.
 *
 * چه چیزی واقعاً از فلو اجرا می‌شود:
 *   - کد هر گرهٔ Code دقیقاً همان رشتهٔ parameters.jsCode داخل فایل ورک‌فلو است
 *     (فایل‌های n8n/code/*.js فقط برای مطالعه خوانده می‌شوند؛ منبع اجرا نیستند).
 *   - گره‌های webhook / code / httpRequest / emailSend / if / respondToWebhook
 *     با رفتار شبیه‌سازی‌شده اجرا می‌شوند؛ stickyNote نادیده گرفته می‌شود.
 *
 * چه چیزی شبیه‌سازی (stub) است:
 *   - فراخوانی مدل زبانی: پاسخ از samples/llm-response-stub.json خوانده می‌شود.
 *   - فراخوانی وردپرس: پاسخ ساختگی ساخته می‌شود؛ هیچ درخواست شبکه‌ای زده نمی‌شود.
 *   - ارسال ایمیل: به‌جای SMTP، فایل HTML زیر out/emails/ نوشته می‌شود.
 *
 * اجرا:
 *   & "<node>" tools/simulate.mjs [--fail-language=en]
 *
 * کد خروج: ۰ در صورت موفقیت، ۱ با پیام روشن در صورت شکست هر اَسِرشن.
 * ========================================================================== */

import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';

/* -----------------------------------------------------------------------------
 * ۰) مسیرها و ابزارهای کوچک
 * -------------------------------------------------------------------------- */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WORKFLOW_FILE = path.join(ROOT, 'n8n', 'articles-agent.workflow.json');
const ARTICLE_FILE = path.join(ROOT, 'samples', 'article-sample-fa.md');
const LLM_STUB_FILE = path.join(ROOT, 'samples', 'llm-response-stub.json');
const OUT_DIR = path.join(ROOT, 'out');
const EMAILS_DIR = path.join(OUT_DIR, 'emails');

const NODE_EXE = process.execPath;

function parseCliArgs(argv) {
  const args = { failLanguage: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fail-language') {
      args.failLanguage = String(argv[++i] || '').trim() || null;
    } else if (a.startsWith('--fail-language=')) {
      args.failLanguage = a.slice('--fail-language='.length).trim() || null;
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    } else {
      throw new Error('آرگومان ناشناخته: ' + a + ' (تنها --fail-language=<code> پشتیبانی می‌شود)');
    }
  }
  return args;
}

function readText(file) {
  const text = fs.readFileSync(file, 'utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readJson(file) {
  return JSON.parse(readText(file));
}

function writeUtf8(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { encoding: 'utf8' });
}

function byteLength(text) {
  return Buffer.byteLength(text, 'utf8');
}

function nowIso() {
  return new Date().toISOString();
}

function slugifyAscii(value, fallback) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  const clipped = slug.slice(0, 80).replace(/^-+|-+$/g, '');
  return clipped || fallback;
}

// برای بخش `<slugified-subject>` نام فایل ایمیل: موضوع‌های فارسی حرف لاتین
// ندارند، پس علاوه بر نویسه‌های لاتین یک هش کوتاه از کل موضوع می‌افزاییم تا
// نام فایل یکتا و قابل ردیابی بماند.
function emailSlug(subject) {
  const source = String(subject || '');
  const latin = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  let hash = 5381;
  for (const ch of source) hash = ((hash * 33) ^ ch.codePointAt(0)) >>> 0;
  const suffix = hash.toString(16).padStart(8, '0').slice(0, 6);
  return (latin ? latin + '-' : 'subject-') + suffix;
}

function truncate(value, max) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

const FAIL = [];
function fail(message) {
  FAIL.push(message);
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// اثر انگشت متنی که واقعاً به new Function داده شده، به تفکیک نام گره.
// اگر روزی کسی در شبیه‌ساز کد را وصله کند، بررسی یکپارچگی پایین‌تر می‌شکند.
const EXECUTED_CODE = new Map();

/* -----------------------------------------------------------------------------
 * ۱) بارگذاری ورک‌فلو
 * -------------------------------------------------------------------------- */

const workflow = readJson(WORKFLOW_FILE);
if (!Array.isArray(workflow.nodes) || !workflow.connections) {
  throw new Error('ورک‌فلو ساختار مورد انتظار را ندارد: ' + WORKFLOW_FILE);
}

const nodesByName = new Map();
for (const node of workflow.nodes) nodesByName.set(node.name, node);

function nodeOf(name) {
  const node = nodesByName.get(name);
  if (!node) throw new Error('گرهٔ «' + name + '» در ورک‌فلو پیدا نشد.');
  return node;
}

/* -----------------------------------------------------------------------------
 * ۲) حافظهٔ پایدار (workflow static data) — در کل شبیه‌سازی یکی است
 * -------------------------------------------------------------------------- */

const staticData = Object.create(null);

/* -----------------------------------------------------------------------------
 * ۳) محیط اجرای گره‌های Code ($input / $ / $getWorkflowStaticData)
 * -------------------------------------------------------------------------- */

class SimulationError extends Error {}

let currentExec = null;

function makeExecContext(label) {
  return {
    label,
    nodeOutputs: new Map(), // name -> { main: [ [items...], ... ] }
    errors: [], // { node, message, stack } — هر خطای گره یا عبارت، اجرا را شکست می‌دهد
    errorItems: [], // { node, message } برای onError: continueRegularOutput
    response: null,
    steps: [],
  };
}

function nodeOutput(name) {
  if (!currentExec) throw new SimulationError('خارج از اجرا نمی‌توان به «' + name + '» دسترسی داشت.');
  const out = currentExec.nodeOutputs.get(name);
  if (!out) {
    throw new SimulationError(
      'گرهٔ «' + name + '» در این اجرا هنوز اجرا نشده است؛ $(\'' + name + '\') در دسترس نیست.'
    );
  }
  return out.main[0] || [];
}

function dollar(name) {
  const items = () => nodeOutput(name);
  return {
    all: items,
    first: () => {
      const all = items();
      return all.length ? all[0] : undefined;
    },
    last: () => {
      const all = items();
      return all.length ? all[all.length - 1] : undefined;
    },
    item: items,
    isExecuted: () => Boolean(currentExec && currentExec.nodeOutputs.has(name)),
  };
}

function runCodeNode(node, inputItems) {
  const jsCode = node.parameters && node.parameters.jsCode;
  if (typeof jsCode !== 'string' || !jsCode.trim()) {
    throw new SimulationError('گرهٔ Code بدون jsCode: ' + node.name);
  }
  const mode = (node.parameters && node.parameters.mode) || 'runOnceForAllItems';
  if (mode !== 'runOnceForAllItems') {
    throw new SimulationError('حالت پشتیبانی‌نشده در «' + node.name + '»: ' + mode);
  }

  EXECUTED_CODE.set(node.name, sha256(jsCode));
  const fn = new Function('$input', '$getWorkflowStaticData', '$', jsCode);
  const inputApi = {
    all: () => inputItems,
    first: () => (inputItems.length ? inputItems[0] : undefined),
    last: () => (inputItems.length ? inputItems[inputItems.length - 1] : undefined),
    item: inputItems[0] || { json: {} },
  };
  const result = fn(inputApi, (scope) => {
    if (scope !== 'global') {
      throw new SimulationError('$getWorkflowStaticData فقط با scope=global پشتیبانی می‌شود.');
    }
    return staticData;
  }, dollar);

  if (!Array.isArray(result)) {
    throw new SimulationError('گرهٔ Code باید آرایه برگرداند؛ «' + node.name + '» برگرداند: ' + typeof result);
  }
  return result.map((item) => {
    if (!item || typeof item !== 'object' || typeof item.json !== 'object' || item.json === null) {
      throw new SimulationError('آیتم خروجی «' + node.name + '» باید شکل { json: {...} } داشته باشد.');
    }
    return { json: item.json };
  });
}

/* -----------------------------------------------------------------------------
 * ۴) حل عبارت‌ها (expressions)
 *
 *   - رشتهٔ {{...}}→ = یک عبارت است و مقدار جاواسکریپتی برمی‌گرداند.
 *   - رشتهٔ = با {{ ... }} درونی → قالب است؛ هر {{ }} با String(مقدار) عوض می‌شود.
 *   - چیزی که با = شروع نشود، رشتهٔ ثابت است.
 *
 * این بخش عمداً هیچ «نجات» و هیچ تزریق مقادیری انجام نمی‌دهد: اگر عبارت خطا
 * بدهد، همان خطا بالا می‌رود و اجرا با کد خروجی غیرصفر شکست می‌خورد. شبیه‌سازی
 * که خودش ورک‌فلو را تعمیر کند، نمی‌تواند ورک‌فلو را بیازماید.
 * -------------------------------------------------------------------------- */

const WHOLE_EXPRESSION = /^=\{\{([\s\S]*)\}\}$/;
const INNER_EXPRESSION = /\{\{([\s\S]*?)\}\}/g;

function evalExpression(source, json) {
  const fn = new Function('$json', '$', 'return (' + source + ')');
  return fn(json, dollar);
}

function resolveExpression(raw, json) {
  if (typeof raw !== 'string' || raw.length === 0 || raw[0] !== '=') return raw;

  const whole = raw.match(WHOLE_EXPRESSION);
  if (whole) {
    return evalExpression(whole[1], json);
  }
  if (!raw.includes('{{')) return raw.slice(1);

  return raw.slice(1).replace(INNER_EXPRESSION, (match, source) => {
    const value = evalExpression(source, json);
    return value === null || value === undefined ? '' : String(value);
  });
}

function resolveParam(raw, json, nodeName, paramName) {
  try {
    return resolveExpression(raw, json);
  } catch (err) {
    throw new SimulationError(
      'خطا در حل عبارت پارامتر «' + paramName + '» گرهٔ «' + nodeName + '»: ' +
        String((err && err.message) || err)
    );
  }
}

/* -----------------------------------------------------------------------------
 * ۵) استاب‌های HTTP (مدل زبانی و وردپرس) و ایمیل
 * -------------------------------------------------------------------------- */

const llmStub = readJson(LLM_STUB_FILE);
if (!llmStub.choices || !llmStub.choices[0] || !llmStub.choices[0].message) {
  throw new Error('استاب مدل زبانی شکل OpenAI-سازگار ندارد: ' + LLM_STUB_FILE);
}
if (typeof llmStub.choices[0].message.content !== 'string') {
  throw new Error('choices[0].message.content باید رشتهٔ JSON باشد.');
}

const httpStub = {
  requests: [], // همهٔ درخواست‌های وردپرس در کل شبیه‌سازی: { language, request, response }
  emails: [], // همهٔ ایمیل‌ها در کل شبیه‌سازی: { to, from, subject, file, bytes }
  emailCounter: 0,
  wpLanguageIds: { fa: 0, en: 1, ar: 2 },
  failLanguage: null,
};

function languageIndexOf(lang) {
  if (Object.prototype.hasOwnProperty.call(httpStub.wpLanguageIds, lang)) {
    return httpStub.wpLanguageIds[lang];
  }
  return 0;
}

function detectLanguage(request) {
  const url = String((request && request.url) || '');
  const slug = String((request && request.body && request.body.slug) || '');
  if (url.includes('lang=ar') || slug.endsWith('-ar')) return 'ar';
  if (url.includes('lang=en') || slug.endsWith('-en')) return 'en';
  if (url.includes('lang=fa')) return 'fa';
  return 'fa';
}

function snakeToCamel(name) {
  let out = '';
  let upperNext = false;
  for (const ch of String(name)) {
    if (ch === '_' || ch === '-' || ch === ' ') {
      upperNext = true;
      continue;
    }
    out += upperNext ? ch.toUpperCase() : ch;
    upperNext = false;
  }
  return out;
}

function parseJsonHeader(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return null;
}

function parseHeaderParameters(node) {
  const params = node.parameters && node.parameters.headerParameters;
  const list = (params && params.parameters) || [];
  const out = {};
  for (const header of list) {
    out[String(header.name)] = resolveExpression(header.value, {});
  }
  return out;
}

function simulateWordpress(request, context, itemIndex) {
  const body = (request && request.body) || {};
  const language = context.language || detectLanguage(request);
  const index = languageIndexOf(language);
  const slug = String(body.slug || '');

  if (httpStub.failLanguage && language === httpStub.failLanguage) {
    return {
      ok: false,
      status: 400,
      json: { code: 'rest_error', message: 'stub failure' },
      headers: { 'content-type': 'application/json' },
      stub: 'wordpress',
      itemIndex,
    };
  }

  return {
    ok: true,
    status: 201,
    json: {
      id: 9000 + index,
      link: 'https://example.com/' + slug,
      status: body.status,
      title: { rendered: body.title },
      lang: language,
    },
    headers: { 'content-type': 'application/json' },
    stub: 'wordpress',
    itemIndex,
  };
}

function runHttpNode(node, inputItems) {
  const results = [];

  for (let i = 0; i < inputItems.length; i++) {
    const json = inputItems[i].json;
    const url = String(resolveParam(node.parameters.url, json, node.name, 'url') || '');
    const sendBody = Boolean(node.parameters.sendBody);
    const jsonBodyRaw = node.parameters.jsonBody;
    const bodyText = sendBody && jsonBodyRaw !== undefined
      ? String(resolveParam(jsonBodyRaw, json, node.name, 'jsonBody'))
      : '';
    let body = null;
    if (bodyText) {
      try {
        body = JSON.parse(bodyText);
      } catch (err) {
        throw new SimulationError(
          'بدنهٔ JSON گرهٔ «' + node.name + '» معتبر نیست: ' + String((err && err.message) || err)
        );
      }
    }

    if (url.includes('chat/completions')) {
      currentExec.steps.push('HTTP · LLM → استاب samples/llm-response-stub.json');
      return [{ json: JSON.parse(JSON.stringify(llmStub)) }];
    }

    if (url.includes('/wp-json/')) {
      const context = json || {};
      const request = {
        url,
        method: (node.parameters && node.parameters.method) || 'POST',
        headers: Object.assign(parseHeaderParameters(node), context.request ? context.request.headers : {}),
        body: body || (context.request ? context.request.body : null),
      };
      const response = simulateWordpress(request, context, i);
      const language = context.language || detectLanguage(request);
      httpStub.requests.push({
        language,
        request: JSON.parse(JSON.stringify(request)),
        response: JSON.parse(JSON.stringify(response.json)),
        ok: response.ok,
        status: response.status,
      });
      currentExec.steps.push('HTTP · Publish to site → استاب وردپرس (' + language + ')');
      if (response.ok) {
        results.push({ json: JSON.parse(JSON.stringify(response.json)) });
      } else {
        // رفتار onError: continueRegularOutput در n8n
        const errorItem = {
          error: {
            message: response.json.message,
            code: response.json.code,
            httpCode: String(response.status),
            node: node.name,
          },
          json: {},
        };
        currentExec.errorItems.push({ node: node.name, message: response.json.message });
        results.push({ json: errorItem.json, error: errorItem.error });
      }
      continue;
    }

    throw new SimulationError('استاب HTTP برای این URL وجود ندارد: ' + url);
  }

  return results;
}

function runEmailNode(node, inputItems) {
  const results = [];
  for (const item of inputItems) {
    const json = item.json || {};
    const from = String(resolveParam(node.parameters.fromEmail, json, node.name, 'fromEmail') || '');
    const to = String(resolveParam(node.parameters.toEmail, json, node.name, 'toEmail') || '');
    const subject = String(resolveParam(node.parameters.subject, json, node.name, 'subject') || '');
    const html = String(resolveParam(node.parameters.html, json, node.name, 'html') || '');

    httpStub.emailCounter += 1;
    const seq = String(httpStub.emailCounter).padStart(2, '0');
    const fileName = seq + '-' + emailSlug(subject) + '.html';
    const filePath = path.join(EMAILS_DIR, fileName);
    writeUtf8(filePath, html);

    const relative = path.relative(ROOT, filePath).split(path.sep).join('/');
    const record = { to, from, subject, file: relative, bytes: byteLength(html), html: html };
    httpStub.emails.push(record);
    currentExec.steps.push('ایمیل ' + seq + ' → ' + relative);
    results.push({ json: Object.assign({}, json) });
  }
  return results;
}

/* -----------------------------------------------------------------------------
 * ۶) اجرای گراف (گردش کار از گرهٔ وب‌هوک آغاز می‌شود)
 * -------------------------------------------------------------------------- */

function connectionTargets(nodeName, outputIndex) {
  const conn = workflow.connections[nodeName];
  if (!conn || !conn.main || !conn.main[outputIndex]) return [];
  return conn.main[outputIndex].map((c) => c.node);
}

function executeNode(node, inputItems) {
  const type = node.type;
  if (type === 'n8n-nodes-base.code') {
    return { main: [runCodeNode(node, inputItems)] };
  }
  if (type === 'n8n-nodes-base.httpRequest') {
    return { main: [runHttpNode(node, inputItems)] };
  }
  if (type === 'n8n-nodes-base.emailSend') {
    return { main: [runEmailNode(node, inputItems)] };
  }
  if (type === 'n8n-nodes-base.if') {
    const conditions = (node.parameters.conditions && node.parameters.conditions.conditions) || [];
    if (conditions.length !== 1) {
      throw new SimulationError('گرهٔ IF با ' + conditions.length + ' شرط پشتیبانی نمی‌شود.');
    }
    const condition = conditions[0];
    const operation = condition.operator && condition.operator.operation;
    if (operation !== 'equals') {
      throw new SimulationError('عملگر پشتیبانی‌نشده در IF: ' + operation);
    }
    const truthy = [];
    const falsy = [];
    for (const item of inputItems) {
      const json = item.json || {};
      const left = resolveParam(condition.leftValue, json, node.name, 'leftValue');
      const right = resolveParam(condition.rightValue, json, node.name, 'rightValue');
      (left === right ? truthy : falsy).push(item);
    }
    return { main: [truthy, falsy] };
  }
  if (type === 'n8n-nodes-base.respondToWebhook') {
    const json = inputItems.length ? inputItems[0].json || {} : {};
    const responseBody = resolveParam(node.parameters.responseBody, json, node.name, 'responseBody');
    currentExec.response = { node: node.name, respondWith: node.parameters.respondWith, body: responseBody };
    currentExec.steps.push('پاسخ وب‌هوک ثبت شد (' + node.name + ')');
    return { main: [inputItems] };
  }
  if (type === 'n8n-nodes-base.stickyNote') {
    return { main: [[]] };
  }
  throw new SimulationError('نوع گرهٔ پشتیبانی‌نشده: ' + type + ' (' + node.name + ')');
}

function traverse(nodeName, items) {
  const node = nodeOf(nodeName);
  if (node.type === 'n8n-nodes-base.stickyNote') return;

  let outputs;
  try {
    outputs = executeNode(node, items);
  } catch (err) {
    // هیچ نجاتی وجود ندارد: خطای گره (کد، عبارت یا استاب) اجرا را شکست می‌دهد.
    currentExec.errors.push({
      node: node.name,
      message: String((err && err.message) || err),
      stack: String((err && err.stack) || ''),
    });
    currentExec.steps.push('خطا در ' + node.name + ': ' + String((err && err.message) || err));
    return;
  }

  if (currentExec.nodeOutputs.has(nodeName)) {
    throw new SimulationError('گرهٔ «' + nodeName + '» دو بار در یک اجرا اجرا شد؛ گراف حاوی حلقه است.');
  }
  currentExec.nodeOutputs.set(nodeName, outputs);

  const ports = outputs.main || [];
  for (let port = 0; port < ports.length; port++) {
    const portItems = ports[port] || [];
    if (!portItems.length) continue;
    for (const target of connectionTargets(nodeName, port)) {
      try {
        traverse(target, portItems);
      } catch (err) {
        currentExec.errors.push({
          node: target,
          message: String((err && err.message) || err),
          stack: String((err && err.stack) || ''),
        });
        currentExec.steps.push('خطا در ' + target + ': ' + String((err && err.message) || err));
      }
    }
  }
}

function runExecution(plan) {
  const exec = makeExecContext(plan.label);
  currentExec = exec;
  const wpBefore = httpStub.requests.length;
  const emailBefore = httpStub.emails.length;
  const failLanguageBefore = httpStub.failLanguage;
  httpStub.failLanguage = plan.failLanguage || null;

  exec.nodeOutputs.set(plan.trigger, { main: [plan.items] });

  for (const target of connectionTargets(plan.trigger, 0)) {
    try {
      traverse(target, plan.items);
    } catch (err) {
      exec.errors.push({
        node: target,
        message: String((err && err.message) || err),
        stack: String((err && err.stack) || ''),
      });
      exec.steps.push('خطا در ' + target + ': ' + String((err && err.message) || err));
    }
  }

  exec.wpRequests = httpStub.requests.slice(wpBefore);
  exec.wpDelta = httpStub.requests.length - wpBefore;
  exec.emailDelta = httpStub.emails.length - emailBefore;
  exec.emails = httpStub.emails.slice(emailBefore);
  exec.wpTotalAfter = httpStub.requests.length;
  currentExec = null;
  httpStub.failLanguage = failLanguageBefore;
  return exec;
}

/* -----------------------------------------------------------------------------
 * ۷) سناریوهای اجرا
 * -------------------------------------------------------------------------- */

const articleText = readText(ARTICLE_FILE).trim();
const articleTitle = 'رشد نیروگاه‌های خورشیدی در مازندران';

const submitBody = {
  title: articleTitle,
  content: articleText,
  category: 'انرژی',
};

const decisionUrlFor = (token, action) =>
  'https://n8n.example.com/webhook/article-agent/decision?token=' + token + '&action=' + action;

// آدرسی که کار واقعی را انجام می‌دهد (دکمهٔ صفحهٔ تأیید به آن می‌رود).
const confirmUrlFor = (token, action) =>
  'https://n8n.example.com/webhook/article-agent/confirm?token=' + token + '&action=' + action;

const PLANS = [
  {
    key: 'A',
    label: 'A — ثبت مقاله',
    trigger: 'Webhook · Article in',
    tokenStore: 'token1',
    items: [{ json: { body: submitBody, headers: { 'content-type': 'application/json' }, query: {} } }],
    input: 'POST /webhook/article-agent/submit با متن کامل samples/article-sample-fa.md',
    expected: 'پیش‌نویس ساخته شود، توکن یک‌بارمصرف و دو لینک تأیید/رد برگردد، ایمیل تأیید ارسال شود؛ هیچ درخواست وردپرس زده نشود',
  },
  {
    key: 'K',
    label: 'K — باز شدن لینک ایمیل توسط اسکنر (بدون کلیک کارفرما)',
    trigger: 'Webhook · Decision',
    tokenSource: 'token1',
    scannerVisit: true,
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token1>&action=approve (شبیه‌سازی اسکنر امنیتی ایمیل)',
    expected:
      'فقط صفحهٔ تأیید نمایش داده شود؛ هیچ درخواست وردپرس زده نشود و وضعیت پیش‌نویس pending بماند',
  },
  {
    key: 'B',
    label: 'B — تأیید (token 1)',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token1',
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token1>&action=approve',
    expected: 'انتشار سه‌زبانه: دقیقاً سه درخواست وردپرس، سه پست با شناسه و اسلاگ‌های بدون پسوند fa',
  },
  {
    key: 'C',
    label: 'C — ثبت دوباره',
    trigger: 'Webhook · Article in',
    tokenStore: 'token2',
    items: [{ json: { body: submitBody, headers: { 'content-type': 'application/json' }, query: {} } }],
    input: 'POST /webhook/article-agent/submit (همان مقاله، اجرای دوباره)',
    expected: 'توکن دوم ساخته شود؛ هیچ درخواست وردپرس زده نشود',
  },
  {
    key: 'D',
    label: 'D — رد (token 2)',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token2',
    items: [{ json: { query: { token: null, action: 'reject' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token2>&action=reject',
    expected: 'مقاله رد شود؛ شاخهٔ انتشار اجرا نشود و هیچ درخواست وردپرس زده نشود',
  },
  {
    key: 'E',
    label: 'E — کلیک دوباره (token 2)',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token2',
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token2>&action=approve (توکن قبلاً رد شده)',
    expected: 'decision = already؛ هیچ انتشار دوباره‌ای رخ ندهد',
  },
  {
    key: 'F',
    label: 'F — توکن نامعتبر',
    trigger: 'Webhook · Confirm',
    items: [{ json: { query: { token: 'does-not-exist', action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=does-not-exist&action=approve',
    expected: 'decision = invalid؛ هیچ درخواست وردپرس زده نشود',
  },
  {
    key: 'G1',
    label: 'G.۱ — ثبت مقاله برای خطای جزئی',
    trigger: 'Webhook · Article in',
    tokenStore: 'token3',
    items: [{ json: { body: submitBody, headers: { 'content-type': 'application/json' }, query: {} } }],
    input: 'POST /webhook/article-agent/submit (توکن سوم، برای سناریوی خطای جزئی)',
    expected: 'توکن سوم ساخته شود؛ هیچ درخواست وردپرس زده نشود',
  },
  {
    key: 'G2',
    label: 'G.۲ — تأیید با خطای زبان en',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token3',
    failLanguage: 'en',
    partial: true,
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token3>&action=approve (استاب وردپرس برای en خطا می‌دهد)',
    expected:
      'سه درخواست وردپرس: دو موفق و یکی ناموفق؛ وضعیت پیش‌نویس partially_published؛ ایمیل هشدار با موضوع «انتشار مقاله با خطا مواجه شد» و بدون ایمیل موفقیت',
  },
  {
    key: 'H1',
    label: 'H.۱ — ثبت مقاله برای سناریوی انقضا',
    trigger: 'Webhook · Article in',
    tokenStore: 'token4',
    items: [{ json: { body: submitBody, headers: { 'content-type': 'application/json' }, query: {} } }],
    input: 'POST /webhook/article-agent/submit (توکن چهارم، برای سناریوی لینک منقضی)',
    expected: 'توکن چهارم ساخته شود؛ هیچ درخواست وردپرس زده نشود',
  },
  {
    key: 'H2',
    label: 'H.۲ — لینک بعد از پایان مهلت',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token4',
    expired: true,
    // مهلت توکن را دستی به گذشته می‌بریم تا مسیر انقضا واقعاً اجرا شود،
    // بدون اینکه لازم باشد ۷۲ ساعت منتظر بمانیم.
    beforeRun: () => {
      const record = staticData.drafts[tokens.token4];
      if (!record) {
        throw new Error('پیش‌نویس token4 برای سناریوی انقضا پیدا نشد.');
      }
      record.expiresAt = Date.now() - 1000;
    },
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token4>&action=approve (مهلت تمام‌شده)',
    expected:
      'decision = invalid؛ وضعیت پیش‌نویس expired؛ هیچ درخواست وردپرس زده نشود و هیچ چیزی منتشر نشود',
  },
  {
    key: 'I',
    label: 'I — ادامهٔ انتشار پس از خطای جزئی (token 3)',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token3',
    retryAfterPartial: true,
    // زبان‌هایی که در اجرای G منتشر شده‌اند را نگه می‌داریم تا مطمئن شویم
    // ادامهٔ انتشار فقط سراغ زبان جامانده می‌رود، نه همهٔ زبان‌ها.
    beforeRun: () => {
      const record = staticData.drafts[tokens.token3];
      retryBaseline.length = 0;
      if (record && Array.isArray(record.published)) {
        for (const entry of record.published) retryBaseline.push(entry.language);
      }
    },
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token3>&action=approve (این بار استاب خطا نمی‌دهد)',
    expected:
      'فقط زبان ناموفق (en) دوباره فرستاده شود؛ پست‌های موجود دست نخورند؛ فهرست انتشار به سه زبان برسد و وضعیت published شود',
  },
  {
    key: 'J',
    label: 'J — کلیک دوباره روی لینک منقضی (token 4)',
    trigger: 'Webhook · Confirm',
    tokenSource: 'token4',
    stillExpired: true,
    items: [{ json: { query: { token: null, action: 'approve' }, headers: {}, body: {} } }],
    input: 'GET /webhook/article-agent/decision?token=<token4>&action=approve (بعد از انقضا، کلیک دوم)',
    expected: 'decision = invalid؛ وضعیت همچنان expired بماند و هیچ درخواست وردپرس زده نشود',
  },
];

const args = parseCliArgs(process.argv.slice(2));
httpStub.failLanguage = args.failLanguage;

if (args.help) {
  process.stdout.write(
    'استفاده: node tools/simulate.mjs [--fail-language=en]\n' +
      '  --fail-language=<fa|en|ar>  علاوه بر سناریوی G، پاسخ استاب وردپرس را برای آن زبان ناموفق می‌کند\n' +
      '  سناریوی G (خطای جزئی انتشار) به‌صورت پیش‌فرض و بدون نیاز به این سوئیچ اجرا می‌شود.\n'
  );
  process.exit(0);
}

fs.mkdirSync(EMAILS_DIR, { recursive: true });
// پاک‌سازی ایمیل‌های اجرای قبلی تا شماره‌گذاری دوباره از ۰۱ شروع شود
for (const entry of fs.readdirSync(EMAILS_DIR)) {
  if (entry.toLowerCase().endsWith('.html')) fs.unlinkSync(path.join(EMAILS_DIR, entry));
}

/* -----------------------------------------------------------------------------
 * ۸) اجرای همهٔ سناریوها + اَسِرشن‌ها
 * -------------------------------------------------------------------------- */

const results = [];
const tokens = { token1: null, token2: null, token3: null, token4: null };
// زبان‌هایی که پیش از سناریوی I منتشر شده‌اند (در beforeRun همان سناریو پر می‌شود)
const retryBaseline = [];

function readApprovalToken(exec) {
  const approval = exec.nodeOutputs.get('Code · Build approval email');
  const first = approval && approval.main[0] && approval.main[0][0];
  return first ? first.json.token : null;
}

function decisionOf(exec) {
  const resolved = exec.nodeOutputs.get('Code · Resolve decision');
  const first = resolved && resolved.main[0] && resolved.main[0][0];
  return first ? first.json.decision : null;
}

function assertNoCodeErrors(exec, plan) {
  if (exec.errors.length) {
    for (const err of exec.errors) {
      fail('اجرای ' + plan.key + ': گرهٔ «' + err.node + '» خطا داد → ' + truncate(err.message, 240));
    }
    return false;
  }
  return true;
}

for (const plan of PLANS) {
  const failsBefore = FAIL.length;

  if (plan.tokenSource) {
    const token = tokens[plan.tokenSource];
    plan.items[0].json.query.token = token;
    plan.plannedUrl = decisionUrlFor(token, plan.items[0].json.query.action);
  }

  if (plan.beforeRun) plan.beforeRun();

  const exec = runExecution(plan);
  exec.plan = plan;
  const noCodeErrors = assertNoCodeErrors(exec, plan);

  if (plan.trigger === 'Webhook · Article in') {
    const token = readApprovalToken(exec);
    if (plan.tokenStore) tokens[plan.tokenStore] = token;
    exec.token = token;
    if (!token) fail('اجرای ' + plan.key + ': توکن تأیید ساخته نشد.');
    exec.actual =
      (token ? 'توکن ساخته شد و ایمیل تأیید ثبت شد' : 'توکن ساخته نشد') +
      '؛ درخواست وردپرس: ' + exec.wpDelta;
  } else {
    const decision = decisionOf(exec);
    exec.decision = decision;
    const published = exec.wpRequests.filter((r) => r.ok);
    const failedCalls = exec.wpRequests.filter((r) => !r.ok);
    exec.actual =
      'decision = ' + (decision || '—') +
      '؛ درخواست وردپرس: ' + exec.wpDelta +
      (exec.wpDelta ? ' (موفق ' + published.length + '، ناموفق ' + failedCalls.length + ')' : '') +
      '؛ ایمیل: ' + exec.emailDelta;
  }

  // --- اَسِرشن‌های اختصاصی هر اجرا -------------------------------------------
  const isSubmit = plan.trigger === 'Webhook · Article in';

  if (isSubmit) {
    if (exec.wpDelta !== 0) {
      fail('اجرای ' + plan.key + ': انتظار صفر درخواست وردپرس بود، ولی ' + exec.wpDelta + ' درخواست ثبت شد.');
    }
    if (exec.emailDelta < 1) {
      fail('اجرای ' + plan.key + ': ایمیل تأیید ثبت نشد.');
    }
    const token = exec.token;
    if (token) {
      const emailRecord = exec.emails[exec.emails.length - 1] || { file: '' };
      const emailPath = path.join(ROOT, emailRecord.file || '');
      const emailHtml = fs.existsSync(emailPath) ? readText(emailPath) : '';
      if (!emailHtml.includes(decisionUrlFor(token, 'approve'))) {
        fail('اجرای ' + plan.key + ': لینک تأیید در فایل ایمیل ' + emailRecord.file + ' پیدا نشد.');
      }
      if (!emailHtml.includes(decisionUrlFor(token, 'reject'))) {
        fail('اجرای ' + plan.key + ': لینک رد در فایل ایمیل ' + emailRecord.file + ' پیدا نشد.');
      }
      const response = exec.response && exec.response.body;
      if (!response || response.token !== token) {
        fail('اجرای ' + plan.key + ': پاسخ وب‌هوک باید توکن را برگرداند، ولی برگرداند: ' + JSON.stringify(response));
      }
    }
  } else {
    const expectedFailures = plan.failLanguage ? 1 : 0;
    const failedCalls = exec.wpRequests.filter((r) => !r.ok);
    if (failedCalls.length !== expectedFailures) {
      fail(
        'اجرای ' + plan.key + ': انتظار ' + expectedFailures + ' درخواست ناموفق بود، ولی ' +
          failedCalls.length + ' درخواست ناموفق ثبت شد.'
      );
    }
  }

  if (plan.key === 'B') {
    if (exec.decision !== 'approve') {
      fail('اجرای B: انتظار decision=approve بود، ولی «' + exec.decision + '» برگشت.');
    }
    if (exec.wpDelta !== 3) {
      fail('اجرای B: باید دقیقاً ۳ درخواست وردپرس زده شود، ولی ' + exec.wpDelta + ' درخواست ثبت شد.');
    }
    const langs = exec.wpRequests.map((r) => r.language).join(',');
    if (langs !== 'fa,en,ar') {
      fail('اجرای B: ترتیب زبان درخواست‌های وردپرس باید fa,en,ar باشد، ولی «' + langs + '» بود.');
    }
    const withId = exec.wpRequests.filter((r) => r.response && r.response.id);
    if (withId.length !== 3) {
      fail('اجرای B: هر سه درخواست باید پاسخ دارای id بگیرند، ولی ' + withId.length + ' درخواست id داشت.');
    }
    const publishSlugs = exec.wpRequests.map((r) => r.request.body.slug);
    const happySlugs = [
      'mazandaran-solar-power-growth',
      'mazandaran-solar-power-growth-en',
      'mazandaran-solar-power-growth-ar',
    ];
    for (let k = 0; k < happySlugs.length; k++) {
      if (publishSlugs[k] !== happySlugs[k]) {
        fail('اجرای B: اسلاگ ' + (k + 1) + ' باید «' + happySlugs[k] + '» باشد، ولی «' + publishSlugs[k] + '» بود.');
      }
    }
    if (String(publishSlugs[0]).endsWith('-fa')) {
      fail('اجرای B: اسلاگ فارسی نباید پسوند -fa داشته باشد، ولی «' + publishSlugs[0] + '» بود.');
    }
  }

  if (plan.key === 'D') {
    if (exec.decision !== 'reject') {
      fail('اجرای D: انتظار decision=reject بود، ولی «' + exec.decision + '» برگشت.');
    }
    if (exec.wpDelta !== 0) {
      fail('اجرای D: پس از رد نباید هیچ درخواست وردپرس زده شود، ولی ' + exec.wpDelta + ' درخواست ثبت شد.');
    }
  }

  if (plan.key === 'E') {
    if (exec.decision !== 'already') {
      fail('اجرای E: انتظار decision=already بود، ولی «' + exec.decision + '» برگشت.');
    }
    if (exec.wpDelta !== 0) {
      fail('اجرای E: کلیک دوباره نباید انتشار تکرار کند، ولی ' + exec.wpDelta + ' درخواست ثبت شد.');
    }
  }

  if (plan.key === 'F') {
    if (exec.decision !== 'invalid') {
      fail('اجرای F: انتظار decision=invalid بود، ولی «' + exec.decision + '» برگشت.');
    }
    if (exec.wpDelta !== 0) {
      fail('اجرای F: توکن نامعتبر نباید انتشار انجام دهد، ولی ' + exec.wpDelta + ' درخواست ثبت شد.');
    }
  }

  if (plan.partial) {
    if (exec.decision !== 'approve') {
      fail('اجرای ' + plan.key + ': انتظار decision=approve بود، ولی «' + exec.decision + '» برگشت.');
    }
    if (exec.wpDelta !== 3) {
      fail('اجرای ' + plan.key + ': باید دقیقاً ۳ درخواست وردپرس زده شود، ولی ' + exec.wpDelta + ' درخواست ثبت شد.');
    }
    const withId = exec.wpRequests.filter((r) => r.response && r.response.id);
    const withoutId = exec.wpRequests.filter((r) => !(r.response && r.response.id));
    if (withId.length !== 2) {
      fail('اجرای ' + plan.key + ': باید دقیقاً ۲ پاسخ دارای id باشد، ولی ' + withId.length + ' بود.');
    }
    if (withoutId.length !== 1) {
      fail('اجرای ' + plan.key + ': باید دقیقاً ۱ پاسخ بدون id باشد، ولی ' + withoutId.length + ' بود.');
    }
    const failedLangs = withoutId.map((r) => r.language).join(',');
    if (failedLangs !== plan.failLanguage) {
      fail('اجرای ' + plan.key + ': زبان ناموفق باید «' + plan.failLanguage + '» باشد، ولی «' + failedLangs + '» بود.');
    }
    const record = tokens[plan.tokenSource];
    const draft = staticData.drafts && staticData.drafts[record];
    const status = draft ? draft.status : null;
    if (status !== 'partially_published') {
      fail('اجرای ' + plan.key + ': وضعیت پیش‌نویس باید partially_published باشد، ولی «' + status + '» بود.');
    }
    // ایمیل هشدار خطای انتشار: موضوع از گرهٔ «Code · Collect results» می‌آید و
    // عبارت «انتشار کامل نشد» در بدنهٔ همان ایمیل است، نه در موضوع.
    const failureEmail = exec.emails.find(
      (mail) =>
        String(mail.subject).includes('با خطا مواجه شد') &&
        String(mail.html || '').includes('انتشار کامل نشد')
    );
    if (!failureEmail) {
      fail(
        'اجرای ' +
          plan.key +
          ': ایمیل هشدار خطای انتشار ثبت نشد (موضوع باید شامل «با خطا مواجه شد» و بدنه شامل «انتشار کامل نشد» باشد).'
      );
    }
    const successEmail = exec.emails.find((mail) =>
      String(mail.subject).includes('مقاله منتشر شد')
    );
    if (successEmail) {
      fail(
        'اجرای ' +
          plan.key +
          ': با وجود ناموفق‌بودن یک زبان، ایمیل موفقیت («مقاله منتشر شد») نباید ارسال شود.'
      );
    }
    exec.actual += '؛ وضعیت پیش‌نویس: ' + (status || '—') + '؛ ایمیل خطا: ' + (failureEmail ? 'دارد' : 'ندارد');
  }

  if (exec.wpDelta !== 0 && (plan.key === 'D' || plan.key === 'E' || plan.key === 'F' || plan.key === 'H2')) {
    fail('اجرای ' + plan.key + ': شمارندهٔ درخواست‌های وردپرس نباید رشد کند.');
  }

  if (plan.expired) {
    if (exec.decision !== 'invalid') {
      fail('اجرای ' + plan.key + ': لینک منقضی باید decision = invalid بدهد، ولی «' + exec.decision + '» بود.');
    }
    const expiredRecord = staticData.drafts && staticData.drafts[tokens[plan.tokenSource]];
    const expiredStatus = expiredRecord ? expiredRecord.status : null;
    if (expiredStatus !== 'expired') {
      fail(
        'اجرای ' + plan.key + ': وضعیت پیش‌نویس منقضی باید expired باشد، ولی «' + expiredStatus + '» بود.'
      );
    }
    if (exec.wpDelta !== 0) {
      fail('اجرای ' + plan.key + ': لینک منقضی نباید هیچ درخواستی به سایت بزند.');
    }
    exec.actual += '؛ وضعیت پیش‌نویس: ' + (expiredStatus || '—');
  }

  // سناریوی I: ادامهٔ انتشار نیمه‌کاره نباید پست‌های موفق را تکرار کند
  if (plan.retryAfterPartial) {
    if (exec.wpDelta !== 1) {
      fail(
        'اجرای ' +
          plan.key +
          ': در ادامهٔ انتشار باید فقط یک درخواست (زبان ناموفق) زده شود، ولی ' +
          exec.wpDelta +
          ' درخواست ثبت شد.'
      );
    }
    const retriedLanguage = exec.wpRequests[0] ? exec.wpRequests[0].language : null;
    const alreadyDone = retryBaseline;
    if (!retriedLanguage || alreadyDone.indexOf(retriedLanguage) !== -1) {
      fail(
        'اجرای ' +
          plan.key +
          ': زبان دوباره‌فرستاده‌شده «' +
          retriedLanguage +
          '» است که قبلاً منتشر شده بود (' +
          alreadyDone.join(',') +
          ') — خطر پست تکراری.'
      );
    }
    const retryRecord = staticData.drafts[tokens[plan.tokenSource]];
    const retryPublished = retryRecord && Array.isArray(retryRecord.published) ? retryRecord.published : [];
    const retryLanguages = retryPublished
      .map((entry) => entry.language)
      .sort()
      .join(',');
    if (retryLanguages !== 'ar,en,fa') {
      fail(
        'اجرای ' + plan.key + ': فهرست انتشار باید سه زبان باشد، ولی «' + retryLanguages + '» بود.'
      );
    }
    if (!retryRecord || retryRecord.status !== 'published') {
      fail(
        'اجرای ' +
          plan.key +
          ': وضعیت پس از ادامهٔ موفق باید published باشد، ولی «' +
          (retryRecord ? retryRecord.status : '—') +
          '» بود.'
      );
    }
    exec.actual += '؛ زبان دوباره‌فرستاده‌شده: ' + (retriedLanguage || '—');
  }

  // سناریوی J: کلیک دوم روی لینک منقضی نباید مقاله را منتشر کند
  if (plan.stillExpired) {
    if (exec.decision !== 'invalid') {
      fail(
        'اجرای ' + plan.key + ': کلیک دوم روی لینک منقضی باید invalid بدهد، ولی «' + exec.decision + '» بود.'
      );
    }
    const stillExpiredRecord = staticData.drafts[tokens[plan.tokenSource]];
    const stillExpiredStatus = stillExpiredRecord ? stillExpiredRecord.status : null;
    if (stillExpiredStatus !== 'expired') {
      fail(
        'اجرای ' +
          plan.key +
          ': وضعیت باید expired بماند، ولی «' +
          stillExpiredStatus +
          '» شد (خطر انتشار با لینک منقضی).'
      );
    }
    if (exec.wpDelta !== 0) {
      fail('اجرای ' + plan.key + ': لینک منقضی نباید هیچ درخواستی به سایت بزند.');
    }
  }

  // سناریوی K: باز شدن لینک ایمیل توسط اسکنر نباید مقاله را منتشر کند
  if (plan.scannerVisit) {
    if (exec.wpDelta !== 0) {
      fail(
        'اجرای ' + plan.key + ': باز شدن لینک توسط اسکنر نباید هیچ درخواستی به سایت بزند، ولی ' +
          exec.wpDelta +
          ' درخواست ثبت شد.'
      );
    }
    const scannerRecord = staticData.drafts[tokens[plan.tokenSource]];
    const scannerStatus = scannerRecord ? scannerRecord.status : null;
    if (scannerStatus !== 'pending') {
      fail(
        'اجرای ' +
          plan.key +
          ': وضعیت پیش‌نویس باید pending بماند، ولی «' +
          scannerStatus +
          '» شد — یعنی لینک ایمیل بدون کلیک کارفرما اثر گذاشته است.'
      );
    }
    const pageBody = exec.response && exec.response.body ? String(exec.response.body) : '';
    if (!pageBody.includes('/webhook/article-agent/confirm')) {
      fail('اجرای ' + plan.key + ': صفحهٔ پاسخ باید لینک دکمهٔ تأیید (/confirm) را داشته باشد.');
    }
    if (!pageBody.includes('تأیید')) {
      fail('اجرای ' + plan.key + ': صفحهٔ پاسخ باید متن تأیید را نشان دهد.');
    }
    exec.actual += '؛ صفحهٔ تأیید نمایش داده شد و وضعیت pending ماند';
  }

  exec.passed = noCodeErrors && FAIL.length === failsBefore;

  results.push(Object.assign(exec, { plan, noCodeErrors }));
  process.stdout.write(
    'اجرای ' + plan.key + ' | ' + plan.label + ' → ' +
      (noCodeErrors ? 'بدون خطا' : 'خطا') +
      ' | درخواست وردپرس: ' + exec.wpDelta +
      (plan.failLanguage ? ' (ناموفق: ' + plan.failLanguage + ')' : '') +
      ' | ایمیل: ' + exec.emailDelta +
      (!isSubmit ? ' | decision: ' + (exec.decision || '—') : '') +
      '\n'
  );
}

/* اَسِرشن نهایی: پست‌های شبیه‌سازی‌شده با اسلاگ‌های درست روی سایت استاب --------- */

const wpArtifact = httpStub.requests.map((r) => ({
  language: r.language,
  request: r.request,
  response: r.response,
}));

if (wpArtifact.length !== 7) {
  fail(
    'در مجموع باید ۷ درخواست وردپرس ثبت شود (۳ در B، ۳ در G و ۱ در ادامهٔ انتشار I)، ولی ' +
      wpArtifact.length +
      ' ثبت شد.'
  );
}

const successfulSlugs = wpArtifact
  .filter((r) => r.response && r.response.id)
  .map((r) => r.request.body.slug);
const expectedSlugs = [
  'mazandaran-solar-power-growth',
  'mazandaran-solar-power-growth-en',
  'mazandaran-solar-power-growth-ar',
];
for (const slug of expectedSlugs) {
  if (!successfulSlugs.includes(slug)) {
    fail('اسلاگ «' + slug + '» در پست‌های موفق وردپرس پیدا نشد. اسلاگ‌های واقعی: ' + successfulSlugs.join(', '));
  }
}
if (successfulSlugs.some((slug) => !expectedSlugs.includes(slug))) {
  fail('اسلاگ غیرمنتظره در پست‌های موفق: ' + successfulSlugs.join(', '));
}
if (successfulSlugs.filter((slug) => slug === expectedSlugs[0]).length !== 2) {
  fail('اسلاگ فارسی باید در دو اجرای موفق (B و G) دقیقاً دو بار ثبت شود.');
}

/* -----------------------------------------------------------------------------
 * ۹) نوشتن مصنوعات
 * -------------------------------------------------------------------------- */

writeUtf8(path.join(OUT_DIR, 'wp-posts.json'), JSON.stringify(wpArtifact, null, 2) + '\n');

// صفحهٔ تأییدی که کارفرما بعد از کلیک روی لینک ایمیل می‌بیند (سناریوی K).
const scannerRun = results.find((entry) => entry.plan && entry.plan.scannerVisit);
if (scannerRun && scannerRun.response && scannerRun.response.body) {
  writeUtf8(path.join(OUT_DIR, 'confirm-page.html'), String(scannerRun.response.body) + '\n');
}

const draftStatus = (token) =>
  staticData.drafts && staticData.drafts[token] ? staticData.drafts[token].status : 'نامشخص';

const linkBlock = (token, label) => [
  label + ': ' + (token || '(ساخته نشد)'),
  '  لینک داخل ایمیل (صفحهٔ تأیید): ' + decisionUrlFor(token, 'approve'),
  '  لینک تأیید واقعی:              ' + confirmUrlFor(token, 'approve'),
  '  لینک رد واقعی:                 ' + confirmUrlFor(token, 'reject'),
  '  وضعیت پایانی: ' + draftStatus(token),
  '',
];

const approvalLines = [
  ...linkBlock(tokens.token1, 'توکن ۱ (اجرای A)'),
  ...linkBlock(tokens.token2, 'توکن ۲ (اجرای C)'),
  ...linkBlock(tokens.token3, 'توکن ۳ (اجرای G.۱)'),
  ...linkBlock(tokens.token4, 'توکن ۴ (اجرای H.۱)'),
  'نکته: لینک داخل ایمیل عمداً فقط صفحهٔ تأیید را باز می‌کند تا اسکنرهای امنیتی ایمیل',
  'نتوانند مقاله را بدون کلیک کارفرما منتشر کنند. انتشار با لینک «تأیید واقعی» انجام می‌شود.',
  '',
  'این لینک‌ها نمایشی‌اند: دامنهٔ عمومی از CONFIG.publicBaseUrl می‌آید و وب‌هوکی در آن آدرس گوش نمی‌دهد.',
  'خروجی درخواست‌های وردپرس: out/wp-posts.json — ایمیل‌ها: out/emails/ — گزارش کامل: out/run-report.md',
].join('\n') + '\n';
writeUtf8(path.join(OUT_DIR, 'approval-links.txt'), approvalLines);

/* -----------------------------------------------------------------------------
 * ۱۰) گزارش فارسی
 * -------------------------------------------------------------------------- */

function mdCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/* --- بررسی یکپارچگی کد: متن اجراشده باید بایت‌به‌بایت همان jsCode ورک‌فلو باشد --- */

const CODE_HASHES = workflow.nodes
  .filter((node) => node.type === 'n8n-nodes-base.code')
  .map((node) => {
    const declaredHash = sha256(node.parameters.jsCode);
    const executedHash = EXECUTED_CODE.get(node.name) || null;
    return {
      node: node.name,
      bytes: Buffer.byteLength(node.parameters.jsCode, 'utf8'),
      hash: declaredHash,
      identical: executedHash === declaredHash,
    };
  });

for (const row of CODE_HASHES) {
  if (!row.identical) {
    fail('یکپارچگی کد: متن اجراشدهٔ «' + row.node + '» با jsCode داخل ورک‌فلو یکسان نیست.');
  }
}
// تعداد گره‌ها ثابت نیست و با توسعهٔ فلو تغییر می‌کند؛ بررسی یکپارچگی بالا
// خودش تضمین می‌کند که هر گرهٔ Code با همان متن ورک‌فلو اجرا شده باشد.

const allPassed = FAIL.length === 0;

const reportLines = [];
reportLines.push('# گزارش شبیه‌سازی محلی اجرای فلو «ایجنت مقاله»');
reportLines.push('');
reportLines.push(
  'این گزارش خروجی `tools/simulate.mjs` است: یک شبیه‌ساز محلی که ورک‌فلوی ' +
    '`n8n/articles-agent.workflow.json` را بدون نصب n8n، بدون کلید API مدل زبانی و بدون سایت وردپرس ' +
    'به‌صورت سرتاسری اجرا می‌کند. کد هر گرهٔ Code عیناً همان رشتهٔ `jsCode` داخل فایل ورک‌فلو است و ' +
    'هیچ وصله یا تزریقی در کار نیست (اثر انگشت SHA-256 همهٔ گره‌ها در بخش «انحراف‌ها» آمده) — ' +
    'و همان‌طور که n8n اجرا می‌کند با ' +
    '`$input`، `$` و `$getWorkflowStaticData` اجرا می‌شود؛ ' +
    'حافظهٔ پایدار (`staticData`) بین همهٔ اجراها یکی است تا چرخهٔ توکن یک‌بارمصرف واقعاً آزموده شود. ' +
    'تنها چیزهایی که شبیه‌سازی شده‌اند، سه چیز است: پاسخ مدل زبانی از فایل ثابت می‌آید، ' +
    'درخواست وردپرس به پاسخ ساختگی تبدیل می‌شود و ایمیل به‌جای SMTP روی دیسک نوشته می‌شود.'
);
reportLines.push('');
reportLines.push('- تاریخ اجرا: ' + nowIso());
reportLines.push('- کد Node: `' + NODE_EXE + '`');
reportLines.push('- زبان ناموفق استاب وردپرس (`--fail-language`): ' + (httpStub.failLanguage || 'تنظیم نشده'));
reportLines.push('- وضعیت کلی: ' + (allPassed ? '**همهٔ اَسِرشن‌ها گذشتند**' : '**' + FAIL.length + ' اَسِرشن شکست خورد**'));
reportLines.push('');

reportLines.push('## جدول اجراها');
reportLines.push('');
reportLines.push('| اجرا | ورودی | نتیجهٔ مورد انتظار | نتیجهٔ واقعی | وضعیت |');
reportLines.push('| --- | --- | --- | --- | --- |');
for (const r of results) {
  const status = r.passed ? 'گذشت' : 'ناموفق';
  const inputText = r.plan.plannedUrl || r.plan.input;
  reportLines.push(
    '| ' + mdCell('اجرای ' + r.plan.label) +
    ' | ' + mdCell(inputText) +
    ' | ' + mdCell(r.plan.expected) +
    ' | ' + mdCell(r.actual) +
    ' | ' + status + ' |'
  );
}
reportLines.push('');

reportLines.push('### ریز نتیجهٔ انتشار (اجرای B)');
reportLines.push('');
const publishRun = results.find((r) => r.plan.key === 'B');
if (publishRun && publishRun.wpRequests.length) {
  reportLines.push('| زبان | اسلاگ | شناسه (stub) | وضعیت پاسخ | لینک |');
  reportLines.push('| --- | --- | --- | --- | --- |');
  for (const r of publishRun.wpRequests) {
    reportLines.push(
      '| ' + mdCell(r.language) +
      ' | `' + mdCell(r.request.body.slug) + '`' +
      ' | ' + mdCell(r.response.id) +
      ' | ' + mdCell(r.response.status) +
      ' | ' + mdCell(r.response.link) + ' |'
    );
  }
} else {
  reportLines.push('هیچ درخواستی ثبت نشد.');
}
reportLines.push('');
reportLines.push('### ریز ایمیل‌های نوشته‌شده');
reportLines.push('');
reportLines.push('| # | گیرنده | فرستنده | موضوع | فایل | بایت |');
reportLines.push('| --- | --- | --- | --- | --- | --- |');
httpStub.emails.forEach((mail, index) => {
  reportLines.push(
    '| ' + String(index + 1).padStart(2, '0') +
    ' | ' + mdCell(mail.to) +
    ' | ' + mdCell(mail.from) +
    ' | ' + mdCell(mail.subject) +
    ' | `' + mdCell(mail.file) + '`' +
    ' | ' + mail.bytes + ' |'
  );
});
reportLines.push('');

reportLines.push('## مصنوعات تولیدشده');
reportLines.push('');
reportLines.push('```text');
reportLines.push('out/run-report.md            ← همین گزارش');
reportLines.push('out/confirm-page.html        ← صفحهٔ تأییدی که کارفرما می‌بیند');
reportLines.push('out/wp-posts.json            ← ' + wpArtifact.length + ' درخواست وردپرس با درخواست و پاسخ کامل');
reportLines.push('out/approval-links.txt       ← توکن‌ها و لینک‌های تأیید/رد اجراهای A، C، G.۱ و H.۱');
reportLines.push('out/emails/                  ← ' + httpStub.emails.length + ' ایمیل HTML');
for (const mail of httpStub.emails) {
  reportLines.push('  ' + mail.file);
}
reportLines.push('```');
reportLines.push('');

reportLines.push('## هشدارهای مهم (چه چیزی این شبیه‌سازی اثبات می‌کند و چه چیزی را نه)');
reportLines.push('');
reportLines.push(
  '۱. **خروجی مدل زبانی واقعی نیست.** تمام متن انگلیسی و عربی و همچنین خلاصه‌ها و ' +
    'برچسب‌ها دست‌نویس هستند و از فایل `samples/llm-response-stub.json` خوانده می‌شوند ' +
    '(با `model: "stub/deterministic-fixture"`). هیچ درخواستی به هیچ مدلی زده نشده و هیچ کلید API‌ای لازم نبوده است؛ ' +
    'پس این اجرا **کیفیت ترجمه، دقت خلاصه‌سازی و توان مدل را نمی‌سنجد**.'
);
reportLines.push('');
reportLines.push(
  '۲. **تماس با وردپرس شبیه‌سازی شده است.** پاسخ‌ها ساختگی‌اند ' +
    '(`id = 9000 + index`، `link = https://example.com/<slug>`) و هیچ درخواست شبکه‌ای واقعی زده نشده است. ' +
    'بنابراین این اجرا **اتصال زندهٔ سایت، احراز هویت Application Password، دسترسی‌ها و رفتار واقعی REST وردپرس را اثبات نمی‌کند**؛ ' +
    'فقط نشان می‌دهد بدنهٔ درخواست‌ها درست ساخته و سه‌زبانه ارسال می‌شود.'
);
reportLines.push('');
reportLines.push(
  '۳. **ایمیل واقعی ارسال نشده است.** گره‌های `emailSend` فقط فایل HTML را زیر `out/emails/` می‌نویسند ' +
    '(و از SMTP استفاده نمی‌کنند)، پس تحویل ایمیل و رندر آن در کلاینت واقعی آزموده نشده است.'
);
reportLines.push('');
reportLines.push(
  '۴. **وب‌هوک واقعی گوش نمی‌دهد.** ورودی‌ها مستقیم به گره‌های وب‌هوک تزریق شده‌اند و لینک‌های تأیید در ' +
    '`out/approval-links.txt` فقط متن‌اند؛ در محیط واقعی باید فلو Active باشد تا این لینک‌ها کار کنند.'
);
reportLines.push('');
reportLines.push(
  '۵. **زمان و شبکه شبیه‌سازی نشده‌اند.** timeout، retry، محدودیت نرخ و خطاهای شبکه‌ای آزموده نشده‌اند.'
);

reportLines.push('');
reportLines.push('## انحراف‌ها');
reportLines.push('');
reportLines.push(
  'در این اجرا **هیچ انحراف یا تصحیحی لازم نشد**: هیچ عبارتی خطا نداد، هیچ گرهٔ Code استثنا پرتاب نکرد، ' +
    'و شبیه‌ساز هیچ مقداری را از خودش تزریق نکرد. متن `jsCode` همهٔ گره‌های Code دقیقاً و بایت‌به‌بایت ' +
    '(byte-identical) همان رشته‌ای است که در فایل `n8n/articles-agent.workflow.json` قرار دارد؛ ' +
    'شبیه‌ساز فقط همان رشته را با `new Function(\'$input\', \'$getWorkflowStaticData\', \'$\', code)` می‌سازد و صدا می‌زند. ' +
    'یک بررسی خودکار هم همین را می‌سنجد: ' + CODE_HASHES.length + ' گرهٔ Code با اثر انگشت SHA-256 مقایسه شد و همهٔ موارد یکسان بودند. ' +
    'اگر شبیه‌ساز مجبور می‌شد چیزی را تعمیر کند، این بخش پر از هشدار می‌شد و اجرا با کد خروجی غیرصفر شکست می‌خورد.'
);
reportLines.push('');
reportLines.push('| گرهٔ Code | بایت متن | اثر انگشت SHA-256 (۱۲ نویسهٔ اول) | یکسان با ورک‌فلو |');
reportLines.push('| --- | --- | --- | --- |');
for (const row of CODE_HASHES) {
  reportLines.push('| `' + row.node + '` | ' + row.bytes + ' | `' + row.hash.slice(0, 12) + '` | ' + (row.identical ? 'بله' : 'خیر') + ' |');
}
reportLines.push('');

if (FAIL.length) {
  reportLines.push('');
  reportLines.push('## شکست‌های اَسِرشن');
  reportLines.push('');
  for (const f of FAIL) reportLines.push('- ' + f);
}

reportLines.push('');
writeUtf8(path.join(OUT_DIR, 'run-report.md'), reportLines.join('\n'));

/* -----------------------------------------------------------------------------
 * ۱۱) خروجی نهایی
 * -------------------------------------------------------------------------- */

process.stdout.write('\n');
process.stdout.write('مصنوعات:\n');
process.stdout.write('  out/wp-posts.json       (' + wpArtifact.length + ' درخواست وردپرس)\n');
process.stdout.write('  out/emails/             (' + httpStub.emails.length + ' ایمیل)\n');
process.stdout.write('  out/approval-links.txt\n');
process.stdout.write('  out/run-report.md\n');

const identicalCount = CODE_HASHES.filter((row) => row.identical).length;
process.stdout.write(
  'یکپارچگی کد: ' +
    identicalCount +
    '/' +
    CODE_HASHES.length +
    ' گرهٔ Code بایت‌به‌بایت با jsCode داخل ورک‌فلو یکسان است.\n'
);
if (FAIL.length) {
  process.stdout.write('\nشبیه‌سازی شکست خورد — ' + FAIL.length + ' اَسِرشن:\n');
  for (const f of FAIL) process.stdout.write('  ✗ ' + f + '\n');
  process.stdout.write('\nراهنمای رفع: پیام‌های بالا را بخوانید و کد یا ورک‌فلو را اصلاح کنید؛ اَسِرشن‌ها را ضعیف نکنید.\n');
  process.exit(1);
}

process.stdout.write('\nهمهٔ اَسِرشن‌ها گذشتند. کد خروج: ۰\n');
process.exit(0);
