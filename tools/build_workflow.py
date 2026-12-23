#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate the importable n8n workflow from the code snippets in n8n/code/.

Keeping each Code node in its own .js file makes the logic readable and
reviewable; this script inlines them into one workflow JSON deterministically
(same input -> byte-identical output).

Usage:
    python tools/build_workflow.py
"""

from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[1]
CODE_DIR = ROOT / "n8n" / "code"
TARGET = ROOT / "n8n" / "articles-agent.workflow.json"


def js(filename: str) -> str:
    """Read a code snippet and normalise trailing whitespace."""
    text = (CODE_DIR / filename).read_text(encoding="utf-8")
    return text.rstrip("\n") + "\n"


def node_id(name: str) -> str:
    """Deterministic UUID so rebuilds do not churn the diff."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "dsh-article-agent/" + name))


def code_node(name, filename, position, notes):
    return {
        "parameters": {"mode": "runOnceForAllItems", "jsCode": js(filename)},
        "id": node_id(name),
        "name": name,
        "type": "n8n-nodes-base.code",
        "typeVersion": 2,
        "position": position,
        "notes": notes,
        "notesInFlow": False,
    }


def sticky(name, position, width, height, content, color):
    return {
        "parameters": {"content": content, "height": height, "width": width, "color": color},
        "id": node_id(name),
        "name": name,
        "type": "n8n-nodes-base.stickyNote",
        "typeVersion": 1,
        "position": position,
    }


