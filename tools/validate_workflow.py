#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Structural checks on the generated n8n workflow.

This cannot replace importing the file into a real n8n instance, but it catches
the mistakes that actually break an import: dangling connections, duplicate
node names, empty code nodes, references to nodes that do not exist, and
CONFIG keys used by a snippet but never declared in it.

Usage:
    python tools/validate_workflow.py        # exit code 1 when a check fails
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / "n8n" / "articles-agent.workflow.json"
CODE_DIR = ROOT / "n8n" / "code"

ERRORS: list[str] = []
WARNINGS: list[str] = []


def fail(message: str) -> None:
    ERRORS.append(message)


def warn(message: str) -> None:
    WARNINGS.append(message)


def check_workflow() -> dict:
    data = json.loads(WORKFLOW.read_text(encoding="utf-8"))

    nodes = data.get("nodes")
    if not isinstance(nodes, list) or not nodes:
        fail("workflow has no nodes")
        return data

    names = [node.get("name") for node in nodes]
    if len(names) != len(set(names)):
        duplicates = sorted({name for name in names if names.count(name) > 1})
        fail("duplicate node names: {}".format(duplicates))

    by_name = {node["name"]: node for node in nodes}

    for node in nodes:
        for key in ("parameters", "id", "name", "type", "typeVersion", "position"):
            if key not in node:
                fail("node {!r} is missing key {!r}".format(node.get("name"), key))
        if not re.fullmatch(r"[0-9a-f-]{36}", str(node.get("id", ""))):
            fail("node {!r} has a non-UUID id".format(node.get("name")))
        position = node.get("position")
        if not (isinstance(position, list) and len(position) == 2):
            fail("node {!r} has a malformed position".format(node.get("name")))
        if node["type"] == "n8n-nodes-base.code":
            code = node["parameters"].get("jsCode", "")
            if not code.strip():
                fail("code node {!r} has an empty jsCode".format(node["name"]))
            if "return" not in code:
                fail("code node {!r} never returns anything".format(node["name"]))
        if "credentials" in node:
            warn("node {!r} carries credentials; secrets should stay out of the file".format(node["name"]))

    # ---- connections ------------------------------------------------------
    connections = data.get("connections", {})
    for source, outputs in connections.items():
        if source not in by_name:
            fail("connection source {!r} is not a node".format(source))
        for branch in outputs.get("main", []):
            for link in branch:
                target = link.get("node")
                if target not in by_name:
                    fail("connection target {!r} is not a node".format(target))

    referenced = {link["node"] for outputs in connections.values() for branch in outputs.get("main", []) for link in branch}
    for node in nodes:
        kind = node["type"]
        if kind.endswith("stickyNote") or kind.endswith("webhook"):
            continue
        if node["name"] not in referenced and node["name"] not in connections:
            warn("node {!r} is not connected to anything".format(node["name"]))

    # ---- schema details verified against the n8n source -------------------
    # اگر این‌ها برگردند، ایمیل‌ها تبلیغ n8n می‌گیرند، صفحهٔ تأیید به‌صورت متن
    # خام دیده می‌شود، یا پارامتری اضافه می‌شود که روی نود وجود ندارد.
    for node in nodes:
        parameters = node.get("parameters", {})
        if node["type"] == "n8n-nodes-base.emailSend":
            if parameters.get("options", {}).get("appendAttribution") is not False:
                fail(
                    "emailSend {!r} must set options.appendAttribution=false "
                    "(v2.1 defaults it to true and injects an n8n ad)".format(node["name"])
                )
            if parameters.get("emailFormat") not in {"text", "html", "both"}:
                fail("emailSend {!r} has an invalid emailFormat".format(node["name"]))
            if not parameters.get("fromEmail") or not parameters.get("toEmail"):
                fail("emailSend {!r} is missing fromEmail/toEmail".format(node["name"]))
        if node["type"] == "n8n-nodes-base.code" and "options" in parameters:
            fail(
                "code node {!r} carries parameters.options, which Code v2 does not define".format(
                    node["name"]
                )
            )
        if node["type"] == "n8n-nodes-base.respondToWebhook":
            if parameters.get("respondWith") not in {"json", "text"}:
                fail("respondToWebhook {!r} must use respondWith json or text".format(node["name"]))
            if parameters.get("respondWith") == "text":
                headers = (
                    parameters.get("options", {}).get("responseHeaders", {}).get("entries", [])
                )
                if not any(str(entry.get("name", "")).lower() == "content-type" for entry in headers):
                    fail(
                        "respondToWebhook {!r} sends text without a Content-Type header".format(
                            node["name"]
                        )
                    )
        if node["type"] == "n8n-nodes-base.if":
            conditions = parameters.get("conditions", {})
            if conditions.get("combinator") not in {"and", "or"}:
                fail("if {!r} has an invalid combinator".format(node["name"]))
            if "conditions" not in conditions or not isinstance(conditions.get("conditions"), list):
                fail("if {!r} has no conditions list".format(node["name"]))
            if conditions.get("options", {}).get("version") != 1:
                fail(
                    "if {!r} should use conditions.options.version=1 for typeVersion 2".format(
                        node["name"]
                    )
                )

    # ---- webhooks ---------------------------------------------------------
    webhooks = [node for node in nodes if node["type"] == "n8n-nodes-base.webhook"]
    if len(webhooks) != 3:
        fail("expected exactly 3 webhook nodes, found {}".format(len(webhooks)))
    paths = [node["parameters"].get("path") for node in webhooks]
    if len(set(paths)) != len(paths):
        fail("webhook paths are not unique: {}".format(paths))
    required_paths = {"article-agent/submit", "article-agent/decision", "article-agent/confirm"}
    if set(paths) != required_paths:
        fail("webhook paths should be exactly {}, found {}".format(sorted(required_paths), sorted(paths)))

    # ---- ضد اسکنر ایمیل -----------------------------------------------------
    # لینک ایمیل (decision) باید فقط صفحهٔ تأیید را برگرداند و هرگز — حتی با
    # واسطه — به منطق تصمیم نرسد؛ وگرنه اسکنر امنیتی ایمیل مقاله را منتشر می‌کند.
    def reachable(start: str) -> set[str]:
        seen: set[str] = set()
        queue = [start]
        while queue:
            current = queue.pop()
            for branch in connections.get(current, {}).get("main", []):
                for link in branch:
                    target = link.get("node")
                    if target and target not in seen:
                        seen.add(target)
                        queue.append(target)
        return seen

    decision_reach = reachable("Webhook · Decision")
    if "Code · Resolve decision" in decision_reach:
        fail(
            "Webhook · Decision must not reach Code · Resolve decision: "
            "email link scanners would approve articles without a human click"
        )
    if "Webhook · Response (confirm page)" not in decision_reach:
        fail("Webhook · Decision must respond with the confirmation page")

    confirm_reach = reachable("Webhook · Confirm")
    if "Code · Resolve decision" not in confirm_reach:
        fail("Webhook · Confirm must reach Code · Resolve decision")

    ids = [node.get("id") for node in nodes]
    if len(ids) != len(set(ids)):
        fail("node ids are not unique")
    for node in webhooks:
        if node["parameters"].get("responseMode") != "responseNode":
            fail("webhook {!r} must respond using the 'Respond to Webhook' node".format(node["name"]))
        if node["parameters"].get("httpMethod") not in {"GET", "POST"}:
            fail("webhook {!r} has an unexpected httpMethod".format(node["name"]))

    # ---- $('Node name') references ---------------------------------------
    for node in nodes:
        blob = json.dumps(node.get("parameters", {}), ensure_ascii=False)
        for match in re.findall(r"\$\(\s*'([^']+)'\s*\)", blob):
            if match not in by_name:
                fail("node {!r} references a missing node: {!r}".format(node["name"], match))

    return data


