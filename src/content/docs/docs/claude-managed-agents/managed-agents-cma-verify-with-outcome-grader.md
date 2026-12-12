---
title: 'Outcomes：能够验证自身工作的智能体'
description: '智能体擅长产出看起来已经完成的东西。让它写一份附带引用的研究简报，你会得到一份整洁、带脚注的文档。仔细一看，通常还有改进空间：某个主题论述不够充分，一段引文与来源不符，某条引用依赖的是新闻稿而非原始申报文件。发现这些问题需要人工审查循环：你阅读输出，找出不妥之处，再次提示智能体。而你在这些轮次里给出的许多反馈，其实本可…'
lastUpdated: 2026-05-03
sidebar:
  order: 10
---

智能体擅长产出*看起来已经完成*的东西。让它写一份附带引用的研究简报，你会得到一份整洁、带脚注的文档。仔细一看，通常还有改进空间：某个主题论述不够充分，一段引文与来源不符，某条引用依赖的是新闻稿而非原始申报文件。发现这些问题需要人工审查循环：你阅读输出，找出不妥之处，再次提示智能体。而你在这些轮次里给出的许多反馈，其实本可以在智能体开始前就写下来。

Claude Managed Agents 中的 [Outcomes](https://platform.claude.com/docs/en/managed-agents/define-outcomes) 会为会话配备第二个智能体，它唯一的工作就是检查。你要编写一份**评分标准**，明确说明怎样才算“完成”以及如何验证；平台会在独立的上下文窗口中配置一个**评分器**。评分器看不到撰写智能体的推理过程，也不知道它采取了哪些捷径。每轮撰写结束后，评分器都会重新对照评分标准检查产物，然后要么通过，要么按标准逐项列出差距并退回。撰写智能体会进行修改，循环再次运行，直到达到你设定的上限。

在本指南中，你将看到这个循环从头到尾如何运行。撰写智能体会起草一份关于电动汽车快充经济性的单页简报，并逐字引用来源。评分器会独立访问每个引用的 URL，在每个页面中搜索所引字符串，检查引文是否确实支持论点，并根据一份包含七项的清单评估覆盖情况。你将看到它发现一个真实问题（需要引用 10-K 时，却引用了新闻稿附件），也会看到撰写智能体找到正确的文件。

## 你将学到什么 {#what-youll-learn}

- 编写一份评分器能够据以执行的评分标准
- 使用 Outcome 启动会话，让智能体朝着目标开展工作
- 跟进评分与修改循环，并阅读评分器的反馈
- 判断何时适合使用 Outcomes

## 1. 设置环境 {#1-set-up-the-environment}

首先，安装 SDK 并设置 Anthropic 客户端。`define_outcome` 事件和 outcome-evaluation span 类型都属于 Managed Agents beta 版的一部分。

```python
%%capture
%pip install -q anthropic python-dotenv
```


```python
import os
import re
import time

import anthropic
from dotenv import load_dotenv

load_dotenv()

BETAS = ["managed-agents-2026-04-01"]
MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
client = anthropic.Anthropic()
```


## 2. 创建撰写智能体并启动会话 {#2-create-the-writer-and-start-a-session}

接下来，我们将创建撰写智能体并开启一个会话。撰写智能体的系统提示要求它引用不超过六个来源，每个来源都附上一段简短的逐字引文，以便评分器进行具体核查。

```python
env = client.beta.environments.create(
    name="research-brief",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
)

writer = client.beta.agents.create(
    name="Research Analyst",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-verify-with-outcome-grader"},
    model=MODEL,
    system="""You are a research analyst. You write one-page business briefs.

Cite every factual claim with an inline footnote [n]. End the brief with a Sources section in this exact format, one entry per line:

[n] "verbatim quote from the page, 25 words or fewer" - Title - URL

Only cite pages you actually fetched and read. The quote must be copied character-for-character from the page. Cite no more than 6 sources total. Pick the strongest; do not pad. Save the brief to /mnt/session/outputs/brief.md.""",
    tools=[
        {
            "type": "agent_toolset_20260401",
            "configs": [
                {"name": "web_search"},
                {"name": "web_fetch"},
                {"name": "read"},
                {"name": "write"},
            ],
        }
    ],
    betas=BETAS,
)

session = client.beta.sessions.create(
    agent={"type": "agent", "id": writer.id, "version": writer.version},
    environment_id=env.id,
    title="Brief: EV fast-charging unit economics",
    betas=BETAS,
)
print(f"Session {session.id}")
```


## 3. 编写一份评分器能够据以执行的评分标准 {#3-write-a-rubric-the-grader-can-act-on}

`define_outcome` 事件会向会话提供两项内容：撰写智能体要阅读的交付物**说明**，以及评分器要阅读的**评分标准**。每轮撰写结束后，平台都会启动一个全新的评分器，使用与撰写智能体相同的模型和工具，并提供评分标准，让它检查产物。评分器会逐项给出判定；如果有任何项目未通过，解释就会直接反馈给撰写智能体，用于下一轮修改。

评分标准是你影响评分器的唯一手段，其措辞决定了评分器是否真的会进行检查。最常见的失败情况，是评分器什么都批准。一份写着*“检查简报是否涵盖需求电费”*的评分标准，会让评分器快速浏览简报，看到一段关于需求电费的内容，然后写一句话确认它确实存在。整个过程不必打开任何来源。大多数初稿都能这样通过，循环也就不会启动。如果评分标准写成*“打开简报，找到需求电费部分，并确认其中列出了 $/kW 数值或运营成本占比”*，就能迫使评分器拿出证据。这样的评分器才能发现把新闻稿冒充成 10-K 的问题。

每份评分标准都值得注意以下几点：

| 原则 | 实际做法 |
|---|---|
| **让每项标准都可核查** | 任务写的是“具名运营商的经济状况”。评分标准则将其明确为：来自 10-K 或 10-Q 的 GAAP 净亏损，并引用 `sec.gov` 上的申报文件。评分标准应始终比任务更具体。 |
| **让评分器必须拿出依据才能判定 `satisfied`** | 要求评分器在通过任何项目之前提供具体证据（已获取的页面、可追溯的公式、`file:line` 引用）。评分器过于严格，会让你多跑一轮；过于宽松，则会让循环在错误版本仍未修正时结束。 |
| **描述目标，而不是步骤** | 如果评分标准规定了某条特定命令，而该命令不可用，检查就会悄无声息地失败，你关心的核查也不会执行。应定义什么才算证据；评分器拥有撰写智能体的全部工具，可以自行找到证据。 |
| **预判撰写智能体可能采取的捷径** | “不要通过镜像站、转载内容或搜索摘要进行交叉验证。”如果没有这句话，来源失效时，智能体可能会改用爬虫页面，而评分器也会放行。 |
| **规定反馈格式** | 评分器的解释是撰写智能体唯一能获得的信号。要求它先给出一行汇总评分，再针对每项未通过标准列出一个项目，说明问题所在以及应该如何处理。 |
| **告诉评分器哪些内容应忽略** | 如果没有明确的排除项，评分器可能会在风格小问题、既有问题和范围蔓延上反复纠缠。要说清楚哪些内容不在检查范围内，并要求它在提出每个问题前先自行核查。 |

> **还没有评分标准？** 给 Claude 一份公认优秀的产物作为范例，让它分析范例出色之处，再把分析结果转化为标准。与从空白页面开始编写相比，这种中间做法的效果通常更可靠。

下面是本简报的任务和评分标准。请并排阅读，注意评分标准具体了多少。每一处比任务增加的细节，都是评分器可以实际执行的一项检查。

```python
TASK = """Write a brief on the unit economics of public DC fast charging in the United States.
The brief should cover:
  1. Capex range
  2. Demand charges
  3. Utilization breakeven
  4. Subsidy programs
  5. Named-operator economics
  6. A contrarian or skeptical source
  7. Hardware vs install cost split
"""


RUBRIC = """
You are reviewing a research brief at /mnt/session/outputs/brief.md against a coverage checklist and verifying its citations. The writer was told the seven topics to cover; this rubric defines what counts as sufficient coverage for each topic, and how to verify citations.

COVERAGE CHECKLIST. Each item has a specific area:
  1. Capex range: a dollar range for installed cost per DC fast-charging stall or station.
  2. Demand charges: quantified impact on opex (a $/kW figure or a % of operating cost).
  3. Utilization breakeven: a breakeven or target utilization threshold (% or kWh/day).
  4. Subsidy programs: NEVI or another public funding program, named.
  5. Named operator: the GAAP net income or net loss from a specific public charging operator's most recent 10-K or 10-Q, and the citation for it must be the SEC filing itself (sec.gov), not a press release, earnings-call recap, or news article.
  6. Contrarian source: at least one cited source whose thesis is that the economics are unfavorable or structurally challenged.
  7. Cost split: a hardware vs soft-cost (install, permitting, grid) breakdown or ratio.

CITATION CHECK. For every [n] entry in the Sources section:
  a. LIVE: Fetch the URL with web_fetch. Mark LIVE only if web_fetch returns the readable page directly. Mark DEAD if 404, parked, login-walled, paywalled, returns a bot-block/403, or renders only via JavaScript. Do NOT corroborate via mirrors, reposts, or search snippets; the cited URL itself must fetch.
  b. VERBATIM: Search the fetched page for the quoted string. Mark QUOTE_MATCH if the exact string appears (treat curly vs straight quotes as equivalent); NOT_FOUND otherwise.
  c. SUPPORTS CLAIM: Mark SUPPORTS_CLAIM if the quoted passage actually backs the claim it's cited on in the brief; UNSUPPORTED if it's tangential, contradicts the claim, or is just a general statement of fact.

OUTPUT FORMAT:

Line 1: Coverage N/7. Citations M/K verified.

Then, for each failed item in the coverage checklist, create a new bullet, name the item and say what specific bar it failed in one sentence max per bullet. For example: "Item 3 Utilization breakeven - MISSING. <what's missing>".

Then, for each failed citation, create a new bullet with the format: "[n] domain - REASON. <what's wrong and what to do>". One sentence max per bullet. For example: "[3] evgo.com - DEAD. The URL returns a 403 error and appears to be behind a bot block. No mirrors or reposts; the cited URL itself must fetch."
"""

client.beta.sessions.events.send(
    session.id,
    betas=BETAS,
    events=[
        {
            "type": "user.define_outcome",
            "description": TASK,
            "rubric": {"type": "text", "content": RUBRIC},
            "max_iterations": 5,
        },
    ],
)
```


关于上面的调用，有几点说明：

- **说明和评分标准各有不同职责。** 说明告诉撰写智能体要制作什么；评分标准告诉评分器如何检查。两者应对产物的位置和格式达成一致；如果彼此矛盾（比如说明要求直接输出内容，而评分标准却检查 `/mnt/session/outputs/` 下的文件），循环会返回 `failed`，而不是反复尝试。
- **`max_iterations` 默认值为 3（最大值为 20）。** 由于这份评分标准很严格，撰写智能体需要更多机会，因此我们将其设为 5。如果每次运行都达到上限，而评分器每次都发现同一类问题，说明撰写智能体无法根据反馈采取行动；你只是在为无法收敛的迭代付费。
- **内嵌评分标准与文件评分标准。** 在笔记本中，直接内嵌文本就足够了。在生产环境中，你可以通过 Files API 上传一次评分标准，并传入 `rubric: {"type": "file", "file_id": ...}`，这样它就能在多个会话中重复使用，也便于像代码一样进行审查。

**为什么不直接把评分标准放进系统提示？** 你可以这样做，而且这有助于撰写智能体更好地把握目标。但知道评判标准的撰写智能体，依然是在给自己的工作打分。它只要认为自己达标，就会说自己通过了；它也不会重新获取自己已经引用过的 URL，或留意自己记得的引文与页面上的引文略有不同。评分器则必须执行这些检查。它会在全新的上下文窗口中启动，手头只有评分标准和产物，而且平台会要求它对每项标准都给出判定后，循环才能继续。无论单条提示写得多好，都无法实现这种程度的分离。

## 4. 观察审查循环 {#4-watch-the-review-loop}

接下来，我们将流式接收事件，并在每个阶段发生时进行呈现。撰写智能体完成草稿时，我们会打印一个横幅；每次评估后，则展示评分器的反馈。

下面的循环会用到两个显示辅助函数：`banner` 会绘制带标签的分隔线，`render_feedback` 会去掉服务器在每条评分器解释外层添加的模板文本。

```python
HR = "━" * 46


def banner(label, tag=""):
    print(f"\n{HR}\n{label}  {tag}".rstrip())


def render_feedback(fb: str):
    # Strip the server's per-criterion wrapper and trailer.
    s = re.sub(
        r"^An independent grader found.*?:\n\n- .*?\((?:partially |not )?met\): ",
        "",
        fb,
        count=1,
        flags=re.S,
    )
    s = re.sub(r"\n\nPlease revise your work.*$", "", s, flags=re.S)
    print(s)
```


```python
TERMINAL = {"satisfied", "max_iterations_reached", "failed", "interrupted"}
t0, res, iters = time.time(), None, 0
n_search, last_len = 0, 0

with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "agent.tool_use":
            if ev.name in ("web_search", "web_fetch"):
                n_search += 1
            if ev.name == "write" and ev.input["file_path"].endswith("brief.md"):
                last_len = len(ev.input["content"])
        elif ev.type == "span.outcome_evaluation_start":
            banner("writer · " + ("draft" if iters == 0 else f"revision {iters}"))
            print(f"searched/fetched {n_search}× · wrote brief.md ({last_len:,} chars)")
            n_search = 0
        elif ev.type == "span.outcome_evaluation_end":
            res = ev.result
            banner(
                f"grader · pass {iters}",
                "✓ satisfied" if res == "satisfied" else "⟳ needs_revision",
            )
            render_feedback(ev.explanation)
            iters += 1
            if res in TERMINAL:
                break

m, s = divmod(int(time.time() - t0), 60)
print(f"\ndone: {res} after {iters} pass{'es' if iters != 1 else ''} · {m}m {s:02d}s")
```


### 刚才发生了什么 {#what-just-happened}

这个循环进行了三轮评分。

第一份草稿涵盖了七项中的五项。评分器因为两处遗漏而将其退回：需求电费部分只有定性描述，没有每千瓦的金额；具名运营商部分引用的是第三方新闻报道，而非 SEC 申报文件。撰写智能体补上了 $20/kW 的数值，并前往 sec.gov 查找 EVgo 2024 财年的净亏损。

第二轮通过了七项中的六项。撰写智能体引用的 sec.gov 文件是 8-K 附件 99.1，也就是作为申报文件提交的业绩新闻稿，而不是评分标准要求的 10-K 或 10-Q。评分器读取了 URL，识别出它是新闻稿附件，并且正是基于这一区别拒绝了该项。第三轮中，撰写智能体在 EDGAR 找到了 EVgo 真正的 10-K，评分器随即通过：覆盖率 7/7，6/6 条引用均有效、引文匹配且能支持论点。

两次拒绝都源于评分标准划定了评分器能够核查的界线。“$/kW 数值或运营成本占比”和“SEC 申报文件本身，而非新闻稿”都是评分标准作者作出的明确规定；仅凭任务本身的要求（“涵盖需求电费”“具名运营商的经济状况”），这两个问题都会被放过。第二次拒绝尤其值得关注。撰写智能体找到了一个 `sec.gov` URL，从表面上看符合任务要求，但评分器仍然将其退回，因为评分标准区分了 8-K 新闻稿附件和 10-K。如果没有这个区别，循环就会提前一轮结束，留下质量更差的简报。

**注意：**上面的追踪记录来自原始 cookbook 运行。如果你自行运行，结果可能会有所不同。

## 5. 阅读最终简报 {#5-read-the-final-brief}

最后，我们来获取撰写智能体生成的 `brief.md` 最终版本，看看它涵盖了哪些内容、引用了哪些来源。如果你想阅读完整正文，可以直接打印 `content`。

```python
# Reconstruct the final brief from the event log: full content on `write`,
# then apply each `edit` (old_string -> new_string) in order.
content = ""
for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS):
    if ev.type != "agent.tool_use" or "brief.md" not in str(ev.input.get("file_path", "")):
        continue
    if ev.name == "write":
        content = ev.input["content"]
    elif ev.name == "edit":
        content = content.replace(ev.input["old_string"], ev.input["new_string"], 1)

# Show the structure and sources rather than the full prose.
for line in content.splitlines():
    if line.startswith(("#", "[")):
        print(line)
```


## 你学到了什么 {#what-you-learned}

- **只要能明确写下什么才算优秀，Outcomes 就适用。** 对细节的关注和全面覆盖类任务最适合使用它；如果评分标准能明确门槛，主观质量评估也同样适用。
- **评分标准必须要求评分器拿出证据。** 否则，它会批准任何摆到面前的内容。
- **评分器独立且无状态。** 它在自己的上下文窗口中运行，撰写智能体无法说服它；每次迭代都会由一个全新的评分器重新检查整个产物。
- **一次只能设定一个 Outcome，但可以依次串联。** 循环结束后，会话会恢复为对话状态，而下一个 `user.define_outcome` 会启动新循环。

更多信息请参阅 [Outcomes documentation](https://platform.claude.com/docs/en/managed-agents/define-outcomes)。