NODES = [
    # ---------------------------------------------------------------- submit flow
    {
        "parameters": {
            "httpMethod": "POST",
            "path": "article-agent/submit",
            "responseMode": "responseNode",
            "options": {},
        },
        "id": node_id("Webhook · Article in"),
        "name": "Webhook · Article in",
        "type": "n8n-nodes-base.webhook",
        "typeVersion": 2,
        "position": [0, 0],
        "webhookId": "article-agent-submit",
        "notes": "نقطهٔ ورود. بدنهٔ درخواست: { title, content, source_url, image_url, category }",
        "notesInFlow": False,
    },
    code_node(
        "Code · Validate input",
        "01-validate-input.js",
        [220, 0],
        "اعتبارسنجی ورودی + تعریف همهٔ تنظیمات پروژه (بلوک CONFIG در بالای کد)",
    ),
    code_node(
        "Code · Build prompt",
        "02-build-prompt.js",
        [440, 0],
        "ساخت پرامپت خلاصه‌سازی و ترجمه با قالب JSON ثابت",
    ),
    {
        "parameters": {
            "method": "POST",
            "url": "={{ $json.config.llmBaseUrl + '/chat/completions' }}",
            "authentication": "genericCredentialType",
            "genericAuthType": "httpHeaderAuth",
            "sendHeaders": True,
            "headerParameters": {
                "parameters": [{"name": "Content-Type", "value": "application/json"}]
            },
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": (
                "={{ JSON.stringify({ model: $json.config.llmModel, temperature: 0.2, "
                "response_format: { type: 'json_object' }, "
                "messages: [ { role: 'system', content: $json.prompt.system }, "
                "{ role: 'user', content: $json.prompt.user } ] }) }}"
            ),
            "options": {"timeout": 120000},
        },
        "id": node_id("HTTP · LLM"),
        "name": "HTTP · LLM",
        "type": "n8n-nodes-base.httpRequest",
        "typeVersion": 4.2,
        "position": [660, 0],
        "retryOnFail": True,
        "maxTries": 3,
        "waitBetweenTries": 2000,
        "notes": "فراخوانی مدل با سه تلاش. کلید API در Credential از نوع Header Auth نگه داشته می‌شود.",
        "notesInFlow": False,
    },
    code_node(
        "Code · Parse LLM",
        "03-parse-llm.js",
        [880, 0],
        "خواندن JSON مدل و توقف با پیام روشن در صورت ناقص بودن پاسخ",
    ),
    code_node(
        "Code · Build approval email",
        "04-build-approval.js",
        [1100, 0],
        "ساخت توکن یک‌بارمصرف، ذخیرهٔ پیش‌نویس و ساخت ایمیل تأیید",
    ),
    {
        "parameters": {
            "fromEmail": "={{ $json.config.fromEmail }}",
            "toEmail": "={{ $json.config.adminEmail }}",
            "subject": "={{ $json.subject }}",
            "emailFormat": "html",
            "html": "={{ $json.html }}",
            "options": {"appendAttribution": False},
        },
        "id": node_id("Email · Send approval request"),
        "name": "Email · Send approval request",
        "type": "n8n-nodes-base.emailSend",
        "typeVersion": 2.1,
        "position": [1320, -40],
        "notes": "ایمیل درخواست تأیید با دو دکمهٔ «تأیید و انتشار» و «رد»",
        "notesInFlow": False,
    },
    {
        "parameters": {
            "respondWith": "json",
            "responseBody": (
                "={{ { ok: true, status: 'awaiting_approval', "
                "token: $('Code · Build approval email').first().json.token, "
                "expires_at: $('Code · Build approval email').first().json.expiresAt } }}"
            ),
            "options": {},
        },
        "id": node_id("Webhook · Response (submit)"),
        "name": "Webhook · Response (submit)",
        "type": "n8n-nodes-base.respondToWebhook",
        "typeVersion": 1.1,
        "position": [1540, 0],
        "notes": "پاسخ به فرستندهٔ مقاله: پیش‌نویس ساخته شد و در انتظار تأیید است",
        "notesInFlow": False,
    },
    # -------------------------------------------------------------- decision flow
    {
        "parameters": {
            "httpMethod": "GET",
            "path": "article-agent/decision",
            "responseMode": "responseNode",
            "options": {},
        },
        "id": node_id("Webhook · Decision"),
        "name": "Webhook · Decision",
        "type": "n8n-nodes-base.webhook",
        "typeVersion": 2,
        "position": [0, 320],
        "webhookId": "article-agent-decision",
        "notes": "لینک داخل ایمیل. این آدرس فقط صفحهٔ تأیید را نشان می‌دهد و هیچ وضعیتی را عوض نمی‌کند.",
        "notesInFlow": False,
    },
    code_node(
        "Code · Build confirmation page",
        "05a-build-confirmation-page.js",
        [220, 320],
        "صفحهٔ تأیید دو مرحله‌ای؛ محافظت از اسکنرهای امنیتی ایمیل که لینک‌ها را خودکار باز می‌کنند",
    ),
    {
        "parameters": {
            "respondWith": "text",
            "responseBody": "={{ $json.html }}",
            "options": {
                "responseHeaders": {
                    "entries": [{"name": "Content-Type", "value": "text/html; charset=utf-8"}]
                }
            },
        },
        "id": node_id("Webhook · Response (confirm page)"),
        "name": "Webhook · Response (confirm page)",
        "type": "n8n-nodes-base.respondToWebhook",
        "typeVersion": 1.1,
        "position": [440, 320],
        "notes": "صفحهٔ تأییدی که کارفرما بعد از کلیک روی لینک ایمیل می‌بیند",
        "notesInFlow": False,
    },
    {
        "parameters": {
            "httpMethod": "GET",
            "path": "article-agent/confirm",
            "responseMode": "responseNode",
            "options": {},
        },
        "id": node_id("Webhook · Confirm"),
        "name": "Webhook · Confirm",
        "type": "n8n-nodes-base.webhook",
        "typeVersion": 2,
        "position": [0, 540],
        "webhookId": "article-agent-confirm",
        "notes": "کار واقعی اینجا انجام می‌شود؛ فقط از دکمهٔ صفحهٔ تأیید فراخوانی می‌شود.",
        "notesInFlow": False,
    },
    code_node(
        "Code · Resolve decision",
        "05-resolve-decision.js",
        [220, 540],
        "بررسی توکن، انقضا، کلیک تکراری و تعیین تصمیم نهایی",
    ),
    {
        "parameters": {
            "conditions": {
                "options": {
                    "caseSensitive": True,
                    "leftValue": "",
                    "typeValidation": "strict",
                    "version": 1,
                },
                "conditions": [
                    {
                        "id": "if-approved",
                        "leftValue": "={{ $json.decision }}",
                        "rightValue": "approve",
                        "operator": {"type": "string", "operation": "equals"},
                    }
                ],
                "combinator": "and",
            },
            "options": {},
        },
        "id": node_id("IF · Approved?"),
        "name": "IF · Approved?",
        "type": "n8n-nodes-base.if",
        "typeVersion": 2,
        "position": [440, 540],
        "notes": "فقط تصمیم approve به شاخهٔ انتشار می‌رود؛ بقیه به ایمیل اطلاع وضعیت",
        "notesInFlow": False,
    },
    code_node(
        "Code · Build WP payloads",
        "06-build-wp-payloads.js",
        [660, 480],
        "آداپتور انتشار: برای هر زبان یک درخواست HTTP می‌سازد (اینجا برای وردپرس)",
    ),
    {
        "parameters": {
            "method": "POST",
            "url": "={{ $json.request.url }}",
            "authentication": "genericCredentialType",
            "genericAuthType": "httpBasicAuth",
            "sendHeaders": True,
            "headerParameters": {
                "parameters": [{"name": "Content-Type", "value": "application/json"}]
            },
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": "={{ JSON.stringify($json.request.body) }}",
            "options": {},
        },
        "id": node_id("HTTP · Publish to site"),
        "name": "HTTP · Publish to site",
        "type": "n8n-nodes-base.httpRequest",
        "typeVersion": 4.2,
        "position": [880, 480],
        "onError": "continueRegularOutput",
        "notes": "ورود با Application Password وردپرس. خطای یک زبان کل فلو را متوقف نمی‌کند.",
        "notesInFlow": False,
    },
    code_node(
        "Code · Collect results",
        "07-collect-results.js",
        [1100, 480],
        "جمع‌بندی نتیجهٔ هر زبان، ثبت وضعیت نهایی و ساخت ایمیل اطلاع‌رسانی",
    ),
    {
        "parameters": {
            "fromEmail": "={{ $json.config.fromEmail }}",
            "toEmail": "={{ $json.config.adminEmail }}",
            "subject": "={{ $json.subject }}",
            "emailFormat": "html",
            "html": "={{ $json.html }}",
            "options": {"appendAttribution": False},
        },
        "id": node_id("Email · Published notice"),
        "name": "Email · Published notice",
        "type": "n8n-nodes-base.emailSend",
        "typeVersion": 2.1,
        "position": [1320, 420],
        "notes": "گزارش انتشار با لینک مقاله‌های منتشرشده",
        "notesInFlow": False,
    },
    {
        "parameters": {
            "fromEmail": "={{ $json.config.fromEmail }}",
            "toEmail": "={{ $json.config.adminEmail }}",
            "subject": "={{ $json.subject }}",
            "emailFormat": "html",
            "html": "={{ $json.html }}",
            "options": {"appendAttribution": False},
        },
        "id": node_id("Email · Decision notice"),
        "name": "Email · Decision notice",
        "type": "n8n-nodes-base.emailSend",
        "typeVersion": 2.1,
        "position": [660, 700],
        "notes": "اطلاع وضعیت برای رد، لینک منقضی یا کلیک تکراری",
        "notesInFlow": False,
    },
    {
        "parameters": {
            "respondWith": "text",
            "responseBody": (
                "=<!doctype html><html lang=\"fa\" dir=\"rtl\"><head><meta charset=\"utf-8\">"
                "<title>وضعیت انتشار مقاله</title></head>"
                "<body style=\"font-family:Tahoma,Arial,sans-serif;padding:48px;text-align:center;line-height:2\">"
                "<h2 style=\"margin:0 0 12px\">انجام شد</h2>"
                "<p style=\"color:#555\">{{ $('Code · Resolve decision').first().json.message }}</p>"
                "<p style=\"color:#999;font-size:13px\">جزئیات در ایمیل شما ارسال شد. این صفحه را می‌توانید ببندید.</p>"
                "</body></html>"
            ),
            "options": {
                "responseHeaders": {
                    "entries": [{"name": "Content-Type", "value": "text/html; charset=utf-8"}]
                }
            },
        },
        "id": node_id("Webhook · Response (decision)"),
        "name": "Webhook · Response (decision)",
        "type": "n8n-nodes-base.respondToWebhook",
        "typeVersion": 1.1,
        "position": [1540, 540],
        "notes": "صفحهٔ سادهٔ تأیید برای کارفرما پس از کلیک روی لینک",
        "notesInFlow": False,
    },
    # ------------------------------------------------------------------- stickies
    sticky(
        "Sticky · Stage 1",
        [-120, -180],
        1800,
        330,
        "## ۱) دریافت مقاله و ساخت پیش‌نویس\n\n"
        "POST `/webhook/article-agent/submit` با بدنهٔ "
        "`{ title, content, source_url, image_url, category }`\n\n"
        "خلاصه‌سازی و ترجمه به انگلیسی و عربی انجام می‌شود و پیش‌نویس با توکن "
        "یک‌بارمصرف ذخیره می‌شود.\n\n"
        "همهٔ تنظیمات (مدل، ایمیل، آدرس سایت، مهلت توکن) در گرهٔ "
        "**Code · Validate input** بالای فایل است.",
        4,
    ),
    sticky(
        "Sticky · Stage 2",
        [-120, 180],
        1800,
        720,
        "## ۲) تأیید کارفرما و انتشار\n\n"
        "لینک داخل ایمیل **اول فقط صفحهٔ تأیید را باز می‌کند**؛ انتشار فقط با دکمهٔ همان "
        "صفحه انجام می‌شود. دلیلش این است که اسکنرهای امنیتی ایمیل (مثل Safe Links) "
        "لینک‌ها را خودشان باز می‌کنند و نباید مقاله را بدون کلیک کارفرما منتشر کنند.\n\n"
        "بعد از تأیید، برای هر زبان یک پست ساخته می‌شود و نتیجه به ایمیل کارفرما گزارش می‌شود.\n\n"
        "توکن یک‌بارمصرف است: کلیک دوباره مقاله را تکراری منتشر نمی‌کند؛ و اگر انتشار "
        "نیمه‌کاره بماند، دوباره فقط زبان جامانده فرستاده می‌شود.",
        5,
    ),
    sticky(
        "Sticky · Setup",
        [1760, -180],
        440,
        780,
        "## برای راه‌اندازی سه Credential لازم است\n\n"
        "**۱. Header Auth** برای مدل زبانی\n"
        "Name: `Authorization`\n"
        "Value: `Bearer <API_KEY>`\n\n"
        "**۲. Basic Auth** برای وردپرس\n"
        "Username: نام کاربری وردپرس\n"
        "Value: Application Password ساخته‌شده در پروفایل کاربر\n\n"
        "**۳. SMTP** برای ارسال ایمیل\n\n"
        "پس از افزودن Credentialها، فلو را **Active** کنید؛ "
        "حافظهٔ توکن‌ها فقط در حالت Active پایدار می‌ماند.",
        6,
    ),
]