def check_snippets() -> None:
    declaration = re.compile(r"const\s+(?:FALLBACK_)?CONFIG\s*=\s*\{([\s\S]*?)\n\};")
    usage = re.compile(r"\bCONFIG\.([A-Za-z_][A-Za-z0-9_]*)")

    for path in sorted(CODE_DIR.glob("*.js")):
        text = path.read_text(encoding="utf-8")
        blocks = declaration.findall(text)
        aliases = re.search(r"const\s+CONFIG\s*=\s*(?!\{)", text)
        used_keys = sorted(set(usage.findall(text)))

        # A snippet may legitimately ignore CONFIG entirely (for example the
        # prompt builder), so only complain when it uses a key it lacks.
        if not used_keys:
            continue

        if not blocks and not aliases:
            fail("{} uses CONFIG but declares no CONFIG block".format(path.name))
            continue

        if not blocks:
            # `const CONFIG = staticData.config` — the keys live elsewhere.
            continue

        declared: set[str] = set()
        for block in blocks:
            declared |= set(re.findall(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:", block, re.MULTILINE))

        for key in used_keys:
            if key not in declared:
                fail("{} uses CONFIG.{} which it never declares".format(path.name, key))

        if "require(" in text:
            warn("{} uses require(); the Code node blocks Node.js modules by default".format(path.name))


def main() -> int:
    if not WORKFLOW.exists():
        print("workflow file not found: run tools/build_workflow.py first")
        return 1

    data = check_workflow()
    check_snippets()

    print("nodes: {}".format(len(data.get("nodes", []))))
    print("connections from: {}".format(len(data.get("connections", {}))))
    for message in WARNINGS:
        print("WARN  " + message)
    for message in ERRORS:
        print("FAIL  " + message)

    if ERRORS:
        print("\n{} problem(s) found".format(len(ERRORS)))
        return 1

    print("\nOK — {} warning(s), no errors".format(len(WARNINGS)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
