---
title: '延迟优化：Claude API'
description: '优化 LLM 工作负载需要在质量、成本和延迟之间取得平衡。我们的多数教程都介绍如何提升输出质量，成本优化教程介绍如何控制支出。本教程则讲解如何让由 Claude 驱动的体验尽可能快速。'
lastUpdated: 2026-11-02
sidebar:
  order: 2
---

优化 LLM 工作负载需要在质量、成本和延迟之间取得平衡。我们的多数教程都介绍如何提升输出质量，[成本优化教程](https://platform.claude.com/cookbook/cost-optimization-cost-optimization)介绍如何控制支出。本教程则讲解如何让由 Claude 驱动的体验尽可能快速。

你可能需要降低延迟，以提供实时产品体验，例如呼叫中心语音代理。你可能依赖对时间敏感的流程，例如必须在支付授权超时之前完成欺诈检查。又或者，结果的价值会随着等待时间增加而降低，例如在市场做出反应之前，为交易员总结财报电话会议。

无论使用场景如何，我们都会通过三种方式衡量延迟。首个 token 时间（TTFT）是模型开始返回*任何*响应所需的时间。末个 token 时间（TTLT）是收到完整最终响应所需的时间。每秒输出 token 数（OTPS）则是从响应开始到结束期间生成内容的速率。本教程介绍如何通过以下手段改善这三项指标：

1. **[输入 token 管理](#input-token-management)**：每次调用发送更少的 token，然后通过[提示缓存](#prompt-caching)停止重复处理相同的前缀、预热缓存，并使用消息线程避免重复发送对话
2. **[代理循环效率](#agent-loop-efficiency)**：在后台进行压缩，避免任何一轮等待压缩完成；将独立工作交给子代理，并减少往返次数
3. **[输出 token 管理](#output-token-management)**：提示模型生成更短的回答，或使用结构化输出
4. **[模型、effort 与思考](#model-effort-and-thinking)**：使用快速模式加快输出速度，按请求或每轮调整 effort，或选择其他模型及其是否进行思考
5. **[限制最长任务](#limiting-the-longest-task)**：通过代码或 API 强制执行限制，约束最慢的任务
6. **[用户体验设计](#user-experience-design)**：流式传输输出并显示加载状态，在模型工作时尽可能降低用户感知到的等待时间

打造一个快速的代理相对容易，但要让快速代理同时保持你期望的行为，则更难。因此，我们首先介绍如何构建评估，以衡量延迟并设定质量标准，供后续逐步优化。

<a id="prerequisites"></a>
## 前置条件 {#prerequisites}

> **注意**：从头到尾运行本教程大约会消耗 <span>&#36;</span>20 的 API 额度。我们建议仅在想要试验输入时才实时运行代码单元。延迟会随服务状况变化，因此每次运行的结果可能有所不同。除 API 手段之外，影响延迟的其他变量列于[§限制](#limitations)。

运行此 notebook，你需要：

- **Anthropic API 密钥**，用于调用 Claude API（[获取 API 密钥](https://platform.claude.com/settings/keys)）
- **Python 3.11 或更高版本**，以及 `anthropic`（2.2.0 或更高版本）、`matplotlib`、`numpy` 和 `python-dotenv` 软件包
- 来自 [cookbooks repo](https://github.com/anthropics/claude-cookbooks) 的**本教程文件夹**：`desk_agent/`（任务、模拟工具和评分器）、`results/`（记录的运行结果）、`latency_stats.py`（统计数据、表格和图表），以及 `assets/`（模拟数据）

<a id="setup"></a>
## 设置 {#setup}

请从本教程的文件夹 `latency_optimization/` 启动 notebook，因为它会通过相对路径读取 `assets/`、`results/` 和 `desk_agent/`。在此目录中创建 `.env` 文件，并写入 `ANTHROPIC_API_KEY=your-anthropic-api-key`，然后安装并导入依赖项。

```python
%%capture
%pip install --upgrade "anthropic>=2.2.0" matplotlib numpy python-dotenv
```


```python
import base64
import csv
import io
import json
import random
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

import anthropic
import desk_agent  # the tasks, simulated tools, and graders, in the folder beside this notebook
import httpx2  # the SDK's HTTP library
import matplotlib.pyplot as plt
from dotenv import load_dotenv
from IPython.display import display
from latency_stats import (
    Sweep,
    curve_chart,
    frontier_chart,
    in_words,
    rank_row,
    show,
    show_task,
    speed_chart,
    table,
)

load_dotenv()
# Retries are off so that timed_stream() can retry outside the timing.
client = anthropic.Anthropic(max_retries=0)
```


现在定义基础模型和定价方案。下表中的缓存费率和快速模式[标价](https://platform.claude.com/docs/en/about-claude/pricing)对应撰写本文时（2026 年 10 月 16 日）的价格。`BASE` 是我们的基线：默认 `medium` effort 的 Opus 5.5。我们从 Opus 5.5 开始，因为它能正确完成大多数任务；如果一种配置一开始就无法完成工作，加快它也毫无意义。接下来我们探讨的其他手段，重点都是降低它的延迟。

```python
OPUS, SONNET, HAIKU = "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"
MODELS = (OPUS, SONNET, HAIKU)
NAME = {OPUS: "Opus 5.5", SONNET: "Sonnet 5.5", HAIKU: "Haiku 5.5"}

# $ per million tokens on October 16, 2026, from https://platform.claude.com/docs/en/about-claude/pricing
PRICE = {
    OPUS: {"input_tokens": 4.00, "cache_write": 5.00, "cache_read": 0.20, "output_tokens": 20.00},
    SONNET: {"input_tokens": 2.00, "cache_write": 2.50, "cache_read": 0.10, "output_tokens": 10.00},
    HAIKU: {"input_tokens": 0.10, "cache_write": 0.125, "cache_read": 0.01, "output_tokens": 0.50},
}
FAST_PRICE = 2.0  # fast mode multiplies every rate by this
EFFORTS = ("low", "medium", "high")
JOBS = {"letter": "letter", "quote": "quote", "prescreen": "pre-screen"}
PLAIN = {"loop": "plain", "commentary": "free"}
LOOPS = {
    "baseline loop": PLAIN,
    "prefetch": PLAIN | {"loop": "prefetch"},
    "bigger pages": PLAIN | {"loop": "big_pages"},
    "no commentary": PLAIN | {"commentary": "none"},
    "prefetch + bigger pages": PLAIN | {"loop": "prefetch+big_pages"},
}


@dataclass(frozen=True)
class Config:
    """One setting: what the request asks for, and what the agent loop does around it"""

    model: str = OPUS
    effort: str = "medium"
    thinking: str = "adaptive"  # or "disabled" (Haiku 5.5) or "between_tools" (Sonnet 5.5)
    speed: str = "standard"  # or "fast", on Opus 5.5 only
    loop: str = "plain"  # or "prefetch", "big_pages", "prefetch+big_pages"
    commentary: str = "free"  # or "none": the system prompt asks for no text around tool calls

    def kwargs(self):
        """The request parameters this setting fixes"""
        thinking = {"type": self.thinking}
        if self.thinking == "adaptive":
            thinking["display"] = "omitted"
        kw = {"model": self.model, "thinking": thinking, "output_config": {"effort": self.effort}}
        if self.speed == "fast":
            kw |= {"speed": "fast", "betas": ["fast-mode-2026-02-01"]}
        return kw

    def dollars(self, tokens):
        """tokens: the four counts in PRICE, for one call or summed over a task"""
        usd = sum(tokens[kind] * rate for kind, rate in PRICE[self.model].items()) / 1e6
        return usd * (FAST_PRICE if self.speed == "fast" else 1)

    def with_loop(self, name):
        """A copy of this setting with the loop and commentary of LOOPS[name]"""
        return replace(self, **LOOPS[name])

    @property
    def loop_name(self):
        return next(name for name in LOOPS if self == self.with_loop(name))

    @property
    def name(self):
        name = f"{NAME[self.model]} · {self.effort}"
        name += " · thinking off" if self.thinking == "disabled" else ""
        name += " · between tools" if self.thinking == "between_tools" else ""
        name += " · fast mode" if self.speed == "fast" else ""
        return name + (f" + {self.loop_name}" if self.loop_name != "baseline loop" else "")

    @property
    def order(self):
        """The key that tables sort settings by: the largest model and the highest effort first"""
        model, effort = MODELS.index(self.model), -EFFORTS.index(self.effort)
        loop = list(LOOPS).index(self.loop_name)
        return (model, self.thinking != "adaptive", self.speed == "fast", effort, loop)


BASE = Config()  # the baseline: Opus 5.5 at medium, its default effort, on the baseline loop
```


<a id="measuring-latency"></a>
## 衡量延迟 {#measuring-latency}

我们使用以下公式计算任务耗时及时间花在何处：

> TTLT ≈ 调用次数 × TTFT + 输出 token 数 ÷ OTPS + 额外的客户端或服务器端延迟

换言之，总耗时包括每次模型调用开始响应前的等待时间（乘以调用次数）、生成所有输出 token 所需的时间，以及模型之外花费的时间，例如工具查询或网络往返。三者之和就是 TTLT，即每项任务的秒数。我们通过调整各个变量来降低它：

- **调用次数**：每次向模型发起请求都会产生相应的 TTFT；我们会在[§代理循环效率](#agent-loop-efficiency)中减少调用次数。
- **TTFT**：每次调用都有一个取决于模型的最低耗时，此外还需要读取提示中未缓存的部分。我们会在[§输入 token 管理](#input-token-management)中通过减少发送的 token，并缓存多次调用中重复的内容来缩短这段时间。
- **输出 token**：其中包括思考 token。我们会在[§输出 token 管理](#output-token-management)中减少这类 token，并通过降低[§模型、effort 与思考](#model-effort-and-thinking)中的 effort 来减少它们。
- **OTPS**：该指标取决于模型；快速模式可以提升它，具体见[§模型、effort 与思考](#model-effort-and-thinking)。
- **额外延迟**：包括等待工具、网络、队列和压缩所花费的时间。[§代理循环效率](#agent-loop-efficiency)介绍如何消除等待压缩的时间；而在[§综合应用](#putting-it-all-together)中，完整循环会并行执行一轮中的查询。

**百分位数：**中位数（p50）表示一半任务在该时间内完成；p90 表示 90% 的任务在该时间内完成。我们会跟踪这两项指标，以了解典型和较慢的用户体验分别是什么样的。如果某项手段对其中一个指标的改善大于另一个，就应优先考虑用户感受更明显的指标。通话中的用户会注意到长时间的沉默，而等待完整结果的用户更在意典型等待时间。对于较少出现的停滞，可以[限制最长任务](#limiting-the-longest-task)。

**计时：**我们使用 `timed_stream()` 记录延迟，如下一个代码单元所示。它会在发送请求前开始计时，并在回复以流式方式传回时记录三个时点：首个思考文本、首个回答文本（TTFT），以及回复结束时（TTLT）。OTPS 则会单独估算：在[§模型、effort 与思考](#model-effort-and-thinking)中，我们会根据记录的扫描结果拟合上述公式。

```python
MAX_TOKENS = 16_000  # per model call: thinking, text, and tool calls
TIME_LIMIT = 60  # seconds for a whole task in run_task(), which stops it there


def timed_stream(deadline=None, **request):
    """One streamed request. Returns (message, marks): the seconds until the first thinking text ("thinking")
    and the first answer text ("text"), each left out if none came, and until the end of the reply ("done").
    deadline: a time.perf_counter() reading. At the deadline the reply is cut off and TimeoutError raised, with no
    retry. A connection that goes completely silent can run past it: it ends once no data has arrived for as long as
    was left when the request was sent"""
    api = client.beta.messages if "betas" in request else client.messages
    for tries_left in (2, 1, 0):
        marks = {}
        start = time.perf_counter()
        if deadline is not None:
            if start >= deadline:
                raise TimeoutError
            request["timeout"] = deadline - start
        try:
            with api.stream(**request) as stream:
                # At the deadline the watchdog closes the connection, which stops the loop below with an error
                watchdog = None
                if deadline is not None:
                    left = max(0.0, deadline - time.perf_counter())
                    watchdog = threading.Timer(left, stream.close)
                    watchdog.start()
                try:
                    for event in stream:
                        if event.type == "content_block_delta":
                            kind = event.delta.type.removesuffix("_delta")
                            if kind == "text" or (kind == "thinking" and event.delta.thinking):
                                marks.setdefault(kind, time.perf_counter() - start)
                    message = stream.get_final_message()
                finally:
                    if watchdog:
                        watchdog.cancel()
            if deadline is not None and time.perf_counter() >= deadline:
                raise TimeoutError  # the watchdog may have cut the reply short
            return message, {**marks, "done": time.perf_counter() - start}
        except Exception as e:
            timed_out = isinstance(e, (anthropic.APITimeoutError, httpx2.TimeoutException))
            if deadline is not None and (timed_out or time.perf_counter() >= deadline):
                raise TimeoutError from None
            retry = (anthropic.APIStatusError, anthropic.APIConnectionError, httpx2.TransportError)
            if not isinstance(e, retry):
                raise
            # Retry everything except a request the API rejects (400 to 428)
            if not tries_left or 400 <= getattr(e, "status_code", 500) < 429:
                raise
            if deadline is not None and time.perf_counter() + 10 >= deadline:
                raise TimeoutError from None  # no time left to wait and try again
            time.sleep(10)


def token_counts(usage):
    """A reply's token counts, under the names the price table and the sweep's log use"""
    details = getattr(usage, "output_tokens_details", None)
    return {
        "input_tokens": usage.input_tokens,
        "cache_write": usage.cache_creation_input_tokens or 0,
        "cache_read": usage.cache_read_input_tokens or 0,
        "output_tokens": usage.output_tokens,
        "thinking_tokens": details.thinking_tokens if details else 0,
    }


def cached(block):
    """A copy of a content block with a cache breakpoint on it"""
    return {**block, "cache_control": {"type": "ephemeral"}}


def single_request(content, cfg=BASE, *, system, cache=False, max_tokens=MAX_TOKENS, **more):
    """A request with one user message. cache=True puts a cache breakpoint at the end of the system prompt"""
    system = [cached({"type": "text", "text": system})] if cache else system
    messages = [{"role": "user", "content": content}]
    return cfg.kwargs() | {"max_tokens": max_tokens, "system": system, "messages": messages} | more


def timed(request):
    """Sends one request. Returns its seconds and token counts, under the headings the demos' tables print"""
    message, marks = timed_stream(**request)
    counts = token_counts(message.usage)
    return {
        # the first thinking or answer text to arrive
        "first thing on screen, s": min(marks.values()),
        "first answer text, s": marks.get("text", marks["done"]),
        "done, s": marks["done"],  # TTLT
        "cache read, tokens": counts["cache_read"],
        "cache write, tokens": counts["cache_write"],
        "output tokens": counts["output_tokens"],
        "of which thinking": counts["thinking_tokens"],
    }


def compare(variants, repeats=3):
    """variants: {label: a function with no arguments that returns a dict of numbers, such as timed()'s}.
    Calls each one `repeats` times. Returns {label: the median of each number}"""
    runs = {label: [] for label in variants}
    for _ in range(repeats):  # alternating, so a change in load hits every variant
        for label, run in variants.items():
            runs[label].append(run())
    return {
        label: {k: statistics.median(r[k] for r in got) for k in got[0]}
        for label, got in runs.items()
    }


def show_medians(found, *columns):
    """Prints what compare() returns, one row for each variant"""
    show({"": label} | {k: medians[k] for k in columns} for label, medians in found.items())
```


<a id="our-example-use-case"></a>
## 示例使用场景 {#our-example-use-case}

本教程以 Acme Insurance 的桌面代理为例。这是一家虚构的保险公司。代理接收理赔申请，使用工具查询所需信息，然后记录回答。Acme 在两款产品中运行该代理：

- **电话线路**是供人们拨打的语音代理。它采用对话式交互；在代理作出响应之前，来电者只能等待，因此需要接近实时的延迟。Acme 在此优化 TTFT。
- **聊天代理**在聊天窗口中作答。代理思考时，应用可以显示正在处理；用户期待获得完整结果，因此可以接受稍长的等待时间。Acme 在此优化 TTLT。

两者都在 `desk_agent/` 中的 154 个任务上运行同一个代理。我们通过可重新运行的实时演示代码单元，以及记录的扫描结果来衡量每种手段的效果。扫描会在 Claude Opus 5.5、Claude Sonnet 5.5 和 Claude Haiku 5.5 的 33 种不同配置下运行这些任务。下一个代码单元会加载模拟数据和演示共用的组件。

```python
POLICY_MANUAL = Path("desk_agent/_gen/policy_manual.md").read_text()  # the cost cookbook's manual
LEDGER_ROWS = Path("assets/claims_ledger.csv").read_text().splitlines()
with open("assets/claims.csv") as f:
    CLAIMS = {r["id"]: r for r in csv.DictReader(f)}
with open("assets/prior_claims.csv") as f:
    PRIORS = list(csv.DictReader(f))
MANUAL = "=== UNDERWRITING MANUAL ===\n" + POLICY_MANUAL + "\n=== END MANUAL ==="
MEMO_SYSTEM = (
    "You are a licensed auto-insurance claims adjuster. The file has already been reviewed. "
    f"Write from the facts given and the manual below.\n\n{MANUAL}"
)
QUESTION = "Which section covers rental reimbursement?"
TWO_LINES = "DECISION: <APPROVE|DENY|SUPERVISOR|SIU>\nWHY: <one sentence>"


def ledger_system(tag, ledger_rows=None):
    """A tag, MEMO_SYSTEM, then the first ledger_rows lines of the paid-claims ledger (all of it by default).
    A tag nobody has sent before makes a prefix the cache has never seen"""
    paid = "\n".join(LEDGER_ROWS[:ledger_rows])
    return f"({tag})\n\n{MEMO_SYSTEM}\n\n=== PAID CLAIMS ===\n{paid}"


def claim_record(cid):
    """What is on file for one claim: the record, the shop's estimate, and the policyholder's prior claims"""
    claim, estimate = CLAIMS[cid], Path(f"assets/estimates/{cid}.txt").read_text()
    priors = [json.dumps(p) for p in PRIORS if p["policyholder_id"] == claim["policyholder_id"]]
    return (
        f"CLAIM RECORD\n{json.dumps(claim, indent=1)}\n\nESTIMATE\n{estimate}\n"
        "PRIOR CLAIMS\n" + ("\n".join(priors) or "none")
    )


print(
    f"{len(CLAIMS)} claims · manual {len(POLICY_MANUAL):,} characters · ledger {len(LEDGER_ROWS) - 1:,} rows"
)
```


代理的系统提示中包含一份核保手册，并会收到一行请求；每项任务都向它提供相同的八种模拟工具。其中五种用于查询，三种用于记录回答；后者是我们评分的输出。

每项任务属于三种工作之一。**信函**根据已有决定，填写合适的客户信函模板：进行一到两次查询，然后输出内容。**报价**按照手册中的理赔结算工作表处理理赔，并记录判定结果和金额；这需要逐页查看估价单、为零件定价，并根据规则进行推理。**预筛查**则根据欺诈评估准则找出符合条件的既往理赔，并为当前理赔评分；这需要逐页搜索台账。

每种工作都按所需工作量划分难度等级，从最简单到最困难排列。[§综合应用](#putting-it-all-together)会使用这些任务展示代理在每种工作中最难任务上的准确率。

```python
TASKS = desk_agent.load_items("final")
print(f"{len(TASKS)} tasks")
print("tools: " + ", ".join(t["name"] for t in desk_agent.tool_specs()))
```

<a id="before-you-start-optimizing"></a>
## 开始之前 {#before-you-start}

在深入探讨延迟优化方法之前，我们需要确保有一套可靠的评测，能够展示每个杠杆如何影响整体性能，因为下面的几个杠杆会以能力或成本换取速度。我们的评测会对上述 154 项任务进行评分，指标包括准确率、TTFT、TTLT 和每项任务的成本。

胜出的配置必须既准确又快速，因此我们需要知道“足够好”是什么样的。Acme 可以接受二十分之一的答案出错，也就是说，至少 95% 的任务必须答对。不过，每种产品的延迟要求都不一样：电话线路完全无法容忍长时间沉默（p90 TTFT），而聊天代理则愿意在难题上花更长时间（p50 TTLT）。这些目标是 Acme 的目标，因此你的目标配置取决于你自己的产品、用户和对错误的容忍度。

我们将从一个没有使用任何延迟优化杠杆的简单代理循环开始。下一个单元格定义了 `baseline_task()`：它会将对话发送给模型，依次运行模型要求的查询，再把结果发回去，直到模型记录答案。当模型记录的每个字段都与答案键匹配时，任务才算正确。

```python
def baseline_task(task, cfg):
    """Runs one task until it records an answer or gives up, with no latency lever applied. cfg sets the
    model, effort, and thinking. Returns its id, type, grade, and a row per model call"""
    prompt = desk_agent.system_prompt()
    tools = desk_agent.tool_specs()
    first = desk_agent.first_turn(task)
    history = [{"role": "user", "content": [{"type": "text", "text": first}]}]
    calls, recorder, nudged = [], None, False
    while True:  # no cap on calls yet
        start = time.perf_counter()
        m = client.messages.create(
            **cfg.kwargs(), max_tokens=MAX_TOKENS, system=prompt, tools=tools, messages=history
        )
        marks = {"done": time.perf_counter() - start}
        history.append({"role": "assistant", "content": m.content})  # thinking blocks included
        uses = [b for b in m.content if b.type == "tool_use"]
        calls.append(
            {"secs": marks["done"], "tools": [b.name for b in uses], **token_counts(m.usage)}
        )
        if m.stop_reason in ("max_tokens", "refusal"):  # counts as wrong
            break
        recorder = next((b for b in uses if desk_agent.is_terminal(b.name)), None)
        if recorder or (nudged and not uses):
            break
        if not uses:  # one reminder, then the task ends with nothing recorded
            nudged = True
            reminder = {"type": "text", "text": desk_agent.NUDGE_MESSAGE}
            history.append({"role": "user", "content": [reminder]})
            continue
        results = [desk_agent.call_tool(task, b.name, b.input) for b in uses]  # one after another
        blocks = [
            {"type": "tool_result", "tool_use_id": b.id, "content": r}
            | ({"is_error": True} if r.startswith("ERROR: ") else {})
            for b, r in zip(uses, results, strict=True)
        ]
        history.append({"role": "user", "content": blocks})  # one message, in call order
    recorded = {"name": recorder.name, "args": recorder.input} if recorder else None
    correct = bool(desk_agent.grade(task, recorded)["correct"])
    return {"task": task["id"], "type": task["type"], "correct": correct, "calls": calls}
```


我们将使用 Opus 5.5，在其默认的 `medium` effort 下，对全部 154 项任务运行基线，并重复三次，以尽量减少非确定性带来的差异。工具是模拟的，每次调用的网络耗时都固定不变，因此我们的计时只反映模型本身。你的后端服务和网络也会带来延迟，这超出了本文的讨论范围，将在[§局限性](#limitations)中介绍。每项任务的耗时，是其各次调用 TTLT 的总和。对于第一个可见 token，我们取任务首次调用返回第一个 token 的时间（思考 token 也计入），再加上该次调用的思考耗时；思考耗时根据思考 token 数除以输出速度估算。

下一个单元格展示了评测集中的一个示例任务，其时间和 token 是如何累积的。

```python
# One task from the baseline's run, a quote.
# To run one live: show_task(baseline_task(TASKS[0], BASE), BASE)
examples = [json.loads(line) for line in open("results/examples.jsonl")]
show_task(next(row for row in examples if row["type"] == "quote"), BASE)
```


现在，我们将从 `results/baseline.jsonl` 加载结果，对完整评测套件进行同样的测试。输出显示了三轮试验的平均延迟、成本和准确率。

```python
BASELINE = Sweep("results/baseline.jsonl", Config)
display(BASELINE.results_table([BASE]))
for metric in ("p50", "p90"):
    each = ", ".join(f"{seconds:.1f}s" for seconds in BASELINE.stat(BASE, metric)[:, 0])
    print(f"{metric} is the average of the three rounds: {each}")
```


以下是 Acme 的产品需要超越的 p50 和 p90 等待时间。

```python
from latency_stats import to_beat

MEASURES = {"Phone line": "first token p90", "Chat agent": "p50"}
display(to_beat(BASELINE, BASE, MEASURES))
```


因此，从现在起，我们进行的每项延迟优化都必须将准确率保持在 95% 或以上，同时超越电话线路的 p90 TTFT 和聊天代理的 p50 TTLT。延迟存在波动（仅基线的 p90 TTLT 在不同轮次之间就相差了 1.6 秒），因此只有当自助法检验得出 *p* < 0.05 时，我们才会认为变化具有显著性。目标既已明确，让我们开始逐步优化。

<a id="input-token-management"></a>
## 输入 token 管理 {#input-token-management}

延迟公式取决于模型需要处理多少 token，因此一个简单的优化杠杆就是减少发送的 token 数量。如果所有输入 token 都必不可少，下一个最佳选择是通过[提示缓存](#prompt-caching)或[消息线程](#message-threads)将它们存储在服务器端，这样每次调用时就不必重新处理或重新发送。

<a id="sending-fewer-tokens"></a>
### 减少发送的 token {#sending-fewer-tokens}

为了了解更长的提示会增加多少耗时，下方单元格会让每个模型针对约 17,000 个 token（即任务提示的大小）、100,000 个 token 和 200,000 个 token 的提示各生成一个 token 的回复。每个提示都是新的，且没有任何内容被缓存。我们会对每个提示运行三次，并绘制最快的一次结果，以排除服务繁忙时段的影响。

```python
def read_prompt(model, ledger_rows):
    """A one-token reply to a prompt nobody has sent before, with no caching, so its seconds go to reading the
    prompt, plus a fixed overhead. Returns the prompt's tokens and the seconds"""
    paid = "\n".join((LEDGER_ROWS * 2)[:ledger_rows])
    system = f"(length {time.time_ns()})\n\n{MEMO_SYSTEM}\n\n=== PAID CLAIMS ===\n{paid}"
    request = single_request(QUESTION, Config(model, "low"), system=system, max_tokens=1)
    message, marks = timed_stream(**request)
    return message.usage.input_tokens, marks["done"]


# Ledger rows for about 17,000 prompt tokens (our tasks' size), 100,000, and 200,000
LENGTHS = (220, 3318, 7057)
runs = {(model, rows): [] for model in MODELS for rows in LENGTHS}
for repeat in range(3):
    order = list(runs)
    random.Random(repeat).shuffle(order)
    for model, rows in order:
        runs[model, rows].append(read_prompt(model, rows))

# Each point is its fastest run
CURVE = [
    {"model": NAME[model], "prompt tokens": got[0][0], "s": min(s for _, s in got)}
    for (model, rows), got in runs.items()
]
show(CURVE, places=2)
curve_chart(CURVE)
```


将 Desk Agent 的 17,000 token 输入提示扩展到 200,000 token 后，每个模型都增加了约半秒的耗时，也就是说，每 100,000 个 token 大约增加四分之一秒。这占电话线路 0.70 秒 p90 TTFT 的很大一部分，但在聊天代理 6.1 秒的 p50 TTLT 中占比不大，因为大部分时间都花在生成输出上。因此，对于近实时产品，精简提示可以成为显著降低延迟的杠杆。

减少 token 发送量有三种方法：

- **精简内容。** 删除提示中任务用不到的部分。对于图像，按任务所需的分辨率[调整图像大小](https://platform.claude.com/docs/en/build-with-claude/vision#evaluate-image-size)，因为较大的图像会消耗更多 token，也需要更长时间处理。在较长的对话中，[上下文编辑](https://platform.claude.com/docs/en/build-with-claude/context-editing)会清除模型不再需要的旧工具结果或思考区块；在 5.5 系列模型上，它还会[保留先前思考的有效性](https://platform.claude.com/docs/en/build-with-claude/context-editing#context-editing-happens-server-side)。如果你使用[提示缓存](#prompt-caching)，每次清除都会从该位置重新开始缓存，因此下一次调用会重新读取其后的所有内容。
- **延后加载。** 将上下文留在提示之外，直到模型需要时再提供，也称为渐进式披露。使用[工具搜索](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)时，标记为 `defer_loading` 的工具会留在提示之外，直到模型搜索并加载所需工具；当工具定义超过约 10,000 个 token 时，这通常会带来收益。技能也可以对指令采取同样的做法：将系统提示的部分内容移到技能中，只有任务需要时才加载。
- **提高访问效率。** 为模型提供更精确的方式来访问大型上下文。一个能够返回任务所需页面或字段的工具，可以避免将长文档的其余部分放进上下文。对于表格数据，将 CSV 挂载到[代码执行工具](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)中，可以让模型在沙盒内查询数据，因此只有代码及其输出会进入上下文。

这些方法都可能在后续增加额外调用或更多 token，因此应由评测来决定输入内容应如何组织。

<a id="prompt-caching"></a>
### 提示缓存 {#prompt-caching}

我们的代理每次调用都会重新发送相同的工具、系统提示和对话历史，模型必须在开始生成 token 之前重新处理所有这些内容。[提示缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)会存储模型已经看过的内容，使后续调用不必重新处理，因此是降低 TTFT 的有效杠杆。前缀是提示开头在不同调用之间重复出现的部分，包括工具、系统提示和先前消息；它在缓存断点处结束，断点标记了提示中需要缓存的范围。最简单的入门方式是使用[自动缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#automatic-caching)：在请求中添加一个顶层的 `cache_control`，系统就会自动为你设置断点。

为了给基线添加缓存，我们改用[显式缓存断点](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#explicit-cache-breakpoints)。这样可以自行设置最多四个断点，每个断点都标记一个可缓存前缀的末尾。使用多个断点可以匹配提示中不同部分的变化频率；因此，如果后面的部分发生变化，调用仍可从缓存中读取前面的部分。这里我们会使用三个断点，在系统提示、第一轮用户消息和最新一轮用户消息上添加 `cache_control` 标记。实现代码如下：

```python
system = [{"type": "text", "text": prompt, "cache_control": {"type": "ephemeral"}}]
...
    messages = list(history)
    for k in {0, len(messages) - 1}:
        *before, last = messages[k]["content"]
        messages[k] = {"role": "user", "content": [*before, {**last, "cache_control": {"type": "ephemeral"}}]}
```

之后，每个请求都会发送 `system` 和 `messages`，而不是 `prompt` 和 `history`。下一个单元格会在全部 154 项任务上运行评测，比较启用和未启用缓存的结果。

```python
@dataclass(frozen=True)
class CachingConfig(Config):
    """A Config that also says whether the requests were cached, to tell the two baselines apart"""

    caching: str = "on"  # or "off"

    @property
    def name(self):
        return super().name + (" · caching" if self.caching == "on" else " · no caching")


BOTH = Sweep(["results/baseline.jsonl", "results/sweep.jsonl"], CachingConfig)
no_caching = CachingConfig(caching="off")
display(BOTH.results_table([CachingConfig()], base=no_caching, waits=tuple(MEASURES.values())))

# The baseline caches from here on. Every setting in the sweep ran with caching on
SWEEP = Sweep("results/sweep.jsonl", Config)
```


缓存将每项任务的成本降低了 85%，且没有显著改变任一产品的等待时间或准确率。电话线路的 p90 TTFT 从 0.70 秒变为 0.69 秒，聊天代理的 p50 TTLT 从 6.1 秒变为 6.2 秒，两者都处于运行间的波动范围内。即便 p50 的小幅上升确实存在，我们也愿意接受，因为每项任务的成本从 <span>&#36;</span>0.25 降到了 <span>&#36;</span>0.04。因此，从现在开始，我们会继续启用缓存，并以此作为新的基线。我们的任务都比较短，提示约为 17,000 个 token，平均调用 3.5 次，因此缓存读取能跳过的前缀很短。

随着前缀增大、复用该前缀的调用次数增多，TTFT 的节省也会增加；因此，在轮次更多、周期更长的任务中，节省会逐渐累积。下方单元格会对一个新系统提示下的双轮对话计时，该提示约有 146,000 个 token：先不启用缓存，再添加顶层 `cache_control` 启用缓存。第二轮会重新发送完整提示和第一轮消息，这正是缓存能带来更大延迟收益的地方。在这一轮中，`usage.cache_read_input_tokens` 会显示是否读取了缓存。我们使用 Haiku 5.5，在 `low` effort 下运行，这样重复执行如此长的提示仍然成本较低，并报告五次运行的中位数。

```python
TURNS = (QUESTION, "What are its standard daily and aggregate limits?")


def long_system():
    """A system prompt of about 146,000 tokens that the cache has never seen"""
    return ledger_system(f"caching demo {time.time_ns()}")


def run_turns(system, cfg, cache):
    """Asks TURNS in one conversation. cache: turn on automatic caching. Returns the seconds until each
    answer began, and the tokens written to the cache and read from it"""
    history, calls = [], []
    for turn in TURNS:
        history.append({"role": "user", "content": turn})
        request = cfg.kwargs() | {"max_tokens": MAX_TOKENS, "system": system, "messages": history}
        if cache:
            request["cache_control"] = {"type": "ephemeral"}  # the one line that turns caching on
        m, marks = timed_stream(**request)
        history.append({"role": "assistant", "content": m.content})  # thinking blocks included
        calls.append(marks | token_counts(m.usage))
    waits = {f"turn {n}, s": c.get("text", c["done"]) for n, c in enumerate(calls, 1)}
    return waits | {
        "cache write, tokens": sum(c["cache_write"] for c in calls),
        "cache read, tokens": sum(c["cache_read"] for c in calls),
    }


cfg = Config(HAIKU, "low")
found = compare(
    {
        "BEFORE: no caching": lambda: run_turns(long_system(), cfg, cache=False),
        "AFTER: caching": lambda: run_turns(long_system(), cfg, cache=True),
    },
    repeats=5,
)
before, after = found.values()
show_medians(found, *before)
saved = before["turn 2, s"] - after["turn 2, s"]
print(f"\n→ {saved:.1f}s faster with {after['cache read, tokens']:,} tokens read from cache")
```

请注意，只有当前缀保持完全一致时，这些节省才会持续。系统提示词开头的动态字段（例如时间戳或请求 ID）会导致每次请求的前缀都发生变化，从而无法匹配已写入缓存的内容。应将[静态内容放在前面](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#structuring-your-prompt)，用明确的断点标记其结尾，并将所有变化的内容放在最新一轮用户消息中。如果请求共享的只有这部分静态内容，仅靠自动缓存并不够，因为自动缓存会将断点放在最后一个块上。

对话也是如此。编辑较早的一轮会从该处重新开始缓存；而在支持[保留思考](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)的近期模型上，这还可能导致请求被拒绝。更改工具、思考设置、effort 或模型，也会使部分或全部缓存失效（参见[哪些部分会失效](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#what-invalidates-the-cache)）。因此，只在 `messages` 末尾追加内容；如果需要，可使用[对话中的系统消息](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages)，并保持模型及其设置不变。如果缓存读取次数降为零，而你又看不出原因，[缓存诊断](https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics)会显示发生了哪些变化。

<a id="pre-warming"></a>
#### 预热 {#pre-warming}

缓存条目默认存活五分钟，每次读取时都会刷新，因此，停机超过五分钟后发出的第一个请求，需要为冷前缀付出代价。[预热](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pre-warming-the-cache)可以将这部分开销从用户的请求路径中移开。在启动时，或在缓存有效期内按定时器触发时，发送共享前缀，在其最后一个块上设置明确的断点，并设置 `max_tokens: 0`，使模型不生成任何内容。所用模型、思考配置和 effort 应与后续流量保持一致。

在上面的缓存示例中，第一轮仍然较慢，因为它需要冷读提示词中的全部 146,000 个 token。下面的单元格会重新运行该对话：一次启用缓存直接运行，一次先进行预热再运行。

```python
def prewarm(system, cfg):
    """Writes system into the cache ahead of real traffic, and returns it. cfg: that traffic's setting.
    max_tokens=0 generates nothing and can't stream"""
    request = single_request("warmup", cfg, system=system, cache=True, max_tokens=0)
    client.with_options(max_retries=2).messages.create(**request)
    return system


found = compare(
    {
        "BEFORE: no pre-warm": lambda: run_turns(long_system(), cfg, cache=True),
        "AFTER: pre-warmed": lambda: run_turns(prewarm(long_system(), cfg), cfg, cache=True),
    },
    repeats=5,
)
before, after = found.values()
show_medians(found, *before)
saved = before["turn 1, s"] - after["turn 1, s"]
more = after["cache read, tokens"] - before["cache read, tokens"]
print(f"\n→ {saved:.1f}s faster with {more:,} more tokens read from cache")
```


对于这个包含 146,000 个 token 的提示词，预热将首个回答的等待时间从 1.0 秒降到了 0.8 秒。提示词越长，节省越明显，因为冷读需要处理的 token 越多，耗时也越长，正如我们在[§减少发送的 token](#sending-fewer-tokens)中测量的那样。如果前缀很长，且流量呈突发式、间歇期长于缓存存活时间，我们会采用预热。对于这种间歇期，[一小时缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#1-hour-cache-duration)可以替代定时器；而如果稳定的流量本来就能让缓存保持热状态，预热只会额外增加一笔计费请求。

<a id="message-threads"></a>
### 消息线程 {#message-threads}

提示词缓存可以避免模型重新处理前缀，但每次调用仍会将完整对话上传，以便 API 再次验证并分词。[消息线程](https://platform.claude.com/docs/en/build-with-claude/message-threads)会将对话保留在服务器上，因此无需重新发送。首次调用照常发送全部内容并创建线程。之后每次调用只发送新消息和上一条响应的 ID，不再发送系统提示词、工具及先前轮次。实现方式如下：

```python
first = {"system": system, "messages": history, "thread": {"type": "create"}}
...
later = {"messages": [new_message], "thread": {"type": "continue", "previous_message_id": previous.id}}
```

线程可以省去重新发送对话的开销；随着对话中累积图像、文档或数百条工具结果，这一点会愈发重要。下面的单元格会用 Acme 理赔分类账的扫描页开启一段对话，并围绕这些页面提出几个问题，分别测试使用线程和不使用线程的情况。线程的首次调用会上传完整对话，因此我们将报告后续调用的 TTFT 中位数。并且，我们会在每个请求中保留 `cache_control`，因为线程不会替我们缓存提示词。

```python
THREADS = "message-threads-2026-08-12"
LOST = ("thread_not_found", "thread_already_continued", "thread_continue_in_flight")
PAGES = (4, 8, 16)
cfg = Config(HAIKU, "low", thinking="disabled")


def scan(rows):
    """An image block of one page of the paid claims ledger, as a 300 dpi scan of about 1 MB"""
    page = plt.figure(figsize=(8.5, 11))
    page.text(0.05, 0.96, "\n".join(rows), family="monospace", size=7, va="top", parse_math=False)
    jpeg = io.BytesIO()
    page.savefig(jpeg, format="jpg", dpi=300, pil_kwargs={"quality": 90})
    plt.close(page)
    data = base64.b64encode(jpeg.getvalue()).decode()
    return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}}


SCANS = [scan(LEDGER_ROWS[80 * n : 80 * (n + 1)]) for n in range(max(PAGES))]
PAID_CLAIMS = [row.split(",")[0] for row in LEDGER_ROWS[10:290:40]]
TOKENS = {
    pages: client.messages.count_tokens(
        model=cfg.model, system=MEMO_SYSTEM, messages=[{"role": "user", "content": SCANS[:pages]}]
    ).input_tokens
    for pages in PAGES
}


def run_claims(pages, thread):
    """Opens a conversation with that many scanned pages, then asks about each of PAID_CLAIMS, with caching on. thread: create a
    thread on the first call and send each later call only its new message. Returns, over the calls after the first,
    the median seconds until the answer began and the median size of the request's JSON"""
    system = f"(threads {time.time_ns()})\n\n{MEMO_SYSTEM}"
    fixed = cfg.kwargs() | {"max_tokens": MAX_TOKENS, "cache_control": {"type": "ephemeral"}}
    history = [
        {"role": "user", "content": SCANS[:pages]},
        {"role": "assistant", "content": "I have the pages."},
    ]
    previous, calls = None, []
    for claim in PAID_CLAIMS:
        history.append({"role": "user", "content": f"What was paid on {claim}?"})
        whole = fixed | {"system": system, "messages": history}
        if thread:
            whole["thread"] = {"type": "create"}
        request = whole
        if thread and previous:  # the thread holds the system prompt and the earlier messages
            request = fixed | {"messages": history[-1:]}
            request["thread"] = {"type": "continue", "previous_message_id": previous}
        start, lost = time.perf_counter(), 0.0
        try:
            m, marks = timed_stream(betas=[THREADS], **request)
        except (anthropic.NotFoundError, anthropic.BadRequestError) as e:
            details = e.body.get("error", {}).get("details") if isinstance(e.body, dict) else None
            if (details or {}).get("error_code") not in LOST:
                raise
            # The thread can't be continued, so resend the conversation on a new one. The failed call's time counts
            request, lost = whole, time.perf_counter() - start
            m, marks = timed_stream(betas=[THREADS], **request)
        calls.append(
            {
                "TTFT, s": lost + marks.get("text", marks["done"]),
                "bytes": len(json.dumps(request, default=lambda block: block.to_dict())),
            }
        )
        history.append({"role": "assistant", "content": m.content})
        previous = m.id
    ttft, size = (statistics.median(c[k] for c in calls[1:]) for k in ("TTFT, s", "bytes"))
    return {
        "TTFT, s": ttft,
        "request": f"{size / 1e6:.1f} MB" if size >= 1e6 else f"{size / 1e3:.1f} KB",
    }


runs = {(pages, thread): [] for pages in PAGES for thread in (False, True)}
for repeat in range(3):
    order = list(runs)
    random.Random(repeat).shuffle(order)
    for pages, thread in order:
        runs[pages, thread].append(run_claims(pages, thread))

show(
    [
        {"": "AFTER: caching + thread" if thread else "BEFORE: caching", "pages": pages}
        | {"prompt tokens": TOKENS[pages]}
        | min(repeats, key=lambda run: run["TTFT, s"])
        for (pages, thread), repeats in runs.items()
    ],
    places=2,
)
```


对于 16 页内容，线程将每个请求从 22 MB 缩减至 0.3 KB，使 TTFT 减半；页面越多，节省也越大。请注意，线程节省的是上传时间，而不是 token。Claude 每次调用仍会读取完整对话，因此无论是否使用线程，成本都相同。对于任何较长或内容繁重的多轮对话，我们都会使用线程；但桌面代理通常只需几次纯文本调用，因此线程能够节省的负载很少。

<a id="agent-loop-efficiency"></a>
## 代理循环效率 {#agent-loop-efficiency}

延迟还取决于代理调用模型的次数。这就是我们公式中的“调用次数 × TTFT”项：一个代理如果需要调用五次才能回答，就要支付五次 TTFT，此外还要加上各次调用之间等待工具的时间。本节介绍的手段旨在减少调用次数，并将必须保留的调用并行化。

<a id="background-compaction"></a>
### 后台压缩 {#background-compaction}

在较长的多轮任务中，对话最终可能会超出模型的上下文窗口。要继续进行，就必须将较早轮次的内容浓缩成摘要，并用摘要取代原内容。API 的[压缩](https://platform.claude.com/docs/en/build-with-claude/compaction)功能会为你生成摘要。生成摘要需要时间，而不同的触发方式会决定用户是否需要等待。[达到 token 阈值时](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold)，触发阈值的请求会先生成摘要，因此这一轮需要额外等待。[按需压缩](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand)则由单独的请求返回摘要；如果将该请求[放到后台](https://platform.claude.com/docs/en/build-with-claude/compaction-background)执行，就完全不需要让任何一轮等待。

桌面代理的任务都不会长到触及阈值，因此我们改用一个独立的聊天示例，其中包含十份理赔材料，每份都粘贴约 8K 个 token。我们将用三种方式运行：不压缩；在 50K-token 阈值时压缩（API 接受的最低阈值）；以及提示词超过 50K 个 token 后在后台压缩。

```python
# Helpers shared by this demo and the per-turn effort demo in Model, effort, and thinking
SESSION_SYSTEM = (
    "You are a Senior Adjuster in Acme Insurance's auto claims unit, working a queue of claims "
    "in one session. Apply the underwriting manual below. For each claim reply in exactly two "
    f"lines and nothing else:\n{TWO_LINES}\n\n{MANUAL}"
)


def new_session():
    """A system prompt that no earlier session has cached, and an empty history"""
    return f"(session {time.time_ns()})\n\n" + SESSION_SYSTEM, []


def claim_file(i):
    cid = list(CLAIMS)[i]
    comparables = "\n".join([LEDGER_ROWS[0], *LEDGER_ROWS[1 + i * 270 : 1 + (i + 1) * 270]])
    return f"{claim_record(cid)}\n\nCOMPARABLE PAID CLAIMS\n{comparables}\n\nDecide claim {cid}."


def session_request(system, messages, **more):
    """What every request on a conversation shares. Two cache breakpoints: one at the end of the system prompt,
    and one the API places at the end of the history, asked for by the top-level cache_control"""
    return BASE.kwargs() | {
        "max_tokens": MAX_TOKENS,
        "system": [cached({"type": "text", "text": system})],
        "messages": messages,
        "cache_control": {"type": "ephemeral"},
        **more,
    }


def send_turn(label, system, history, **more):
    """Sends the conversation's next request and appends the reply to history as returned, thinking included.
    Returns its row of the session's table"""
    m, marks = timed_stream(**session_request(system, history, **more))
    history.append({"role": "assistant", "content": m.content})
    # A request that compacts before it answers makes two passes, and usage.iterations lists each
    parts = [token_counts(u) for u in getattr(m.usage, "iterations", None) or [m.usage]]
    sizes = [t["input_tokens"] + t["cache_read"] + t["cache_write"] for t in parts]
    return {
        "": label,
        "wait s": marks["done"],
        "prompt tokens": max(sizes),
        "cache read, tokens": parts[-1]["cache_read"],
        "cache write, tokens": parts[-1]["cache_write"],
        "output tokens": m.usage.output_tokens,
    }


# The compaction demo: one conversation of ten claims, run three ways
COMPACT_BETA = "compact-2026-09-04"  # compaction on demand
THRESHOLD_BETA = "compact-2026-01-12"  # compaction at a token threshold
COMPACT_AT = 50_000  # prompt tokens. Also the lowest threshold the API accepts
PAUSE = 4.0  # seconds between turns, standing in for the person reading. Not counted as waiting


def summarize(system, messages):
    """Compaction on demand. Model, system, thinking, effort, and cache_control match the conversation's,
    so the request reads the conversation's cached prefix"""
    extra = {"betas": [COMPACT_BETA], "compaction": {"type": "summarize"}}
    request = session_request(system, messages, **extra)
    return client.with_options(max_retries=2).beta.messages.create(**request)


def run_session(mode):
    """Ten claims in one conversation. mode: "none", "threshold" (compact inside the request that crosses it),
    or "background" (ask for a summary between turns, swap it in when ready). Returns one row for each turn"""
    system, history = new_session()
    extra = {}
    if mode == "threshold":
        trigger = {"type": "input_tokens", "value": COMPACT_AT}
        edits = [{"type": "compact_20260112", "trigger": trigger}]
        extra = {"betas": [THRESHOLD_BETA], "context_management": {"edits": edits}}
    if mode == "background":
        extra = {"betas": [COMPACT_BETA]}  # needed once the history holds a summary
    rows = []
    pending, held = None, 0  # the summary on its way, and how many messages it covers
    with ThreadPoolExecutor(max_workers=1) as pool:
        for i in range(len(CLAIMS)):
            if pending and pending.done():
                summary, pending = pending.result(), None
                if summary.stop_reason == "compaction":
                    # Replace exactly the messages the summary covers. Later turns stay after it
                    history[:held] = [{"role": "assistant", "content": summary.content}]
            history.append({"role": "user", "content": claim_file(i)})
            row = send_turn(f"turn {i + 1}", system, history, **extra)
            rows.append(row)
            last = i + 1 == len(CLAIMS)
            if mode == "background" and not (pending or last) and row["prompt tokens"] > COMPACT_AT:
                pending, held = pool.submit(summarize, system, list(history)), len(history)
            time.sleep(0 if last else PAUSE)
    return rows


SESSIONS = {
    "no compaction": run_session("none"),
    "BEFORE: at a threshold": run_session("threshold"),
    "AFTER: in the background": run_session("background"),
}
summary = [
    {
        "": label,
        "median wait s": statistics.median(r["wait s"] for r in rows),
        "longest wait s": max(r["wait s"] for r in rows),
        "largest prompt, tokens": max(r["prompt tokens"] for r in rows),
    }
    for label, rows in SESSIONS.items()
]
show(summary)
_, before, after = (row["longest wait s"] for row in summary)
print(f"\n→ longest wait: {before:.1f}s compacting at a threshold, {after:.1f}s in the background")
```


达到阈值时进行压缩，导致有一轮需要等待 21.4 秒来生成摘要。后台压缩时，最长等待时间为 4.9 秒，与不压缩时的 5.4 秒相当。代价是提示词更大：峰值约为 70,000 个 token，而阈值压缩时为 56,000 个，因为摘要生成期间发送的轮次仍携带完整历史记录。如果你的对话长到需要压缩，且每一轮都有人在等待，我们会在后台进行压缩，并尽早请求生成摘要，以确保这些轮次仍能装入上下文窗口。

<a id="subagents"></a>
### 子代理 {#subagents}

当一个任务可以拆分成互不依赖的部分时，可以将每部分交给一个子代理。在 Messages API 中，子代理就是一个拥有自己 `messages` 数组的独立请求。它会看到你提供的上下文，并将答案返回给主代理。同时发送这些请求时，各部分会并行运行，整个任务需要等待最慢的那一个。如果你使用 [Agent SDK](https://code.claude.com/docs/en/agent-sdk/subagents) 或 [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration)，两者都支持各自的子代理功能。

在下面的单元格中，Opus 5.5 是负责判断理赔申请的主代理，它需要先从理赔记录中获取三个事实。第一次运行时，它在自己的对话中逐轮自行查询这些信息。第二次运行时，它将查询任务分派给三个速度更快、成本更低的 Haiku 5.5 子代理，再根据它们的答案作出判断。只有 Opus 会收到核保手册，因为子代理只负责查找事实。每个请求都以 `low` effort 运行，我们还会检查答案，确保准确性没有下降。

```python
# Three facts the manual's fraud score (§5.1) turns on. Each is a lookup in the claim record
QUESTIONS = [
    "How many days passed between the loss and the report, and is a reason for the delay on file?",
    "How many prior claims fell in the 36 months before the loss date?",
    "Was a police report filed?",
]
CLAIM = claim_record("CLM-008")
ONE_LINE = "Answer in one terse line."
DECIDE = f"Decide the claim from these findings. Reply in exactly two lines:\n{TWO_LINES}"
ANSWER = "SUPERVISOR"  # the manual's fraud score comes to 4, and 3 to 5 means supervisor review
ORCHESTRATOR, SUBAGENT = Config(OPUS, "low"), Config(HAIKU, "low")
BEFORE, AFTER = "BEFORE: Opus 5.5 answers in turn", "AFTER: Haiku 5.5 subagents side by side"
GRADES = {BEFORE: [], AFTER: []}  # whether each decision matched ANSWER


def reply(cfg, system, messages):
    """Sends one conversation and adds the reply to it. Returns the seconds"""
    message, marks = timed_stream(**cfg.kwargs(), max_tokens=8192, system=system, messages=messages)
    messages.append({"role": "assistant", "content": message.content})
    return marks["done"]


def text(messages):
    """The text of the conversation's last reply"""
    return "".join(b.text for b in messages[-1]["content"] if b.type == "text")


def decide(messages, label):
    """The orchestrator, which has the manual, decides from the conversation so far. Returns the seconds"""
    messages.append({"role": "user", "content": DECIDE})
    secs = reply(ORCHESTRATOR, MEMO_SYSTEM, messages)
    GRADES[label].append(f"DECISION: {ANSWER}" in text(messages))
    return secs


def one_agent():
    """The orchestrator answers each question in turn in its own conversation, then decides. Returns the
    seconds"""
    messages, secs = [], 0.0
    for i, question in enumerate(QUESTIONS):
        ask = f"{question} {ONE_LINE}"
        messages.append({"role": "user", "content": f"{CLAIM}\n\n{ask}" if i == 0 else ask})
        secs += reply(ORCHESTRATOR, MEMO_SYSTEM, messages)
    decision = decide(messages, BEFORE)
    return {"answers, s": secs, "decision, s": decision, "total, s": secs + decision}


def subagent(question):
    """One subagent: a request with its own messages array and no manual. Returns its seconds and answer"""
    messages = [{"role": "user", "content": f"{CLAIM}\n\n{question} {ONE_LINE}"}]
    return reply(SUBAGENT, "You are a claims assistant.", messages), text(messages)


def with_subagents():
    """Subagents answer the questions side by side, then the orchestrator decides from their answers. Returns
    the seconds"""
    with ThreadPoolExecutor(max_workers=len(QUESTIONS)) as pool:
        found = list(pool.map(subagent, QUESTIONS))
    findings = "\n".join(f"{q}\n{answer}" for q, (_, answer) in zip(QUESTIONS, found, strict=True))
    messages = [{"role": "user", "content": f"{CLAIM}\n\nSubagents' findings:\n{findings}"}]
    secs = max(s for s, _ in found)
    decision = decide(messages, AFTER)
    return {"answers, s": secs, "decision, s": decision, "total, s": secs + decision}


found = compare({BEFORE: one_agent, AFTER: with_subagents}, repeats=5)
for label, medians in found.items():
    medians["decisions right"] = f"{sum(GRADES[label])}/{len(GRADES[label])}"
show_medians(found, "answers, s", "decision, s", "total, s", "decisions right")
before, after = (medians["total, s"] for medians in found.values())
print(f"\n→ with subagents the task waits ×{after / before:.2f} as long")
```


使用子代理后，任务耗时从 9.5 秒降至 5.7 秒，五项判断也全部正确。由于三个子代理在更快的模型上并行运行，三个答案仅用时 1.5 秒便全部返回，而自行查询则用了 6.8 秒。因此，如果一个任务可以拆分成互不依赖的查询或检查，就应将这些工作交给小型子代理，并且只向每个子代理提供其所需的上下文。我们选择 Haiku 5.5 是为了速度，适合这类简单查询。需要更强判断力的子任务可能需要更大的模型，但我们预计总体效果仍会保持相同趋势，因为并行运行子代理能够带来收益。

如果你的子代理一开始使用相同的长上下文（例如同一份共享文档），同时启动它们会导致每个子代理都以未缓存的方式读取文档，因为缓存条目要等到第一个响应开始后才会就绪。要解决这个问题，可以先对共享上下文进行[预热](#pre-warming)，或者先发送一个子代理请求，并在它的回复开始流式传输后再发送其他子代理请求。

<a id="prefetch-and-bigger-pages"></a>
### 预取与更大的分页 {#prefetch-and-bigger-pages}

有时，你的代码能够预知模型最先会调用哪个工具。此时，代码可以在代理循环之外自行调用该工具，并将结果放入第一轮用户消息中。桌面代理的每项任务都会先对请求中提到的理赔申请调用 `get_claim`；报价还需要对该申请的估价第 1 页调用 `get_estimate`。**预取**会提前执行这些查询，从而为模型省去一次往返。**更大的分页**会将每次查询返回的估价行数或分类账行数翻倍，因此需要逐页获取结果的任务就能减少查询次数。两者都与[§减少发送的 token](#sending-fewer-tokens)采取相反的权衡：增加输入 token，以减少调用次数和 TTFT 次数。

以下代码行将替换基准设置中的工具和第一轮内容：

```python
prefetch, big_pages = "prefetch" in cfg.loop, "big_pages" in cfg.loop
...
tools = desk_agent.tool_specs(big_pages=big_pages)
first = desk_agent.first_turn(task, prefetch=prefetch, big_pages=big_pages)
```

下表展示了在基准评估中分别应用预取和更大分页的结果。

```python
LEVERS = ("prefetch", "bigger pages")
SWEEP.results_table([BASE.with_loop(name) for name in LEVERS])
```

预取平均每个任务可节省约一次调用，并将 p50 延迟降低 13%。更大的页面节省的调用次数较少，p50 延迟降低 10%。这两种方法都没有显著影响 p90 延迟或准确率。鉴于它们都能降低 p50 延迟，我们建议预取任务总是首先查询的内容，例如获取退款请求所指的订单；对于需要翻阅长结果的任务，则返回更大的页面。

<a id="programmatic-tool-calling"></a>
### 程序化工具调用 {#programmatic-tool-calling}

在常规的工具调用循环中，每轮工具调用结束后，模型都会再次采样。模型请求调用，你的代码执行调用，然后结果返回对话，模型才能请求下一次调用。一个依次翻阅 20 条结果的任务，需要进行 20 次这样的往返，每次都有各自的 TTFT。模型还会完整读取每条结果，即使它只需要知道结果总数。

使用[程序化工具调用](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling)时，模型会编写一个脚本，在代码执行容器中完成所有工具调用。模型不会在这些调用之间再次采样，而且只会读取脚本打印的内容（[参见教程](https://platform.claude.com/cookbook/tool-use-programmatic-tool-calling-ptc)）。代价是启动容器和编写脚本会产生固定开销，而且脚本发出的每次调用仍然需要往返你的代码。对于调用次数多或结果量大的任务，程序化工具调用更有优势。如果模型需要先读取每条结果再决定下一次调用，或者任务只有少量调用且结果较小，就不要使用它。

在下面的演示中，模型使用一个每次返回一页的工具，计算一年的保险赔付总额。直接调用时，模型必须逐页请求。使用脚本时，代码会获取各页内容，模型只需读取总额。

```python
PAGE = 20
PAID = [row | {"paid_usd": float(row["paid_usd"])} for row in csv.DictReader(LEDGER_ROWS)]
LIST_CLAIMS = {
    "name": "list_paid_claims",
    "description": (
        f"One page of the claims paid in a state on one year's losses, {PAGE} to a page, the most the "
        "API returns. For the next page, pass the last page's next_cursor. Returns JSON: "
        '{"rows": [{"claim_id": str, "loss_date": "YYYY-MM-DD", "type": str, "paid_usd": float}], '
        '"next_cursor": str or null}. next_cursor is null on the last page.'
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "state": {"type": "string", "description": "Two letters"},
            "year": {"type": "integer"},
            "cursor": {"type": "string"},
        },
        "required": ["state", "year"],
    },
}


def list_paid_claims(state, year, cursor=None):
    """The simulated API. A cursor is the last claim of the page before, so no page can be asked for ahead of time"""
    rows = [r for r in PAID if (r["state"], r["loss_date"][:4]) == (state, str(year))]
    claim_ids = [r["claim_id"] for r in rows]
    if cursor and cursor not in claim_ids:
        return "ERROR: unknown cursor"
    start = claim_ids.index(cursor) + 1 if cursor else 0
    page = [{k: v for k, v in r.items() if k != "state"} for r in rows[start : start + PAGE]]
    more = start + PAGE < len(rows)
    return json.dumps({"rows": page, "next_cursor": page[-1]["claim_id"] if more else None})


REPORT = (
    "A regulator wants our Texas payouts on 2022 losses: the total paid, and the claim type we paid "
    "the most on."
)
REPORT_SYSTEM = (
    "You are an analyst in Acme Insurance's auto claims unit. Answer from the paid-claims API, using "
    "every matching claim. End with exactly two lines:\n"
    "TOTAL: <dollars and cents>\nTOP TYPE: <claim type>"
)
REPORT_KEY = "TOTAL: 2110804.91\nTOP TYPE: collision"  # worked out from the ledger
SCRIPTS = "code_execution_20260120"


def run_report(cfg, scripted):
    """Answers REPORT with the one tool, which the model calls directly or (scripted) from a script it writes"""
    tools, extra = [LIST_CLAIMS], {"cache_control": {"type": "ephemeral"}}
    if scripted:  # the pages go to the script, so the prompt doesn't grow: nothing to cache
        sandbox = {"type": SCRIPTS, "name": "code_execution"}
        tools, extra = [sandbox, LIST_CLAIMS | {"allowed_callers": [SCRIPTS]}], {}
    request = cfg.kwargs() | {"max_tokens": MAX_TOKENS, "system": REPORT_SYSTEM, "tools": tools}
    history, secs, tokens = [{"role": "user", "content": REPORT}], [], 0
    while len(secs) < 40:
        m, marks = timed_stream(**request, messages=history, **extra)
        secs.append(marks["done"])
        tokens += m.usage.output_tokens
        history.append({"role": "assistant", "content": m.content})
        if m.container:
            extra["container"] = m.container.id  # a paused script resumes only in its own container
        # A script's calls come back as tool_use too, and their results must be the whole message
        results = [
            {"type": "tool_result", "tool_use_id": b.id, "content": list_paid_claims(**b.input)}
            for b in m.content
            if b.type == "tool_use"
        ]
        if results:
            history.append({"role": "user", "content": results})
        elif m.stop_reason != "pause_turn":
            break
    answer = next((b.text for b in reversed(m.content) if b.type == "text"), "")
    reply = answer.replace("$", "").replace(",", "")
    return {
        "fetching pages, s": sum(secs[:-1]),
        "answering, s": secs[-1],
        "total, s": sum(secs),
        "output tokens": tokens,
        "correct": reply.rstrip().endswith(REPORT_KEY),
    }


before, after = run_report(BASE, scripted=False), run_report(BASE, scripted=True)
show([{"": "BEFORE: direct calls"} | before, {"": "AFTER: from a script"} | after])
saved, fewer = (before[k] - after[k] for k in ("total, s", "output tokens"))
print(f"\n→ {saved:.1f}s faster from a script, with {fewer:,} fewer output tokens")
```


脚本获取这些页面多花了 9.5 秒，但回答节省了 20.4 秒，因此整个任务总共提前约 11 秒完成。获取页面的过程更慢，是因为这些请求还包括编写脚本的时间。回答更快，则是因为脚本用代码汇总了赔付金额并打印出总额，模型只需报告结果。直接调用时，模型必须自行累加每一页的每笔赔付金额，因此多生成了约 4,400 个输出 token。

如果任务最终需要求和、筛选或计数，程序化工具调用最有帮助，因为代码比模型更擅长完成这些工作。我们的桌面助理任务只需要少量调用，且结果较小，因此最终测试中没有采用程序化工具调用。

<a id="output-token-management"></a>
## 输出 token 管理 {#output-token-management}

确定输入 token 和轮次后，延迟公式中的其他变量都与输出有关。模型一次生成一个输出 token，因此每少生成一个 token，TTLT 就会缩短，包括思考时间。如果你的应用只需要一个判断和一句理由，用户就不应该为了周围那些解释段落而等待。

<a id="prompting-for-shorter-answers"></a>
### 提示模型给出更短的回答 {#prompting-for-shorter-answers}

这或许听起来很简单，但你可以直接要求 Claude 少生成一些 token。明确说明你希望的输出形式，最好附上示例，可以避免模型在给出答案前长篇铺陈。下面的单元格让模型对同一项索赔作出两次判断。第一次，模型可以随意回答；第二次，它必须严格用两行回复：一行给出判断，另一行用一句话说明理由。

```python
question = claim_record("CLM-008") + "\n\nWrite up your decision on this claim."
shaped = f"{MEMO_SYSTEM}\n\nRespond in exactly two lines and nothing else:\n{TWO_LINES}"
found = compare(
    {
        "BEFORE: free-form": lambda: timed(single_request(question, system=MEMO_SYSTEM)),
        "AFTER: two lines asked for": lambda: timed(single_request(question, system=shaped)),
    }
)
show_medians(found, "done, s", "output tokens", "of which thinking")
before, after = found.values()
saved = before["done, s"] - after["done, s"]
fewer = before["of which thinking"] - after["of which thinking"]
print(f"\n→ asking for two lines: {saved:.1f}s sooner, with {fewer:,.0f} fewer thinking tokens")
```


要求模型用两行回答后，作出判断的时间从 46.4 秒降至 4.9 秒。模型的思考时间也缩短了：生成的 token 约为 300 个，而不是 2,100 个。因此，回答越短，推理也越短。如果你的任务需要深入推理，但只需要简短输出，可以使用[结构化输出](#structured-outputs)来规定答案格式，并通过[effort](#effort)设置模型的思考量。只要模型生成的内容比读者实际阅读的内容多，我们就建议明确要求输出格式。

<a id="no-commentary"></a>
#### 不要添加评论 {#no-commentary}

我们还可以提示智能体不要在工具调用之间叙述过程。下表比较了基线版本与在系统提示中添加以下指令的版本：

> 除工具调用外，不要输出任何文字：不要写计划、备注、摘要或解释。没人会阅读这些文字，而客户却要在你写这些内容时等待。请严格按照手册要求填写 recorder 调用的参数。

```python
SWEEP.results_table([BASE.with_loop("no commentary")])
```

对于我们的使用场景，禁止评论的指令对 p50 和 p90 都没有显著影响。它几乎无从削减，因为无论是否加上这条指令，Opus 5.5 在给出答案的过程中写出的内容量都相同。准确率显著提高了 1.2 个百分点，这可能是因为该指令的最后一句要求填入记录器的参数，而不是因为减少了评论。当没有人会阅读代理在工具调用之间写的文字时，这种配置仍值得测试；但要在你计划使用的每个模型上检查准确率，因为在长周期任务中，评论有助于让模型保持正轨。

<a id="structured-outputs"></a>
### 结构化输出 {#structured-outputs}

[结构化输出](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)通过将响应限制为在 `output_config.format` 中发送的 JSON schema，强制规定输出形式，而不是仅仅要求模型按某种形式作答。回复随后就只有 JSON，因此无需生成开场白，也不必为无法解析的输出重试。首次使用新 schema 发出请求时会花更长时间，因为 API 必须将 schema 转换为限制模型可写内容的规则。这些规则在最后一次使用后的 24 小时内会保留在缓存中。我们的桌面代理已经通过自定义工具作答，该工具对模型输出的限制与结构化输出类似，因此使用 schema 并不会为它节省任何开销。如果自由文本答案会带有开场白，或需要解析，就改为发送 schema，并保持 schema 稳定，因为一旦 schema 有所更改或很少使用，就得再次等待首次请求的耗时。

<a id="model-effort-and-thinking"></a>
## 模型、努力程度与思考 {#model-effort-and-thinking}

一次调用会写出多少 token，也取决于模型思考的程度；token 到达的速度则取决于模型及其速度。这里的调节项会改变模型推理的程度，或负责推理的模型。这决定了应用的智能上限，也就是它还能处理的最难问题。降低努力程度或改用更小的模型，可能在评测中的每项任务上都表现良好，却仍无法处理之后出现的更难请求。因此，我们会先考虑那些不改变模型本身的调节项。快速模式是个例外，它使用的仍是同一个 Opus 5.5，只是速度更快。

<a id="fast-mode"></a>
### 快速模式 {#fast-mode}

[快速模式](https://platform.claude.com/docs/en/build-with-claude/fast-mode)以更快的推理配置运行 Opus 5.5，OTPS 最高可提升至 2.5 倍，但标价是两倍。下表对比了快速模式与标准 Opus 5.5 在不同努力程度下的表现。

```python
for effort in reversed(EFFORTS):
    standard = Config(effort=effort)
    display(SWEEP.results_table([replace(standard, speed="fast")], base=standard, rounds=True))
```


在所有努力程度下，快速模式都将 p50 和 p90 缩短了 53% 到 59%。准确率没有显著变化，但每项任务的成本大约翻了一倍（`medium` 下为 <span>&#36;</span>0.0766，而标准模式为 <span>&#36;</span>0.0377）。如果节省的时间值得付出标准价格的两倍，而且任务需要 Opus 5.5 级别的智能，那么快速模式就很合适。如果你的任务由许多简短调用组成，快速模式可能不值得，因为它的优势主要体现在 OTPS，而不是 TTFT。

<a id="effort"></a>
### 努力程度 {#effort}

**[努力程度](https://platform.claude.com/docs/en/build-with-claude/effort)**决定模型回答得有多充分。从 token 的角度看，这意味着模型在思考、文本和工具调用上会花费多少 token。启用自适应思考时，模型会自行决定思考多少，而努力程度会引导这一过程。降低努力程度会以牺牲部分能力为代价，减少 token 和调用次数，从而缩短一次调用的 TTLT，同时让 OTPS 大致保持不变。请注意，[可用的努力程度](https://platform.claude.com/docs/en/build-with-claude/effort#effort-levels)和默认值因模型及代际而异；对于下表中的 Opus 5.5，默认值是 `medium`。

```python
ON_BASELINE_LOOP = SWEEP.pick(**LOOPS["baseline loop"])
table([SWEEP.result_row(Config(effort=effort), BASE, "medium") for effort in reversed(EFFORTS)])
```


在 `low` 下，Opus 5.5 的 p50 显著下降了 13%，而 p90 和准确率没有显著变化。在 `high` 下，p50 上升了 7%，p90 上升了 12%，两者都具有显著性，而准确率没有显著变化。这些结果表明，相对于我们评测任务的复杂度，Opus 5.5 在 `medium` 努力程度下可能用力过猛；降低努力程度或许能让我们重新降低延迟。一般来说，从模型默认值开始，逐步降低，直到评测显示准确率开始下滑；只有在收益值得额外等待时，才提高努力程度。我们会在[§综合应用](#putting-it-all-together)中通过实测来进行。

<a id="per-turn-effort"></a>
#### 按轮次调整努力程度 {#per-turn-effort}

你也可以在对话过程中调整努力程度，例如遇到难题时从 `low` 调到 `high`。对于 5.5 系列模型，请使用[按消息设置的形式](https://platform.claude.com/docs/en/build-with-claude/effort#change-effort-mid-conversation-beta)，它会通过附加一条内容为空、但包含新努力程度的系统消息来保留提示缓存。相反，修改顶层的 `output_config.effort` 会使缓存消息失效，因此务必使用以下语法：

```json
{"role": "system", "content": [], "output_config": {"effort": "high"}}
```

按消息设置的形式适用于所有启用了自适应思考的 5.5 系列模型，但不适用于关闭思考的 Haiku 5.5，也不适用于使用 `between_tools` 的 Sonnet 5.5（参见[§关闭思考](#thinking-off)）。在下面的单元格中，Opus 5.5 在一次对话中以 `high` 努力程度判断四项主张。只有第四项比较难，因此，如果让努力程度与难度相匹配，前三项可以使用 `low`，并在处理第四项时通过一条消息将努力程度调到 `high`。

```python
EFFORT_BETA = "mid-conversation-output-config-2026-07-01"
# Three routine claims, then one we want more care on
SESSION = ("CLM-001", "CLM-004", "CLM-005", "CLM-008")
KEY = {"CLM-001": "APPROVE", "CLM-004": "SIU", "CLM-005": "DENY", "CLM-008": "SUPERVISOR"}
BEFORE, AFTER = "BEFORE: high on every claim", "AFTER: low, then high for the last claim"
GRADES = {BEFORE: [], AFTER: []}  # whether each decision matched KEY


def work_session(label):
    """Decides the SESSION claims in one conversation on Opus 5.5. Returns the seconds"""
    system, history = new_session()
    effort = "high" if label == BEFORE else "low"
    secs = []
    for n, cid in enumerate(SESSION, 1):
        if label == AFTER and n == len(SESSION):
            # Raise effort in a message, which keeps the cache
            history.append({"role": "system", "content": [], "output_config": {"effort": "high"}})
        history.append({"role": "user", "content": claim_file(list(CLAIMS).index(cid))})
        extra = {"betas": [EFFORT_BETA], "output_config": {"effort": effort}}
        secs.append(send_turn(cid, system, history, **extra)["wait s"])
        answer = "".join(b.text for b in history[-1]["content"] if b.type == "text")
        GRADES[label].append(f"DECISION: {KEY[cid]}" in answer)
    return {
        "first three claims, s": sum(secs[:-1]),
        "last claim, s": secs[-1],
        "total, s": sum(secs),
    }


found = compare(
    {BEFORE: lambda: work_session(BEFORE), AFTER: lambda: work_session(AFTER)}, repeats=5
)
for label, medians in found.items():
    medians["decisions right"] = f"{sum(GRADES[label])}/{len(GRADES[label])}"
show_medians(found, "first three claims, s", "last claim, s", "total, s", "decisions right")
before, after = (medians["total, s"] for medians in found.values())
print(f"\n→ {before - after:.1f}s sooner with low effort on the routine claims")
```


将三个常规主张的努力程度设为 `low`，节省了 3.3 秒；在准确率保持 100% 的同时，对话总共提前 4.3 秒结束。因此，常规轮次使用 `low`，只在需要的轮次通过消息提高努力程度。在生产环境中，需要有某种方式来决定哪些轮次需要提高努力程度，例如依据任务类型或使用分类器。实际节省多少取决于你的轮次构成，因此请在自己的对话中测量。

<a id="model"></a>
### 模型 {#model}

像 Sonnet 或 Haiku 这样的小模型通常能更快地写出输出 token，因此对于大部分时间都花在生成输出上的任务，它们能缩短耗时。我们的桌面代理就是如此：与每次调用的固定开销相比，输出 token 对任务耗时的影响更大。下一个单元格通过比较每次调用的耗时与输出 token 数量，测量各模型的生成速度。每增加一个 token 会让调用时间增加多少，可以得出 OTPS；剩下的部分就是每次调用都要花费的固定时间，大致相当于 TTFT 加上网络耗时。

```python
# The three models at medium effort and standard speed
MEDIUM = [
    cfg
    for cfg in ON_BASELINE_LOOP
    if cfg.effort == "medium" and cfg.thinking == "adaptive" and cfg.speed == "standard"
]
rows = []
for setting in MEDIUM:
    a, b = SWEEP.fit(setting)  # a call's seconds = a + b per 100 output tokens
    calls = SWEEP.value(setting, "calls")
    out = SWEEP.value(setting, "output_tokens")
    rows.append(
        {
            "setting": setting.name,
            "output tokens per second": round(100 / b),
            "calls / task": calls,
            "output tokens / task": round(out),
            # what calls and tokens each add to the average task's seconds
            "from calls, s": calls * a,
            "from tokens, s": out * b / 100,
        }
    )
display(table(rows))
speed_chart(SWEEP, MEDIUM)
```


Haiku 5.5 是[当前产品阵容中速度最快的模型](https://platform.claude.com/docs/en/models/overview)，每秒生成 581 个 token，而 Sonnet 5.5 为 236 个，Opus 5.5 为 153 个。但 token 生成得更快，并不总意味着任务完成得更快。注意 Haiku 5.5 的调用在图表上延伸得更远，因为它为了完成相同的任务会写出更多 token。小模型速度更快，但这不代表它们效率更高。

下表将 Sonnet 5.5 和 Haiku 5.5 在 `high`、`medium` 和 `low` 下的表现与 Opus 5.5 基准进行对比。除了耗时，也要关注准确率和输出 token 数量。

```python
SMALLER = [cfg for cfg in ON_BASELINE_LOOP if cfg.model != OPUS and cfg.thinking == "adaptive"]
SWEEP.results_table(SMALLER, rounds=True)
```


在与 Opus 5.5 基准相同的 `medium` 努力程度下，Sonnet 将任务中位耗时缩短了 2.7 秒，Haiku 缩短了 2.2 秒。Sonnet 更快，是因为它写出的输出 token 远少于 Haiku，尽管 Haiku 生成额外 token 的速度更快。在 p90 上，这一点更加明显：`high` 下的 Haiku 比 Opus 多花了 3.9 秒。不过，在 `medium` 下，Sonnet 和 Haiku 的准确率都更低，分别下降了 3.9 和 2.4 个百分点，因此它们节省的时间是以质量为代价换来的。而且，虽然模型越小，每项任务的成本就持续越低——Sonnet 约便宜 2 倍，Haiku 约便宜 16 倍——准确率和延迟却并非如此。`high` 下的 Haiku 比 `low` 下的 Sonnet 高出 2.2 个百分点，但 p90 却多花了 7.8 秒。

这里的经验是，要在自己的评测中比较不同设置，而不是只看模型大小和标价；我们会在[§综合应用](#putting-it-all-together)中这样做。若要提速，我们建议只将推理需求较低的任务转交给小模型。

<a id="thinking-off"></a>
### 关闭思考 {#thinking-off}

思考是模型在回答和工具调用之前及其间写出的推理内容。它是模型能力的重要组成部分，因此只有在速度比准确率更重要时才适合关闭。Haiku 5.5 是这三个模型中唯一接受 `thinking: {"type": "disabled"}` 的模型；Sonnet 5.5 的最低思考设置则是 [`thinking: {"type": "between_tools"}`](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#running-without-up-front-thinking)，它会关闭前置思考。两种设置都只能在 `high` 或更低的努力程度下使用。

我们在三个努力程度下都测试了关闭思考的 Haiku 5.5；下面的单元格将每种设置与开启思考、努力程度为 `high` 的 Haiku 5.5 进行对比。

```python
# Against Haiku 5.5 at high with thinking on, not the Opus 5.5 baseline
THINKING_ON = Config(HAIKU, "high")
THINKING_OFF = [cfg for cfg in ON_BASELINE_LOOP if cfg.thinking == "disabled"]
SWEEP.results_table(THINKING_OFF, base=THINKING_ON, rounds=True)
```


在 `high` 下，关闭思考使 Haiku 5.5 的 p50 缩短了 1.2 秒，p90 缩短了 6.8 秒，但准确率下降了 24 个百分点。降低努力程度还能多节省一点时间，但准确率仍然会下降。速度提升的代价大约是每四个答案中损失一个的准确性。因此，对于你自己的代理，我们建议只有在评测显示准确率得以保持时，才关闭思考。

Sonnet 5.5 的 `between_tools` 与关闭思考的方式不同。它会跳过回复首次输出之前的思考，并在工具调用之间保留较少的思考内容。只有在回复原本会先进行长时间思考时，这种方式才能节省时间。我们的桌面代理回复总是先进行查询，因此没有可以跳过的内容。但当我们提示模型写出较长的回复时，差异就大得多。下面的单元格要求 `high` 下的 Sonnet 5.5 撰写对一项主张的判断说明，一次使用自适应思考，一次使用 `between_tools`，并检查每次判断是否正确。

```python
MEMO_DECISION = (
    claim_record("CLM-008") + "\n\nWrite an adjudication memo covering coverage analysis, damages, "
    "fraud review, authority, and a final recommendation. End the memo with exactly these two "
    f"lines:\n{TWO_LINES}"
)
MEMO_GRADES = {"adaptive": [], "between_tools": []}


def sonnet_memo(thinking):
    """Streams the memo on Sonnet 5.5 at high effort. Returns its seconds and token counts"""
    cfg = Config(SONNET, "high", thinking=thinking)
    message, marks = timed_stream(**single_request(MEMO_DECISION, cfg, system=MEMO_SYSTEM))
    text = "".join(b.text for b in message.content if b.type == "text")
    decision = text.rpartition("DECISION:")[2].partition("WHY")[0]
    MEMO_GRADES[thinking].append("SUPERVISOR" in decision)
    counts = token_counts(message.usage)
    return {
        "first thing on screen, s": min(marks.values()),
        "done, s": marks["done"],
        "output tokens": counts["output_tokens"],
        "of which thinking": counts["thinking_tokens"],
    }


found = compare(
    {
        "BEFORE: adaptive thinking": lambda: sonnet_memo("adaptive"),
        "AFTER: between_tools": lambda: sonnet_memo("between_tools"),
    },
    repeats=5,
)
for medians, grades in zip(found.values(), MEMO_GRADES.values(), strict=True):
    medians["decisions right"] = f"{sum(grades)}/{len(grades)}"
show_medians(found, *next(iter(found.values())))
before, after = found.values()
print(
    f"\n→ text on screen {before['first thing on screen, s'] - after['first thing on screen, s']:.1f}s sooner "
    f"with between_tools, and done {before['done, s'] - after['done, s']:.1f}s sooner"
)
```


使用自适应思考时，Sonnet 5.5 在开始撰写前思考了约 1,900 个 token，用户在此期间等了 15.8 秒。`between_tools` 则在半秒内就显示了文字，并提前 10.7 秒输出最后一个 token。然而，速度再次以准确率为代价：五项判断中只有三项正确。因此，对于用户需要等待、且推理要求较高的任务，你可以使用 Sonnet 5.5 的 `between_tools` 来降低 TTFT 和 TTLT，但务必在自己的评测中检查准确率。
## 限制最长任务 {#limiting-the-longest-task}

到目前为止，这些手段缩短了 p50 和 p90 延迟，但没有任何一种能限制 p99。我们的应用需要能够缓解最极端等待时间的手段，这些等待时间通常由错误的执行轨迹造成，例如调用卡住、回复一直说个不停，或循环不停地查找信息。限制分为两种：**停止机制**由模型外部执行，可以通过你的代码或 API 实现；而**信号**是模型可见并据此调整节奏的计数值。你可以通过以下机制统计 token、调用次数或秒数，以判断任务是否耗时过长：

| 限制 | 类型 | 统计内容 |
|---|---|---|
| `max_tokens` | 停止机制，由 API 执行 | Token |
| 任务预算 | 信号 | Token |
| 轮次上限 | 停止机制，由你的代码执行 | 调用次数 |
| 最后一次调用消息 | 信号 | 调用次数 |
| 超时 | 停止机制，由你的代码执行 | 秒数 |
| 向模型显示的时钟 | 信号 | 秒数 |

停止机制和信号结合使用效果最好。单独使用停止机制会让任务戛然而止，无法得到答案；单独使用信号则无法应对调用卡住的情况。两者结合后，模型能预见限制即将到来，并在停止机制不得不介入前给出答案。选择与问题相符的限制：用户正在等待时限制秒数，循环可能失控时限制调用次数，回复可能过长时限制 token 数。

#### Token：`max_tokens` 和任务预算 {#tokens-max_tokens-and-a-task-budget}

`max_tokens` 是模型在某一轮中最多可输出多少 token 的硬性上限。模型看不到这个上限，因此降低上限不一定会让它少写一些。只要开启了思考，这个上限就同时涵盖思考、工具调用和文本，因此上限过低可能会导致请求在写出任何答案之前就结束。设置足够高的上限，确保正常答案不会触及它，并像处理错误那样处理 `stop_reason: "max_tokens"`。

API 对整个智能体循环中的 token 总数设定的限制，即[任务预算](https://platform.claude.com/docs/en/build-with-claude/task-budgets)，并非确定性强制执行的。它是由循环中的每个请求共享的一份 token 额度，统计思考、工具调用、工具结果和文本。模型会根据剩余预算调整工作节奏；预算过紧可能导致模型提前停止或跳过步骤。预算只能间接限制秒数，因此如果你的限制单位是秒，下面介绍的时钟会更合适。

#### 调用次数：轮次上限和最后一次调用消息 {#calls-a-turn-cap-and-a-last-call-message}

模型调用次数上限是针对循环始终未记录答案的一种粗略停止机制。以下代码会在达到 `TURN_CAP`（16 次调用）时停止循环，并在第 15 次调用后告知模型，下一次就是最后一次：

```python
while len(calls) < desk_agent.TURN_CAP:
    ...
    if len(calls) == desk_agent.TURN_CAP - 1:
        results = [f"{r}\n\n{desk_agent.TURN_CAP_MESSAGE}" for r in results]
```

如果没有这条消息，达到上限时任务会在查找过程中结束，无法得到答案；有了这条消息，模型就会用最后一次调用记录它能给出的最佳答案。

#### 秒数：超时和时钟 {#seconds-a-timeout-and-a-clock}

模型自身没有时钟，因此无法天生分辨一秒和十分钟的差别。如果任务需要在一定时间内完成，就在每次请求前，将相对于时限的已用时间添加到最新用户消息的末尾。模型会据此调整节奏，在时限内完成，通常还会提前完成。下面的代码片段为我们的基线代码添加了时钟，以 60 秒的 `TIME_LIMIT` 为准：

```python
def add_clock(message, seconds):
    """Adds the elapsed time, against the limit, to the end of a user message"""
    clock, last = f"elapsed {seconds:.0f}s / {TIME_LIMIT}s", message["content"][-1]
    if last["type"] == "tool_result":
        last["content"] += f"\n\n{clock}"
    else:
        message["content"].append({"type": "text", "text": clock})


task_start = time.perf_counter()
while True:
    add_clock(history[-1], time.perf_counter() - task_start)  # the newest message only
    ...
```

每个较早的时钟信息都会保留在原处，因此下次请求时，缓存前缀仍然匹配。如果模型不遵守时钟，你就应该在代码中定义超时。将每种停止机制的触发阈值设在正常任务所需值之上，使其只拦截失控任务，并决定触发时向用户展示什么，例如部分答案、重试或转交处理。在设置任何停止机制之前，先统计它们在已记录任务中各自会触发多少次，因为这些任务都会以没有答案告终。下一个单元格会统计这次扫描中的情况。

```python
rows = []
for model, name in NAME.items():
    runs = [line for (cfg, _), got in SWEEP.rows.items() if cfg.model == model for line in got]
    outputs = [tokens for line in runs for tokens in line["call_output_tokens"]]
    rows.append(
        {
            "model": name,
            "task runs": len(runs),
            f"over {TIME_LIMIT}s": sum(line["secs"] > TIME_LIMIT for line in runs),
            "most calls in a task": max(len(line["call_secs"]) for line in runs),
            f"calls at {MAX_TOKENS:,} output tokens": sum(t >= MAX_TOKENS for t in outputs),
        }
    )
show(rows)
```

在这轮测试中，60 秒超时不会终止 15,172 次任务运行中的任何一次；没有任务用完 16 次调用中的 8 次以上，只有 1 次调用达到 `MAX_TOKENS`。这些停止条件几乎没有成本，却能限制用户最长需要等待的时间，因此 [§Putting it all together](#putting-it-all-together) 中的 `run_task()` 保留了这三项设置，以及最后一次调用提示。我们没有设置任务预算或计时，因为我们的任务很短、调用次数也很少，模型几乎没有时间可以自行调配。

<a id="user-experience-design"></a>
## 用户体验设计 {#user-experience-design}

无论模型或 harness 多么出色，总会有一定的等待时间。在面向用户的应用中，等待时间给人的<i>感受</i>和实际时长同样重要。本节介绍的手段可以让内容更早显示在屏幕上，即使总耗时不变，也能缩短用户感知到的等待时间。

<a id="streaming"></a>
### 流式传输 {#streaming}

[流式传输](https://platform.claude.com/docs/en/build-with-claude/streaming)会在回复生成时逐步发送内容，让用户从第一个 token 开始阅读，而不必等到整段回复生成完毕。API 会以一系列事件的形式传送回复，每个事件都包含下一段文本或工具输入；应用会在每段内容到达时立即显示。启用流式传输只需改动一处：让每个请求都使用流式传输，而不是调用 `create()`。Python SDK 的用法如下：

```python
with client.messages.stream(**request) as stream:
    for text in stream.text_stream:
        print(text, end="", flush=True)  # show each piece as it arrives
    message = stream.get_final_message()
```

流式传输也能缩短 agent 循环的耗时。回复中的工具调用会依次到达，并且每个工具调用都会在整段回复结束前完成流式传输，因此循环可以在收到工具调用后立即启动相应工具，而不必等待整段回复。 [细粒度工具流式传输](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)更进一步，会在工具输入生成时逐步传输；不过，在输入完整之前，它可能还不是有效的 JSON。如果用户会观察回复逐步生成的过程，应用就应该使用流式传输；如果回复中包含多个工具调用，也应该尽早启动工具。

<a id="ui-during-thinking-state"></a>
### 思考期间的 UI {#ui-during-thinking-state}

只有在输出 token 开始生成后，流式传输才会发挥作用。启用思考功能时，模型会先思考，再撰写答案；默认情况下，API 不会将思考内容发送给客户端。[`display`](https://platform.claude.com/docs/en/build-with-claude/thinking#controlling-thinking-display) 字段的默认值是 `"omitted"`，我们的基准设置也采用了这一值。在这种设置下，模型完成思考之前，屏幕上不会显示任何内容。但如果将 `display` 设为 `"summarized"`，API 就会在模型思考时流式传输一份可读的思考摘要，让用户看到模型正在处理任务，而不是面对空白屏幕。

在 agent 循环中，Opus 5.5 和 Sonnet 5.5 在工具调用之间生成的简短[进度更新](https://platform.claude.com/docs/en/build-with-claude/thinking#progress-updates)也会作为思考内容到达，因此使用默认设置的界面在 agent 工作时同样会变得沉寂。`"updates"`（测试版，需要使用 `thinking-display-updates-2026-08-18` 标头）会隐藏推理过程，同时以可读形式返回这些提示。即使不使用 API 设置，界面也可以显示当前正在运行的工具，例如“正在搜索分类账……”，避免屏幕一片沉寂。Sonnet 5.5 的 `between_tools` 则通过跳过思考而非显示思考，以另一种方式避免屏幕空白，详见 [§关闭思考](#thinking-off)。

下面的单元格在 agent 循环之外流式传输一份备忘录，分别省略思考内容和显示思考摘要。请留意 `first thing on screen` 列。

```python
MEMO = (
    claim_record("CLM-008") + "\n\nWrite an adjudication memo covering coverage analysis, damages, "
    "fraud review, authority, and a final recommendation."
)


def memo(display):
    thinking = {"type": "adaptive", "display": display}
    return timed(single_request(MEMO, system=MEMO_SYSTEM, thinking=thinking))


found = compare(
    {
        "BEFORE: thinking omitted": lambda: memo("omitted"),
        "AFTER: thinking summarized": lambda: memo("summarized"),
    },
    repeats=5,
)
show_medians(found, "first thing on screen, s", "first answer text, s", "done, s", "output tokens")
before, after = found.values()
print(
    f"\n→ the screen stays empty for {before['done, s']:.1f}s without streaming, "
    f"{before['first thing on screen, s']:.1f}s streaming with the thinking omitted, "
    f"and {after['first thing on screen, s']:.1f}s with it summarized"
)
```


显示摘要让文字提前 22.1 秒出现在屏幕上。展示思考内容不应改变模型回答所需的时间；答案时间和完成时间的细微差异也在不同运行之间的波动范围内。对于有人在屏幕上持续关注其运行过程的 agent，我们建议在它思考时显示一些内容，无论是思考摘要、`"updates"` 显示模式，还是标明当前工具的状态行。

<a id="putting-it-all-together"></a>
## 综合运用 {#putting-it-all-together}

介绍完各种手段后，我们来决定哪些手段最能降低 Acme 电话服务（p90 TTFT）和聊天 agent（p50 TTLT）的延迟。测试所有组合会超出合理预算，因此我们先缩小范围。根据前文的结果，我们会将这些手段分为三类：对成本或准确率没有负面影响的、不适用于我们使用场景的，以及需要进一步测试的。然后，我们会从剩余选项中选出候选手段，测试所有组合，让每个产品选择能够达到其质量标准的最快设置。

**明确有效**（这些手段能降低延迟和成本，且没有任何取舍）：

| 手段 | 保留原因 |
|---|---|
| [提示缓存](#prompt-caching) | 成本降低 85%，且不影响延迟或准确率 |
| [流式传输](#streaming)、[思考期间的 UI](#ui-during-thinking-state) | 更早在屏幕上显示内容，且不改变任务耗时 |
| [轮次上限、最后一次调用提示、超时](#limiting-the-longest-task) | 几乎没有成本，就能限制最坏情况下的耗时 |
| [结构化答案](#structured-outputs) | 回复通过具有固定字段的答案工具返回 |

**排除**（这些手段不适合产品特性、会增加延迟，或导致准确率低于质量标准）：

| 手段 | 排除原因 |
|---|---|
| [减少输入 token 数量](#sending-fewer-tokens) | 我们的大部分提示内容都是任务所需的政策手册 |
| [预热](#pre-warming) | 我们的提示太短，这项手段没有实际作用 |
| [消息线程](#message-threads) | 我们的任务调用次数太少，单次调用节省的时间累积不起来 |
| [后台压缩](#background-compaction) | 每个任务都是一段很短的对话，达不到压缩阈值 |
| [子 agent](#subagents) | 我们的任务是连续进行几次查询，而不是处理彼此独立的部分 |
| [程序化工具调用](#programmatic-tool-calling) | 我们的任务调用次数少，结果也很小 |
| [不使用 commentary](#no-commentary) | 我们的 agent 在工具调用之间几乎不写内容 |
| [逐轮调整 effort](#per-turn-effort) | 每个任务都是一项难度固定的工作 |
| [`between_tools`](#thinking-off) | 我们的回复一开始就是查询，因此没有可以跳过的前置思考 |
| [关闭思考](#thinking-off) | 在所有 effort 设置下都未能达到准确率标准 |

**需要测试**（这些手段单独使用时能加快速度，但它们之间如何相互影响尚不明确）：

| 手段 | 需要测试的原因 |
|---|---|
| [预取](#prefetch-and-bigger-pages) | 在基准设置下缩短了任务耗时，但延长了首个 token 的等待时间 |
| [增大页面](#prefetch-and-bigger-pages) | 在基准设置下缩短了任务耗时，但只在该设置下测量过 |
| [模型](#model) | 较小的模型写得更快，但有时写得更多 |
| [Effort](#effort) | 较低的 effort 速度更快，但对准确率的影响因模型而异 |
| [快速模式](#fast-mode) | Opus 5.5 的速度大幅提升，但价格翻倍 |

我们会将明确有效的手段加入新的基准设置，并对需要测试的手段进行多变量测试：预取和增大页面各自开启或关闭，并与八种模型设置交叉组合：Haiku 5.5 的 `medium` 和 `high`，Sonnet 5.5 的所有 effort 设置，以及开启快速模式且采用所有 effort 设置的 Opus 5.5。我们不纳入标准速度的 Opus 5.5，因为它对两种产品来说都太慢；也不纳入 `low` 档的 Haiku 5.5，因为其准确率为 90.4%，远低于 95% 的标准，调整循环也无法弥补这一差距。因此共计 32 种设置，每种设置都使用下方的循环，对全部 154 项任务进行三轮测试。

```python
def run_task(task, cfg):
    """Runs one task until it records an answer, gives up, or runs out of time. Returns its id, type, grade, and a row
    per model call that finished"""
    prefetch, big_pages = "prefetch" in cfg.loop, "big_pages" in cfg.loop
    prompt = desk_agent.system_prompt(no_commentary=cfg.commentary == "none")
    system = [cached({"type": "text", "text": prompt})]
    tools = desk_agent.tool_specs(big_pages=big_pages)
    first = desk_agent.first_turn(task, prefetch=prefetch, big_pages=big_pages)
    history = [{"role": "user", "content": [{"type": "text", "text": first}]}]
    calls, recorder, nudged = [], None, False
    deadline = time.perf_counter() + TIME_LIMIT
    while len(calls) < desk_agent.TURN_CAP:
        # Cache breakpoints on the first user turn and the newest one. They go on a copy, so the
        # history we keep never carries an old breakpoint
        messages = list(history)
        for k in {0, len(messages) - 1}:
            *before, last = messages[k]["content"]
            messages[k] = {"role": "user", "content": [*before, cached(last)]}
        try:
            m, marks = timed_stream(
                **cfg.kwargs(),
                max_tokens=MAX_TOKENS,
                system=system,
                tools=tools,
                messages=messages,
                deadline=deadline,
            )
        except TimeoutError:  # past TIME_LIMIT: nothing recorded, so it counts as wrong
            break
        history.append({"role": "assistant", "content": m.content})  # thinking blocks included
        uses = [b for b in m.content if b.type == "tool_use"]
        calls.append(
            {"secs": marks["done"], "tools": [b.name for b in uses], **token_counts(m.usage)}
        )
        if m.stop_reason in ("max_tokens", "refusal"):  # counts as wrong
            break
        recorder = next((b for b in uses if desk_agent.is_terminal(b.name)), None)
        if recorder or (nudged and not uses):
            break
        if not uses:  # one reminder, then the task ends with nothing recorded
            nudged = True
            reminder = {"type": "text", "text": desk_agent.NUDGE_MESSAGE}
            history.append({"role": "user", "content": [reminder]})
            continue
        with ThreadPoolExecutor(max_workers=8) as pool:  # one turn's lookups run side by side
            results = list(
                pool.map(
                    lambda b: desk_agent.call_tool(task, b.name, b.input, big_pages=big_pages), uses
                )
            )
        if len(calls) == desk_agent.TURN_CAP - 1:
            results = [f"{r}\n\n{desk_agent.TURN_CAP_MESSAGE}" for r in results]
        blocks = [
            {"type": "tool_result", "tool_use_id": b.id, "content": r}
            | ({"is_error": True} if r.startswith("ERROR: ") else {})
            for b, r in zip(uses, results, strict=True)
        ]
        history.append({"role": "user", "content": blocks})  # one message, in call order
    recorded = {"name": recorder.name, "args": recorder.input} if recorder else None
    correct = bool(desk_agent.grade(task, recorded)["correct"])
    return {"task": task["id"], "type": task["type"], "correct": correct, "calls": calls}
```


```python
# Haiku 5.5 at low fell short of the bar on the baseline loop, so it's left out
RACE = Sweep(
    "results/race.jsonl",
    Config,
    keep=lambda line: (line["model"], line["effort"]) != (HAIKU, "low"),
    stop=TIME_LIMIT,
)
rows = [
    {
        "setting": cfg.name,
        "correct": f"{RACE.value(cfg, 'correct'):.1%}",
        "first token p90": f"{RACE.value(cfg, 'first token p90'):.2f}s",
        "p50": f"{RACE.value(cfg, 'p50'):.1f}s",
        "p90": f"{RACE.value(cfg, 'p90'):.1f}s",
        "$ / task": f"${RACE.value(cfg, 'usd'):.4f}",
    }
    for cfg in RACE.settings
]
display(table(rows))
```


32 种设置中有 25 种达到 95% 的标准，但没有一种设置在所有指标上都最快。接下来，我们分别考察每种产品的指标：聊天 agent 的 p50 TTLT 和电话服务的 p90 TTFT，以确定各自适用的设置。满足质量标准的设置中，速度最快的胜出。

```python
@dataclass(frozen=True)
class Bounds:
    """What a product fixes before it looks at any result"""

    bar: float  # the share of tasks it needs right
    metric: str  # the wait its users feel: "p50", "p90", "first token p50", or "first token p90"

    def outside(self, cfg):
        """Why the setting is out, in words. Empty if it meets the bar"""
        return "under the bar" if RACE.value(cfg, "correct") < self.bar else ""


PRODUCTS = {name: Bounds(bar=0.95, metric=metric) for name, metric in MEASURES.items()}
SETTINGS = list(RACE.settings)


def report(name, shown=8):
    """One product: the settings that meet its bar, fastest first at its metric, and the chart"""
    bounds = PRODUCTS[name]
    print(f"{name}: quality bar {bounds.bar:.0%}, ranked by {in_words(bounds.metric)}")
    inside = [cfg for cfg in SETTINGS if not bounds.outside(cfg)]
    inside.sort(key=lambda cfg: RACE.value(cfg, bounds.metric))
    pick = inside[0]
    rows = []
    for cfg in inside[:shown]:
        tied = cfg != pick and RACE.versus(cfg, pick, bounds.metric).verdict == "not significant"
        rows.append(rank_row(RACE, cfg, bounds, "" if cfg == pick else "yes" if tied else "no"))
    display(table(rows))
    title = f"{name}: every setting, by {in_words(bounds.metric)}"
    frontier_chart(RACE, SETTINGS, bounds, pick, title)
```


```python
report("Chat agent")
```


**聊天 agent**

- 我们的选择：Opus 5.5 使用 `low` 档、快速模式、预取和较大页面时，p50 TTLT 为 2.3 秒，准确率为 96.9%，每项任务成本为 <span>&#36;</span>0.056。
- 如果成本是限制因素：Sonnet 5.5 使用 `medium` 档和预取时，成本约为 Opus 5.5 的三分之一，但准确率为 97.1% 时，p50 会增加约 1.6 秒。
- 在不同模型中，p50 的速度提升大多来自预取。Opus 5.5 使用 `low` 档和快速模式时，预取省去了 agent 的首次查询，让 p50 缩短了约半秒。对于只需进行几次调用的任务来说，这大幅缩短了等待时间。

```python
report("Phone line")
```

**电话热线**

- 我们的首选：Opus 5.5，使用 `low` 和 fast mode，p90 TTFT 为 0.65 秒，准确率为 98.8%，每项任务成本为 <span>&#36;</span>0.069。
- 如果成本受限：Sonnet 5.5，使用 `medium` 和更大的页面，速度同样快，价格约为四分之一，准确率为 95.9%。不过，它的 p90 TTLT 长 5.1 秒，因此来电者需要等更久才能收到完整答复。
- 对于电话热线，首个 token 的耗时取决于首次调用是否进行思考。任何会促使它思考的因素，例如预取相关信息或选择 Haiku 5.5，都会推迟 TTFT。模型大小和 effort 几乎没有影响，而更大的页面似乎也不会明显影响 TTFT。

<a id="takeaways-and-next-steps"></a>
## 要点与后续步骤 {#takeaways-and-next-steps}

我们的两款产品最终采用了相同的模型、effort 和速度设置：Opus 5.5，使用 `low` 和 fast mode；但它们采用了不同的循环，因为一款产品看重首个 token，另一款看重整个任务。以下是可用于你自己的延迟测试的关键经验：

1. **从评测和质量门槛开始。** 有些速度最快的设置准确率不达标，因此要针对自己的任务构建评测，预先确定可接受的最低质量，并在每次改动后重新运行评测。

2. **针对<i>感知到的</i>延迟进行设计。** 根据产品形态，优化用户实际感受到的等待时间。有些用户在意何时才会出现任何内容，另一些则在意完整答复需要多久；加快其中一项可能会拖慢另一项。

3. **先优化循环，再考虑模型。** 减少往返次数可以在不影响模型推理的情况下节省时间，通常也能降低成本。换用更小的模型或降低 effort，则是以牺牲部分准确率换取速度。

4. **时间通常都花在输出上。** 尽量减少输出，因为答复越短，思考时间往往也越短；如果任务需要深入推理但只需简短答复，就使用结构化输出并单独设置 effort。fast mode 或更小的模型可以更快地生成输出，但如果需要写更多内容，即使模型写得更快，也仍可能更晚完成。

下表从你想要的结果出发，列出了能影响结果的调节手段。决定优先使用哪些手段来降低应用延迟时，可以把它当作快速参考表。

| 如果你想要…… | 可以尝试 |
|---|---|
| 更快获得首个 token | [减少输入 token](#sending-fewer-tokens)，使用 [prompt caching](#prompt-caching) 缓存静态前缀；针对突发流量进行[预热](#pre-warming)，并在长对话或图片密集的对话中使用[消息线程](#message-threads)；通过[降低 effort](#effort)、在 Sonnet 5.5 上使用 [`between_tools`](#thinking-off)，或在 Haiku 5.5 上[关闭思考](#thinking-off)，避免首次调用进行思考 |
| 减少需要等待的调用次数 | [预取](#prefetch-and-bigger-pages)每项任务一开始就会进行的查询，并为较长结果返回[更大的页面](#prefetch-and-bigger-pages)；当一系列调用最终要进行求和、筛选或计数时，使用[程序化工具调用](#programmatic-tool-calling)；对彼此独立的查询，使用较小模型上的[子代理](#subagents) |
| 减少需要等待的输出 | 要求采用[简短的输出形式](#prompting-for-shorter-answers)或使用[结构化输出](#structured-outputs)，并整体降低 [effort](#effort)，或在[常规轮次中](#per-turn-effort)降低；如果你的代理会在工具调用之间撰写文本，可要求它[不提供评论](#no-commentary) |
| 开始生成后更快输出 | 为 Opus 5.5 开启 [fast mode](#fast-mode)；或者把推理要求不高的任务转交给[较小的模型](#model)，前提是这不会导致模型输出更多内容 |
| 缩短最坏情况下的耗时 | 为循环设置超时和轮次上限，并为每次调用设置 `max_tokens`；按照[§限制最长任务](#limiting-the-longest-task)的做法，为模型设置任务预算或提供已用时间 |
| 让等待感觉更短 | [流式传输](#streaming)答复，并在模型[工作期间](#ui-during-thinking-state)展示思考摘要、进度更新或正在运行的工具；在后台进行[压缩](#background-compaction)，避免长对话因生成摘要而停滞 |

<a id="limitations"></a>
### 局限性 {#limitations}

将我们的结果应用到自己的代理之前，请注意以下几点：

- **最佳调节手段取决于你的具体用例。** 我们的工作负载是合成的，工具也会即时响应，因此真实查询产生的等待时间并未计入我们的数据，而且可能会显现出另一组延迟优化机会。

- **延迟具有不确定性。** 大多数演示只报告少量运行的中位数，各模型的结果也会随轮次而变化。某项调节手段究竟有帮助还是有害，比它具体能带来多大变化更容易判断。增加试验次数有助于减少噪声，但成本可能高到难以承受。

- **我们的测试主要针对 5.5 系列模型和 Messages API。** 输出速度、思考行为以及 fast mode 等设置可能会随模型代际变化；随着平台演进，本指南中的 API 调节手段也可能改变。Agent SDK、Claude Code 和其他框架还有各自的调节手段，我们在此未作介绍。

- **还有其他因素可能影响延迟。** 延迟还取决于本文所述调节手段无法改变的因素，例如流量负载、时段、速率限制，以及你的网络和客户端。它也取决于你是直接调用 Claude API，还是通过云平台调用，以及所使用的区域。

<a id="conclusion"></a>
### 结论 {#conclusion}

不存在适用于所有情况的最快配置。Acme 的电话热线和聊天代理从相同的代理和调节手段出发，最终仍采用了不同的配置，因为用户感受到的等待时间各不相同。你的数据很可能与我们的不同，但方法和最佳实践仍然适用。设定质量门槛，并构建能确保达到该门槛的评测。找出延迟公式中的哪些因素对用户最重要。然后测试可能有帮助的调节手段组合，并上线能够达到质量门槛的最快设置。

延迟优化也永远不会有完成的一天。你的流量和任务会不断变化，新模型和 API 功能也会带来本指南未涵盖的调节手段。请经常重新运行评测，检查当前的首选方案是否仍然最快。