CONNECTIONS = {
    "Webhook · Article in": {"main": [[{"node": "Code · Validate input", "type": "main", "index": 0}]]},
    "Code · Validate input": {"main": [[{"node": "Code · Build prompt", "type": "main", "index": 0}]]},
    "Code · Build prompt": {"main": [[{"node": "HTTP · LLM", "type": "main", "index": 0}]]},
    "HTTP · LLM": {"main": [[{"node": "Code · Parse LLM", "type": "main", "index": 0}]]},
    "Code · Parse LLM": {
        "main": [[{"node": "Code · Build approval email", "type": "main", "index": 0}]]
    },
    "Code · Build approval email": {
        "main": [[{"node": "Email · Send approval request", "type": "main", "index": 0}]]
    },
    "Email · Send approval request": {
        "main": [[{"node": "Webhook · Response (submit)", "type": "main", "index": 0}]]
    },
    "Webhook · Decision": {
        "main": [[{"node": "Code · Build confirmation page", "type": "main", "index": 0}]]
    },
    "Code · Build confirmation page": {
        "main": [[{"node": "Webhook · Response (confirm page)", "type": "main", "index": 0}]]
    },
    "Webhook · Confirm": {
        "main": [[{"node": "Code · Resolve decision", "type": "main", "index": 0}]]
    },
    "Code · Resolve decision": {"main": [[{"node": "IF · Approved?", "type": "main", "index": 0}]]},
    "IF · Approved?": {
        "main": [
            [{"node": "Code · Build WP payloads", "type": "main", "index": 0}],
            [{"node": "Email · Decision notice", "type": "main", "index": 0}],
        ]
    },
    "Code · Build WP payloads": {
        "main": [[{"node": "HTTP · Publish to site", "type": "main", "index": 0}]]
    },
    "HTTP · Publish to site": {"main": [[{"node": "Code · Collect results", "type": "main", "index": 0}]]},
    "Code · Collect results": {
        "main": [[{"node": "Email · Published notice", "type": "main", "index": 0}]]
    },
    "Email · Published notice": {
        "main": [[{"node": "Webhook · Response (decision)", "type": "main", "index": 0}]]
    },
    "Email · Decision notice": {
        "main": [[{"node": "Webhook · Response (decision)", "type": "main", "index": 0}]]},
}


def build() -> dict:
    return {
        "name": "Article Agent · خلاصه، ترجمه، تأیید، انتشار",
        "nodes": NODES,
        "connections": CONNECTIONS,
        "active": False,
        "settings": {"executionOrder": "v1", "saveManualExecutions": True},
        "pinData": {},
        "tags": [],
    }


def main() -> int:
    workflow = build()
    TARGET.write_text(
        json.dumps(workflow, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    kinds: dict[str, int] = {}
    for item in NODES:
        kinds[item["type"]] = kinds.get(item["type"], 0) + 1
    print("workflow written:", TARGET.relative_to(ROOT))
    print("nodes:", len(NODES))
    for key in sorted(kinds):
        print("  {:38s} {}".format(key, kinds[key]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
