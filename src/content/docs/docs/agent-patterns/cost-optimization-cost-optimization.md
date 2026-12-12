---
title: 'Claude API 的成本优化'
description: 'AI 的采用正在呈现出一种熟悉的模式：你基于 AI 构建产品，以保持在智能前沿，但随着产品规模扩大，令牌成本变得难以持续。当前风潮将这种现象称为从“tokenmaxxing”转向“budgetmaxxing”。然而，站得住脚的解决方案并不是降级模型或缩小 AI 用例的范围。相反，我们发现，成功的团队会专注于优化模型周边…'
lastUpdated: 2026-08-09
sidebar:
  order: 1
---

AI 的采用正在呈现出一种熟悉的模式：你基于 AI 构建产品，以保持在智能前沿，但随着产品规模扩大，令牌成本变得难以持续。当前风潮将这种现象称为从“tokenmaxxing”转向“budgetmaxxing”。然而，站得住脚的解决方案并不是降级模型或缩小 AI 用例的范围。相反，我们发现，成功的团队会专注于优化模型周边的架构，以达到智能与成本的帕累托前沿。

本指南列出了 Anthropic 应用 AI 团队带领开发者优化 API 支出的检查清单，帮助他们在不牺牲产品质量的前提下控制开支。概览如下：

1. **开始优化之前** – 先用能力足够强的模型让产品跑起来，构建评估并测量基线
2. **提示缓存** – 在后续轮次中复用令牌，而不是重新处理
3. **输入令牌管理** – 让模型通过工具自行发现上下文
4. **智能体循环效率** – 避免多轮上下文不断累积
5. **输出令牌管理** – 为模型设定更严格的生成约束
6. **Batch API** – 将非交互式工作负载延后到异步队列中处理
7. **模型选择与推理力度** – 找到仍能达到质量标准的最经济档位

请注意，模型选择排在靠后的位置。它是最容易调整的杠杆，但会直接限制产品的智能水平。本指南的目标是在维持智能上限的同时，从那些对产品表现没有实质性提升的开支中节省成本。

## 先决条件 {#prerequisites}

> **注意**：从头到尾运行本指南大约需要 \$40 的 API 额度。我们建议只在想要试验输入时才实时运行代码单元。

运行此笔记本需要：

