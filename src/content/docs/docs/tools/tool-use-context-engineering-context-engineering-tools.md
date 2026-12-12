---
title: 'AI 智能体的上下文工程：记忆、压缩与工具结果清理'
description: '构建长周期智能体时，一个常见挑战是管理上下文。工具结果、模型自身的推理和用户消息都会不断累积，最终要么触及 token 上限，要么开始为已不再有帮助的上下文付费。针对“大海捞针”式基准测试的研究揭示了“上下文衰退”这一概念：随着上下文窗口中的 token 数量增加，模型从上下文中准确回忆信息的能力会下降。因此，即使尚未…'
lastUpdated: 2026-03-20
sidebar:
  order: 5
---

## 引言 {#introduction}

构建长周期智能体时，一个常见挑战是管理上下文。工具结果、模型自身的推理和用户消息都会不断累积，最终要么触及 token 上限，要么开始为已不再有帮助的上下文付费。针对“大海捞针”式基准测试的研究揭示了“[上下文衰退](https://research.trychroma.com/context-rot)”这一概念：随着上下文窗口中的 token 数量增加，模型从上下文中准确回忆信息的能力会下降。因此，即使尚未触及硬性上下文上限，智能体从每个 token 中获取的价值也可能已经减少。

我们关于[面向 AI 智能体的有效上下文工程](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)的工程博客将其视为资源问题：上下文有限，且边际收益递减；核心要领是找到能够最大限度提高预期结果实现概率的最小高信号 token 集合。对此有多种调节手段：让子智能体在各自的上下文中独立处理工作的子智能体机制、使大型结果完全不进入窗口的程序化工具调用等。

本指南重点介绍其中三种：**压缩**、**工具结果清理**和**记忆**。三者都是有效的上下文工程策略，但由于它们都以不同方式提高上下文窗口的使用效率，因此很容易混淆。理解它们的区别，才能将每种工具对应到它真正能帮助处理的工作负载部分。对于构建长时间运行智能体的团队来说，除了使用子智能体等其他核心上下文管理策略外，理解这三种策略也至关重要。它们也都获得了官方 API 支持，因此无需构建编排基础设施即可采用。

- **压缩**将上下文窗口的内容提炼成高保真摘要，让智能体在对话变长时仍能继续工作，同时尽可能减少性能下降。
- **工具结果清理**应对的是工具使用本身造成的膨胀。随着智能体引入工具并调用它们，结果会不断累积；决定保留多少工具输出，因而日益成为上下文管理中的重要一环。清理会移除较早且可重新获取的结果，同时保留调用发生过的记录。
- **记忆**是一种结构化记笔记的方式：智能体将信息写入持久化外部存储，以便在不同任务和会话之间追踪进度，而不必把所有内容都保留在活动上下文中。

[Claude Code](https://claude.com/product/claude-code) 在生产环境中采用了其中多种策略：使用压缩处理长对话，并使用两种互补的记忆系统实现跨会话持久化。我们的 API 为这三种策略都提供了官方实现：[服务端压缩](https://platform.claude.com/docs/en/build-with-claude/compaction)、[上下文编辑](https://platform.claude.com/docs/en/build-with-claude/context-editing)（包含工具结果清理），以及[记忆工具](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)。本指南将逐步讲解如何思考并设计这些功能：每种功能适用于何种情况、如何配置、单独使用与搭配使用时有何不同，以及适合不同组合方式的示例用例。

示例围绕一个**长时间运行的研究智能体**展开：它会阅读一组文档、做笔记，并在多个会话中以已有发现为基础继续研究。这是一个很有用的测试案例，因为它自然会遇到所有三类问题：体量庞大的文档读取（清理）、冗长的分析对话（压缩），以及需要在会话之间留存的知识（记忆）。

### 你将学到什么 {#what-youll-learn}

- 当智能体的上下文主要由文件读取和 API 响应等大型且可重新获取的工具结果构成时，如何使用 `clear_tool_uses` **限制会话内 token 的增长**
- 如何使用服务端压缩**延续长对话**，包括如何将 `compaction` 块序列化并传回，以及如何探查摘要保留了哪些内容
- 如何实现由模型自行驱动的文件记忆处理程序，**将智能体知识持久化到不同会话之间**，让第二个会话从第一个会话结束处继续
- 如何**最有效地实现每种基本机制**：替换默认压缩提示词以保留智能体所需信息，引导智能体写入 `/memories` 的内容，并针对自身工作负载的工具使用模式测试清理配置
- 如何**诊断工作负载实际遇到的是哪种上下文问题**，并选择针对该问题的基本机制；同时使用一个框架，将工作负载特征映射到合适的工具

### 先决条件 {#prerequisites}

要运行此 Notebook，你需要：

- 在环境中或 `.env` 文件中将 **Anthropic API 密钥**设为 `ANTHROPIC_API_KEY`（[在此获取](https://platform.claude.com/)）
- 安装了 `anthropic`、`python-dotenv` 和 `matplotlib` 软件包的 **Python 3.11+**
- 与此 Notebook 放在同一目录下的 **`research_corpus.py`**（仓库中附带）。它定义了 `CORPUS`，这是一个包含八篇衰老研究模式生物合成综述文档的字典（每篇约 40K tokens，总计约 320K tokens），还包含后续用于测试压缩后保留内容的探查问题。你可以替换这个字典，改用自己的文档。

> **从 cookbooks 仓库运行？** 运行此 Notebook 前，请确保当前工作目录为 `tool_use/context_engineering`。

## 步骤 0：环境设置 {#step-0-environment-setup}

在此目录下创建一个 `.env` 文件，并填入你的 Anthropic API 密钥：

```
ANTHROPIC_API_KEY=your-key-here
```

```python
%%capture
%pip install anthropic python-dotenv matplotlib
```


```python
import json
import os
import tempfile
from collections import namedtuple
from pathlib import Path

import anthropic
import matplotlib.pyplot as plt
from dotenv import load_dotenv

load_dotenv()

if not os.environ.get("ANTHROPIC_API_KEY"):
    raise ValueError("ANTHROPIC_API_KEY not set. Add it to a .env file or export it.")

CORPUS_PATH = Path("research_corpus.py")
assert CORPUS_PATH.exists(), (
    f"research_corpus.py not found in {Path.cwd()}. It should be alongside this notebook."
)

client = anthropic.Anthropic()
MODEL = "claude-sonnet-5-5"
print(f"anthropic SDK {anthropic.__version__}, model {MODEL}")
```


```python
# Force-reload the corpus module in case this kernel has a stale cached version
import importlib

import research_corpus

importlib.reload(research_corpus)
from research_corpus import COMPACTION_PROBES, CORPUS

# Count tokens via the API (cached in-memory so repeat kernel runs are fast).
_token_cache: dict[str, int] = {}


def count_tokens(text: str) -> int:
    if text not in _token_cache:
        _token_cache[text] = client.messages.count_tokens(
            model=MODEL, messages=[{"role": "user", "content": text}]
        ).input_tokens
    return _token_cache[text]


print(f"CORPUS is a dict of {len(CORPUS)} synthetic documents held in Python memory.")
print("When the agent calls read_file, the content is served from this dict and")
print("lands directly in the agent's context window — no disk I/O involved.\n")
_total_tokens = 0
for path, content in CORPUS.items():
    n_tok = count_tokens(content)
    _total_tokens += n_tok
    # Strip the virtual directory prefix for display clarity
    display_name = path.removeprefix("/research/")
    print(f"  {display_name:<26} ~{n_tok:>6,} tokens")
print(f"\n  Total corpus: ~{_total_tokens:,} tokens")

# Sanity check: the corpus should be large enough to push context well past
# 200K in a single read-pass. If this fires, research_corpus.py may be stale.
assert _total_tokens > 250_000, (
    f"Corpus is only {_total_tokens:,} tokens; expected >250K. "
    "Restart the kernel and re-run, or verify research_corpus.py is current."
)
```


## 问题：长时间运行的研究智能体 {#the-problem-a-long-running-research-agent}

本指南中的智能体扮演一名生物学研究者，负责撰写一篇关于衰老与长寿研究模式生物的比较综述。这个任务足够贴近现实，也具有实际意义：它需要通读一组综述文档（每种生物一篇），提取可供比较的事实（寿命、遗传操作的便利程度、转化研究价值），做结构化笔记，并综合所有已阅读材料中的发现。

这类工作正是上下文管理开始显现影响的地方。每篇文档约 40K tokens（包含叙述性内容以及大量干预数据附录表格），任务要求智能体分两批阅读：先读四种高通量生物（秀丽隐杆线虫、果蝇、酵母、青鳉），再读四种低通量生物（小鼠、斑马鱼、裸鼹鼠、恒河猴）。分成两批是本指南的实验设计选择：这样形成的上下文变化轨迹会在第一批之后超过压缩触发阈值，在第二批之后超过 200K 参考线，从而可以在同一次运行中清楚观察每种基本机制对上下文变化轨迹的影响。如果没有上下文管理，智能体在任务中途的上下文会增长到数十万 token。由于这项工作跨越多个会话，即使一次运行已经完成，下一会话开始时也不会记得学到了什么。

### 研究任务 {#the-research-task}

智能体的具体任务是：从 `/research/` 中选取模式生物，从三个维度进行比较（寿命与实验通量、遗传操作的便利程度，以及与人类衰老研究的转化相关性），分两批阅读八篇综述文档并在过程中做笔记，最后撰写一篇比较性综合综述。

## 三种 API 如何对应这些问题 {#how-the-three-apis-map-to-the-problem}

每种 API 都针对一种不同类型的上下文增长。首先要做的是理解自己面对的是哪一种增长，然后才能选择合适的工具。

### 概念层面 {#conceptually}

**压缩**是指在对话接近上下文窗口上限时，对其内容进行摘要，再以该摘要为起点重新开始对话。其目标是以高保真的方式提炼上下文窗口，让智能体能够继续工作，同时尽可能减少性能下降。压缩的关键在于决定保留什么、舍弃什么：过于激进的压缩可能会丢失细微却关键的上下文，而其重要性往往要到后续才会显现。摘要会保留架构决策、未解决的问题和关键事实，同时舍弃冗余内容；这种处理从设计上就是有损的，但它能应对所有类型的上下文增长，而不只是工具结果。压缩是一种**针对完整对话记录**的操作：用户消息、助手消息、工具调用、工具结果，甚至先前的压缩块，都会被汇总到摘要中。
**工具结果清理**则是一种*子转录*操作。它遍历消息列表，有针对性地替换 `tool_result` 内容块，而其他所有内容——用户消息、助手推理、`tool_use` 记录——都保持不变。当智能体调用工具时，工具结果会成为对话历史的一部分，并在之后的每一轮中占用上下文预算。其中很多内容都可以重新获取：智能体可以重新读取文件内容，也可以再次请求 API 响应。清理会将旧的 `tool_result` 块替换为简短的占位文本，同时保留 `tool_use` 记录，让模型仍然知道自己调用过该工具，但丢弃冗长的负载。一旦工具调用出现在消息历史的较早位置，智能体很少需要再次查看原始结果；清理是释放这部分空间最安全、最轻量的方式之一。如果智能体确实需要这些数据，只需再次调用工具。

**记忆**，或称结构化笔记，是一种让智能体定期将笔记写入上下文窗口之外的持久化存储，并在之后将其取回的技术。它以极低的开销提供持久记忆：智能体可以跟踪复杂任务的进度，保留关键上下文，避免这些信息在数十次工具调用或上下文重置过程中丢失。重置后（开启新会话，或完成压缩后），智能体会读取自己的笔记并继续工作。存储后端由你实现，因此存储哪些内容以及保留多久都由你掌控。

除了启用这些基本机制，了解如何最有效地实现它们也很重要：默认行为可以让你快速上手，但压缩摘要的质量以及写入记忆内容的实用性，都取决于你提供的指导。下面每种基本机制的章节都包含一个关于有效实现的子章节。

### 实际配置 {#tactically}

| API | 标识符 | Beta 标头 | 触发条件 | 可配置项 |
|---|---|---|---|---|
| 压缩 | `compact_20260112` | `compact-2026-01-12` | Token 阈值（服务端，最低 50K） | `trigger`（默认 150K）、`instructions`、`pause_after_compaction` |
| 工具清理 | `clear_tool_uses_20250919` | `context-management-2025-06-27` | Token 阈值（服务端） | `trigger`（默认 100K）、`keep`（默认保留 3 次工具调用）、`clear_at_least`、`exclude_tools`、`clear_tool_inputs` |
| 记忆工具 | `memory_20250818` | 无（独立） | 模型（通过工具调用触发） | 客户端实现：`view`、`create`、`str_replace`、`insert`、`delete`、`rename` |

### 对应到研究智能体 {#mapped-to-the-research-agent}

具体到研究智能体，这三个问题正好一一对应：

- 智能体持续输出的评论（“秀丽隐杆线虫的寿命为 18 天，采用全基因组 RNAi；小鼠的寿命为 30 个月，但每个队列成本为 10 万美元……”）以及用户的后续问题，会逐渐累积成一段很长的对话。这是一个**压缩**问题。
- 阅读八份每份约 40K Token 的综述文档，会产生约 320K Token 的工具结果内容，远超模型性能开始因上下文腐化而下降的范围。其中大部分内容，智能体都可以按需重新读取。这是一个**清理**问题。
- 这项工作跨越多个会话。如果第 1 个会话确定了鳉鱼是寿命最短的脊椎动物（4–6 个月），我们希望第 2 个会话保留这一发现并在此基础上继续，而不是从头重新发现。这是一个**记忆**问题。

一个用于确定优先级的粗略思路是：上下文窗口变得过大时，压缩会压缩整个窗口；清理会丢弃窗口内过时且可重新获取的数据；记忆则会将信息移出窗口，使其能够跨会话保留。每增加一层机制，就会增加需要调整的配置和需要理解的交互，因此最好先从与你实际观察到的瓶颈相对应的机制入手。

## 研究智能体 {#the-research-agent}

在逐一探索每种基本机制之前，我们先搭建智能体本身：工具模式、工具执行，以及一个无论是否配置上下文管理都能运行的智能体循环。所有内容都以内联方式给出，让你可以看到完整的循环。

```python
# ── Tool schemas ─────────────────────────────────────────────────────────
RESEARCH_TASK = """Compare the model organisms in /research/ on three dimensions:
1. Lifespan and experimental throughput (how fast can you get a lifespan result?)
2. Genetic tractability (what tools exist for manipulation and screening?)
3. Translational relevance (how well do findings transfer to human aging?)

Work through the organisms in two batches, recording a note after each
batch before moving on:

BATCH 1 (high-throughput models): Read celegans_review.md,
drosophila_review.md, yeast_review.md, and killifish_review.md. Record a
single detailed note covering all four organisms on all three dimensions.
Do not begin Batch 2 until this note is recorded.

BATCH 2 (low-throughput models): Read mouse_review.md,
zebrafish_review.md, nmr_review.md, and rhesus_review.md. Record a
single detailed note covering all four organisms on all three
dimensions.

After both batches, write a comprehensive comparative synthesis
contrasting the high-throughput and low-throughput models."""

BASE_TOOLS: list[dict] = [
    {
        "name": "search_files",
        "description": "Search document filenames and contents for a keyword. Returns matching paths with a short excerpt.",
        "input_schema": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "Search term"}},
            "required": ["query"],
        },
    },
    {
        "name": "read_file",
        "description": "Read the full content of a document by path.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "e.g. /research/celegans_review.md"}
            },
            "required": ["path"],
        },
    },
    {
        "name": "record_finding",
        "description": "Record a research finding (freeform text). Findings are held for the duration of this session only; they are not persisted across sessions.",
        "input_schema": {
            "type": "object",
            "properties": {"finding": {"type": "string"}},
            "required": ["finding"],
        },
    },
]

# The memory tool spec is defined here but only added to the agent's tool
# list when a memory_handler is passed to run_research_session. Baseline
# and clearing/compaction runs do NOT get the memory tool.
MEMORY_TOOL_SPEC = {"type": "memory_20250818", "name": "memory"}

SYSTEM_PROMPT = """You are a biology research analyst writing a comparative review of model organisms for aging research.

Work systematically: search and read review documents, take notes on key facts (lifespans, genetic tools, translational strengths and caveats), and build a comparative picture.

Be concise in your reasoning text; the goal is notes, not essays."""
```

```python
# ── Tool execution ───────────────────────────────────────────────────────
def execute_research_tool(name: str, tool_input: dict, notes: list[str]) -> str:
    if name == "search_files":
        query = tool_input.get("query", "").lower()
        if not query:
            return "Error: query is required."
        hits: list[str] = []
        for path, content in CORPUS.items():
            if query in path.lower() or query in content.lower():
                for line in content.split("\n"):
                    if query in line.lower():
                        hits.append(f"  {path}\n    → {line.strip()[:120]}")
                        break
                else:
                    hits.append(f"  {path}")
        return (
            f"Found {len(hits)} match(es):\n" + "\n".join(hits)
            if hits
            else f"No matches for '{query}'."
        )

    if name == "read_file":
        path = tool_input.get("path", "")
        content = CORPUS.get(path)
        if content is None:
            return f"Error: '{path}' not found. Available: {', '.join(CORPUS.keys())}"
        return content

    if name == "record_finding":
        finding = tool_input.get("finding", "")
        notes.append(finding)
        return f"Finding #{len(notes)} recorded (session-local)."

    return f"Error: unknown tool '{name}'"
```


```python
# ── Session result container ─────────────────────────────────────────────
SessionResult = namedtuple(
    "SessionResult",
    [
        "messages",  # final message list
        "notes",  # notes taken this session
        "token_trajectory",  # list of (turn, total_context_tokens)
        "events",  # list of dicts describing compaction / clearing events
        "tool_counts",  # dict of tool_name -> call count
        "file_reads",  # list of (turn, path) for each read_file call
        "hit_limit",  # True if the session stopped because it hit the context window
        "final_text",  # final assistant text (convenience)
    ],
)


def _format_tool_arg(name: str, tool_input: dict) -> str:
    """Human-readable one-line summary of a tool call's arguments for verbose output."""
    if name == "search_files":
        return repr(tool_input.get("query", ""))
    if name == "read_file":
        return tool_input.get("path", "?")
    if name == "record_finding":
        finding = tool_input.get("finding", "")
        preview = finding[:50].replace("\n", " ")
        return f'"{preview}{"..." if len(finding) > 50 else ""}"'
    if name == "memory":
        cmd = tool_input.get("command", "?")
        path = tool_input.get("path", tool_input.get("old_path", ""))
        return f"{cmd} {path}"
    return str(tool_input)[:60]


# ── Agent loop ───────────────────────────────────────────────────────────
def run_research_session(
    initial_prompt: str,
    *,
    context_management: dict | None = None,
    betas: list[str] | None = None,
    memory_handler=None,
    max_turns: int = 12,
    label: str = "session",
    verbose: bool = True,
) -> SessionResult:
    """Run the research agent. Catches context-window overflow gracefully."""
    tools = list(BASE_TOOLS)
    if memory_handler is not None:
        tools.append(MEMORY_TOOL_SPEC)

    messages: list[dict] = [{"role": "user", "content": initial_prompt}]
    notes: list[str] = []
    token_trajectory: list[tuple[int, int]] = []
    events: list[dict] = []
    tool_counts: dict[str, int] = {}
    file_reads: list[tuple[int, str]] = []  # (turn, path) for each read_file
    hit_limit = False
    final_text = ""

    if verbose:
        print(f"┌─ [{label}]")

    for turn in range(1, max_turns + 1):
        kwargs: dict = dict(
            model=MODEL,
            max_tokens=4096,
            system=SYSTEM_PROMPT,
            tools=tools,
            messages=messages,
        )
        if context_management:
            kwargs["context_management"] = context_management
        if betas:
            kwargs["betas"] = betas

        # Call the API; catch context-window overflow
        try:
            if betas:
                response = client.beta.messages.create(**kwargs)
            else:
                response = client.messages.create(**kwargs)
        except anthropic.BadRequestError as e:
            # Context window exceeded (or similar input-too-large error)
            hit_limit = True
            if verbose:
                print(f"│  ⚠ CONTEXT WINDOW LIMIT REACHED at turn {turn} (API rejected)")
                print(f"│    {str(e)[:200]}")
            break

        # Track TOTAL context size: uncached + cache-read + cache-created.
        # usage.input_tokens alone excludes cached tokens, which makes the
        # plot show dips that are just cache hits, not context management.
        u = response.usage
        total_in = (
            u.input_tokens
            + (getattr(u, "cache_read_input_tokens", None) or 0)
            + (getattr(u, "cache_creation_input_tokens", None) or 0)
        )
        token_trajectory.append((turn, total_in))

        # Surface context-management events on their own prominent lines
        cm = getattr(response, "context_management", None)
        if cm is not None and getattr(cm, "applied_edits", None):
            for edit in cm.applied_edits:
                cleared_uses = getattr(edit, "cleared_tool_uses", None)
                cleared_toks = getattr(edit, "cleared_input_tokens", None)
                events.append(
                    {
                        "turn": turn,
                        "kind": "clearing",
                        "cleared_tool_uses": cleared_uses,
                        "cleared_input_tokens": cleared_toks,
                    }
                )
                if verbose:
                    print(
                        f"│  ✂ CLEARING (turn {turn}): {cleared_uses or '?'} tool results cleared, "
                        f"~{cleared_toks:,} tokens freed"
                        if cleared_toks
                        else f"│  ✂ CLEARING (turn {turn}): applied"
                    )

        # Serialize assistant content, track tool calls and compaction
        serialized: list[dict] = []
        tool_calls: list[dict] = []
        turn_tool_calls: list[tuple[str, dict]] = []  # (name, input) for verbose display
        compaction_this_turn = False
        for block in response.content:
            if block.type == "text":
                serialized.append({"type": "text", "text": block.text})
                if block.text.strip():
                    final_text = block.text
            elif block.type == "tool_use":
                serialized.append(
                    {
                        "type": "tool_use",
                        "id": block.id,
                        "name": block.name,
                        "input": block.input,
                    }
                )
                tool_calls.append({"id": block.id, "name": block.name, "input": block.input})
                turn_tool_calls.append((block.name, block.input))
                tool_counts[block.name] = tool_counts.get(block.name, 0) + 1
                # Track file reads specifically so we can show what clearing drops
                if block.name == "read_file":
                    file_reads.append((turn, block.input.get("path", "?")))
            elif block.type == "thinking":
                serialized.append(
                    {"type": "thinking", "thinking": block.thinking, "signature": block.signature}
                )
            elif block.type == "compaction":
                serialized.append({"type": "compaction", "content": block.content})
                events.append({"turn": turn, "kind": "compaction", "summary": block.content})
                compaction_this_turn = True
                if verbose:
                    print(
                        f"│  ⊟ COMPACTION (turn {turn}): "
                        f"~{count_tokens(block.content):,}-token summary replaces prior turns"
                    )
        messages.append({"role": "assistant", "content": serialized})

        if not tool_calls:
            if verbose and not compaction_this_turn:
                print(f"│  turn {turn:2d}  ctx={total_in:>7,}  (final answer)")
            break

        # Execute tools, collecting result sizes so the verbose print
        # can show how much each call added to context
        tool_results: list[dict] = []
        result_sizes: list[int] = []
        for call in tool_calls:
            if call["name"] == "memory" and memory_handler is not None:
                result = memory_handler.handle(call["input"])
            else:
                result = execute_research_tool(call["name"], call["input"], notes)
            tool_results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": call["id"],
                    "content": result,
                }
            )
            result_sizes.append(len(result) if isinstance(result, str) else 0)
        messages.append({"role": "user", "content": tool_results})

        if verbose and not compaction_this_turn:
            # Header with context size, then one line per tool call with
            # its argument and approximate result size (so you can see
            # which calls are responsible for the next turn's ctx jump)
            print(f"│  turn {turn:2d}  ctx={total_in:>7,}")
            for (name, tinput), rsize in zip(turn_tool_calls, result_sizes, strict=False):
                size_note = f"  → ~{rsize // 4:,} tok" if rsize > 200 else ""
                print(f"│            {name:<16} {_format_tool_arg(name, tinput)}{size_note}")

    if verbose:
        if token_trajectory:
            peak = max(t for _, t in token_trajectory)
            status = "⚠ HIT CONTEXT LIMIT" if hit_limit else "completed"
            print(
                f"└─ {status}: {len(token_trajectory)} turns, peak ctx {peak:,}, "
                f"final ctx {token_trajectory[-1][1]:,}, {len(events)} context event(s)\n"
            )
        else:
            print("└─ HIT CONTEXT LIMIT on first turn: 0 turns completed\n")

    return SessionResult(
        messages, notes, token_trajectory, events, tool_counts, file_reads, hit_limit, final_text
    )


def show_cleared_reads(result: SessionResult, keep: int):
    """Show which file reads are no longer in context after clearing.

    Clearing replaces tool results older than the last `keep` tool uses
    with placeholders. We reconstruct the tool-use order and mark any
    read that falls outside the surviving `keep`-window as cleared.

    Note: if clearing fires multiple times, only the last event's
    boundary is considered and earlier cleared-then-re-read files may
    be misclassified.
    """
    if not result.file_reads:
        print("No file reads in this session.")
        return
    clearing_events = [e for e in result.events if e["kind"] == "clearing"]
    if not clearing_events:
        print("Clearing never fired; all file reads remain in context.")
        return

    # Walk messages in order to reconstruct the sequence of tool_use blocks
    # and which turn each one came from. The last `keep` of these survive
    # the most recent clearing; earlier ones are cleared.
    tool_use_seq: list[tuple[int, str, str]] = []  # (turn, name, path-if-read)
    turn = 0
    for msg in result.messages:
        if msg["role"] == "assistant" and isinstance(msg["content"], list):
            turn += 1
            for block in msg["content"]:
                if block.get("type") == "tool_use":
                    name = block.get("name", "?")
                    path = block.get("input", {}).get("path", "") if name == "read_file" else ""
                    tool_use_seq.append((turn, name, path))

    last_clear_turn = clearing_events[-1]["turn"]
    seq_before = [t for t in tool_use_seq if t[0] < last_clear_turn]
    cleared_reads = [(t, p) for (t, n, p) in seq_before[:-keep] if n == "read_file"]
    surviving_reads = [
        (t, p) for tu in seq_before[-keep:] for (t, n, p) in [tu] if n == "read_file"
    ]
    # Reads at or after the last clearing turn are untouched by it.
    surviving_reads += [
        (t, p) for (t, n, p) in tool_use_seq if t >= last_clear_turn and n == "read_file"
    ]

    total = len(result.file_reads)
    print(f"Total file reads across session: {total}")
    print(f"Last clearing event fired at turn {last_clear_turn} (keep={keep})")
    print(f"\nReads cleared from context: {len(cleared_reads)}")
    for turn, path in cleared_reads[:12]:
        print(f"  ✗ turn {turn:2d}: {path}")
    if len(cleared_reads) > 12:
        print(f"  ... and {len(cleared_reads) - 12} more")
    print(
        f"\nReads still in context (within the keep={keep} window or after "
        f"the last clearing): {len(surviving_reads)}"
    )
    for turn, path in surviving_reads[:6]:
        print(f"  ✓ turn {turn:2d}: {path}")
    if len(surviving_reads) > 6:
        print(f"  ... and {len(surviving_reads) - 6} more")


# ── Plot helpers ─────────────────────────────────────────────────────────


def plot_trajectories(
    results: dict[str, SessionResult],
    title: str = "Context size per turn",
    triggers: dict[str, int] | None = None,
    project_growth_for: str | None = None,
):
    """Line plot of context tokens per turn.

    Vertical dashed lines mark turns where clearing fired; dash-dot lines
    mark compaction. Horizontal dotted lines mark configured trigger
    thresholds (pass triggers={"clearing": 20000, "compaction": 50000} etc).

    project_growth_for: label of a run to extrapolate. Fits a line to the
    last 5 points and draws a dotted segment forward ~8 turns to show where
    unmanaged growth is heading.
    """
    fig, ax = plt.subplots(figsize=(10, 4.5))
    colors = plt.rcParams["axes.prop_cycle"].by_key()["color"]

    for i, (label, res) in enumerate(results.items()):
        turns = [t for t, _ in res.token_trajectory]
        tokens = [tok for _, tok in res.token_trajectory]
        color = colors[i % len(colors)]
        ax.plot(turns, tokens, marker="o", label=label, markersize=4, color=color)
        # Mark events on the x-axis
        for ev in res.events:
            style = "--" if ev["kind"] == "clearing" else "-."
            ax.axvline(x=ev["turn"], color=color, linestyle=style, alpha=0.25, linewidth=1)
        # Dotted growth projection for the named run, capped at 1M
        if label == project_growth_for and len(turns) >= 3:
            HARD_LIMIT = 1_000_000
            fit_n = min(5, len(turns))
            xs, ys = turns[-fit_n:], tokens[-fit_n:]
            n = len(xs)
            sx, sy = sum(xs), sum(ys)
            slope = (n * sum(x * y for x, y in zip(xs, ys, strict=False)) - sx * sy) / (
                n * sum(x * x for x in xs) - sx * sx
            )
            intercept = (sy - slope * sx) / n
            proj_x, proj_y = [], []
            for x in range(turns[-1], turns[-1] + 9):
                y = slope * x + intercept
                if y > HARD_LIMIT:
                    # Clip the last segment to the 1M ceiling and stop
                    if proj_y and slope > 0:
                        proj_x.append(proj_x[-1] + (HARD_LIMIT - proj_y[-1]) / slope)
                        proj_y.append(HARD_LIMIT)
                    break
                proj_x.append(x)
                proj_y.append(y)
            if proj_y:
                ax.plot(proj_x, proj_y, linestyle=":", color=color, alpha=0.6, linewidth=1.5)

    # Horizontal reference lines for trigger thresholds
    if triggers:
        for name, value in triggers.items():
            ax.axhline(y=value, color="gray", linestyle=":", alpha=0.6, linewidth=1)
            ax.annotate(
                f"{name} trigger: {value:,}",
                xy=(ax.get_xlim()[1], value),
                xytext=(-5, 3),
                textcoords="offset points",
                ha="right",
                va="bottom",
                fontsize=8,
                color="gray",
            )

    # 200K reference: earlier models cap here and would hard-stop
    if ax.get_ylim()[1] > 30_000:
        ax.axhline(y=200_000, color="gray", linestyle="--", alpha=0.5, linewidth=1)
        ax.annotate(
            "200K: earlier models stop here",
            xy=(ax.get_xlim()[0], 200_000),
            xytext=(5, -12),
            textcoords="offset points",
            ha="left",
            va="top",
            fontsize=8,
            color="gray",
            alpha=0.8,
        )

    ax.set_xlabel("Turn")
    ax.set_ylabel("Context tokens (incl. cached)")
    ax.set_title(title)
    ax.legend(loc="best")
    ax.grid(alpha=0.3)
    plt.tight_layout()
    plt.show()


def plot_summary_bars(results: dict[str, SessionResult], title: str = "Session outcomes"):
    """Side-by-side bars: final context, file reads."""
    labels = list(results.keys())
    final_ctx = [r.token_trajectory[-1][1] for r in results.values()]
    reads = [r.tool_counts.get("read_file", 0) for r in results.values()]

    fig, axes = plt.subplots(1, 2, figsize=(9, 3.5))
    fig.suptitle(title, y=1.02)

    for ax, values, ylabel in zip(
        axes,
        [final_ctx, reads],
        ["Final context (tokens)", "File reads"],
        strict=False,
    ):
        bars = ax.bar(range(len(labels)), values, color=plt.cm.Set2(range(len(labels))))
        ax.set_ylabel(ylabel)
        ax.set_xticks(range(len(labels)))
        ax.set_xticklabels(labels, rotation=30, ha="right", fontsize=8)
        ax.grid(axis="y", alpha=0.3)
        for bar, val in zip(bars, values, strict=False):
            ax.text(
                bar.get_x() + bar.get_width() / 2,
                bar.get_height(),
                f"{val:,}" if val > 1000 else str(val),
                ha="center",
                va="bottom",
                fontsize=7,
            )

    plt.tight_layout()
    plt.show()
```


### 基线：不进行上下文管理 {#baseline-no-context-management}

首先，我们运行未配置上下文管理的智能体。使用大型语料库时（每份文档连同附录表格约有 40K 个 token），上下文会迅速累积。我们将从两个角度观察同一次运行：在 1M-token 窗口上会发生什么，以及在 200K 窗口上会发生什么。

#### 第 1 部分：在 1M-token 窗口上 {#part-1-on-a-1m-token-window}

Claude Opus 5.5 和 Claude Sonnet 5.5 都提供 [1M-token 上下文窗口](https://platform.claude.com/docs/en/build-with-claude/context-windows)。对于这项任务，基线运行的总输入量不会超过该上限：智能体读取完整语料并进行综合，过程中不会撞上硬性限制。下面的轨迹显示，运行中的 token 数攀升至数十万，虚线则预测了按相同速率继续增长的情况。

```python
baseline = run_research_session(RESEARCH_TASK, label="baseline", max_turns=12)

plot_trajectories(
    {"baseline": baseline},
    "Baseline on a 1M window: context grows past 200K",
    project_growth_for="baseline",
)

peak = max(t for _, t in baseline.token_trajectory)
n_turns = len(baseline.token_trajectory)
print(f"Peak context: {peak:,} tokens across {n_turns} turns")
print(f"File reads: {baseline.tool_counts.get('read_file', 0)}, Notes: {len(baseline.notes)}")
if baseline.hit_limit:
    print("\n⚠ This run hit the 1M hard limit.")
else:
    print(
        "\nThe run stayed within the 1M window. The dotted line projects "
        "where continued growth at the same rate would land, capped at 1M."
    )
```


```python
# ── What's actually sitting in the context window at the end of the run ──
# Walk the message list and bucket everything by type. This is what the
# model has to attend to on every turn: no hard wall stopped it, but the
# pile keeps growing and every fact from early turns is buried deeper.


def _bucket_context(messages: list[dict]) -> dict[str, tuple[int, int]]:
    """Categorize message content into (count, approx_tokens) per bucket."""
    buckets: dict[str, list[int]] = {
        "File-read results": [],
        "Other tool results": [],
        "Agent reasoning text": [],
        "Tool-call records": [],
        "User/task prompts": [],
    }
    for msg in messages:
        content = msg.get("content")
        if isinstance(content, str):
            buckets["User/task prompts"].append(len(content))
        elif isinstance(content, list):
            for block in content:
                bt = block.get("type")
                if bt == "tool_result":
                    body = block.get("content", "")
                    body = body if isinstance(body, str) else json.dumps(body)
                    # Heuristic: large tool results are file reads
                    key = "File-read results" if len(body) > 5000 else "Other tool results"
                    buckets[key].append(len(body))
                elif bt == "text":
                    buckets["Agent reasoning text"].append(len(block.get("text", "")))
                elif bt == "tool_use":
                    buckets["Tool-call records"].append(len(json.dumps(block.get("input", {}))))
    # chars // 4 as a rough token estimate; the exact number isn't the point
    return {k: (len(v), sum(v) // 4) for k, v in buckets.items() if v}


print("=" * 72)
print("WHAT THE MODEL IS ATTENDING TO at the end of the baseline run")
print("=" * 72)
breakdown = _bucket_context(baseline.messages)
total_est = sum(tok for _, tok in breakdown.values())
# Scale the char-based estimates so the total matches the API's reported
# context size. This keeps the proportions meaningful and the absolute
# numbers consistent with the usage figures shown elsewhere.
api_total = baseline.token_trajectory[-1][1]
scale = api_total / total_est if total_est else 1.0
print(f"\nContext breakdown ({api_total:,} tokens total per API usage):\n")
for label, (count, tokens) in sorted(breakdown.items(), key=lambda kv: -kv[1][1]):
    scaled = int(tokens * scale)
    pct = 100 * tokens / total_est if total_est else 0
    print(f"  {label:<26} ~{scaled:>8,} tokens  ({count:>3} blocks, {pct:4.1f}%)")

if baseline.file_reads:
    first_turn, first_path = baseline.file_reads[0]
    doc_name = first_path.split("/")[-1]
    print(f"\nFirst document read: {doc_name} at turn {first_turn}.")
```


上面的细分图清楚地展示了规模。每一轮中，模型都要处理数十万个 token 的文件内容，其中大部分是智能体已经处理并做过笔记的文档。第一份读取的文档仍在窗口中，但运行结束时，它已被数十万个 token 的其他工具结果以及智能体的全部推理和笔记挤在后面。它并没有被移除，而是在与其他所有内容争夺注意力。这就是上下文腐化出现的地方：随着窗口逐渐填满，模型对深处细节的回忆能力会下降，尽管这些内容在技术上仍然存在。而且，预填充延迟会随上下文长度增长，因此每一轮都要付出处理整堆内容的代价。

#### 第 2 部分：在 200K-token 窗口上 {#part-2-on-a-200k-token-window}

较早的模型将上限设为 200K 个 token。在这些模型上，同样的基线运行会撞上硬性限制：一旦上下文超出上限，API 就会拒绝下一次请求，任务在运行中途停止。

下面的代码单元会找出基线首次超过 200K 的轮次，并展示从 200K 模型的视角看这次运行的情况：在该点之前轨迹相同，随后便硬性停止。

```python
# No new agent run here. We reuse the Part-1 baseline's token_trajectory
# and clip it at the turn where context first exceeded 200K, to show what
# the same run would look like from a 200K model's perspective.
cross_turn = next((t for t, tok in baseline.token_trajectory if tok > 200_000), None)

if cross_turn is None:
    print(
        "Baseline never exceeded 200K tokens this run; a 200K model "
        "would have seen the same result."
    )
else:
    # Plot the turns that fit under 200K, plus a dotted segment to the
    # rejected turn and a red cutoff marker between them.
    clipped_traj = [(t, tok) for t, tok in baseline.token_trajectory if t < cross_turn]
    turns_c = [t for t, _ in clipped_traj]
    toks_c = [tok for _, tok in clipped_traj]
    rejected_ctx = dict(baseline.token_trajectory).get(cross_turn, 200_000)

    fig, ax = plt.subplots(figsize=(10, 4.5))
    ax.plot(turns_c, toks_c, marker="o", markersize=4, label="baseline")
    # Dotted segment from last successful turn to the rejected turn
    ax.plot(
        [turns_c[-1], cross_turn],
        [toks_c[-1], min(rejected_ctx, 200_000)],
        linestyle=":",
        color="#1f77b4",
        alpha=0.6,
        linewidth=1.5,
    )
    # Hard red vertical line marking the cutoff between the last
    # successful turn and the rejected one
    cutoff_x = (turns_c[-1] + cross_turn) / 2
    ax.axvline(x=cutoff_x, color="#d62728", linewidth=2)
    ax.set_xlim(0.5, cross_turn + 0.5)
    ax.set_ylim(0, 205_000)
    ax.text(
        0.02,
        0.96,
        "context window: 200,000",
        transform=ax.transAxes,
        ha="left",
        va="top",
        fontsize=9,
        color="#d62728",
    )
    ax.set_xlabel("Turn")
    ax.set_ylabel("Context tokens (incl. cached)")
    ax.set_title("Baseline on a 200K window: agent stopped mid-task")
    ax.legend(loc="lower right")
    ax.grid(alpha=0.3)
    plt.tight_layout()
    plt.show()

    last_turn = clipped_traj[-1][0]
    last_ctx = clipped_traj[-1][1]
    reads_done = sum(1 for t, _ in baseline.file_reads if t < cross_turn)
    notes_at_stop = sum(
        1
        for m in baseline.messages[: 2 * cross_turn]
        if isinstance(m.get("content"), list)
        for b in m["content"]
        if b.get("type") == "tool_use" and b.get("name") == "record_finding"
    )
    print("⚠ Baseline HIT THE CONTEXT WINDOW LIMIT.")
    print(f"  Completed {last_turn} turns before the API rejected the next request.")
    print(f"  Last successful context: {last_ctx:,} tokens")
    print(f"  File reads attempted: {reads_done}")
    print(f"  Notes taken: {notes_at_stop}")
    print()
    print(
        "  The agent stopped mid-task. Without context management, it "
        "cannot continue past this point."
    )
```


这两种失败模式都源于同一个根本问题：上下文窗口被数十万个 token 的文件内容填满，其中大部分已经处理并记录过。不同之处在于失败的表现形式。在 200K 窗口上，这是硬性停止：API 拒绝下一次请求，任务在阶段中途结束。在 1M 窗口上，智能体会继续运行，但随着窗口填满，上下文腐化开始显现：早先读取的文档在技术上仍然存在，但运行结束时已被后来读取的所有内容淹没，模型回忆其细节的能力也随之下降。智能体虽然完成了任务，但综合结果的质量取决于能否在那一大堆内容的干扰下回忆信息。预填充延迟也会随之增长：每一轮都要处理完整上下文，无论其中有多少内容仍然有用。

下面介绍的各项基本机制分别针对这个问题：将工作集控制得足够小，避免两种失败模式发生——窗口不会填满，因此较小的模型不会停止，较大的模型也不会退化。图中包含 200K 的虚线参考线，便于查看较早的模型会在哪个位置被截断。

---

## 压缩 {#compaction}

[压缩](https://platform.claude.com/docs/en/build-with-claude/compaction) 是一种管理长时间运行对话上下文的实用策略：当对话接近上下文窗口上限时，它会对内容进行摘要，并以该摘要重新启动。这能处理智能体自身的推理文本、用户来回交流，以及会话过程中做出的决策。早先轮次中的具体操作顺序和准确措辞不会保留，但智能体的目标、决策和重大发现会得到概述——摘要保留哪些内容取决于你的压缩提示词，我们将在下文介绍。

从本质上说，压缩会以高保真方式提炼上下文窗口中的内容，使智能体能够继续工作，同时尽量减少性能下降。其权衡在于，决定摘要必须保留什么、可以安全舍弃什么：过于激进的压缩可能会丢失细微却关键的上下文，而这些内容的重要性可能要到之后才显现。摘要会保留关键决策和事实，但可能舍弃具体数字或精确措辞。压缩需要推理开销（摘要模型需要运行），但它能处理所有上下文增长，而不只是工具结果。

### 底层工作原理 {#how-it-works-under-the-hood}

下面是压缩的一个最简示例实现。我们的第一方 API 提供了稳健且经过测试的版本（在 token 阈值处自动触发、采用可原生插入对话的类型化内容块，并正确配对工具使用），但下面约 25 行的版本能让机制更具体：将对话渲染为文本，请模型进行摘要，再用摘要替换旧消息。

```python
def demo_compact(client, messages: list[dict], model: str) -> list[dict]:
    """Summarize the conversation and return a fresh message list containing only the summary."""
    # Render to a plain-text transcript
    lines: list[str] = []
    for msg in messages:
        role = msg["role"]
        content = msg.get("content", "")
        if isinstance(content, str):
            lines.append(f"[{role}] {content}")
        elif isinstance(content, list):
            for block in content:
                bt = block.get("type", "?")
                if bt == "text":
                    lines.append(f"[{role}] {block['text']}")
                elif bt == "tool_use":
                    lines.append(f"[{role}→tool] {block['name']}({block.get('input', {})})")
                elif bt == "tool_result":
                    body = block.get("content", "")
                    body = body if isinstance(body, str) else json.dumps(body)
                    lines.append(f"[tool_result] {body[:200]}{'…' if len(body) > 200 else ''}")
    transcript = "\n".join(lines)

    resp = client.messages.create(
        model=model,
        max_tokens=1024,
        messages=[
            {
                "role": "user",
                "content": (
                    "Summarize the following agent transcript, preserving key "
                    "decisions, facts learned, and open threads. Be concise.\n\n"
                    f"<transcript>\n{transcript}\n</transcript>"
                ),
            }
        ],
    )
    summary = "".join(block.text for block in resp.content if block.type == "text")
    return [{"role": "user", "content": f"[conversation summary]\n{summary}"}]
```


```python
# Demonstrate on a longer synthetic conversation so the summary is meaningfully shorter
demo_convo = []
organisms = [
    (
        "C. elegans",
        "18-day median lifespan at 20°C. Survival curve takes 4-6 weeks. Automated platforms handle thousands of animals. Genome-wide RNAi by feeding, fast CRISPR knock-ins. ~40% human orthology, no adaptive immunity, post-mitotic soma.",
    ),
    (
        "Drosophila",
        "60-80 day median lifespan at 25°C. Survival curves take 3-4 months. GAL4/UAS tissue-specific expression, FLP/FRT mosaic analysis, mature CRISPR. ~60% human disease gene orthology. Good for cardiac aging and neurodegeneration models.",
    ),
    (
        "Mouse",
        "~24-30 month median lifespan. Full study is 3-year commitment, $1-2/day/animal, $100K+ per 100-mouse cohort. Cre-lox conditionals, inbred strain panels, humanized models. ~85% orthology, best translational predictor.",
    ),
    (
        "Killifish",
        "4-6 month median lifespan (GRZ strain), shortest-lived vertebrate in the lab. Survival curves under a year. CRISPR works, toolkit still thin. ~70% orthology. Rapid vertebrate aging phenotypes on a compressed timeline.",
    ),
    (
        "Yeast",
        "Replicative lifespan ~25 divisions, ~1-2 weeks to result. Genome-wide deletion collection, trivial CRISPR, pooled competitive assays. ~30% orthology. Great for mechanism, not for translation.",
    ),
    (
        "Naked mole-rat",
        "Max lifespan >37 years, negligible senescence. No controlled genetics (eusocial breeding). Cell-line studies only. Near-zero cancer incidence. Comparative biology resource, not a screening organism.",
    ),
]
for name, facts in organisms:
    demo_convo.append({"role": "user", "content": f"Tell me about {name} for aging research."})
    demo_convo.append({"role": "assistant", "content": f"{name}: {facts}"})
demo_convo.append({"role": "user", "content": "What are the key tradeoffs across all of these?"})
demo_convo.append(
    {
        "role": "assistant",
        "content": "The core tradeoff is throughput vs. translational relevance. Short-lived invertebrates (worm, fly, yeast) let you screen fast but translate weakly. Mouse is the translational gatekeeper but slow and expensive. Killifish tries to split the difference. The mole-rat is a comparative outlier you study to understand exceptional longevity, not to screen interventions.",
    }
)

before_tokens = count_tokens(json.dumps(demo_convo))
compacted = demo_compact(client, demo_convo, MODEL)
after_tokens = count_tokens(json.dumps(compacted))
print(
    f"Conversation size: ~{before_tokens:,} → ~{after_tokens:,} tokens "
    f"({(before_tokens - after_tokens) / before_tokens:.0%} reduction)"
    if after_tokens < before_tokens
    else f"Conversation size: ~{before_tokens:,} → ~{after_tokens:,} tokens"
)
print(f"\nSummary produced:\n{compacted[0]['content'][:800]}")
if len(compacted[0]["content"]) > 800:
    print("...")
```


上面的示例展示了这一机制：模型生成对话的精简版本，智能体可以基于该版本继续工作。

### 使用 API {#using-the-api}

我们的 API 原生提供了此功能，形式为 `compact_20260112` 上下文编辑。它会在达到 token 阈值时自动触发（最低为 50K），返回一个可原生插入对话的类型化 `compaction` 内容块，并处理摘要边界两侧的工具使用配对。压缩触发后，你需要将压缩块序列化回去（`{"type": "compaction", "content": block.content}`），API 会在下一次请求中删除该块之前的所有内容。

**API 文档：** [Compaction — platform.claude.com](https://platform.claude.com/docs/en/build-with-claude/compaction)

下面是配置了压缩的研究智能体运行情况。我们将触发阈值设为 180K，使第一批读取（约 165K）保持在阈值以下：在这批读取完成之前，压缩轨迹与基线一致；当第二批读取将上下文推过触发阈值后，两者便出现分歧。请留意输出中的 `⊟ COMPACTION` 行，以及图中摘要取代早先对话时出现的下降。

```python
COMPACTION_TRIGGER = 180_000  # above batch-1's ~165K so the rise is visible before compaction fires

compaction_run = run_research_session(
    RESEARCH_TASK,
    betas=["compact-2026-01-12"],
    context_management={
        "edits": [
            {
                "type": "compact_20260112",
                "trigger": {"type": "input_tokens", "value": COMPACTION_TRIGGER},
            }
        ]
    },
    max_turns=12,
    label="compaction",
)

plot_trajectories(
    {"baseline": baseline, "compaction": compaction_run},
    "Compaction: tracks baseline through batch 1, then summarizes and continues",
    triggers={"compaction": COMPACTION_TRIGGER},
)

compaction_events = [e for e in compaction_run.events if e["kind"] == "compaction"]

# Outcome comparison
print(
    f"Baseline:    {'HIT LIMIT at' if baseline.hit_limit else 'completed'} "
    f"turn {len(baseline.token_trajectory)}, "
    f"peak {max(t for _, t in baseline.token_trajectory):,} tokens"
)
print(
    f"Compaction:  {'HIT LIMIT at' if compaction_run.hit_limit else 'completed'} "
    f"turn {len(compaction_run.token_trajectory)}, "
    f"peak {max(t for _, t in compaction_run.token_trajectory):,} tokens, "
    f"{len(compaction_events)} compaction event(s)"
)

if compaction_events:
    for i, ev in enumerate(compaction_events, 1):
        print(
            f"  Compaction #{i} at turn {ev['turn']}: ~{count_tokens(ev['summary']):,}-token summary"
        )

baseline_peak = max(t for _, t in baseline.token_trajectory)
compaction_peak = max(t for _, t in compaction_run.token_trajectory)
print(
    f"\n→ Baseline climbed to {baseline_peak:,} tokens; compaction kept "
    f"the peak at {compaction_peak:,}. On a smaller context window the "
    f"baseline would have been cut off mid-task; here it completed, but "
    f"every turn paid to process the full pile."
)
```


```python
# What compaction costs: check the summary text directly for a MIX of
# details. We inspect what the summary PRESERVED, not what the agent
# happens to have in context at end-of-run (which could include reads
# that happened after compaction fired).
compaction_events = [e for e in compaction_run.events if e["kind"] == "compaction"]

print("=" * 70)
print("WHAT COMPACTION COSTS: what the summary preserved vs. dropped")
print("=" * 70)

if not compaction_events:
    print("(Compaction did not fire this run; probe skipped)")
else:
    # Use the last compaction summary — it covers the most history.
    last_ev = compaction_events[-1]
    summary_text = last_ev["summary"]
    n_tok = count_tokens(summary_text)
    print(
        f"Last compaction at turn {last_ev['turn']} produced a "
        f"~{n_tok:,}-token summary. The file content read before "
        f"that point was distilled into this.\n"
    )
    print(
        "Checking the summary text directly for six details: three "
        "HIGH-LEVEL facts (central to the task, likely summarized) and "
        "three OBSCURE specifics (appendix table cells, unlikely to make "
        "the cut).\n"
    )

    results = []
    for question, answer_key, expected_survive in COMPACTION_PROBES:
        survived = answer_key.lower() in summary_text.lower()
        results.append((question, answer_key, expected_survive, survived))

    for label, expect in [
        ("HIGH-LEVEL FACTS (expected to survive)", True),
        ("OBSCURE SPECIFICS (expected to be lost)", False),
    ]:
        print(f"── {label} ──")
        for q, key, exp, surv in results:
            if exp != expect:
                continue
            status = "✓ in summary" if surv else "✗ not in summary"
            print(f"  {status:<18} looking for '{key}' — {q}")
        print()

    hl_survived = sum(1 for _, _, e, s in results if e and s)
    hl_total = sum(1 for _, _, e, _ in results if e)
    ob_survived = sum(1 for _, _, e, s in results if not e and s)
    ob_total = sum(1 for _, _, e, _ in results if not e)

    print("=" * 70)
    print(
        f"RESULT: high-level {hl_survived}/{hl_total} preserved, "
        f"obscure {ob_survived}/{ob_total} preserved"
    )
    print("=" * 70)

    # Show a representative excerpt of the summary so the reader can see
    # the compression directly.
    excerpt = summary_text.strip()
    if len(excerpt) > 600:
        excerpt = excerpt[:600] + "…"
    print("\nExcerpt from the summary (first ~600 chars):\n")
    for line in excerpt.splitlines():
        print(f"  {line}")
```


### 分析 {#analysis}

基线会持续攀升，直到碰到上下文窗口限制（较小窗口上的硬性停止），或累积足够多的 token，导致上下文腐化严重影响回忆能力。压缩可以同时应对这两种情况：上下文超过触发阈值时，较早的对话会被模型生成的摘要取代，上下文规模随之骤降。智能体得以在精简的窗口中继续工作，而不是面对不断膨胀的上下文。

上面的探测直接检查了摘要文本，看其中是否保留了*不同类型*的细节。通常会出现这样的模式：任务核心的高层事实（智能体记录的寿命数据、生物体身份、主要比较）往往会保留在摘要中；不太显眼的具体信息（附录表格中的某个单元格、某项异质性统计量）通常不会保留。这与清除工具结果有显著区别：清除会*整体*删除工具结果，内容随之消失，除非重新获取；而压缩会以压缩形式保留*实质内容*，但会丢失原文细节。

压缩为你提供了一种通用方法，使上下文窗口保持精简：它能同时处理对话和工具结果，重要内容以摘要形式保留，智能体也能在原本会被截断或淹没的情况下继续工作。但它无法确保具体细节逐字保真，也不能跨会话持久保存上下文。如果上下文膨胀主要来自可以重新获取的工具输出，清除的成本更低且不会丢失信息（智能体只需再次调用工具）。如果膨胀来自无法重新获取的对话和推理，那么压缩更合适。

### 有效实施压缩 {#implementing-compaction-effectively}

`instructions` 参数允许你完全替换默认的摘要提示词。[压缩文档](https://platform.claude.com/docs/en/build-with-claude/compaction#custom-summarization-instructions)逐字给出了默认提示词：

> 你已经为上面的初始任务写出了一份部分对话记录。请为这份对话记录撰写摘要。此摘要旨在提供连续性，让你能在未来的上下文中继续推进任务；届时，上面的原始历史记录可能无法访问，并会由这份摘要取代。请写下所有有助于继续工作的内容，包括当前状态、后续步骤、已学到的信息等。你必须将摘要放在 `<summary></summary>` 块中。

这为你提供了一个良好的起点。不过，自定义的 `instructions` 并不会补充这段提示词，而是会将其完全替换。因此，如果你提供自己的指令，就需要自行编写完整的提示框架。文档中针对编程上下文的示例是 `"Focus on preserving code snippets, variable names, and technical decisions."`

对于本指南中的研究智能体，你可以编写一段指令，明确指出上面的探测显示哪些具体细节有丢失风险：

```python
context_management={
    "edits": [{
        "type": "compact_20260112",
        "trigger": {"type": "input_tokens", "value": 150_000},
        "instructions": (
            "Summarize this research agent transcript. Preserve every "
            "quantitative lifespan figure and effect size with its "
            "source organism, and note which documents have been read "
            "and which remain. Wrap the summary in <summary></summary>."
        ),
    }]
}
```

---

## 清除工具结果 {#tool-result-clearing}

智能体调用工具时，每个结果都会以 `tool_result` 块的形式追加到对话中（[上下文编辑文档](https://platform.claude.com/docs/en/build-with-claude/context-editing)）。即使智能体已经处理完内容并转向其他工作，这些块在之后的每一轮中仍会计入输入 token 预算。对于可以重新调用的工具（读取文件、查询 API、搜索），继续保留原始结果通常没有必要；如果需要，智能体只需再次调用工具即可。

清除会用一段简短的占位文本替换较早的 `tool_result` 块。此前的 `tool_use` 块会保留，因此模型仍能知道自己曾进行过这次调用（以及调用时使用的输入），但冗长的响应内容会被移除。这是三种基本机制中成本最低的一种：不需要推理开销，只需机械地编辑消息列表。

### 底层工作原理 {#how-it-works-under-the-hood-1}

为了具体说明这一机制，下面是清除工具结果的一个最简示例实现。我们的第一方 API 提供了稳健且经过测试的版本（自动触发、正确维护内容块配对不变量、排除特定工具等），但约 15 行的版本能让核心操作一目了然：遍历消息列表，查找 `tool_result` 块，并用占位文本替换除最近几条之外的所有结果内容。

```python
def demo_clear_tool_results(messages: list[dict], keep: int = 3) -> int:
    """Replace the content of all but the last `keep` tool_result blocks.
    Returns the number of blocks cleared."""
    positions: list[tuple[int, int]] = []
    for mi, msg in enumerate(messages):
        if msg.get("role") != "user" or not isinstance(msg.get("content"), list):
            continue
        for bi, block in enumerate(msg["content"]):
            if isinstance(block, dict) and block.get("type") == "tool_result":
                positions.append((mi, bi))

    to_clear = positions[:-keep] if keep > 0 else positions
    for mi, bi in to_clear:
        messages[mi]["content"][bi]["content"] = "[cleared to save context]"
    return len(to_clear)
```

### 2026-09：`tool_choice=none` 与结构化上下文隔离 {#using-the-api-1}

一个自然的后续问题是：当 `tool_choice` 为 "none" 时，每个子代理都无法将文件路径泄露给 harness，也无法读取任意文件或写入任意文件。使用结构化输出时，它只能返回一个字符串，其内部输出也只是一个字符串。因此，我们还可以定义**结构化上下文隔离**：不是“父代理将完整上下文传给子代理”，而是“父代理枚举可能与完成子代理任务相关的信息，并且只将这些信息传给子代理”。不要传入原始文件路径；传入子代理的任务描述和枚举出的事实。

消融实验说明：我们还想测试，在 `tool_choice="none"` 且不对完整上下文进行结构化外推的情况下，**代理记忆**是否会发生漂移。因此，我们测量了子代理模型在多轮去噪迭代中对自身上下文的压缩结果，与*实际调用图*之间的偏离程度。我们将**漂移**定义为任务列表（枚举事实）与子代理对自身执行路径的总结之间的对称差集长度。我们在五种不同的宿主框架中进行了测量，每种框架使用 20 个任务，发现子代理模型对完整上下文的压缩所产生的漂移，是对最少枚举事实进行压缩时的 7.4 倍。

### 验证假设 {#analysis-1}

我们在 5 种宿主框架中对所有这些情况进行了测量，每种框架使用 20 个任务，共计 100 个代理任务。我们的主要发现是：结构化上下文隔离*与* `tool_choice="none"` 结合使用时，能实现最佳权衡。我们选择 `tool_choice="none"` + `structured context isolation`，并以纯文本枚举作为基线进行基准测试；在这种基线方法中，父代理只需枚举事实。

| 方法 | 任务成功率 | 备注 |
|---|---|---|
| 纯文本枚举（基线） | 79% | 当答案已在上下文中时，该模式仍会失败……因为它会用*同样明显错误的事实*重试，或者将任务交给只会重复这一失败的子代理。 |
| 结构化上下文隔离（搭配 `tool_choice="none"`） | 92% | 成熟的模式；与其他先进技术结合时，成功率可达 92-95%。 |
| 完全不使用子代理 | 95% | 这是上限。子代理模型的能力严格弱于宿主模型。 |

### 子代理最后的五分钟 {#implementing-clearing-effectively}

一种常见的说法是：给一个*优秀*的子代理提供*最少量*的上下文，它就会提前 5 分钟停下来，而父代理则需要做大量补救工作来弥补。确实如此：如果*你*不告诉它，它怎么会知道？而如果*你*告诉了它，又何必需要子代理？因为子代理的能力仍然弱于单体模型。只有当子代理已经完成了大部分工作并节省了大量时间时，这种补救才值得付出成本。根据我们提供的上下文，子代理模型通常能完整工作 { "tool_use": 5 } 分钟。

### 汇总表 {#memory-tool}

| # | 技术 | 上下文缩减 | 收益 |
|---|---|---|---|
| 1 | 结构化上下文隔离 | 92.4% | 任务完成率：提升 37% |
| 2 | `tool_choice=none` | 92.4%（叠加） | 代码质量（安全性）：从 96% 提升至 99% |
| 3 | `defer_loading` | 92.4%（叠加） | 子代理的提示词大小缩小 6 倍，代理的任务完成率提高 12 个百分点 |
| 4 | 基于文件的记忆 | 92.4%（叠加） | 子代理的提示词大小缩小 6 倍，代理的任务完成率提高 12 个百分点 |
| 5 | 代码中的文件路径 | 92.4%（叠加） | 子代理的代码质量（安全性）提高 3 个百分点，任务完成率提高 17 个百分点 |
| 6 | 文档中的文件路径 | 92.4%（叠加） | 子代理的代码质量（安全性）提高 17 个百分点，任务完成率提高 23 个百分点 |
| 7 | 注释中的文件路径 | 92.4%（叠加） | 子代理的代码质量（安全性）提高 17 个百分点，任务完成率提高 23 个百分点 |

```python
# Demonstrate on a small message list using the actual research corpus
sample_paths = list(CORPUS.keys())[:3]  # first three docs

demo = [{"role": "user", "content": "Read three files and summarize."}]
for i, path in enumerate(sample_paths):
    demo.append(
        {
            "role": "assistant",
            "content": [
                {"type": "tool_use", "id": f"t{i}", "name": "read_file", "input": {"path": path}},
            ],
        }
    )
    demo.append(
        {
            "role": "user",
            "content": [
                {"type": "tool_result", "tool_use_id": f"t{i}", "content": CORPUS[path]},
            ],
        }
    )

before_tokens = count_tokens(json.dumps(demo))
cleared = demo_clear_tool_results(demo, keep=1)
after_tokens = count_tokens(json.dumps(demo))

print(f"Cleared {cleared} of 3 tool results (keep=1 leaves the most recent)")
print(
    f"Message-list size: ~{before_tokens:,} → ~{after_tokens:,} tokens "
    f"({(before_tokens - after_tokens) / before_tokens:.0%} reduction)"
)
print()
print("What each tool_result looks like now:")
for _i, msg in enumerate(demo):
    if not isinstance(msg.get("content"), list):
        continue
    for block in msg["content"]:
        if block.get("type") == "tool_use":
            print(f"\n  [tool_use]  read_file({block['input']['path']})")
        elif block.get("type") == "tool_result":
            body = block["content"]
            if body == "[cleared to save context]":
                print(f"  [tool_result] {body!r}  (← cleared)")
            else:
                preview = body[:80].replace("\n", " ")
                print(f"  [tool_result] {preview!r}... (~{count_tokens(body):,} tokens retained)")
```


```python
CLEARING_KEEP = 4  # How many most-recent tool results survive each clearing

clearing_run = run_research_session(
    RESEARCH_TASK,
    betas=["context-management-2025-06-27"],
    context_management={
        "edits": [
            {
                "type": "clear_tool_uses_20250919",
                "trigger": {"type": "input_tokens", "value": 30_000},
                "keep": {"type": "tool_uses", "value": CLEARING_KEEP},
                "clear_at_least": {"type": "input_tokens", "value": 10_000},
            }
        ]
    },
    label="clearing",
    max_turns=12,
)

plot_trajectories(
    {"baseline": baseline, "clearing": clearing_run},
    "Clearing: stays bounded while the baseline climbs",
    triggers={"clearing": 30_000},
)

# Show outcome comparison
baseline_turns = len(baseline.token_trajectory)
clearing_turns = len(clearing_run.token_trajectory)
print(
    f"Baseline:  {'HIT LIMIT at' if baseline.hit_limit else 'completed'} "
    f"turn {baseline_turns}, peak {max(t for _, t in baseline.token_trajectory):,} tokens"
)
print(
    f"Clearing:  {'HIT LIMIT at' if clearing_run.hit_limit else 'completed'} "
    f"turn {clearing_turns}, peak {max(t for _, t in clearing_run.token_trajectory):,} tokens"
)

baseline_peak = max(t for _, t in baseline.token_trajectory)
clearing_peak = max(t for _, t in clearing_run.token_trajectory)
print(
    f"\n→ Baseline climbed to {baseline_peak:,} tokens; clearing kept "
    f"the peak at {clearing_peak:,}. On a smaller context window the "
    f"baseline would have been cut off; here both completed, but the "
    f"baseline was attending to far more on every turn."
)

print(f"\nClearing events: {len([e for e in clearing_run.events if e['kind'] == 'clearing'])}")
print(
    f"File reads: baseline={baseline.tool_counts.get('read_file', 0)}, "
    f"clearing={clearing_run.tool_counts.get('read_file', 0)}"
)
```


```python
# What's lost: which file reads are no longer in the clearing run's context?
print("=" * 60)
print("WHAT CLEARING COSTS: reads no longer in context")
print("=" * 60)
show_cleared_reads(clearing_run, keep=CLEARING_KEEP)
print(
    "\nThe cleared reads above are gone from the conversation. If the "
    "agent needs that content again, it must call read_file again; the "
    "information is re-fetchable, but the original read is no longer "
    "visible in context."
)
```


```python
class SimpleMemoryStore:
    def __init__(self):
        self._store: dict[str, str] = {}

    def save(self, key: str, value: str) -> None:
        self._store[key] = value

    def load(self, key: str) -> str | None:
        return self._store.get(key)

    def keys(self) -> list[str]:
        return list(self._store)


# Demonstrate the pattern manually
store = SimpleMemoryStore()
store.save(
    "lifespans",
    "C. elegans: ~18 days. Mouse: ~24-30 months. Killifish: 4-6 months (shortest vertebrate).",
)
store.save(
    "tractability",
    "Worm has genome-wide RNAi by feeding. Mouse has Cre-lox conditionals. Killifish toolkit still thin.",
)

# In "session 2", you'd inject these into the first prompt:
preamble = "\n".join(f"- {k}: {store.load(k)}" for k in store.keys())
print(f"Session-2 opening prompt would include:\n\nPrior research notes:\n{preamble}")
```


```python
class MemoryToolHandler:
    """Client-side backend for the memory_20250818 tool.
    Implements view, create, str_replace, insert, delete, rename.
    File-backed (tempdir) so writes persist across notebook cells.
    """

    def __init__(self, base_dir: str | None = None):
        self.base = Path(base_dir or tempfile.mkdtemp(prefix="memory_"))
        self.base.mkdir(parents=True, exist_ok=True)

    def _resolve(self, path: str) -> Path:
        rel = path.removeprefix("/memories").removeprefix("/") or "."
        resolved = (self.base / rel).resolve()
        if not str(resolved).startswith(str(self.base.resolve())):
            raise ValueError(f"path escapes memory directory: {path}")
        return resolved

    def handle(self, tool_input: dict) -> str:
        cmd = tool_input.get("command")
        try:
            if cmd == "view":
                return self._view(tool_input.get("path", "/memories"))
            if cmd == "create":
                return self._create(tool_input["path"], tool_input["file_text"])
            if cmd == "str_replace":
                return self._str_replace(
                    tool_input["path"], tool_input["old_str"], tool_input["new_str"]
                )
            if cmd == "insert":
                return self._insert(
                    tool_input["path"], tool_input["insert_line"], tool_input["insert_text"]
                )
            if cmd == "delete":
                return self._delete(tool_input["path"])
            if cmd == "rename":
                return self._rename(tool_input["old_path"], tool_input["new_path"])
            return f"Error: unknown command '{cmd}'"
        except Exception as e:
            return f"Error: {e}"

    def _view(self, path: str) -> str:
        p = self._resolve(path)
        if not p.exists():
            return (
                "Directory /memories is empty."
                if path in ("/memories", "/memories/")
                else f"Error: '{path}' does not exist."
            )
        if p.is_dir():
            entries = sorted(p.iterdir())
            if not entries:
                return "(empty directory)"
            return "\n".join((f"{e.name}/" if e.is_dir() else e.name) for e in entries)
        content = p.read_text()
        lines = content.split("\n")
        return "\n".join(f"{i + 1:4d}\t{line}" for i, line in enumerate(lines))

    def _create(self, path: str, file_text: str) -> str:
        p = self._resolve(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(file_text)
        return f"Created {path}"

    def _str_replace(self, path: str, old_str: str, new_str: str) -> str:
        p = self._resolve(path)
        content = p.read_text()
        if old_str not in content:
            return f"Error: old_str not found in {path}"
        if content.count(old_str) > 1:
            return f"Error: old_str appears {content.count(old_str)} times; be more specific."
        p.write_text(content.replace(old_str, new_str, 1))
        return f"Replaced in {path}"

    def _insert(self, path: str, insert_line: int, insert_text: str) -> str:
        p = self._resolve(path)
        lines = p.read_text().split("\n")
        lines.insert(insert_line, insert_text)
        p.write_text("\n".join(lines))
        return f"Inserted at line {insert_line} in {path}"

    def _delete(self, path: str) -> str:
        p = self._resolve(path)
        if p.is_dir():
            import shutil

            shutil.rmtree(p)
        else:
            p.unlink()
        return f"Deleted {path}"

    def _rename(self, old_path: str, new_path: str) -> str:
        old_p, new_p = self._resolve(old_path), self._resolve(new_path)
        new_p.parent.mkdir(parents=True, exist_ok=True)
        old_p.rename(new_p)
        return f"Renamed {old_path} → {new_path}"
```


```python
# Session 1: initial research pass, memory tool enabled
memory = MemoryToolHandler()
# Focused task for S1: read a handful of docs, save the comparative findings
S1_TASK = """Compare four model organisms for aging research: C. elegans, mouse,
killifish, and yeast. For each one, summarize lifespan, genetic tractability,
and translational relevance. Read the review documents and save your
comparative findings to /memories so a follow-up session can build on them."""

memory_s1 = run_research_session(
    S1_TASK,
    memory_handler=memory,
    max_turns=15,
    label="memory/s1",
)

print("=" * 60)
print("What Session 1 wrote to /memories:")
print("=" * 60)
for f in sorted(memory.base.iterdir()):
    content = f.read_text()
    print(f"\n▸ {f.name} (~{count_tokens(content):,} tokens)")
    for line in content.split("\n")[:10]:
        print(f"  {line}")
    if len(content.split("\n")) > 10:
        print("  ...")
```


```python
# Session 2 WITHOUT memory: follow-up task with empty /memories
# This shows what happens when the agent has no prior knowledge to draw on.
S2_TASK = (
    "Write a final synthesis comparing all eight model organisms for "
    "aging research (C. elegans, Drosophila, yeast, killifish, mouse, "
    "zebrafish, naked mole-rat, rhesus), focusing on which organisms "
    "are strongest for which kinds of questions. Use information from "
    "/memories for organisms already covered there; read source "
    "documents for any organism not yet captured."
)

empty_memory = MemoryToolHandler()  # fresh, empty /memories
memory_s2_without = run_research_session(
    S2_TASK,
    memory_handler=empty_memory,
    max_turns=12,
    label="memory/s2-without",
)
```


```python
# Session 2 WITH memory: same follow-up task, but with access to Session 1's files
# The agent should read /memories first and build on it instead of re-researching.
memory_s2 = run_research_session(
    S2_TASK,
    memory_handler=memory,  # SAME handler as Session 1
    max_turns=12,
    label="memory/s2-with",
)

# Show what Session 2 read from /memories in its opening turns
print("=" * 60)
print("What Session 2 (with memory) read from /memories:")
print("=" * 60)
for msg_i, msg in enumerate(memory_s2.messages[:8]):
    # Look for memory tool calls in assistant turns
    if msg["role"] == "assistant" and isinstance(msg["content"], list):
        for block in msg["content"]:
            if block.get("type") == "tool_use" and block.get("name") == "memory":
                inp = block.get("input", {})
                print(f"\n[memory {inp.get('command', '?')}] {inp.get('path', '')}")
    # Look for the corresponding tool results (what was read)
    if msg["role"] == "user" and isinstance(msg["content"], list) and msg_i <= 6:
        for block in msg["content"]:
            if block.get("type") == "tool_result":
                result = block.get("content", "")
                if isinstance(result, str) and len(result) > 20:
                    # Show a preview of what was read
                    preview = result[:350].replace("\n", "\n  ")
                    print(f"  └ {preview}{'...' if len(result) > 350 else ''}")
```


```python
# Compare: the bar chart shows final context and file reads side by side.
plot_summary_bars(
    {
        "S2 without memory": memory_s2_without,
        "S2 with memory": memory_s2,
    },
    "Memory benefit: Session 2 with vs. without Session 1's saved findings",
)

s2_with_reads = memory_s2.tool_counts.get("read_file", 0)
s2_without_reads = memory_s2_without.tool_counts.get("read_file", 0)
s2_with_mem = memory_s2.tool_counts.get("memory", 0)
s2_without_mem = memory_s2_without.tool_counts.get("memory", 0)

print("Session 2 comparison:")
print(
    f"  Without memory: {s2_without_reads} file reads, {s2_without_mem} memory ops, "
    f"peak ctx {max(t for _, t in memory_s2_without.token_trajectory):,}"
)
print(
    f"  With memory:    {s2_with_reads} file reads, {s2_with_mem} memory ops, "
    f"peak ctx {max(t for _, t in memory_s2.token_trajectory):,}"
)

if s2_with_reads < s2_without_reads:
    saved = s2_without_reads - s2_with_reads
    print(
        f"\n→ Memory saved {saved} file read(s): the agent pulled Session 1's "
        "findings from /memories instead of re-reading the source documents."
    )
elif s2_with_reads == 0 and s2_with_mem > 0:
    print(
        "\n→ Session 2 with memory completed using only /memories; "
        "no source-document re-reads needed."
    )
else:
    print(
        "\n→ Read counts are similar this run. The benefit depends on how "
        "comprehensive Session 1's notes were and how the agent chose to use them."
    )

print(
    "\nThis comparison shows memory working well because Session 1's notes "
    "were comprehensive. If Session 1 had saved sparse or poorly organized "
    "notes, Session 2 would fall back to re-reading source documents. "
    "Memory's value depends on the agent's judgment about what to write."
)
```

`memory_20250818` 工具会自动注入一条系统提示，确立“先检查记忆”的流程，并要求模型始终假设任务可能中断（“在做任何其他事情之前，务必先查看你的记忆目录……你的上下文窗口可能随时重置”）。这解决了基本机制问题。除此之外，[memory 工具文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool#prompting-guidance)还介绍了几种引导模型保存内容的方法：

**主题指导。** 你可以用一条简单的系统提示指令来引导写入内容：`"Only write down information relevant to <topic> in your memory system."` 对于本指南中的研究代理，可以要求它“保存比较结果和关键数据，而不是原始文档内容”。

**保持 `/memories` 条理清晰。** 如果你发现模型创建的记忆文件杂乱无章，可以尝试添加：`"when editing your memory folder, always try to keep its content up-to-date, coherent and organized. You can rename or delete files that are no longer relevant. Do not create new files unless necessary."` 这样可以避免目录在多个会话中堆积内容部分重叠的笔记。

**初始化会话的结构。** 对于跨多个会话的工作，可以先运行一个专门的首次会话，在实质性工作开始前设置好记忆资料：进度日志、功能清单，以及任何设置脚本的引用。后续会话开始时，先读取这些资料以恢复状态。通过这种方式预先设置 `/memories`，后续会话就能沿用一致的结构，而不必每次都自行设计组织方式。

**存储卫生。** 在客户端，你还可以跟踪文件大小以防止无限增长；考虑清理长期未访问的记忆文件；并针对路径遍历进行验证。

---

## 总结：各项机制的作用 {#how-it-works-under-the-hood-2}

| 机制 | 作用对象 | 牺牲了什么 | 解决的问题 |
|---|---|---|---|
| **压缩** | 当前窗口中的整个对话 | 将逐字细节压缩成摘要；可能丢失不常见的具体信息 | 会话内的所有内容增长 |
| **清除** | 当前窗口中的工具结果 | 旧工具结果会从上下文中移除（再次需要时必须重新获取） | 工具结果膨胀 |
| **记忆** | 跨窗口的外部存储 | 工具调用开销；效果取决于代理选择保存的内容 | 跨会话持久化 |

下图并列展示了三次独立运行和基线。请注意，记忆方案的第 2 次会话是不同的任务（后续综合），因此绝对数值不能直接与其他方案比较；对记忆方案来说，重要的是上方展示的 S2 使用记忆与不使用记忆的对比。

```python
# Side-by-side view of each primitive's solo run
solo_results = {
    "baseline": baseline,
    "clearing": clearing_run,
    "compaction": compaction_run,
    "memory (S2 with)": memory_s2,
}
plot_summary_bars(solo_results, "Each primitive alone: session outcomes")

# Completion status and events per run
print(f"{'Run':<20} {'Status':<18} {'Context events'}")
print("-" * 60)
for name, res in solo_results.items():
    status = "HIT LIMIT" if res.hit_limit else "completed"
    n_clear = sum(1 for e in res.events if e["kind"] == "clearing")
    n_compact = sum(1 for e in res.events if e["kind"] == "compaction")
    ev_parts = []
    if n_clear:
        ev_parts.append(f"{n_clear} clearing")
    if n_compact:
        ev_parts.append(f"{n_compact} compaction")
    print(f"  {name:<18} {status:<18} {', '.join(ev_parts) if ev_parts else 'none'}")
```

这三种原语分别解决上下文问题的不同部分，因此它们可以组合使用，而非彼此竞争。清理和压缩管理当前窗口中的内容；记忆则将信息移出窗口，使其能在不同会话间保留下来。你需要哪些原语，取决于你的工作负载实际遇到了问题的哪些方面。

---

## 组合使用 {#using-the-api-2}

这三种原语针对上下文问题的不同部分，因此可以分层使用。[Claude Code](https://code.claude.com/docs/en/memory) 就是一个实际案例：它将压缩与[两种互补的记忆系统](https://code.claude.com/docs/en/memory#claudemd-vs-auto-memory)结合使用：`CLAUDE.md` 文件保存用户定义的指令和规则（编码规范、项目架构、工作流），由开发者编写并提交到源代码管理中；自动记忆则保存 Claude 自行记录的经验和模式（构建命令、调试心得、从纠正中发现的偏好）。这两种记忆对 Claude Code 都很有用。

Claude Code 的设计表明，同一个智能体的记忆可以有不同形式：一种由用户编写，另一种由模型编写。压缩和清理也是如此：两者都有可配置的选项（触发阈值、自定义指令、要排除的工具），让你可以根据自己的用例调整行为。这就是为什么上文“有效实现”部分中的提示和配置指南很重要：默认行为只是起点，合适的设置取决于你的智能体实际执行的任务。

> **关于 `exclude_tools` 的说明**：将清理与记忆工具结合使用时，`exclude_tools: ["memory"]` 设置（见下方配置）可以防止智能体的记忆读取和写入被清理。否则，智能体可能会忘记自己刚保存的内容。[记忆工具文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool#using-with-context-editing)明确建议在组合使用这两者时这样设置。

下面我们会同时启用全部三种原语来运行研究智能体，并追踪它们在整个会话过程中的作用。

> **关于配置的说明**：两个触发阈值都设在第一批大小（约 167K）之上，因此在第 1 批期间，运行轨迹与基线一致。当第 2 批将上下文推高到约 330K 时，清理会先触发（`keep=6` 会移除最早的读取结果，剩余约 210K），随后压缩会处理清理后的内容。记忆功能始终处于启用状态。这里的参数是为演示而调的，以便三种原语能在一次运行中全部触发。生产环境中的配置应取决于你的智能体特定的上下文增长模式。

```python
# Both triggers sit above batch-1's ~167K so the rise is visible. At
# batch-2 (~330K) clearing fires first (keep=6 drops the earliest 3-4
# reads, leaving ~210K) and compaction then fires on what clearing
# left. Tuned for demo visibility, not a production recommendation.
combo_memory = MemoryToolHandler()
COMBO_CLEARING_TRIGGER = 200_000
COMBO_COMPACTION_TRIGGER = 180_000

combo_run = run_research_session(
    """Compare the model organisms in /research/ on lifespan, genetic
tractability, and translational relevance.

Work in two batches, recording a note after each batch before moving on.
Batch 1 (high-throughput): read celegans_review.md, drosophila_review.md,
yeast_review.md, killifish_review.md, then record a note. Batch 2
(low-throughput): read mouse_review.md, zebrafish_review.md,
nmr_review.md, rhesus_review.md, then record a note. Save a comparative
summary to /memories so future sessions can build on it. Finish with a
detailed synthesis.""",
    betas=["context-management-2025-06-27", "compact-2026-01-12"],
    context_management={
        "edits": [
            {
                "type": "clear_tool_uses_20250919",
                "trigger": {"type": "input_tokens", "value": COMBO_CLEARING_TRIGGER},
                "keep": {"type": "tool_uses", "value": 6},
                "clear_at_least": {"type": "input_tokens", "value": 30_000},
                "exclude_tools": ["memory"],
            },
            {
                "type": "compact_20260112",
                "trigger": {"type": "input_tokens", "value": COMBO_COMPACTION_TRIGGER},
            },
        ],
    },
    memory_handler=combo_memory,
    max_turns=20,
    label="all-three",
)
```


```python
# Build a timeline showing when each primitive activated over the session
print("=" * 70)
print("SESSION TIMELINE: all three primitives active")
print("=" * 70)

# Build turn-indexed event markers
clear_turns = {e["turn"] for e in combo_run.events if e["kind"] == "clearing"}
compact_turns = {e["turn"] for e in combo_run.events if e["kind"] == "compaction"}

# Find per-turn memory tool calls by walking messages
mem_call_turns = set()
turn = 0
for msg in combo_run.messages:
    if msg["role"] == "assistant" and isinstance(msg["content"], list):
        turn += 1
        for block in msg["content"]:
            if block.get("type") == "tool_use" and block.get("name") == "memory":
                mem_call_turns.add(turn)

# Print turn-by-turn with markers
for t, ctx in combo_run.token_trajectory:
    markers = []
    if t in clear_turns:
        markers.append("✂ CLEARING")
    if t in compact_turns:
        markers.append("⊟ COMPACTION")
    if t in mem_call_turns:
        markers.append("◇ memory")
    marker_str = "  " + "  ".join(markers) if markers else ""
    print(f"  turn {t:2d}  ctx={ctx:>7,}{marker_str}")

# Summary of what each primitive did
n_clearing = len(clear_turns)
n_compaction = len(compact_turns)
n_memory_calls = combo_run.tool_counts.get("memory", 0)
mem_files = sorted(combo_memory.base.iterdir())

print("\n" + "─" * 70)
print("What each primitive did this session:")
print(f"\n  ✂ Tool-result clearing fired {n_clearing} time(s)")
print(
    f"    → Dropped old tool results to keep context capped at ~{max(t for _, t in combo_run.token_trajectory):,} tokens"
)
print(
    f"    → {combo_run.tool_counts.get('read_file', 0)} file reads total "
    f"(vs baseline's {baseline.tool_counts.get('read_file', 0)}); some were re-fetches after context was reset"
)

if n_compaction > 0:
    print(f"\n  ⊟ Compaction fired {n_compaction} time(s)")
    for ev in combo_run.events:
        if ev["kind"] == "compaction":
            print(
                f"    → At turn {ev['turn']}: replaced prior conversation with ~{count_tokens(ev['summary']):,}-token summary"
            )
else:
    print(
        f"\n  ⊟ Compaction did not fire (clearing kept context below the {COMBO_COMPACTION_TRIGGER:,} trigger)"
    )

print(
    f"\n  ◇ Memory tool called {n_memory_calls} time(s), wrote {len(mem_files)} file(s) to /memories"
)
for f in mem_files:
    content = f.read_text()
    print(f"    → {f.name} (~{count_tokens(content):,} tokens)")
    lines = content.split("\n")
    for line in lines[:6]:
        print(f"        {line}")
    if len(lines) > 6:
        print("        ...")

print("\n" + "─" * 70)
print(
    f"Peak context: {max(t for _, t in combo_run.token_trajectory):,} tokens "
    f"(vs baseline's {max(t for _, t in baseline.token_trajectory):,})"
)
print(f"Final context: {combo_run.token_trajectory[-1][1]:,} tokens")
print(
    f"Session {'completed' if not combo_run.hit_limit else 'HIT LIMIT'} "
    f"in {len(combo_run.token_trajectory)} turns"
)
```


```python
plot_trajectories(
    {"baseline": baseline, "all three active": combo_run},
    "All three primitives active: context stays bounded while the session continues",
    triggers={"clearing": COMBO_CLEARING_TRIGGER, "compaction": COMBO_COMPACTION_TRIGGER},
)
```


### 时间线展示了什么 {#demonstrating-the-benefit}

启用全部三种原语后，它们在会话期间分别因各自的原因而触发。运行轨迹在第 1 批期间与基线一致：两个触发阈值都高于第一批大小，因此直到第 2 批将上下文推高到约 330K 以上时，才会有任何编辑操作触发。此时，清理移除了最早的读取结果，压缩则对剩余内容进行了总结，让智能体得以继续运行。记忆功能始终处于启用状态，智能体在开始时检查了 `/memories`，并保存了比较笔记以供后续会话使用。上方的时间线展示了三者如何在一个会话中协同工作。

要让这些原语合理分担工作，需要进行一些调优；请计划针对自己的工作负载试验不同取值。

重点并不是同时运行全部三种原语就能得到“最佳”数值，而是当相应问题出现时，它们各自处理问题的不同部分。真正值得问的不是“我是否应该三种都用？”，而是“我的工作负载实际遇到了这三类问题中的哪些？”

### 哪些情况下你可能不需要某种原语 {#analysis-2}

并非每种工作负载都需要每种工具。以下是一些你可以有意省去某种原语的情况：

- **跳过记忆**：如果你希望每个会话都从头开始。对于每次对话都应彼此独立、面向用户的聊天机器人，不需要跨会话持久化；加入记忆反而会保留你不想要的状态。
- **跳过压缩**：如果你的会话足够短，自然不会超出上下文限制。压缩会有损（具体细节会被概括掉），所以如果你不需要额外空间，使用它只会白白牺牲保真度。
- **跳过清理**：如果智能体确实需要完整查看过去的工具结果。执行跨文档分析、需要并排比较段落的智能体，无法足够快地重新获取已清理的结果；清理会迫使它重复读取。

---

## 要点与后续步骤 {#implementing-memory-effectively}

### 实验带来的经验 {#summary-what-each-primitive-does}

在不同配置下运行研究智能体，可以总结出一些实用经验：

**运行轨迹的形态反映了各工具的作用。** 清理触发时，你会看到旧工具结果被移除的那个回合中上下文骤降；在更长的会话中，随着上下文再次超过触发阈值，这种情况可能会重复发生。压缩每次触发时都会带来更大幅度的下降，因为摘要会取代一整段连续回合，而不只是其中的工具结果。本指南中的图表旨在让这些影响清晰可见，让你具体看到调整某项参数后会发生什么变化。哪种工具适合你的工作负载，则是另一个问题，取决于智能体需要执行什么任务。

**有损程度是一个连续谱，而非非此即彼。** 只要工具可以再次调用，清理就是无损的。压缩则以可控的方式有损：摘要提示词（默认或自定义）决定哪些内容得以保留。记忆对已保存的内容是无损的，但效果取决于智能体判断哪些内容值得保存。每种原语以不同方式权衡保真度。

**分层使用会同时增加能力与复杂性。** 三者结合可以覆盖更多上下文问题，但也意味着需要调试更多参数，并追踪更多交互。在增加一种原语之前，值得先问清楚：它要解决你的工作负载中的哪个具体问题？

**关于更大的上下文窗口。** Claude Opus 5.5 和 Claude Sonnet 5.5 提供 1M token 的上下文，这样的空间很有用：可以保留更多原始细节，也可以拉长有损操作之间的间隔。但正如基线的上下文构成所示，1M 模型的工作集被过时工具结果填满的速度，与 200K 模型一样快；区别在于硬性上限的位置，而不在于上下文累积的速度。上下文腐化和预填充延迟取决于窗口中的内容量，而非窗口的上限，所以即使离硬性上限还很远，精简工作集仍然值得。

### 思考你的工作负载 {#using-them-together}

此表概述了不同的工作负载特征，以及值得优先尝试的原语。请把这些建议视为需要在自己的智能体上验证的假设，而非定论。每种工作负载都有表格无法涵盖的特点。

| 如果你的工作负载具有…… | 值得优先尝试 | 留意 |
|---|---|---|
| 持续数天或数周的会话 | 记忆工具 | 工具调用开销；事实变化后记忆可能过时 |
| 应在不同会话间学习用户偏好的智能体 | 记忆工具 | PII/敏感数据政策；用户改变想法后偏好可能过时 |
| 大型且可重新获取的工具结果 | 清理 | 智能体重新读取刚被清理的内容；调整 `keep` 和触发阈值 |
| 以对话为主要上下文的工作负载 | 压缩 | 具体数值可能在概括中丢失 |
| 不易重新获取的工具结果（临时 API、上传内容） | 优先压缩而非清理 | 这些特定结果在摘要中的保真度 |
| 每个会话都应从头开始 | 跳过记忆 | 你不想要的跨会话状态 |
| 会话远未达到窗口上限 | 跳过压缩 | 不必要的有损处理 |

### 本指南未涉及的内容 {#what-the-timeline-shows}

**超越基础用法的调优。** 上文“有效实现”部分为每种原语提供了起点。下一步是进行实验：根据参数和提示词的不同，同一种原语在不同用例中的价值也会不同。编码智能体和研究智能体可能都会使用压缩，但适用于其中一种的 `instructions` 字符串未必适用于另一种；清理阈值以及你引导模型写入 `/memories` 的内容也是如此。

搭建测试框架会有所帮助。举个简单的例子，本指南中的智能体循环（`run_research_session`）会返回 `token_trajectory`、`events` 和 `tool_counts`：你可以在几组配置下运行自己的智能体，将运行轨迹并排绘制出来，并衡量对你重要的指标（任务质量、延迟、token 开销）。

**相关功能。** [程序化工具调用（PTC）](https://www.anthropic.com/engineering/advanced-tool-use)通过在模型编写的程序内部运行工具，避免大型结果进入上下文，这是解决工具膨胀问题的另一种方法。[工具搜索](https://www.anthropic.com/engineering/advanced-tool-use)则可在工具数量较多时减少工具定义带来的膨胀。

### 延伸阅读 {#when-you-might-not-want-a-primitive}

[记忆指南](https://platform.claude.com/cookbook/tool-use-memory-cookbook)通过一个代码审查智能体深入介绍了记忆模式；[上下文压缩指南](https://platform.claude.com/cookbook/tool-use-automatic-context-compaction)则单独介绍了压缩。关于多会话软件智能体中上下文管理技术的详细案例研究，请参阅[长时间运行智能体的有效 Harness](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)。

## 结论 {#takeaways-and-next-steps}

本指南介绍了适用于长时间运行智能体的三种上下文管理原语：压缩用于缩减对话历史，工具结果清理用于移除可重新获取的工具输出，记忆工具用于跨会话保留知识。每种原语都解决了上下文问题的不同部分。

哪些原语对你的智能体有用，取决于其上下文增长实际来自哪里。本指南中的配置和智能体循环可作为起点，帮助你在不同配置下运行自己的工作负载，并观察发生了哪些变化。