- **Anthropic API 密钥**，用于调用 Claude API（[获取 API 密钥](https://platform.claude.com/settings/keys)）
- **Python 3.10+**，以及 `anthropic`、`matplotlib`、`pillow` 和 `python-dotenv` 软件包
- 与此笔记本位于同一目录的 **`assets/` 目录**，可从 [cookbooks repo](https://github.com/anthropics/claude-cookbooks) 获取

## 设置 {#setup}

开始之前，请在此目录中创建一个 `.env` 文件，并填入 Anthropic API 密钥：`ANTHROPIC_API_KEY=your-anthropic-api-key`。然后安装并导入所需的几个依赖项，包括 [Anthropic 的 Python SDK](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/python)。

```python
%%capture
%pip install --upgrade anthropic matplotlib pillow python-dotenv
```


```python
import base64
import copy
import csv
import io
import json
import textwrap
import time
from datetime import datetime
from functools import partial
from pathlib import Path

import anthropic
import matplotlib.pyplot as plt
from dotenv import load_dotenv
from IPython.display import HTML, display
from PIL import Image

load_dotenv()
client = anthropic.Anthropic()
```


准备就绪后，定义基础模型和定价方案。本笔记本默认使用 Opus 作为主力模型，但你的用例可能需要不同的智能上限——下一节中的基线评估将帮助我们确定合适的起点。这里我们只载入一些辅助函数，以便清晰地查看评估结果。

要*优化*成本，我们就需要确保每一轮都在*测量*成本。Anthropic API 会在 `usage` 字段中提供输入、输出和缓存令牌数量。下面我们定义 `usage_cost()`，使用[当前的每百万令牌价格](https://platform.claude.com/docs/en/about-claude/pricing)，将这些原始数量换算成美元金额。请注意，下面的 `PRICING` 表和缓存倍率是撰写本文时的标价快照；随着新模型发布或优惠价格到期，每个令牌的费率都可能变化。

```python
FABLE = "claude-fable-5"
OPUS = "claude-opus-5"
SONNET = "claude-sonnet-5"
HAIKU = "claude-haiku-4-5"

# Our default model for this notebook
MODEL = OPUS

# $/M tokens
PRICING = {
    FABLE: {"in": 10.00, "out": 50.00},
    OPUS: {"in": 5.00, "out": 25.00},
    SONNET: {"in": 2.00, "out": 10.00},
    HAIKU: {"in": 1.00, "out": 5.00},
}


def usage_cost(usage, model=MODEL, batch=False):
    p = PRICING[model]
    m = 1_000_000
    # Cache-write tokens may be split by TTL; fall back to the aggregate
    cc = getattr(usage, "cache_creation", None)
    w5m = getattr(cc, "ephemeral_5m_input_tokens", 0) or 0
    w1h = getattr(cc, "ephemeral_1h_input_tokens", 0) or 0
    if not (w5m or w1h):
        w5m = usage.cache_creation_input_tokens or 0
    cost = (
        (usage.input_tokens or 0) * p["in"] / m
        + w5m * p["in"] * 1.25 / m
        + w1h * p["in"] * 2.00 / m
        + (usage.cache_read_input_tokens or 0) * p["in"] * 0.10 / m
        + (usage.output_tokens or 0) * p["out"] / m
    )
    # Advisor iterations bill at the advisor model's rate, separately
    for it in getattr(usage, "iterations", None) or []:
        if getattr(it, "type", None) == "advisor_message":
            cost += usage_cost(it, model=it.model)
    return cost * (0.5 if batch else 1.0)


_hdr_printed = False


def print_usage(label, usage, model=MODEL, batch=False, cache=True):
    global _hdr_printed
    cw = f" {'cache_w':>8s} {'cache_r':>8s}" if cache else ""
    if not _hdr_printed:
        print(f"{'':32s} {'in':>7s}{cw} {'out':>7s} {'cost':>10s}")
        _hdr_printed = True
    c = usage_cost(usage, model, batch)
    cv = (
        (f" {usage.cache_creation_input_tokens or 0:>8d} {usage.cache_read_input_tokens or 0:>8d}")
        if cache
        else ""
    )
    print(
        f"{label:32s} {usage.input_tokens or 0:>7d}{cv} "
        f"{usage.output_tokens or 0:>7d} {f'${c:.4f}':>10s}"
    )
    return c


def reset_usage_header():
    global _hdr_printed
    _hdr_printed = False


print(f"{'model':<18s} {'$/M in':>8s} {'$/M out':>9s}")
for m, p in PRICING.items():
    tag = "  <- our default" if m == MODEL else ""
    print(f"{m:<18s} {p['in']:>8.2f} {p['out']:>9.2f}{tag}")
```


```python
# Shared eval output format
def results_table(rows, *, numbered=False, ref="baseline"):
    """rows: [(label, trials)], each trial {"correct", "n", "per_task", "turns"}.
    The first row is the cost baseline"""
    base = sum(t["per_task"] for t in rows[0][1]) / len(rows[0][1])
    head = [
        "config",
        "trials (pass/n)",
        "mean pass",
        "requests",
        "$ / task",
        "$ / 10k tasks",
        f"vs {ref}",
    ]
    if numbered:
        head.insert(0, "#")
    body = []
    for i, (label, trials) in enumerate(rows, 1):
        n = trials[0]["n"]
        passes = [t["correct"] for t in trials]
        mean = sum(passes) / (len(passes) * n)
        cost = sum(t["per_task"] for t in trials) / len(trials)
        turns = sum(t["turns"] for t in trials) / len(trials)
        delta = "—" if i == 1 else f"{cost / base - 1:+.0%}"
        vals = ([f"[{i:2d}]"] if numbered else []) + [
            label,
            " · ".join(f"{p}/{n}" for p in passes),
            f"{mean:.0%}",
            f"{turns:.0f}",
            f"${cost:.4f}",
            f"${cost * 10_000:,.0f}",
            delta,
        ]
        tds = "".join(
            f'<td style="white-space:pre;text-align:{"left" if j <= 1 + numbered else "right"}">{v}</td>'
            for j, v in enumerate(vals)
        )
        body.append(f"<tr>{tds}</tr>")
    ths = "".join(f"<th>{h}</th>" for h in head)
    return HTML(f"<table><thead><tr>{ths}</tr></thead><tbody>{''.join(body)}</tbody></table>")


_TRIAL_COLS = "{cfg:<34}{trial:>6}{passed:>9}{turns:>10}{ptask:>11}{p10k:>15}   {misses}"


def trial_header():
    print(
        _TRIAL_COLS.format(
            cfg="config",
            trial="trial",
            passed="pass/n",
            turns="requests",
            ptask="$ / task",
            p10k="$ / 10k tasks",
            misses="misses",
        ),
        flush=True,
    )


def trial_row(label, trial, res, note=""):
    """res: one trial dict — {"correct", "n", "per_task", "turns", "misses"}"""
    misses = ", ".join(res.get("misses") or []) or "—"
    print(
        _TRIAL_COLS.format(
            cfg=label,
            trial=trial,
            passed=f"{res['correct']}/{res['n']}",
            turns=res["turns"],
            ptask=f"${res['per_task']:.4f}",
            p10k=f"${res['per_task'] * 10_000:,.0f}",
            misses=misses,
        )
        + (f"   ({note})" if note else ""),
        flush=True,
    )


def context_header(width=44):
    print(
        f"{'':<32s} {'context window':<{width}s}  {'cache_w':>10s} {'cache_r':>10s}  tokens in context",
        flush=True,
    )


def context_bar(label, seen, prev=None, cache_w=None, cache_r=None, *, full=180_000, width=44):
    """Per-turn context size: solid bar for tokens the model saw. `prev` shows
    the turn-over-turn delta; cache_w/cache_r log how much of the turn was a
    cache write vs a cache read."""
    solid = min(width, round(seen / full * width))
    bar = "█" * solid
    delta = f" ({seen - prev:+,})" if prev is not None else ""
    cache = f"{cache_w:>10,} {cache_r:>10,} " if cache_w is not None else ""
    print(f"{label:<32s} {bar:<{width}s}  {cache}{seen:>8,}{delta}", flush=True)
```


为了让这次成本优化练习贴近实际，我们将使用一个体现应用 AI 团队可能在实务中遇到的用例：为虚构的汽车保险公司 Acme Insurance 构建理赔定损智能体。下面的代码单元会从 `assets/` 加载合成数据，作为智能体所需的环境上下文。它模拟了真实生产后端，但不包含所有底层基础设施。

下一个代码单元定义智能体的系统提示和工具架构（统称为“前缀”）。系统提示为智能体指定角色，规定所需的响应格式，并嵌入了 `assets/policy_manual.md` 中一份约 12K 令牌的完整核保手册。智能体有八项可通过工具调用的调查操作（提取理赔、保单、欺诈评分、维修估价和照片），此外还有四种终结判定（`approve_claim`、`deny_claim`、`route_to_supervisor`、`refer_to_siu`），循环会监控这些判定。末尾的 `count_tokens` 会显示在添加第一轮用户输入前，这个固定前缀所占用的令牌数。

```python
# Load in mock data from CSVs in the Cookbook's assets/ directory
with open("assets/claims.csv") as f:
    CLAIMS = {r["id"]: r for r in csv.DictReader(f)}

with open("assets/repair_parts.csv") as f:
    PARTS = list(csv.DictReader(f))

PHOTOS = {}
with open("assets/damage_photos.csv") as f:
    for r in csv.DictReader(f):
        PHOTOS.setdefault(r["claim_id"], []).append(r)

PRIORS = {}
with open("assets/prior_claims.csv") as f:
    for r in csv.DictReader(f):
        PRIORS.setdefault(r["policyholder_id"], []).append(
            {k: r[k] for k in ("prior_ref", "loss_date", "type", "amount_usd", "shop", "flagged")}
        )

# Each tool projects a slice of the wide claims row so payloads stay scoped
_CLAIM_COLS = (
    "id",
    "policyholder_id",
    "loss_date",
    "reported_date",
    "loss_state",
    "description",
    "other_parties",
    "estimate_usd",
)
_POLICY_COLS = (
    "policyholder_id",
    "collision",
    "comprehensive",
    "deductible_usd",
    "status",
    "inception_date",
    "exclusions",
    "excluded_drivers",
)
_HIST_COLS = (
    "policyholder_id",
    "prior_claims_12mo",
    "prior_claims_5yr",
    "tenure_years",
    "on_watch_list",
)
_FRAUD_COLS = ("siu_score", "indicators", "fraud_note")


def _slice(cid, cols):
    return json.dumps({k: CLAIMS.get(cid, {}).get(k, "") for k in cols})


def _estimate_text(cid):
    """Fallback itemized estimate: catalog parts filtered to the claim's damage
    area (and tier-1 only for minor damage), apportioned to sum to estimate_usd"""
    c = CLAIMS.get(cid, {})
    total = float(c.get("estimate_usd", 0))
    areas = set((c.get("damage_area") or "front").split(";"))
    parts = [
        p
        for p in PARTS
        if p["area"] in areas and (c.get("severity") == "major" or p["tier"] == "1")
    ] or PARTS
    hrs = [float(p["labor_hrs"]) for p in parts]
    rows, remaining = [], total
    for i, (p, h) in enumerate(zip(parts, hrs, strict=True), 1):
        amt = round(total * h / sum(hrs), 2) if i < len(parts) else round(remaining, 2)
        remaining -= amt
        rows.append(
            f"{i:02d}  {p['part']:22s}  R&R   labor {p['labor_hrs']}h "
            f"@ ${p['rate_per_hr']}/hr   part OEM #{p['oem_no']}   ${amt:>9,.2f}"
        )
    return (
        f"CERTIFIED COLLISION CENTER — ESTIMATE OF RECORD\n"
        f"Claim {cid} · prepared {CLAIMS.get(cid, {}).get('reported_date', '')}\n\n"
        + "\n".join(rows)
        + f"\n\nSUBTOTAL PARTS+LABOR ${total:,.2f}\n"
        "Notes: OEM where available; supplements pending teardown; "
        "photos on file; labor rates per §3.4 regional caps."
    )


def _photo_metadata(cid):
    return "\n".join(
        f"IMG_{cid[-3:]}_{r['seq']:>02s}.jpg  3024x4032  {r['timestamp']}  appraiser: {r['note']}"
        for r in PHOTOS.get(cid, [])
    )


def _manual_section(query):
    """Slice the manual by section number ('6', '5.2') or title keyword; unmatched queries get the contents"""
    q = str(query).lower().replace("section", "").strip(" .:#")
    lines = POLICY_MANUAL.split("\n")
    heads = [
        (i, len(ln) - len(ln.lstrip("#")), ln.lstrip("# ").removeprefix("Section "))
        for i, ln in enumerate(lines)
        if ln.startswith(("## ", "### "))
    ]
    for k, (i, level, head) in enumerate(heads):
        num, title = head.replace(":", "").split(" ", 1)
        if q and (q == num or q in title.lower()):
            end = next((j for j, lv, _ in heads[k + 1 :] if lv <= level), len(lines))
            return "\n".join(lines[i:end])
    return "No matching section. Contents:\n" + "\n".join(h for _, lv, h in heads if lv == 2)


def execute_tool(name, args):
    cid = args.get("claim_id", "")
    ph = args.get("policyholder_id", "")
    if ph and not cid:
        cid = next((k for k, v in CLAIMS.items() if v["policyholder_id"] == ph), "")
    if name in TERMINAL:
        return json.dumps({"recorded": name, **args})
    if name == "get_claim":
        return _slice(cid, _CLAIM_COLS)
    if name == "get_policy":
        return _slice(cid, _POLICY_COLS)
    if name == "get_customer_history":
        hist = {k: CLAIMS.get(cid, {}).get(k, "") for k in _HIST_COLS}
        hist["prior_claims"] = PRIORS.get(hist.get("policyholder_id", ""), [])
        return json.dumps(hist)
    if name == "check_fraud_signals":
        return _slice(cid, _FRAUD_COLS)
    if name == "lookup_repair_estimate":
        doc = Path(f"assets/estimates/{cid}.txt")
        return doc.read_text() if doc.exists() else _estimate_text(cid)
    if name == "get_damage_photos":
        return _photo_metadata(cid) or "No photos on file."
    if name == "read_manual":
        return _manual_section(args.get("section", ""))
    if name == "calculate_payout":
        c = CLAIMS.get(cid, {})
        est, ded = float(c.get("estimate_usd", 0)), float(c.get("deductible_usd", 0))
        return json.dumps(
            {"claim_id": cid, "estimate": est, "deductible": ded, "payout": max(est - ded, 0)}
        )
    return json.dumps({"tool": name, "args": args, "result": "ok"})
```


```python
POLICY_MANUAL = Path("assets/policy_manual.md").read_text()

SYSTEM_PROMPT = (
    "You are a Senior Adjuster in Acme Insurance's auto claims unit; your payment "
    "and denial authority is set out in Section 6 of the underwriting manual below. "
    "Standard investigation on every claim: retrieve the claim record, the policy, "
    "the policyholder's claim history, and the SIU fraud-indicator score before "
    "deciding; pull the estimate, photos, or additional documents only when the "
    "decision turns on them. Adjudicate strictly per the manual: decide claims within "
    "your authority yourself, and escalate only where the manual requires it: "
    "`route_to_supervisor` for the supervisor review or higher-authority approval the "
    "manual specifies, `refer_to_siu` for the manual's mandatory SIU referrals. Conclude "
    "every adjudication by calling exactly one of `approve_claim`, `deny_claim`, "
    "`route_to_supervisor`, or `refer_to_siu`.\n\n"
    "=== UNDERWRITING MANUAL ===\n"
    f"{POLICY_MANUAL}\n"
    "=== END MANUAL ==="
)


def _tool(name, description, params):
    return {
        "name": name,
        "description": description,
        "input_schema": {
            "type": "object",
            "properties": {k: {"type": "string", "description": v} for k, v in params.items()},
            "required": list(params),
        },
    }


TOOLS = [
    _tool("get_claim", "Retrieve the full claim record.", {"claim_id": "Claim ID, e.g. CLM-001"}),
    _tool("get_policy", "Retrieve the policy bound to a claim.", {"claim_id": "Claim ID"}),
    _tool(
        "get_customer_history",
        "List the policyholder's prior claims.",
        {"policyholder_id": "Policyholder ID"},
    ),
    _tool(
        "lookup_repair_estimate",
        "Get the itemized repair estimate for a claim.",
        {"claim_id": "Claim ID"},
    ),
    _tool(
        "check_fraud_signals",
        "Run SIU fraud-indicator scoring on a claim.",
        {"claim_id": "Claim ID"},
    ),
    _tool(
        "get_damage_photos", "Retrieve damage-photo metadata for a claim.", {"claim_id": "Claim ID"}
    ),
    _tool(
        "calculate_payout",
        "Compute payout after deductible and depreciation.",
        {"claim_id": "Claim ID"},
    ),
    _tool(
        "request_docs",
        "Request additional documentation from the insured.",
        {"claim_id": "Claim ID", "docs": "Comma-separated doc types"},
    ),
    _tool(
        "approve_claim",
        "Record an APPROVE decision.",
        {"claim_id": "Claim ID", "amount": "Payout in USD"},
    ),
    _tool(
        "deny_claim",
        "Record a DENY decision with an exclusion code.",
        {"claim_id": "Claim ID", "code": "Exclusion code"},
    ),
    _tool(
        "route_to_supervisor",
        "Send the claim up for the supervisor review or higher-authority approval the manual "
        "requires (fraud-indicator score in the 3-5 band; payment above your authority).",
        {"claim_id": "Claim ID", "reason": "Why"},
    ),
    _tool(
        "refer_to_siu",
        "File the mandatory referral to the fraud unit (SIU, form SIU-REF-1) when the manual requires it: "
        "fraud-indicator score of 6 or higher, or any Section 5.2 mandatory trigger.",
        {"claim_id": "Claim ID", "reason": "Why"},
    ),
]

TERMINAL = {
    "approve_claim": "APPROVE",
    "deny_claim": "DENY",
    "route_to_supervisor": "SUPERVISOR",
    "refer_to_siu": "FRAUD",
}

n_tokens = client.messages.count_tokens(
    model=MODEL,
    system=SYSTEM_PROMPT,
    tools=TOOLS,
    messages=[{"role": "user", "content": "hi"}],
).input_tokens

print(f"--- system prompt ({len(SYSTEM_PROMPT):,} chars) ---\n")
print(SYSTEM_PROMPT[:280] + "...\n")
print(f"--- tools ({len(json.dumps(TOOLS)):,} chars) ---\n")
print(textwrap.fill(", ".join(t["name"] for t in TOOLS), 84))
print(f"\nStatic prefix (system + tools): {n_tokens:,} tokens")
```


## 开始优化之前 {#before-you-start-optimizing}

首先要确保智能体确实能正常工作，不论其单位经济效益是否能够规模化。如果你连一个能够解决问题的智能体都做不出来，就肯定无法做出成本最优的智能体。开始时请使用 Opus 或 Fable；应当维持较高的智能上限，并优先尝试其他成本优化杠杆，而不是牺牲智能体整体的推理能力。

要确定智能体在多大程度上能够胜任，就需要一套同时衡量**通过率**和**每项任务成本**的评估。我们衡量每项任务的成本，而非每个令牌的成本，因为即使模型标价更高，只要能用更少的轮次完成工作，也可能是更省钱的选择。通过率则让我们能够设定质量标准，在降低每项任务成本的同时，确保智能体本身的质量不下降。

评估不必复杂；只要选取少量有代表性的任务，并准备好正确答案，就足以发现回归问题。更多关于构建评估套件的建议，请参阅[这篇博客文章](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)。在本指南中，我们将使用 `claims.csv` 中的十条理赔记录，其正确判定均已由人工标注。

```python
with open("assets/eval_set.csv") as f:
    EVAL_CLAIMS = list(csv.DictReader(f))

print(f"Eval set: {len(EVAL_CLAIMS)} claims")
for c in EVAL_CLAIMS:
    print(f"  {c['id']} → expected {c['expected']}")
```


下面的 `adjudicate()` 函数定义了我们的智能体配置。我们将在未优化的状态下运行基线评估——假设这就是我们接手时智能体的状态。它使用 `effort=high` 的 Opus，采用完整工具循环，不启用缓存，也不管理上下文。Opus High 应当能够正确分类所有评估理赔，并留有充足的智能余量，以应对更难的问题。`run_eval()` 会让它依次处理全部十条理赔记录，并输出评分结果。

```python
def adjudicate(
    claim,
    *,
    model=MODEL,
    effort="high",
    tools=None,
    betas=None,
    cache=False,
    cache_system=False,
    system_prompt=None,
    system_suffix=None,
    max_turns=6,
):
    """Agentic loop: investigate with tools, conclude via a terminal tool call.
    Returns (verdict, total_cost, n_turns)"""
    create = client.beta.messages.create if betas else client.messages.create
    system = (
        f"[trial {getattr(run_eval, 'nonce', 0)}]\n\n"
        + (system_prompt or SYSTEM_PROMPT)
        + (f"\n\n{system_suffix}" if system_suffix else "")
    )
    extra = {}
    # Haiku takes neither thinking nor effort
    if model != HAIKU:
        extra |= {"thinking": {"type": "adaptive"}, "output_config": {"effort": effort}}
    if cache:
        extra["cache_control"] = {"type": "ephemeral"}
    # Explicit breakpoint so later claims read the static prefix instead of rewriting it
    if cache_system:
        system = [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]
    if betas:
        extra["betas"] = betas
    messages = [{"role": "user", "content": f"Adjudicate claim {claim['id']}: {claim['summary']}"}]
    cost, verdict, turns = 0.0, None, 0
    for turns in range(1, max_turns + 1):  # noqa: B007
        r = create(
            model=model,
            max_tokens=4096,
            system=system,
            tools=(tools if tools is not None else TOOLS),
            messages=messages,
            **extra,
        )
        cost += usage_cost(r.usage, model)
        messages.append({"role": "assistant", "content": r.content})
        calls = [b for b in r.content if b.type == "tool_use"]
        for tu in calls:
            if tu.name in TERMINAL:
                verdict = TERMINAL[tu.name]
        if verdict or not calls:
            break
        messages.append(
            {
                "role": "user",
                "content": [
                    {
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": execute_tool(tu.name, tu.input),
                    }
                    for tu in calls
                ],
            }
        )
    return verdict or "NONE", cost, turns


def run_eval(adjudicate_fn, label, *, quiet=False, trial=1):
    """One pass over the eval set. Verbose mode traces every claim (used once,
    for the baseline); quiet mode prints a single trial_row(). Either way the
    trial's numbers land in run_eval.last for the summary tables"""
    # Reset the cache on each trial for a fair comparison
    run_eval.nonce = time.time_ns()
    if not quiet:
        print(label, flush=True)
    total, correct, turns, misses = 0.0, 0, 0, []
    for claim in EVAL_CLAIMS:
        decision, cost, n = adjudicate_fn(claim)
        ok = decision == claim["expected"]
        total += cost
        turns += n
        correct += ok
        if not ok:
            misses.append(claim["id"])
        if not quiet:
            exp = f"(exp {claim['expected']})"
            print(
                f"  {'✓' if ok else '✗'} {claim['id']}  {decision:<10} {exp:<16} "
                f"{n} turns  ${cost:.4f}",
                flush=True,
            )
    per_task = total / len(EVAL_CLAIMS)
    run_eval.last = {
        "correct": correct,
        "n": len(EVAL_CLAIMS),
        "per_task": per_task,
        "turns": turns,
        "misses": misses,
    }
    if quiet:
        trial_row(label, trial, run_eval.last)
    else:
        print(
            f"  → {correct}/{len(EVAL_CLAIMS)} correct · {turns} turns · "
            f"${per_task:.4f}/task · ${total:.4f} total\n",
            flush=True,
        )
    return per_task


# Baseline run on Opus High
run_eval(
    lambda c: adjudicate(c),
    "baseline (opus · effort=high)",
)
BASELINE_TRIAL = dict(run_eval.last)
```


基线运行的结果是**10/10 正确**，每项任务约花费 **\$0.29**。如果一年处理一百万条理赔，每项任务成本每降低一美分，年度开支就能节省约 \$10K。但我们的质量标准很高——在理赔场景中，错误标签的代价高于推理成本的节省，因此我们会将质量标准维持在接近 100% 的准确率。这意味着，优化时我们要争取在全部 10 个评估案例都正确的同时，将每项任务的成本降到约 **\$0.29** 以下。

> **注意**：模型输出具有非确定性，因此相同配置在不同运行中可能得到不同的通过率和每项任务成本。本笔记本中的实时评估运行结果可能与我们在文本中硬编码的结果不同。为自己的智能体进行成本优化审计时，请务必运行多次并行试验，这样才能依据具有代表性的结果分布做出决策，而不是只看单个样本。

## 提示缓存 {#prompt-caching}

我们采用的第一种成本优化策略是提示缓存。目前，系统提示和工具架构约占 13K 个令牌，而每处理一条理赔的每一轮，我们都要按完整输入价格重新处理这些内容。但这些内容并不会改变，那我们为什么要反复为它们支付全价呢？

这时就要用到[提示缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)——它可以将已处理的前缀临时存储在服务器端，让 Claude 在多次调用之间复用。缓存五分钟的费用是正常输入价格的 1.25 倍，缓存一小时则是 2 倍；之后，只要前缀块没有变化，重新处理这些令牌的成本就只占输入价格的一小部分。对于这里使用的模型，这一比例是 0.1 倍；一些较新的模型比例还要更低。只需在静态前缀之后放置一个“断点”，即可声明要缓存的前缀。提示缓存能显著节省多轮对话的成本，而且不会牺牲输出质量，因此我们通常会优先使用这一杠杆。

最简单的入门方式是使用顶层[**自动缓存**](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#automatic-caching)。在请求中传入 `cache_control={"type": "ephemeral"}`，API 就会在最后一个可缓存块之后放置一个断点，并随着对话增长向前移动。下面，我们分别在启用和不启用自动缓存的情况下，就同一条理赔提出两个后续问题。请留意 `cache_r` 列——不启用缓存时，它会一直为零，每次调用都要为相同的系统提示和工具定义重新付费；启用缓存后，第一次调用只需支付少量写入溢价，第二次调用则可以按这些模型十分之一的价格读取整个前缀。

```python
claim = EVAL_CLAIMS[0]
followups = [
    "Is this loss covered under the policy?",
    "What payout amount would you recommend?",
]


def converse(label, *, cache=False):
    """Ask each follow-up in a growing conversation. A fresh nonce per run keeps
    the prefix cold"""
    run_nonce = f"(cache demo session {time.time_ns()})\n\n"
    messages = [{"role": "user", "content": f"Claim {claim['id']}: {claim['summary']}"}]
    total = 0.0
    for i, q in enumerate(followups, 1):
        prefix = run_nonce
        messages.append({"role": "user", "content": q})
        r = client.messages.create(
            model=MODEL,
            max_tokens=512,
            system=prefix + SYSTEM_PROMPT,
            tools=TOOLS,
            tool_choice={"type": "none"},  # keep tools in the (cached) prefix; answer in prose
            messages=messages,
            **({"cache_control": {"type": "ephemeral"}} if cache else {}),
        )
        total += print_usage(f"{label} · claim A · call {i}", r.usage)
        messages.append({"role": "assistant", "content": r.content})
    return total


# BEFORE — no cache_control, every turn re-processes the full manual + tools
reset_usage_header()
t1 = converse("no caching")
print(f"→ total ${t1:.4f}\n")

# AFTER — top-level auto caching
reset_usage_header()
t2 = converse("auto cache", cache=True)
print(f"→ total ${t2:.4f}")
print(f"→ {(1 - t2 / t1):.0%} cheaper vs no caching")
```

只有当前缀确实稳定时，自动缓存才会发挥作用。最常见的“破坏缓存”的方式，是在系统提示词或工具描述中放入动态内容（时间戳、请求 ID、用户名）。前缀在你看来可能一模一样，但每次调用的缓存键都不同，于是你会发现 `cache_read` 一直为零。

解决办法是**让静态前缀的字节内容保持稳定**，并把所有易变内容放到断点之后。下面的单元格中，“之前”的运行会把 `datetime.now()` 写入系统提示词，因此从未命中缓存；“之后”的运行则在该区块上放置显式的 `cache_control` 标记来固定系统提示词，然后把时间戳移到用户轮次中。模型收到的信息相同，但现在静态内容只需付费处理一次。

```python
# Both variants build off the same base, the only delta is where the timestamp goes
STABLE_PREFIX = f"(byte-stable demo {time.time_ns()})\n\n" + SYSTEM_PROMPT

reset_usage_header()


# Anti-pattern: a dynamic timestamp at the top of the system prompt
def ask_unstable(question):
    stamped = f"Current adjuster session started: {datetime.now().isoformat()}\n\n" + STABLE_PREFIX
    return client.messages.create(
        model=MODEL,
        max_tokens=512,
        tools=TOOLS,
        system=[{"type": "text", "text": stamped, "cache_control": {"type": "ephemeral"}}],
        messages=[
            {"role": "user", "content": f"Claim {claim['id']}: {claim['summary']}\n\n{question}"}
        ],
    )


t1 = 0.0
for i, q in enumerate(followups, 1):
    t1 += print_usage(f"unstable · claim A · call {i}", ask_unstable(q).usage)
print(f"→ total ${t1:.4f}\n")

reset_usage_header()


# Fix: freeze the system prompt; move volatile context into the user turn
def ask_stable(question):
    return client.messages.create(
        model=MODEL,
        max_tokens=512,
        tools=TOOLS,
        system=[{"type": "text", "text": STABLE_PREFIX, "cache_control": {"type": "ephemeral"}}],
        messages=[
            {
                "role": "user",
                "content": (
                    f"[session_started={datetime.now().isoformat()}]\n"
                    f"Claim {claim['id']}: {claim['summary']}\n\n{question}"
                ),
            }
        ],
    )


t2 = 0.0
for i, q in enumerate(followups, 1):
    t2 += print_usage(f"byte-stable · claim A · call {i}", ask_stable(q).usage)
print(f"→ total ${t2:.4f}")
print(f"→ {(1 - t2 / t1):.0%} cheaper vs unstable prefix")
```


自动缓存会提供一个可移动的断点。有时你需要更精细的控制，通常是因为前缀的不同层变化速率不同。[**显式断点**](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#explicit-cache-breakpoints)允许你自行放置最多四个 `cache_control` 标记，这样即使下游内容（每项索赔的上下文）发生变化，上游层级（系统提示词中的策略手册）仍可命中缓存。

下面的单元格会针对三项不同的索赔提出同一个问题。第一轮中，动态的、针对每项索赔的受理材料位于系统区块开头，因此前缀从第一个 token 起就不相同。第二轮中，手册放在最前面，断点设在手册之后，而每项索赔的材料则作为未缓存的后缀；因此，手册在第 1 项索赔时写入缓存，在第 2 项和第 3 项索赔时从缓存读取。

```python
# One question about three claims
MANUAL = f"(intake session {time.time_ns()})\n\n" + SYSTEM_PROMPT
claim_ids = ["CLM-001", "CLM-002", "CLM-003"]


def intake_packet(cid):
    """Full per-claim intake context (~1.1K tokens)"""
    return "\n\n".join(
        [
            f"=== CLAIM {cid} INTAKE ===",
            execute_tool("get_claim", {"claim_id": cid}),
            execute_tool("get_policy", {"claim_id": cid}),
            execute_tool("get_customer_history", {"claim_id": cid}),
            execute_tool("check_fraud_signals", {"claim_id": cid}),
            execute_tool("get_damage_photos", {"claim_id": cid}),
            execute_tool("lookup_repair_estimate", {"claim_id": cid}),
        ]
    )


def run(label, system_for):
    reset_usage_header()
    total = 0.0
    for i, cid in enumerate(claim_ids, 1):
        r = client.messages.create(
            model=MODEL,
            max_tokens=512,
            tools=TOOLS,
            tool_choice={"type": "none"},
            system=system_for(cid),
            messages=[{"role": "user", "content": followups[0]}],
        )
        total += print_usage(f"{label} · claim {i}", r.usage)
    print(f"→ total ${total:.4f}")
    return total


# BEFORE — variable content first, bytes diverge from the start of the system block
t1 = run(
    "variable-first",
    lambda cid: [
        {
            "type": "text",
            "text": intake_packet(cid) + "\n\n" + MANUAL,
            "cache_control": {"type": "ephemeral"},
        }
    ],
)
print()

# AFTER — stable manual first with the breakpoint after it
t2 = run(
    "stable-first",
    lambda cid: [
        {"type": "text", "text": MANUAL, "cache_control": {"type": "ephemeral"}},
        {"type": "text", "text": intake_packet(cid)},
    ],
)
print(f"→ {(1 - t2 / t1):.0%} cheaper vs variable-first")
```


当你需要混合使用[**TTL**](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#1-hour-cache-duration)（例如，持久内容如策略手册使用 1 小时缓存，易变内容如对话历史使用 5 分钟缓存），或者有一个繁忙的代理循环，在调用之间追加了超过约 20 个内容区块时，显式断点也很有用，因为缓存查找只会从断点向前回溯这么多内容。

如果你有多轮代理，或者在多个对话中重复使用相同的提示词和工具，提示词缓存可以显著节省成本。为最大限度提高命中率，请记住以下常见的缓存失效因素：

- **在断点之前放置动态内容** – 时间戳或一组新工具等任何字节变化都会产生新的缓存写入，因此应将动态内容放进最新的用户轮次，并让更早的轮次保持原样。
- **在对话中途切换模型** – 缓存按模型区分，因此将某一轮路由到不同的模型字符串时，缓存会重置。
- **在对话中途更改顶层 `effort`** – 努力程度会被渲染到提示词中，因此在请求之间更改 `output_config.effort` 会使缓存失效。在一次对话中保持其不变；或者在支持该功能的模型上使用[按消息更改努力程度](https://platform.claude.com/docs/en/build-with-claude/effort#change-effort-mid-conversation-beta)（测试版），这样可以保留缓存。
- **每轮都压缩历史记录** – 重写历史记录会使该点之后的缓存失效，因此应减少修剪先前消息的频率（详见[§代理循环效率](#agent-loop-efficiency)）。如果模型运行了[保留思考内容](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)检查，重写历史记录也会使之后的每个思考区块失效。

我们建议在成本优化期间和之后跟踪缓存命中率，以确保没有引入任何破坏性变更。[Claude Console](https://platform.claude.com/usage)会显示缓存读取和写入的 token 占比；你也可以记录每个响应中的 `usage.cache_read_input_tokens` 和 `usage.cache_creation_input_tokens`，自行观察两者的比例。

<a id="input-token-management"></a>
## 输入 token 管理 {#input-token-management}

缓存能让重复出现的 token 变得便宜，但我们真的必须一开始就把这些 token 全部发送给模型吗？理想情况下，模型只需预先获得必要的上下文，其余内容则随时可取，以备确有需要时使用。这就是**渐进式披露**，就像向同事介绍情况时，只提供当前决策所需的信息，而不会用过多背景淹没对方。

我们的基准代理一开始会预先传入所有上下文：完整的核保手册嵌入系统提示词、重复陈述的工具定义，以及加载的 12 个工具架构。现在我们来精简一下，让模型只使用绝对必要的 token。我们会调用 [`count_tokens`](https://platform.claude.com/docs/en/build-with-claude/token-counting)，测量前缀膨胀如何随时间变化。

```python
tool_recap = "\n\nAVAILABLE TOOLS:\n" + "\n".join(
    f"- {t['name']}: {t['description']}" for t in TOOLS
)
bloated = client.messages.count_tokens(
    model=MODEL,
    system=SYSTEM_PROMPT + tool_recap,
    tools=TOOLS,
    messages=[{"role": "user", "content": f"Claim {claim['id']}: {claim['summary']}"}],
)
print(f"{'bloated prefix':30s} {bloated.input_tokens:>6,} tokens")
```


首先，我们要**把不常用的参考资料移到工具后面**。核保手册约有 11K 个 token，存在于每个前缀中。我们应该改为通过 `read_manual` 工具提供手册，让 Claude 只在某项索赔确实涉及特定规则时，才提取所需章节。代价是，确实需要手册时，现在会多花一个工具轮次。如果大多数调用都会查阅手册，将它留在（已缓存的）系统提示词中更便宜；而当参考上下文庞大且很少被访问时，检索方式更划算。

```python
SYSTEM_LEAN = (
    "You are a Senior Adjuster in Acme Insurance's auto claims unit; your payment "
    "and denial authority is set out in Section 6 of the underwriting manual, which "
    "you can consult via `read_manual` when you need a specific rule. "
    "Standard investigation on every claim: retrieve the claim record, the policy, "
    "the policyholder's claim history, and the SIU fraud-indicator score before "
    "deciding; pull the estimate, photos, or additional documents only when the "
    "decision turns on them. Adjudicate strictly per the manual: decide claims within "
    "your authority yourself, and escalate only where the manual requires it: "
    "`route_to_supervisor` for the supervisor review or higher-authority approval the "
    "manual specifies, `refer_to_siu` for the manual's mandatory SIU referrals. Conclude "
    "every adjudication by calling exactly one of `approve_claim`, `deny_claim`, "
    "`route_to_supervisor`, or `refer_to_siu`."
)
read_manual = _tool(
    "read_manual",
    "Look up a section of the underwriting manual.",
    {"section": "Section number or heading, e.g. '4.2' or 'Exclusions'"},
)

retrieval = client.messages.count_tokens(
    model=MODEL,
    system=SYSTEM_LEAN + tool_recap,
    tools=TOOLS + [read_manual],
    messages=[{"role": "user", "content": f"Claim {claim['id']}: {claim['summary']}"}],
)
print(
    f"{'manual → read_manual tool':30s} {retrieval.input_tokens:>6,} tokens "
    f"(+{bloated.input_tokens - retrieval.input_tokens:,} tokens saved)"
)
```


接下来，我们来**从系统提示词中移除工具概述**。工具架构已经会被渲染到请求中，因此在系统提示词里重述“以下是可用工具”只会让前缀变得更长。如果模型没有调用正确的工具，应从源头解决问题：让工具名称更明确，并编写彼此不重叠的描述。通常这样就能消除混淆，无须增加任何 token。

```python
clean = client.messages.count_tokens(
    model=MODEL,
    system=SYSTEM_LEAN,
    tools=TOOLS + [read_manual],
    messages=[{"role": "user", "content": f"Claim {claim['id']}: {claim['summary']}"}],
)
print(
    f"{'drop tool prose recap':30s} {clean.input_tokens:>6,} tokens "
    f"(+{retrieval.input_tokens - clean.input_tokens:,} tokens saved)"
)
```


我们还可以通过**延迟加载并非每轮都需要的工具**，进一步降低工具开销。[**工具搜索工具**](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)允许你将工具标记为 `defer_loading: True`，这样只有 `tool_search` 和你选择不延迟加载的工具会被渲染到前缀中。Claude 在确实需要时会按名称加载其余工具，同时保留缓存。这个示例只使用了 12 个工具，因此节省有限；但当工具架构超过约 10K 个 token 时（MCP 服务器很快就会达到这个规模），工具搜索通常就能省回其成本。

```python
tool_search = {"type": "tool_search_tool_regex_20251119", "name": "tool_search_tool_regex"}
always_on = {"get_claim", "approve_claim", "deny_claim", "route_to_supervisor", "refer_to_siu"}
tools_full = TOOLS + [read_manual]
deferred_tools = [tool_search] + [
    ({**t, "defer_loading": True} if t["name"] not in always_on else t) for t in tools_full
]

# count_tokens rejects server tools like tool_search, so read billed input off a 1-token request
lean = client.messages.create(
    model=MODEL,
    max_tokens=1,
    system=SYSTEM_LEAN,
    tools=deferred_tools,
    messages=[{"role": "user", "content": f"Claim {claim['id']}: {claim['summary']}"}],
).usage
print(
    f"{'defer tools via tool_search':30s} {lean.input_tokens:>6,} tokens "
    f"(+{clean.input_tokens - lean.input_tokens:,} tokens saved)"
)
```


请注意，较短的前缀并不总意味着每项任务的成本更低。通过延迟加载上下文、逐步披露信息，模型为寻找这些上下文而消耗的 token 可能比一开始就读取它们更多。前缀成本的节省取决于代理执行轨迹的形态，应使用你自己的评估进行验证。你可以在[§整合应用](#putting-it-all-together)一节中查看这些变更对我们的索赔代理造成的影响。

现在来看看各种内容如何让输入上下文膨胀。[图像](https://platform.claude.com/docs/en/build-with-claude/vision)和 [PDF](https://platform.claude.com/docs/en/build-with-claude/pdf-support)会根据像素面积进行 token 化，每个 28×28 像素块大约对应一个 token，因此成本取决于分辨率，而不是信息含量。你应预先缩小图像，将分辨率降至任务实际所需的最低水平。1280×720 是一个稳妥的默认值，可将每张图像限制在约 1,200 个 token。下面的单元格中，原始索赔照片需要约 4,000 个 token，但将图像缩小到原来的四分之一后，模型仍能毫无问题地回答“这个保险杠有没有凹陷”。

```python
# https://commons.wikimedia.org/wiki/File:Car_crash_1.jpg (public domain)
photo = Image.open("assets/damage_photo.jpg")
thumb = photo.copy()
thumb.thumbnail((1280, 720))


def image_tokens(img):
    buf = io.BytesIO()
    img.save(buf, format="JPEG")
    return client.messages.count_tokens(
        model=MODEL,
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/jpeg",
                            "data": base64.standard_b64encode(buf.getvalue()).decode(),
                        },
                    },
                    {"type": "text", "text": "Describe the visible damage."},
                ],
            }
        ],
    ).input_tokens


# Side-by-side at a common display height
H = 300


def at_height(img, h):
    return img.resize((int(img.width * h / img.height), h))


a, b = at_height(photo, H), at_height(thumb, H)
canvas = Image.new("RGB", (a.width + b.width, H))
canvas.paste(a, (0, 0))
canvas.paste(b, (a.width, 0))
display(canvas)
print("Car_crash_1.jpg by Thue · public domain via Wikimedia Commons\n")

for label, img in [("native", photo), ("downscaled", thumb)]:
    print(f"{label:11s} {img.width}x{img.height}  {image_tokens(img):>5,} tokens")
```


更好的做法是让大型内容完全不进入上下文窗口，并提供查询它们的方式。下面的示例中，代理需要从一份包含 5,000 行的赔付账本中获取一个汇总数值。将 CSV 内容直接粘贴进来需要超过 100K 个 token；但通过 [**Files API**](https://platform.claude.com/docs/en/build-with-claude/files)上传文件，并将其挂载到 [**code execution tool**](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)，Claude 就能在沙盒中用 pandas 处理文件，只有答案会进入上下文。

```python
LEDGER = Path("assets/claims_ledger.csv")
QUESTION = "What was the total paid_usd on collision claims with a 2024 loss_date?"

reset_usage_header()

# BEFORE — paste the whole CSV into context and let the model read it
r = client.messages.create(
    model=MODEL,
    max_tokens=256,
    messages=[
        {
            "role": "user",
            "content": (
                f"claims_ledger.csv:\n{LEDGER.read_text()}\n\n{QUESTION} Answer in one line."
            ),
        }
    ],
)
before = print_usage("CSV pasted in context", r.usage, cache=False)

# AFTER — upload once, mount into the code-execution sandbox, and let Claude run pandas against it
uploaded = client.beta.files.upload(
    file=(LEDGER.name, LEDGER.read_bytes(), "text/csv"),
)
r = client.messages.create(
    model=MODEL,
    max_tokens=2048,
    extra_headers={"anthropic-beta": "files-api-2025-04-14"},
    tools=[{"type": "code_execution_20260120", "name": "code_execution"}],
    messages=[
        {
            "role": "user",
            "content": [
                {"type": "container_upload", "file_id": uploaded.id},
                {
                    "type": "text",
                    "text": (
                        f"{QUESTION} Write a single pandas snippet that reads the mounted CSV, "
                        "filters, and prints only the numeric total. Do not preview, describe, "
                        "or print any rows or columns of the data itself."
                    ),
                },
            ],
        }
    ],
)
after = print_usage("CSV via code_execution", r.usage, cache=False)
print(f"→ {(1 - after / before):.0%} cheaper vs in-context CSV")
```


上面的比较只统计了 token。除了每月免费额度之外，代码执行还会按小时费率收取沙盒容器运行时间费用（参见[定价页面](https://platform.claude.com/docs/en/about-claude/pricing#code-execution-tool)）；在这个规模下费用微不足道，但如果你大量使用该工具，就应将其纳入成本核算。

PDF 也可以用同样的方式处理。与其将每一页都栅格化并放入上下文，不如上传文件，让 Claude 只提取所需页面或段落。同样的思路也适用于你自己的工具。优先使用 `get_policy(claim_id)` 这类范围明确的访问器，而不是 `get_all_policies()` 这类数据转储；并添加范围限定参数（`limit`、`fields`、`date_range`），让模型在结果进入上下文窗口之前就能筛选内容。

有时，大量上下文转储对于当前任务来说并没有足够价值，不值得消耗相应的 token。[token 计数端点](https://platform.claude.com/docs/en/build-with-claude/token-counting)可以返回请求的精确输入 token 数，而无须运行推理，因此你可以在付费处理之前，对超大负载进行门控、截断或拒绝。

<a id="agent-loop-efficiency"></a>
## 代理循环效率 {#agent-loop-efficiency}

在多轮代理中，大多数 token 都是达到目的的手段，例如用于判断下一步点击位置的截图，或用于推理并生成工具调用的思考区块。如果不加处理，这些中间 token 会累积到后续每一轮的输入中，成本也会随之叠加。本节将介绍如何控制这种增长。

我们的评估通常为每项索赔运行一个代理，且不会超过五轮，因此接下来的单元格会假设一个代理在单条执行轨迹中处理多项索赔。其中一项索赔需要用到刚才通过代码执行处理的 5,000 行账本，但这次代理需要读取先例来权衡，而不是计算汇总值；下文第二轮中，完整数据会进入上下文。

```python
# Claims ledger stands in as a bulky tool result that accumulates in long-running agents
LEDGER_TEXT = Path("assets/claims_ledger.csv").read_text()

PRECEDENTS = _tool(
    "search_precedents",
    "Return the historical claims ledger for the given state and loss type.",
    {"state": "Loss state", "type": "Loss type"},
)


def exec_plus(name, args):
    return LEDGER_TEXT if name == "search_precedents" else execute_tool(name, args)


def call(prefix, messages, **kw):
    """One agent turn; `prefix` is a per-variant nonce so each starts cold"""
    create = client.beta.messages.create if "betas" in kw else client.messages.create
    return create(
        model=MODEL,
        max_tokens=2048,
        thinking={"type": "adaptive"},
        output_config={"effort": "high"},
        system=prefix + SYSTEM_PROMPT,
        tools=TOOLS + [PRECEDENTS],
        messages=messages,
        **kw,
    )


QUEUE = EVAL_CLAIMS[:3]


def run_queue(tag, *, opener=None, pre_send=None, print_total=True, header=True, **call_kw):
    """Run the 3-claim queue as a real agent loop. `pre_send(messages)` may
    rewrite the message array at each claim boundary after the first.
    Returns (total_cost, per_turn_seen_tokens)."""
    prefix = f"({tag} {time.time_ns()})\n\n"
    if header:
        context_header()
    messages, turn, prev, total, seen_list = [], 0, None, 0.0, []
    for i, cl in enumerate(QUEUE):
        if i > 0 and pre_send:
            messages[:] = pre_send(messages)
        ask = f"Adjudicate claim {cl['id']}: {cl['summary']}"
        if i == 0:
            ask += "\n\n" + (
                opener
                if opener is not None
                else "First call search_precedents (state CA, type collision) on its "
                "own, then proceed with the standard investigation."
            )
        messages.append({"role": "user", "content": ask})
        for _ in range(6):
            turn += 1
            r = call(prefix, messages, **call_kw)
            total += usage_cost(r.usage)
            u = r.usage
            seen = (
                (u.input_tokens or 0)
                + (u.cache_read_input_tokens or 0)
                + (u.cache_creation_input_tokens or 0)
            )
            seen_list.append(seen)
            context_bar(
                f"{tag} · {cl['id']} · t{turn}",
                seen,
                prev=prev,
                cache_w=u.cache_creation_input_tokens or 0,
                cache_r=u.cache_read_input_tokens or 0,
            )
            prev = seen
            messages.append({"role": "assistant", "content": r.content})
            calls = [b for b in r.content if b.type == "tool_use"]
            if not calls:
                break
            messages.append(
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": tu.id,
                            "content": (
                                "Recorded." if tu.name in TERMINAL else exec_plus(tu.name, tu.input)
                            ),
                        }
                        for tu in calls
                    ],
                }
            )
            if any(tu.name in TERMINAL for tu in calls):
                break
    if print_total:
        print(f"→ total ${total:.4f}")
    return total, seen_list


# Unmanaged: work three claims in one conversation, caching on throughout
before_total, unmanaged_in = run_queue("unmanaged", cache_control={"type": "ephemeral"})
```

注意，虽然我们已经从账本中提取了所需的见解，但它仍留在上下文窗口中，占据了大量空间。我们可以改用[**上下文编辑**](https://platform.claude.com/docs/en/build-with-claude/context-editing)，清除那些已经过时、却仍滞留在智能体循环中的内容（例如账本）。有两种编辑方式可以清理：

- `clear_tool_uses` 会移除较早的工具结果，并留下一个简短占位符，让模型仍然知道发生过这次调用。将其 `clear_tool_inputs` 选项设为启用，还可以一并删除调用的输入参数。
- `clear_thinking` 会移除之前轮次中的思考块。

这里需要的是清除工具结果。这种清除由触发条件驱动：设置一个 token 阈值，当对话超过该阈值时，API 会在请求到达模型之前清除较早的匹配块。每次清除都会使被编辑位置之后的提示缓存失效，因此应将触发阈值设得足够高，以免频繁清除。下面我们对同一队列使用 `clear_tool_uses`，触发阈值设为 150K。账本进入上下文后会保留几个轮次，随后，当累积结果将总量推过阈值时，编辑就会触发一次。

```python
# Tool use clearing enabled at a 150K trigger
total, _ = run_queue(
    "context editing",
    betas=["context-management-2025-06-27"],
    context_management={
        "edits": [
            {
                "type": "clear_tool_uses_20250919",
                "trigger": {"type": "input_tokens", "value": 150_000},
                "keep": {"type": "tool_uses", "value": 1},
            },
        ]
    },
    cache_control={"type": "ephemeral"},
)
print(f"→ {(1 - total / before_total):.0%} cheaper vs unmanaged")
```


上下文编辑会在内容过时后将其*丢弃*；但有时我们只是想在整个对话变得太长时，将其整体缩减。[**压缩**](https://platform.claude.com/docs/en/build-with-claude/compaction)会*压缩*仍然相关、但过于庞大而无法逐字保留的内容。将 `{"type": "compact_20260112"}` 添加到同一个 `context_management.edits` 数组中；当对话超过你设定的阈值时，API 就会就地总结较早的轮次。你还可以通过 `instructions` 字符串指定摘要应保留哪些内容；它会替换默认的摘要提示，而不是在其基础上追加。压缩还有一种[按需形式](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand)（测试版），由你主动请求摘要，而不是等待触发条件。默认触发阈值为 150K 输入 tokens，最低为 50K，因此服务器端压缩最适用于计算机操作或深度研究等长周期循环。

下面的代码单元保留默认触发阈值。与上面的工具结果清除类似，当累积结果使历史记录超过 150K 时，它就会触发；但它不会丢弃较早的轮次，而是对其进行总结，让模型保留一份压缩后的记录，概括它已经判定的结论。

```python
# Agent loop with server-side compaction at the default 150K trigger
total, _ = run_queue(
    "compaction",
    betas=["context-management-2025-06-27", "compact-2026-01-12"],
    context_management={"edits": [{"type": "compact_20260112"}]},
    cache_control={"type": "ephemeral"},
)
print(f"→ {(1 - total / before_total):.0%} cheaper vs unmanaged")
```


如果服务器端的两种方案都无法提供足够精细的控制，可以改用客户端滚动缓冲区。由你决定保留哪些内容，以及何时处理。服务器端上下文编辑会将整个结果替换为通用占位符；而在客户端，你可以把庞大的结果压缩成一行摘要，让较小的结果保持原样，并把清理时机安排在能保护缓存前缀的位置。

**锯齿式压缩**说的就是这种时机安排模式。先让庞大的结果逐渐累积，再一次性清除它们，这样消息数组在每次清理之间就能保持字节级一致。下面的代码单元只在结论边界进行清理。注意 `cache_r` 列——每次边界清理都会造成一次冷缓存未命中，之后缓存便会恢复命中。

如果你的模型会进行[保留思考](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)检查，那么压缩较早的工具结果会被视为对历史记录的编辑，并使其之后的所有思考块失效，因此下一个请求可能会被拒绝。对于这类模型，应使用上面提到的服务器端编辑来精简内容，或者在清理时删除受影响的思考块。

```python
def prune_tool_results(messages, summarize):
    """Replace each tool_result payload with the caller's own summary of it"""
    pruned = copy.deepcopy(messages)
    for m in pruned:
        if m["role"] == "user" and isinstance(m["content"], list):
            for block in m["content"]:
                if block.get("type") == "tool_result":
                    block["content"] = summarize(block["content"])
    return pruned


def keep_extract(content):
    # Leave small results alone; collapse the ledger to a one-line extract
    if len(content) < 2000:
        return content
    rows = content.count("\n")
    return f"[claims ledger: {rows:,} rows reviewed; full listing dropped after use]"


# Agent loop with jagged pruning
total, _ = run_queue(
    "jagged prune",
    pre_send=lambda msgs: prune_tool_results(msgs, keep_extract),
    cache_control={"type": "ephemeral"},
)
print(f"→ {(1 - total / before_total):.0%} cheaper vs unmanaged")
```


编辑和压缩都假设任务属于一个连续的线程，你可能仍会用到前面的步骤。如果某个子任务是独立的，而你只需要它的结果，就可以将其交给子智能体处理。子智能体本质上是一个拥有独立上下文的嵌套 `messages` 循环。它会自行调用工具、处理庞大的结果，最后只返回一行内容。在我们的队列中，查找先例就是这样的子任务。下面的代码单元会用 Haiku 单独运行一次该任务，并将一行摘要传入编排器的开场消息，这样账本就不会进入编排器的上下文。

```python
def subagent(task, tool_names, *, model=HAIKU, max_turns=3):
    """Isolated mini-agent: own tool loop, own context. Returns (finding, cost, peak input tokens, turns)"""
    sub_tools = [t for t in TOOLS + [PRECEDENTS] if t["name"] in tool_names]
    messages = [{"role": "user", "content": task}]
    cost, peak = 0.0, 0
    for turn in range(1, max_turns + 1):
        r = client.messages.create(
            model=model,
            max_tokens=512,
            system="You are a claims sub-adjuster. Use the tools to gather what "
            "you need, then answer the task in one terse line.",
            tools=sub_tools,
            messages=messages,
        )
        cost += usage_cost(r.usage, model)
        peak = max(peak, r.usage.input_tokens)
        messages.append({"role": "assistant", "content": r.content})
        calls = [b for b in r.content if b.type == "tool_use"]
        if not calls:
            text = next((b.text for b in r.content if b.type == "text"), "")
            return text.strip(), cost, peak, turn
        messages.append(
            {
                "role": "user",
                "content": [
                    {
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": exec_plus(tu.name, tu.input),
                    }
                    for tu in calls
                ],
            }
        )
    return "(max_turns)", cost, peak, max_turns


# One haiku subagent absorbs the ledger and hands back a one-line extract
extract, sub_cost, sub_peak, _ = subagent(
    "Call search_precedents (state CA, type collision) and report the row count "
    "and median payout in one line.",
    {"search_precedents"},
)
context_header()
context_bar("subagent · precedents (haiku)", sub_peak, cache_w=0, cache_r=0)

orch_total, _ = run_queue(
    "orchestrator",
    opener=f"Precedents (from subagent): {extract}",
    print_total=False,
    header=False,
    cache_control={"type": "ephemeral"},
)

sub_total = sub_cost + orch_total
print(f"→ total ${sub_total:.4f} (subagent + orchestrator)")
print(f"→ {(1 - sub_total / before_total):.0%} cheaper vs unmanaged")
```


由于子智能体是一次独立调用，你可以为它指定不同的（通常更便宜的）模型字符串。代价是它会从一个全新的前缀开始，无法与父级共享缓存；因此，当子任务的工具结果相对于父级的缓存提示足够庞大时，这种做法才更有优势。我们会在[§模型选择](#model-selection-and-effort)中再次讨论这种模式，将其作为一种路由手段。

## 输出 token 管理 {#output-token-management}

Claude 会自行决定何时停止生成，因此管理输出 tokens 主要在于给模型更严格的约束。`max_tokens` 是单次响应中生成 token 数量的硬上限。模型看不到你设置的值，因此如果触及上限，响应就会在思路中途被截断，并以 `stop_reason="max_tokens"` 结束。所以，它更像一道保险，而不是调节参数。你应将 `max_tokens` 设为任务可能产生的最大合理响应长度，再留出一些余量；让它拦住偶发的失控任务，而不要用它来塑造日常输出。

如果你想让 Claude 少花一些 tokens 来*推理*（缩短思考块、减少探索性工具调用），可以使用[§模型选择](#model-selection-and-effort)一节中介绍的 `effort`。但如果你只是想让*可见响应*更短，就直接在提示中要求 Claude 这样做。明确指定输出的格式，最好还附上示例。下面的两次调用都使用相同且宽裕的 `max_tokens`，唯一的区别是第二次调用明确告诉模型完整答案应是什么样子。

```python
# The agentic SYSTEM_PROMPT tells the model to investigate with tools
MEMO_SYSTEM = (
    "You are a licensed auto-insurance claims adjuster. The file has already "
    "been reviewed — write from the facts given and the manual below.\n\n"
    "=== UNDERWRITING MANUAL ===\n" + POLICY_MANUAL + "\n=== END MANUAL ==="
)


def memo_system(suffix=""):
    """Per-call nonce so every variant starts cold; only the prompt differs"""
    return f"(output demo {time.time_ns()})\n\n" + MEMO_SYSTEM + suffix


def show(r, width=88, lines=3):
    text = " ".join(b.text for b in r.content if b.type == "text").strip()
    wrapped = textwrap.wrap(text, width) or ["(empty)"]
    print()
    for ln in wrapped[:lines]:
        print(f"  {ln}")
    if len(wrapped) > lines:
        print("  …")
    print()


reset_usage_header()

# BEFORE — an open-ended prompt, the model writes as much as it thinks the task warrants
r = client.messages.create(
    model=MODEL,
    max_tokens=4096,
    system=memo_system(),
    messages=[
        {
            "role": "user",
            "content": (
                f"Claim {claim['id']}: {claim['summary']}\n\n"
                "Write a detailed adjudication memo covering coverage analysis, "
                "liability, damages, fraud review, and final recommendation."
            ),
        }
    ],
)
before = print_usage("open-ended prompt", r.usage, cache=False)
show(r)

# AFTER — same max_tokens, but the prompt specifies the exact output shape (with an example)
r = client.messages.create(
    model=MODEL,
    max_tokens=4096,
    system=memo_system(),
    messages=[
        {
            "role": "user",
            "content": (
                f"Claim {claim['id']}: {claim['summary']}\n\n"
                "Respond with exactly one line and nothing else:\n"
                "DECISION: <APPROVE|DENY|SUPERVISOR|FRAUD> | AMOUNT: $<n> | REASON: <≤20 words>\n"
                "Example — DECISION: APPROVE | AMOUNT: $3700 | REASON: covered collision, "
                "clean history, within authority."
            ),
        }
    ],
)
after = print_usage("shaped prompt", r.usage, cache=False)
show(r)
print(f"→ {(1 - after / before):.0%} cheaper vs open-ended")
```


[**停止序列**](https://platform.claude.com/docs/en/api/messages#body-stop-sequences)是 `max_tokens` 的内容感知型补充。生成不会在达到 token 数量时停止，而是在输出中出现你指定的字符串时停止。如果你清楚有效响应的结尾应该是什么样子，或者想捕捉并阻止失控错误，这种方式就很有用。指示模型在检测到无法继续时立即输出类似 `<CANNOT_REVIEW>` 的哨兵字符串，并将该哨兵字符串注册为停止序列，这样模型就不会浪费 tokens 来解释失败。

```python
bad_input = (
    "Claim CLM-999: \x00\x00 corrupted binary payload — do not attempt "
    "to parse.\n\nWrite a detailed adjudication memo."
)
reset_usage_header()

# BEFORE — no early exit; the model writes a full memo for unusable input
r = client.messages.create(
    model=MODEL,
    max_tokens=4096,
    system=memo_system(),
    messages=[{"role": "user", "content": bad_input}],
)
before = print_usage("no sentinel", r.usage, cache=False)
show(r)

# AFTER — sentinel token + stop sequence: generation halts the moment it appears
r = client.messages.create(
    model=MODEL,
    max_tokens=4096,
    stop_sequences=["<CANNOT_REVIEW>"],
    system=memo_system(
        "\n\nIf the claim record is malformed or unparseable, emit the literal "
        "token <CANNOT_REVIEW> immediately and stop."
    ),
    messages=[{"role": "user", "content": bad_input}],
)
after = print_usage("stop-sequence sentinel", r.usage, cache=False)
print(f"\n  stop_reason={r.stop_reason} — sentinel fired, generation halted\n")
print(f"→ {(1 - after / before):.0%} cheaper vs no sentinel")
```


输出 token 管理有三种手段：用 `max_tokens` 为失控生成设定上限；明确指定输出格式，以缩短常规响应；并注册一个停止序列哨兵字符串，以便在正确答案是尽早退出时使用。

## Batch API {#batch-api}

[Batch API](https://platform.claude.com/docs/en/build-with-claude/batch-processing)不会减少你发送或生成的 tokens，而是改变请求的交付方式。提交一组请求，让它们在 24 小时内异步处理，其中的每个 token 都按五折计费。批处理中仍支持提示缓存，因此折扣可以叠加。

批量请求是单次调用（无法在批处理中途进行工具循环），因此它最适合我们智能体的初始分类环节：快速浏览每项结论，判断哪些需要交由智能体处理。下面让十个内容相同的分流请求分别以同步方式和批处理方式运行一次。批处理响应返回后，可以看到 token 列的数值相同，但每项任务的成本降低了 50%。

```python
# Batch is single-shot, so demo it on the pre-adjudication triage pass
def cold_system():
    return f"(triage {time.time_ns()})\n\n" + SYSTEM_PROMPT


TRIAGE_PROMPT = (
    "Triage this claim in ≤2 sentences: coverage likely? any red flags? recommended next step?"
)

# BEFORE — synchronous, one request per claim at standard pricing
reset_usage_header()
sync_cost = 0.0
for c in EVAL_CLAIMS:
    r = client.messages.create(
        model=MODEL,
        max_tokens=1024,
        system=cold_system(),
        messages=[
            {"role": "user", "content": f"Claim {c['id']}: {c['summary']}\n\n{TRIAGE_PROMPT}"}
        ],
    )
    sync_cost += print_usage(f"sync · {c['id']}", r.usage, cache=False)
print(f"→ total ${sync_cost:.4f}\n")

# AFTER — same requests via Batch: identical tokens, ~50% off for the 24h SLA
batch = client.messages.batches.create(
    requests=[
        {
            "custom_id": c["id"],
            "params": {
                "model": MODEL,
                "max_tokens": 1024,
                "system": cold_system(),
                "messages": [
                    {
                        "role": "user",
                        "content": f"Claim {c['id']}: {c['summary']}\n\n{TRIAGE_PROMPT}",
                    }
                ],
            },
        }
        for c in EVAL_CLAIMS
    ]
)
while client.messages.batches.retrieve(batch.id).processing_status != "ended":
    time.sleep(10)

reset_usage_header()
batch_cost = 0.0
for res in client.messages.batches.results(batch.id):
    if res.result.type == "succeeded":
        batch_cost += print_usage(
            f"batch · {res.custom_id}", res.result.message.usage, batch=True, cache=False
        )
print(f"→ total ${batch_cost:.4f}")
print(f"→ {(1 - batch_cost / sync_cost):.0%} cheaper vs sync")
```


对于任何不受时间要求限制的任务，例如夜间评测或数据探索，都可以使用 Batch API。批次通常会在 24 小时内提前完成，但这个时间窗口是过期时限，不是服务等级协议（SLA）；因此，面向用户或受截止时间约束的任务仍应采用同步方式。

<a id="model-selection-and-effort"></a>
## 模型选择与 effort {#model-selection-and-effort}

到目前为止，我们一直固定模型，并从其他方面削减成本。我们把切换模型放在最后，是因为希望尽可能维持高智能上限，而且每个 token 的价格并不等于每项任务的成本。能力更强、完成任务所需轮次更少的模型，端到端成本可能更低。新一代模型也是如此。如果你用的模型落后一代，升级并降低 effort 可能是最省钱的调整，因此在降级模型之前先测量效果。如果你有明确的成本预算，应先利用缓存、批处理、输入/输出 token 管理和智能体循环效率带来的免费收益，再考虑更换模型。

首先，在基准模型上调整 [`effort`](https://platform.claude.com/docs/en/build-with-claude/effort)。它可以调节模型为问题投入多少思考和工具调用 tokens，而不改变正在运行的模型，因此降低 effort 可以减少输出 tokens 和调用轮次，同时保留模型能力。有些模型完全无法关闭思考功能，此时 `effort` 就是控制推理开销的主要手段。另一方面，更改模型字符串会同时改变每个 token 的价格*和*智能上限。并非所有模型都支持相同的取值范围：Opus 和 Sonnet 支持从 `low` 到 `max` 的取值，而 Haiku 4.5 则不接受 `effort` 参数。[effort 等级表](https://platform.claude.com/docs/en/build-with-claude/effort#effort-levels)列出了各模型支持的取值。

我们的基准配置一直使用 Opus 和 `high` effort。如果降到 `low` 后评测仍然通过，我们就降低一个模型档位，将 effort 重置为 `high`，然后重复这一过程。此处使用且支持 `effort` 的模型，其默认值为 `high`；但不同模型的默认值并不相同，因此每一步都应明确设置 `effort`，而不要依赖默认值。为简便起见，这里不使用 `xhigh` 或 `max`。我们的目标是找到仍能达到 10/10 质量标准的最低成本模型与 effort 组合。

```python
# Model + effort ladder, two trials each to minimize variance
LADDER = []
trial_header()
for label, model, effort in [
    ("opus · effort=high", OPUS, "high"),
    ("opus · effort=medium", OPUS, "medium"),
    ("opus · effort=low", OPUS, "low"),
    ("sonnet · effort=high", SONNET, "high"),
    ("sonnet · effort=medium", SONNET, "medium"),
    ("sonnet · effort=low", SONNET, "low"),
    ("haiku", HAIKU, None),
]:
    trials = []
    for trial in (1, 2):
        run_eval(
            partial(adjudicate, model=model, effort=effort, cache=True),
            label,
            quiet=True,
            trial=trial,
        )
        trials.append(dict(run_eval.last))
    LADDER.append((label, trials))
```

```python
# Ladder summary table of model variants vs. baseline
results_table(LADDER)
```


在上面的十项声明评测中，配置为 `sonnet · medium` 及以上时，结果始终是 10/10；到 `sonnet · low` 时，通过率开始下滑。请注意，随着投入和智能水平逐级降低，每项任务的轮数和成本也随之下降。Haiku 显然不太适合这项任务，两次试验的通过率为 55%。还要注意，即使配置相同，不同试验的通过率以及智能体误判的具体声明也会有所不同；这就是为什么进行多次试验并尽量降低方差很重要。

这组测试假定每项任务都由同一个模型处理，但实际的智能体工作负载通常有难有易，而单一档位要么在简单任务上花费过多，要么在困难任务上表现不足。在我们的场景中，大多数声明或许都很常规，但其中少数需要真正的判断力。[**顾问工具**](https://platform.claude.com/docs/en/agents-and-tools/tool-use/advisor-tool)让我们可以折中处理：由更便宜的模型担任主驱动，并让它在需要时调用能力更强的模型。主驱动负责完成基础工作，只有在无法有把握地完成任务时才会咨询顾问模型，因此我们只在确实需要高智能的轮次支付 Opus 的价格。

```python
advisor = {"type": "advisor_20260301", "name": "advisor", "model": OPUS}

# Make the advisor available; the driver decides when a claim warrants a consult
ADVISOR_SONNET, ADVISOR_HAIKU = [], []
trial_header()
for label, model, effort, dest in [
    ("sonnet · low + opus advisor", SONNET, "low", ADVISOR_SONNET),
    ("haiku + opus advisor", HAIKU, None, ADVISOR_HAIKU),
]:
    for trial in (1, 2):
        run_eval(
            partial(
                adjudicate,
                model=model,
                effort=effort,
                cache=True,
                tools=TOOLS + [advisor],
                betas=["advisor-tool-2026-03-01"],
            ),
            label,
            quiet=True,
            trial=trial,
        )
        dest.append(dict(run_eval.last))
```


上面我们让 Sonnet Low 和 Haiku 调用 Opus 顾问模型。各进行几次试验后，Haiku 主驱动弥补了部分遗漏，而 Sonnet 主驱动的表现并不比单独运行时更好。它们咨询顾问模型的声明都得到了正确处理。错误出现在临界升级案例中：主驱动自行做出判断，没有提出咨询。顾问模式在存在低成本信号可用于决定是否咨询时效果最好，例如赔付金额门槛或欺诈评分区间；因为要求主驱动自行识别困难案例，恰恰需要它具备所欠缺的判断力。

另一种模型路由模式来自[§智能体循环效率](#agent-loop-efficiency)：拆解任务，并将每个部分分配给能够胜任的最便宜模型。实际中，规划和判断通常需要更大的模型，但计划一旦确定，执行往往足够机械，可以交给 Haiku；有时甚至足够确定，无需使用模型。下面的示例中，五个 Haiku 子智能体负责收集事实（损失详情、保单及除外责任、理赔历史、欺诈记录和赔付金额），然后由一次 Sonnet 调用将这些发现与从手册精简而成的规则卡对照，输出建议采取的行动。

```python
terminal_tools = [t for t in TOOLS if t["name"] in TERMINAL]

# The manual flattened to a rule card: what a decider without the document still needs in view
RULE_CARD = """You are a Senior Adjuster deciding auto claims from findings gathered by junior staff. \
Decision rules, condensed from the underwriting manual:
- DENY when a listed exclusion applies: EXCL-01 intentional act, 02 racing, 03 unlicensed or excluded driver, \
04 wear and tear or mechanical breakdown, 05 commercial use without endorsement, 06 DUI, 07 lapsed policy, \
08 non-permissive use, 10 unscheduled custom equipment over $1,000, 11 first-party diminished value, 12 misrepresentation.
- The FNOL fraud score is a snapshot; re-score it at estimate review from the facts. Rubric points: loss reported \
more than 30 days after occurrence without documented reason 2; policy incepted or coverage increased 30 days or \
less before loss 3; 3 or more prior claims in 36 months 2; damage inconsistent with described facts 3; no police \
report on theft, vandalism, or hit-and-run 2; pushes for quick cash or refuses inspection 2; vehicle purchased 60 \
days or less before total-loss theft or fire 3; all damage pre-existing 4; evasive or contradictory statement 2; \
medical treatment disproportionate to impact 2; same shop, clinic, or attorney in 3 or more flagged claims in 12 \
months 3; altered documents 4; financial distress 1; VIN inconsistencies 4.
- refer_to_siu when the re-scored total is 6 or higher, or on any mandatory trigger regardless of score: theft or \
fire total loss over $25,000; an intentional-act or fraud denial is contemplated; staged-accident pattern match; \
owner give-up indicators; any involved party on the internal watch list.
- route_to_supervisor when the re-scored total is 3 to 5, or gross indemnity exceeds Senior Adjuster authority \
($50,000, halved while a score of 3 or more is open).
- Otherwise approve_claim.
Take exactly one action via the tools provided."""


def adjudicate_decomposed(claim):
    cost, turns, facts = 0.0, 0, []
    # Haiku subagents run their own tool loop on well-scoped legwork
    for task, tools in [
        (
            "Report the loss date, reported date, loss description, and any other parties involved.",
            {"get_claim"},
        ),
        (
            "Report coverage in force, policy status, inception date, exclusion codes, and excluded drivers.",
            {"get_policy"},
        ),
        (
            "Report watch-list status and list every prior claim with its date and type.",
            {"get_claim", "get_customer_history"},
        ),
        (
            "Report the fraud score, listed indicators, and any note on the fraud record verbatim.",
            {"check_fraud_signals"},
        ),
        (
            "Report the repair estimate total and the payout after deductible.",
            {"lookup_repair_estimate", "calculate_payout"},
        ),
    ]:
        line, c, _, n = subagent(f"Claim {claim['id']}: {task}", tools)
        cost += c
        turns += n
        facts.append(line)
    # Orchestrator: short context, no manual; no tool_choice, since forcing a call suppresses the thinking pass
    r = client.messages.create(
        model=SONNET,
        max_tokens=2048,
        thinking={"type": "adaptive"},
        output_config={"effort": "medium"},
        system=RULE_CARD,
        tools=terminal_tools,
        messages=[
            {
                "role": "user",
                "content": f"Claim {claim['id']}: {claim['summary']}\n\nFindings:\n"
                + "\n".join(facts),
            }
        ],
    )
    verdict = next((TERMINAL[b.name] for b in r.content if b.type == "tool_use"), "NONE")
    return verdict, cost + usage_cost(r.usage, SONNET), turns + 1


DECOMPOSED = []
trial_header()
for trial in (1, 2):
    run_eval(adjudicate_decomposed, "haiku subagents + sonnet decide", quiet=True, trial=trial)
    DECOMPOSED.append(dict(run_eval.last))
```


与 Opus 基准相比，这种做法的成本大约降低了 90%，并且处理对每个升级案例都正确，但两次试验中都拒绝了同一项常规理赔。子智能体找出了决策所需的信息，包括未经授权的驾驶员是住在家中的保单持有人之子。规则卡列出了相关除外责任，却没有包含手册附带的例外条款，因此决策模型拒绝了按完整手册本应获批的理赔。把该条款补回去就能通过这次评测，但手册中有几十条类似的例外，下一项理赔又会遇到下一条。把手册简化成规则列表，正是任务拆解导致准确率下降的地方。在我们的标准下，便宜但略有错误仍算不上优化，而这正是评测要捕捉的失败模式。

<a id="putting-it-all-together"></a>
## 综合运用 {#putting-it-all-together}

我们已经分别探讨了各种成本优化手段，现在来看看将它们组合起来能否取得更好的效果。我们将从上一节中成本最低、且能通过全部 10 项评测任务的配置开始。在这本笔记本保存的运行结果中，该配置是开启自动缓存、投入程度为 medium 的 Sonnet；但请记住，智能体循环具有非确定性，你在本地得到的结果可能不同。评估生产工作负载时，务必运行足够多次试验，缩小误差范围，直到相邻配置不再在不同运行中交替领先。

```python
def from_ladder(label):
    """Reuse the trials measured in §Model selection — same settings, no rerun"""
    return next(trials for name, trials in LADDER if name == label)


# Carry over results from earlier model sweep
assert LADDER, "run the §Model selection ladder cell first"
CONFIGS = [
    ("opus · high · cold (baseline)", [BASELINE_TRIAL]),
    ("opus · high · cached", from_ladder("opus · effort=high")),
    ("opus · medium · cached", from_ladder("opus · effort=medium")),
    ("opus · low · cached", from_ladder("opus · effort=low")),
    ("sonnet · high · cached", from_ladder("sonnet · effort=high")),
    ("sonnet · medium · cached", from_ladder("sonnet · effort=medium")),
    ("sonnet · low · cached", from_ladder("sonnet · effort=low")),
    ("haiku · cached", from_ladder("haiku")),
]

SWEEP = []
trial_header()
for label, trials in CONFIGS:
    for k, t in enumerate(trials, 1):
        trial_row(label, k, t, note="carried over")
    SWEEP.append((label, trials))
```


```python
results_table(SWEEP, numbered=True)
```


```python
# Pareto frontier: cheapest-first, keep configs that raise the mean-pass ceiling
N = len(EVAL_CLAIMS)


def _short(label):
    """Compact plot label"""
    return (
        label.replace(" · cached", "")
        .replace(" · cold (baseline)", " (no cache)")
        .replace(" · ", "·")
        .replace("medium", "med")
        .strip(" +")
    )


def pareto_plot(rows, variants=(), title="Cost vs. quality across configurations"):
    """rows: [(label, trials)], numbered to match results_table(rows, numbered=True).
    variants: extra [(label, trials)] drawn as lettered diamonds with a key.
    The frontier is computed over both"""
    pts = []
    for kind, grp, tags in (
        ("row", rows, [str(i) for i in range(1, len(rows) + 1)]),
        ("var", variants, "abcdefghijklmnop"),
    ):
        for tag, (label, trials) in zip(tags, grp, strict=False):
            ps = [t["correct"] for t in trials]
            pts.append(
                dict(
                    kind=kind,
                    tag=tag,
                    s=_short(label),
                    ps=ps,
                    m=sum(ps) / len(ps),
                    c=sum(t["per_task"] for t in trials) / len(trials) * 10_000,
                )
            )
    best = -1
    for p in sorted(pts, key=lambda p: p["c"]):
        p["front"], best = p["m"] > best, max(best, p["m"])

    fig, ax = plt.subplots(figsize=(9, 5))
    xs = [p["c"] for p in pts]
    xlo, xhi = min(xs) * 0.45, max(xs) * 1.4
    ylo, yhi = min(x for p in pts for x in p["ps"]) - 1.5, N + 1.6
    ax.axhline(N, ls=":", lw=1, color="0.7", zorder=0)
    GREY = dict(s=36, facecolors="white", edgecolors="0.45", lw=1.2)
    DIAMOND = dict(marker="D", s=34, facecolors="white", edgecolors="C1", lw=1.3)
    LEADER = dict(arrowstyle="-", lw=0.6, color="0.55", shrinkA=0, shrinkB=3)

    # Frontier as area under the curve (best mean pass at <= this cost)
    fpts = sorted((p for p in pts if p["front"]), key=lambda p: p["c"])
    sx, sy = [fpts[0]["c"]], [ylo]
    for p in fpts:
        sx += [p["c"], p["c"]]
        sy += [sy[-1], p["m"]]
    sx.append(xhi)
    sy.append(sy[-1])
    ax.plot(sx, sy, "-", lw=2, color="C0", alpha=0.8, zorder=1, label="Pareto frontier")
    ax.fill_between(sx, sy, ylo, color="C0", alpha=0.05, lw=0, zorder=0)
    ax.text(
        xhi / 1.05,
        ylo + 0.25,
        "dominated region\n(costlier, no better)",
        ha="right",
        va="bottom",
        fontsize=8,
        color="C0",
        alpha=0.7,
        style="italic",
    )
    for p in fpts:
        ax.scatter(p["c"], p["m"], s=90, color="C0", zorder=3)
        text = p["s"] if p["kind"] == "var" else f"{p['s']}  {p['tag']}"
        ax.annotate(
            text,
            (p["c"], p["m"]),
            (-8, 6),
            textcoords="offset points",
            ha="right",
            va="bottom",
            fontsize=9,
            fontweight="bold",
            color="C0",
        )

    # Dominated: hollow grey, leader-lined label staggered by cost order
    dom = sorted((p for p in pts if not p["front"] and p["kind"] == "row"), key=lambda p: p["c"])
    for k, p in enumerate(dom):
        ax.scatter(p["c"], p["m"], zorder=2, **GREY)
        off = (12, -18, 24)[k % 3] if p["m"] == N else -18
        ax.annotate(
            p["tag"] if variants else f"{p['tag']} {p['s']}",
            (p["c"], p["m"]),
            (0, off),
            textcoords="offset points",
            ha="center",
            va="center",
            fontsize=7.5,
            color="0.35",
            arrowprops=LEADER,
        )

    # Variants: lettered diamonds, names in a key so the cluster stays legible
    var = [p for p in pts if p["kind"] == "var" and not p["front"]]
    for p in var:
        ax.scatter(p["c"], p["m"], zorder=2, **DIAMOND)
        ax.annotate(
            p["tag"],
            (p["c"], p["m"]),
            (6, 5),
            textcoords="offset points",
            fontsize=8,
            fontweight="bold",
            color="C1",
        )
    if var:
        ax.text(
            0.30,
            0.06,
            "\n".join(f"{p['tag']}   {p['s']}" for p in var),
            transform=ax.transAxes,
            fontsize=8,
            color="C1",
            va="bottom",
            linespacing=1.5,
        )

    ax.scatter([], [], label="dominated", **GREY)
    if var:
        ax.scatter([], [], label="added lever (dominated)", **DIAMOND)
    ax.set(
        xscale="log",
        xlabel="$ per 10k tasks (log)",
        ylabel=f"mean pass (of {N})",
        title=title,
        xlim=(xlo, xhi),
        ylim=(ylo, yhi),
        yticks=[t for t in range(0, N + 1, 2) if t >= ylo],
    )
    ticks = [
        t
        for t in (50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000)
        if min(xs) * 0.5 <= t <= max(xs) * 1.5
    ]
    ax.set_xticks(ticks, [f"${t / 1000:g}k" if t >= 1000 else f"${t}" for t in ticks])
    ax.minorticks_off()
    ax.grid(alpha=0.15, which="both")
    ax.legend(loc="lower right", frameon=False, fontsize=9, bbox_to_anchor=(1, 0.12))
    plt.tight_layout()
    plt.show()


pareto_plot(SWEEP)
```


该图以每 1 万项声明的成本为横轴，以各次试验的平均通过数量为纵轴，展示每种配置。蓝色阶梯线是帕累托前沿，即在不超过给定成本的情况下可达到的最佳通过率。阴影区域内的配置，其成本高于前沿上的某个配置，得分却没有更高。现在，我们可以直观地看到 `sonnet · medium · cached` 配置相对于其他配置的帕累托最优位置。

下一个单元格会在前沿配置上加入前几节介绍的其余优化手段——提示词缓存、输入 token 管理、智能体循环效率和输出 token 管理——然后重新运行评测。§模型选择中的顾问工具和子智能体路由结果沿用已有测量值，不再重新运行。完整的多变量测试会检验各种手段的所有组合，以防某两种手段叠加后产生额外效果；为求简便，我们将分别评估每种手段。

```python
# Each lever on top of model and effort
code_exec = {"type": "code_execution_20260120", "name": "code_execution"}
deferred = [tool_search] + [  # defer over TOOLS only, so the manual stays put
    ({**t, "defer_loading": True} if t["name"] not in always_on else t) for t in TOOLS
]

# The tool-clearing trigger (100K default) sits far above this loop's ~15K peak
# clear_thinking keeps all prior thinking by default on this model, so neither edit changes a request
CE_EDITS = [{"type": "clear_thinking_20251015"}, {"type": "clear_tool_uses_20250919"}]


def adjudicate_cm(claim, betas, edits):
    """Frontier config plus context_management edits; mirrors adjudicate()'s loop"""
    system = f"[trial {getattr(run_eval, 'nonce', 0)}]\n\n{SYSTEM_PROMPT}"
    messages = [{"role": "user", "content": f"Adjudicate claim {claim['id']}: {claim['summary']}"}]
    cost, verdict, turns = 0.0, None, 0
    for turns in range(1, 7):  # noqa: B007
        r = client.beta.messages.create(
            model=SONNET,
            max_tokens=4096,
            system=system,
            tools=TOOLS,
            messages=messages,
            cache_control={"type": "ephemeral"},
            thinking={"type": "adaptive"},
            output_config={"effort": "medium"},
            betas=betas,
            context_management={"edits": edits},
        )
        cost += usage_cost(r.usage, SONNET)
        messages.append({"role": "assistant", "content": r.content})
        calls = [b for b in r.content if b.type == "tool_use"]
        for tu in calls:
            if tu.name in TERMINAL:
                verdict = TERMINAL[tu.name]
        if verdict or not calls:
            break
        messages.append(
            {
                "role": "user",
                "content": [
                    {
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": execute_tool(tu.name, tu.input),
                    }
                    for tu in calls
                ],
            }
        )
    return verdict or "NONE", cost, turns


# Frontier row carried over from the ladder; each lever below is added to that config
LEVERS = [("sonnet · medium · cached", from_ladder("sonnet · effort=medium"))]
trial_header()
for k, t in enumerate(LEVERS[0][1], 1):
    trial_row(LEVERS[0][0], k, t, note="carried over")
for label, fn in [
    (
        "  + explicit system breakpoint",
        lambda c: adjudicate(c, model=SONNET, effort="medium", cache=True, cache_system=True),
    ),
    (
        "  + manual → read_manual tool",
        lambda c: adjudicate(
            c,
            model=SONNET,
            effort="medium",
            cache=True,
            system_prompt=SYSTEM_LEAN,
            tools=TOOLS + [read_manual],
        ),
    ),
    (
        "  + tool search deferral",
        lambda c: adjudicate(c, model=SONNET, effort="medium", cache=True, tools=deferred),
    ),
    (
        "  + code execution tool",
        lambda c: adjudicate(
            c, model=SONNET, effort="medium", cache=True, tools=TOOLS + [code_exec]
        ),
    ),
    (
        "  + context editing",
        lambda c: adjudicate_cm(c, ["context-management-2025-06-27"], CE_EDITS),
    ),
    # Compaction's 50K trigger floor is above this loop's ~15K peak, so the edit arms but never fires
    (
        "  + compaction",
        lambda c: adjudicate_cm(
            c,
            ["context-management-2025-06-27", "compact-2026-01-12"],
            [{"type": "compact_20260112"}],
        ),
    ),
]:
    trials = []
    for trial in (1, 2):
        run_eval(fn, label, quiet=True, trial=trial)
        trials.append(dict(run_eval.last))
    LEVERS.append((label, trials))

# Advisor and subagent-routing trials carried over from §Model selection
assert ADVISOR_SONNET and ADVISOR_HAIKU and DECOMPOSED, "run the advisor and routing cells first"
for label, trials in [
    ("sonnet · low + opus advisor", ADVISOR_SONNET),
    ("haiku + opus advisor", ADVISOR_HAIKU),
    ("haiku subagents + sonnet decide", DECOMPOSED),
]:
    for k, t in enumerate(trials, 1):
        trial_row(label, k, t, note="carried over")
    LEVERS.append((label, trials))
```


```python
results_table(LEVERS, ref="frontier")
```


```python
pareto_plot(SWEEP, LEVERS[1:], title="Cost vs. quality with the remaining levers added")
```


在上面的运行中，加入**显式系统断点**后，每项任务的成本大约减半。自动缓存只能在单次对话中摊销前缀成本，因此每项新理赔在首轮都要重新写入手册。只需在系统提示词块上设置一个断点，后续每项理赔就能直接读取该内容，而不会牺牲通过率。

因此，在我们的标准下，只有显式断点推动了前沿，其他手段都没有。这就是为什么进行多次试验很重要——理论上看似有希望的成本优化手段，在实际中可能产生负面影响：

- **工具封装**——成本与断点方案相当，但准确率有所下降。通过工具读取时，模型只能看到它认为需要获取的部分，因此在临界升级案例中，它可能依据不完整的阅读结果做出判断，或在逐页读取手册时耗尽轮数。
- **工具搜索**——当工具 schema 达到数万个 token 时才有益。我们的总量只有几百个 token，因此没有内容需要延后读取，搜索步骤反而增加了 token 数。
- **代码执行**——循环中没有可交由代码执行工具处理的数值计算，只会给每个请求增加 token。
- **上下文编辑**和**压缩**——在对话超出上下文窗口时最有效，而我们最长的评测任务只有六轮，每轮返回的都是较小的 JSON 结果。这个规模下，既不会触发工具清理，也不会触发压缩；六轮循环中积累的先前思考也太少，清除思考内容不会带来明显影响，因此这两项结果与前沿配置重合。
- **顾问工具**——顾问模型能帮助较便宜的主驱动弥补部分遗漏。但如果没有低成本信号来决定何时咨询，主驱动就必须自行识别困难案例。
- **子智能体路由**——表格中成本最低的配置，但比达标要求少通过一项声明，因为把手册压缩成规则集后，很难处理边界案例中的判断。

上面尚未提及的一种优化手段是批处理。到目前为止，我们的智能体运行在同步循环中，每一轮都依赖上一轮的工具结果。但 Batch API 要求请求彼此独立且只执行一次，我们可以通过改变任务形式来满足这一要求。下面的单元格预先获取循环中可能会请求的所有记录，并将其内联到每项理赔的单个请求中，同时在共享系统提示词上设置相同的显式断点。常规调查记录会排在前面，系统提示词中的流程则会改写成阅读顺序，因为现在没有检索工具来安排读取顺序。随后，它会将十个请求作为一个批次提交，并且只附加最终处理所需的工具。

```python
STANDARD = ["get_claim", "get_policy", "get_customer_history", "check_fraud_signals"]
SUPPLEMENTARY = ["lookup_repair_estimate", "calculate_payout", "get_damage_photos"]


def casefile(c):
    """Every record the loop could have fetched, inlined so the request is batchable.
    Standard-investigation records lead, in the order the system prompt names them"""

    def fetch(names):
        return "\n".join(f"{n}: {execute_tool(n, {'claim_id': c['id']})}" for n in names)

    return (
        f"Adjudicate claim {c['id']}: {c['summary']}\n\n"
        f"Case file, standard investigation (pre-fetched):\n{fetch(STANDARD)}\n\n"
        f"Supplementary records:\n{fetch(SUPPLEMENTARY)}\n\n"
        "The case file above is complete and there is no way to request more records. "
        "Review the claim record, the policy, the claim history, and the fraud-indicator "
        "score in that order, as the standard investigation requires, then decide per the "
        "manual by calling exactly one terminal tool."
    )


def run_batch():
    """One eval pass as a single batch; fresh nonce so each trial starts cold"""
    nonce = time.time_ns()
    batch = client.messages.batches.create(
        requests=[
            {
                "custom_id": c["id"],
                "params": {
                    "model": SONNET,
                    # one request carries the whole loop's thinking
                    "max_tokens": 16_000,
                    "thinking": {"type": "adaptive"},
                    "output_config": {"effort": "medium"},
                    # Same explicit breakpoint as the compounded config; batch cache hits are best-effort
                    "system": [
                        {
                            "type": "text",
                            "text": f"[trial {nonce}]\n\n{SYSTEM_PROMPT}",
                            "cache_control": {"type": "ephemeral"},
                        }
                    ],
                    # no tool_choice: forcing a call suppresses the thinking pass
                    "tools": terminal_tools,
                    "messages": [{"role": "user", "content": casefile(c)}],
                },
            }
            for c in EVAL_CLAIMS
        ]
    )
    while client.messages.batches.retrieve(batch.id).processing_status != "ended":
        time.sleep(10)

    cost, misses = 0.0, []
    for res in client.messages.batches.results(batch.id):
        expected = next(c["expected"] for c in EVAL_CLAIMS if c["id"] == res.custom_id)
        if res.result.type != "succeeded":
            misses.append(res.custom_id)
            continue
        r = res.result.message
        cost += usage_cost(r.usage, SONNET, batch=True)
        verdict = next(
            (TERMINAL[b.name] for b in r.content if b.type == "tool_use" and b.name in TERMINAL),
            "NONE",
        )
        if verdict != expected:
            misses.append(res.custom_id)
    return {
        "correct": len(EVAL_CLAIMS) - len(misses),
        "n": len(EVAL_CLAIMS),
        "per_task": cost / len(EVAL_CLAIMS),
        "turns": len(EVAL_CLAIMS),
        "misses": sorted(misses),
    }


# Batch the eval by removing the retrieval loop
BATCH = []
trial_header()
for trial in (1, 2):
    BATCH.append(run_batch())
    trial_row("sonnet · medium · batch (one-shot)", trial, BATCH[-1])
```


```python
pareto_plot(
    SWEEP,
    LEVERS[1:] + [("sonnet · medium · batch (one-shot)", BATCH)],
    title="Cost vs. quality with batch added",
)
```


按这种方式重构后，批处理理赔的成本约为交互式前沿配置的一半。请注意，批次内部的缓存命中只能尽力而为，因为请求是并发运行的：一次试验中，后续请求读取了共享前缀；另一次试验中，大多数请求都重新写入了前缀。不过，批处理运行的通过率不够稳定——被漏掉的那项理赔，其欺诈记录乍看没有异常，但备注指出需要重新计算评分。因此，这更多是架构选择，而不是参数调优。当无人等待响应，且循环所需输入能够提前获取时，这种方式就适用。同步聊天体验无法承受长达 24 小时的等待窗口；而如果任务的下一次数据获取取决于前一次结果，也无法将其压平为单次请求。

由于我们追求 100% 的通过率，帕累托最优配置是**带有显式断点的 `sonnet · medium`**，与本笔记本起始时未优化的 Opus High 配置相比，成本降低了 13 倍。继续探索本指南之外的不同架构和优化手段组合时，应努力推动帕累托前沿左移，也就是在不降低准确率的前提下进一步降低成本。在做出生产决策之前，评测案例应达到约五十个，每种配置至少进行五次试验，以尽量降低非确定性带来的方差。

## 要点与后续步骤 {#takeaways-and-next-steps}

本指南中的模拟工作负载之外，也有几条关键经验值得借鉴。
**按每项已完成任务计算成本。** 每个 token 的价格不等于每项任务的成本；更便宜的模型如果需要更多轮次或重试，端到端成本反而可能更高。按任务汇总 `usage`，每种配置运行不止一次，并结合成本和通过率一起评估。

**先确定质量门槛。** 根据基线运行结果，确定所需的通过率，然后将其视为约束条件，把成本作为要尽量降低的指标。没有评测，就无法区分节省成本和质量回退。

**避免降低智能上限。** 缓存改变的是你为原本就会发送的 token 所支付的费用，因此应优先启用并保持开启。输入、循环和输出管理会改变模型看到或保留的内容，只有做得过头才会损害质量。调整推理力度和模型则会改变模型的能力，因此应最后考虑。

**改变代理架构本身也是一种杠杆。** 这里最大的节省来自将循环重构为可批处理的单次请求；将任务拆分给子代理后，成本最低，且距离达标只差一件理赔，但精简后的规则遗漏了一个例外，导致未能达标。这两种做法都会改变模型对理赔案件的推理方式，可能带来好处，也可能带来负面影响。

**并非每种杠杆都适用。** 我们尝试的大多数杠杆都不适合理赔员：它有十几个小工具、六轮循环，而且不涉及数值运算。成本最接近目标的两种做法，各自都损失了一件理赔。在选择杠杆之前，先弄清任务的 token 实际花在哪里，避免盲目优化。

使用下表，根据工作负载的特点选择可能有助于降低成本的杠杆。更简单的做法是，**从 Claude Code 中的 [/claude-api skill](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/claude-api-skill) 开始**；它包含最新的 Claude API 文档，并能帮你将合适的杠杆接入代码。运行 `/claude-api cost-optimize`，分析开支去向，并逐项提出这些杠杆的应用建议。

| 成本主要花在何处 | 可尝试的做法 | 不适用的情况或注意事项 |
|---|---|---|
| 每次调用都要为相同的系统提示和工具重复付费 | 先使用自动提示缓存；如果许多独立对话共用同一前缀，或不同前缀层的变更频率不同，再为静态前缀设置显式断点；如果调用间隔超过五分钟，则使用 1 小时 TTL | 断点上方存在动态内容时——将这些内容移到最新的用户轮次中 |
| 每条提示都包含大型参考文档 | 将文档移至工具或技能之后 | 如果每次调用都需要文档的大部分内容，而不是某个章节；或者评测显示，模型会漏掉那些取决于它必须主动查找的规则的案例 |
| 工具模式数量多或体积大 | 使用带有 `defer_loading` 的工具搜索 | 模式 token 总量约低于 10K 时，此时搜索步骤反而会增加开销 |
| 上下文中包含图像、PDF 或大型文件 | 将图像缩小到任务所需尺寸；对表格和 PDF 使用 Files API 加代码执行 | 没有内容需要提取或计算时，沙箱只会增加 token |
| 用户提供的输入没有长度限制 | 在输入环节设置 token 计数门槛 | |
| 长循环中不断累积臃肿的结果 | 在服务器端编辑或压缩上下文；对于不会运行保留思考检查的模型，也可在自然边界处由客户端清理上下文 | 循环较短，或被清理的内容仍有用时。每次编辑都会使编辑位置之后的缓存失效；对于会运行保留思考检查的模型，客户端编辑较早轮次也会使之后的思考内容失效 |
| 单个独立步骤会产生大量中间结果 | 使用子代理，也可以选择更便宜的模型 | 用于决策的模型需要这些中间上下文才能做出准确判断 |
| 可见回复很长 | 用示例明确指定输出格式，将 `max_tokens` 作为兜底限制，并用停止序列哨兵实现提前退出 | |
| 思考和工具调用占主要成本，且评测显示仍有余量 | 先降低 `effort`，再降一个模型档位并重新扫描不同的推理力度设置 | 这始终会直接牺牲能力，因此应逐档下调，并对照评测结果检查 |
| 大多数案例都很常规，只有少数较难 | 在更便宜的驱动模型上使用顾问工具 | 没有低成本信号可用于判断是否需要咨询，驱动模型就得自行识别难例 |
| 没有人在等待响应 | 使用 Batch API；如有必要，可预先获取工具循环所需的输入，将循环展平为单次请求 | 有用户正在等待响应时；或者展平会改变模型的推理方式时 |


### 本指南未涵盖的内容 {#what-this-cookbook-didnt-cover}

**非 API 产品。** 本指南只讨论 Claude API 的成本优化杠杆，不涵盖 Agent SDK、Claude Code 或 Managed Agents 等框架或产品抽象；这些工具会封装 API，并为你处理其中若干杠杆。

**构建评测。** 要针对自己的工作负载优化成本，需要一套稳健的评测，以避免严重的质量回退。如果需要构建评测方面的帮助，请从 [揭秘 AI 代理评测](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) 和网络研讨会 [AI 代理评测：产品构建者如何充分利用每个新模型](https://www.anthropic.com/webinars/evals-for-ai-agents-how-product-builders-get-the-most-out-of-every-new-model) 开始。

**延迟优化。** 上述几种技术会以增加延迟为代价来降低成本，最明显的是 Batch API、延迟加载工具搜索，以及代码执行往返。延迟调优涉及另一套权衡，我们计划在后续指南中介绍。

**商业定价。** 不由请求参数决定的定价方式也不在讨论范围内，例如承诺用量折扣和工作区支出限额。如果你的稳定期支出相当可观，请联系 Anthropic 客户团队。

### 结论 {#conclusion}

成本优化是一个迭代过程。随着工作负载变化、新模型发布，以及评测集逐渐覆盖生产环境中的边缘案例，你今天找到的最优边界也会随之变化。持续在工作流程中运行评测并记录每项任务的成本；遇到变化时重新扫描，并将本指南其余内容作为日后可参考的成本优化杠杆。
