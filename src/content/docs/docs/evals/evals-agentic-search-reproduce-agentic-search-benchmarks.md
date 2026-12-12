---
title: '复现 Claude 的智能体搜索基准分数'
description: 'Claude 发布的智能体搜索分数（DeepSearchQA、BrowseComp）可在公开的 Messages API 上复现。关键在于运行框架的配置：一些在短对话中无关紧要的 API 参数，一旦智能体开始在数十万 token 中执行 30 多次工具调用，就会变得至关重要。'
lastUpdated: 2026-06-25
sidebar:
  order: 4
---

Claude 发布的[智能体搜索分数](https://www.anthropic.com/system-cards)（DeepSearchQA、BrowseComp）**可在公开的 Messages API 上复现**。关键在于运行框架的配置：一些在短对话中无关紧要的 API 参数，一旦智能体开始在数十万 token 中执行 30 多次工具调用，就会变得至关重要。

第三方评测得分较低，一个常见原因是运行框架的配置。本指南将逐一介绍这些参数，并解释它们为何重要。

> **成本与运行时间**：本 notebook 中运行的单元格会执行 **3 个演示问题**（大约 5–10 分钟，API 费用为几美元）。完整复现一个包含 900 个问题的基准测试需要几百美元，并在中等并发量下运行几个小时；本 notebook 不会重新执行完整测试。

## 完成本指南后，你将能够： {#by-the-end-of-this-cookbook-youll-be-able-to}

- **构建**一个智能体搜索循环，使用程序化工具调用、服务端压缩和任务预算，复现 Claude 发布的智能体搜索分数。
- **理解**每项配置选择为何对长程智能体任务至关重要。
- **改造**同一运行框架以用于 BrowseComp 或你自己的深度研究基准，只需替换数据集、几行配置和评分器。

## 前置条件 {#prerequisites}

**必备知识**

- 熟悉 Messages API 和基本工具使用
- 了解智能体循环的概念（调用模型 → 处理工具使用 → 再次调用）

**必备工具**

- Python 3.11+
- `anthropic >= 0.111.0`
- 可使用 `web_search`、`web_fetch` 和 `code_execution` 服务端工具的 Anthropic API 密钥（[启用方法](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)）

**推荐阅读**

- [程序化工具调用指南](https://platform.claude.com/cookbook/tool-use-programmatic-tool-calling-ptc)，介绍了我们在此使用的模式
- [自动上下文压缩指南](https://platform.claude.com/cookbook/tool-use-automatic-context-compaction)，本指南会大量用到其中的内容

## 设置 {#setup}

```python
%%capture
%pip install -U "anthropic>=0.111.0" pandas python-dotenv
```


```python
import time

import anthropic
import pandas as pd
from dotenv import load_dotenv
from utils.agentic_search import (
    SAMPLE_QUESTIONS,
    USER_PROMPT_TEMPLATE,
    extract_result_tag,
    grade_response,
    summarize_response,
)

load_dotenv()

MODEL = "claude-sonnet-5-5"
# Hold the grader model fixed so scores are comparable across the model under test.
GRADER_MODEL = "claude-opus-4-6"

# With server-side tools, a single streamed call can run for many minutes of
# in-sandbox tool execution before the first token arrives. We raise the read
# timeout to 60 minutes; with streaming this is a per-event ceiling, not a
# whole-response one, so it only matters for the gap before the first event.
client = anthropic.Anthropic(
    max_retries=20,
    timeout=anthropic.Timeout(5.0, read=3600.0, write=600.0, pool=600.0),
)
```


## 任务 {#the-task}

下面是三个符合 DeepSearchQA 格式的演示问题。每个问题都可以回答，但需要经过几轮搜索、阅读和交叉比对：

```python
for q in SAMPLE_QUESTIONS:
    print(f"[{q['example_id']}] ({q['answer_type']})")
    print(f"  Q: {q['problem']}")
    print(f"  A: {q['answer']}\n")
```


我们会为每个问题加上一段简短提示，要求 Claude 自由规划，并将最终答案放入 `<result>` 标签中，以便评分器准确提取：

```python
print(USER_PROMPT_TEMPLATE.format(question=SAMPLE_QUESTIONS[0]["problem"]))
```


模型需要进行规划、搜索网页、获取并阅读页面、运行计算，并持续执行这些操作，直到有足够把握，然后输出便于评分的简洁最终答案。这句话里的几乎每个环节，都可能成为朴素运行框架悄悄丢分的地方。我们将逐步构建这个循环。

> 上述三个问题是专为本指南编写的（并非取自 DeepSearchQA-900），以便实时运行的单元格更快、成本更低。真实基准测试的数据集请见下文的*数据集*部分。

### 数据集 {#datasets}

| 基准测试 | 规模 | 获取方式 |
|---|---|---|
| **BrowseComp** | 1,266 个问题 | [Wei 等人，2025](https://arxiv.org/html/2504.12516v1)（OpenAI） |
| **DeepSearchQA** | 900 个问题 | [Kaggle Benchmarks](https://www.kaggle.com/benchmarks/google/dsqa)（[论文](https://arxiv.org/abs/2601.20975)） |

运行框架要求每行包含 `problem`、`answer` 和 `answer_type` 字段；加载数据时，请按对应关系映射源数据的字段。

## 1. 工具：程序化工具调用 {#1-tools-programmatic-tool-calling}

提升效率最显著的方法是**[程序化工具调用](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling)**（PTC）：Claude 不再直接调用 `web_search` 和 `web_fetch`，并通过 API 来回传递每个结果，而是在 `code_execution` 沙箱中编写 Python 代码，并在代码内部调用搜索和获取工具。只有代码打印出的摘要会返回到对话中。

对于深度研究，这至关重要。单个问题可能触发 50 多次页面获取。没有 PTC 时，每个页面正文都会进入上下文；使用 PTC 后，模型在沙箱内阅读页面，只提取所需内容。

我们通过将 `code_execution` 列为唯一可直接调用的工具，并将 `web_search`/`web_fetch` 标记为可从代码执行中调用且不纳入响应，来启用此功能：

```python
TOOLS = [
    {
        "type": "code_execution_20260521",
        "name": "code_execution",
    },
    {
        "type": "web_search_20260318",
        "name": "web_search",
        "max_uses": 10_000,
        "allowed_callers": ["code_execution_20260521"],
        "response_inclusion": "excluded",
    },
    {
        "type": "web_fetch_20260318",
        "name": "web_fetch",
        "max_uses": 10_000,
        "max_content_tokens": 1_000_000,
        "allowed_callers": ["code_execution_20260521"],
        "response_inclusion": "excluded",
    },
]

BETAS = [
    "compact-2026-01-12",
    "task-budgets-2026-03-13",
]
```


有两点值得特别说明：

- **`code_execution_20260521`** 使用的工具提示会告知 Claude 沙箱每个单元格的墙钟时间限制，因此 Claude 会将长时间搜索拆分成较短的单元格，而不是写一个最终超时的大循环。
- **`response_inclusion: "excluded"`** 会将 `web_search` 和 `web_fetch` 的结果留在沙箱内；响应中的其他所有内容（`thinking`、`text`、`server_tool_use`、代码执行结果、`compaction`）都会在第 3 节中通过 `model_dump()` 往返传递。

## 2. 思考、努力程度、预算和压缩 {#2-thinking-effort-budget-and-compaction}

四个请求级参数会告诉 Claude *需要投入多少精力*以及*如何管理自己的上下文*：

```python
THINKING = {"type": "adaptive"}

OUTPUT_CONFIG = {
    "effort": "max",
    "task_budget": {"type": "tokens", "total": 3_000_000},
}

# Match the system-card configuration. To reproduce a different model's score,
# use the effort tier and compaction trigger from that model's model card.
COMPACTION_TRIGGER = 200_000

COMPACT_INSTRUCTIONS = (
    "Your summary MUST begin by restating the user's ORIGINAL QUESTION "
    "verbatim and in full, wrapped in <original_question> and "
    "</original_question> tags. Then summarize the research progress so "
    "far: key sources found, data extracted, partial answers, and what "
    "remains to be done. Do NOT call any tools. Your summary MUST also "
    "include this instruction verbatim: 'Provide your final answer "
    "wrapped in <result> and </result> tags.'"
)

CONTEXT_MANAGEMENT = {
    "edits": [
        {
            "type": "compact_20260112",
            "trigger": {"type": "input_tokens", "value": COMPACTION_TRIGGER},
            "instructions": COMPACT_INSTRUCTIONS,
        }
    ]
}
```


### 为什么 `COMPACT_INSTRUCTIONS` 如此重要 {#why-compact_instructions-matters-so-much}

当对话达到触发阈值时，API 会对其进行压缩：另一次独立的模型调用会总结历史记录，然后智能体从摘要继续工作。默认摘要提示有意设计为与任务无关；它不知道*对于基准测试*而言，原始问题和答案格式指示是必须保留下来的两项内容。[自定义 `instructions`](https://platform.claude.com/docs/en/build-with-claude/compaction#custom-summarization-instructions)可以让你告诉它这一点。

如果没有这些指示，压缩后的智能体会得到一份*发现了什么*的摘要，却不知道*它被要求做什么*；面对较长的问题时，它经常会要求用户重述问题，导致得分为零。

压缩触发的频率越高，这种影响就越明显：触发阈值较低时影响最大（单个问题可能会被压缩多次），而这里使用的 200K 触发阈值影响较小；但无论如何，这都是运行框架中成本最低的保障措施。

> **注意**：最新的 Claude model card 报告的 DeepSearchQA 分数*未使用*压缩（模型有 1M token 的上下文窗口，因此 1M 预算的任务可以在一个窗口内完成），而 BrowseComp 分数则是在 3M 总预算下*使用了*压缩。这里采用 3M 预算的 BrowseComp 配置，以便压缩机制发挥作用；在 DeepSearchQA 中，大多数问题仍会在 1M 以内完成，因此不会触发压缩。

另外三个参数：

| 参数 | 原因 |
|---|---|
| `thinking: adaptive` | 让 Claude 在结果令人意外时于工具调用之间进行思考，在结果不意外时跳过思考 |
| `effort` | model card 中的数值是在模型的最高努力等级下报告的 |
| `task_budget.total` | 告诉 Claude 所有轮次和压缩过程中的累计输出预算，让它可以合理分配资源，而不是过早放弃 |

## 3. 往返循环 {#3-the-round-trip-loop}

使用服务端工具时，每次 API 调用可以在内部运行多轮工具迭代，然后以 `stop_reason="pause_turn"` 返回检查点。客户端要做的只是：获取响应内容，将其追加为一轮 assistant 消息，然后再次调用。我们会持续执行，直到 `stop_reason="end_turn"`。

一个辅助函数可以让不同轮次之间的请求正文保持整洁：

```python
def truncate_to_last_compaction(messages: list[dict]) -> list[dict]:
    """Drop history that precedes the most recent compaction block.

    The server already discarded that history when it compacted; resending it is
    pure overhead and on long runs can exceed the 32 MB request-body limit.
    `messages[0]` (the original user prompt) is always kept so the request still
    starts with a user turn.
    """
    for mi in range(len(messages) - 1, 0, -1):
        content = messages[mi].get("content")
        if not isinstance(content, list):
            continue
        for bi in range(len(content) - 1, -1, -1):
            blk = content[bi]
            if isinstance(blk, dict) and blk.get("type") == "compaction":
                trimmed = {**messages[mi], "content": content[bi:]}
                return [messages[0], trimmed, *messages[mi + 1 :]]
    return messages
```


现在来看循环本身。这是一个较长的函数，但每一行都服务于真实基准测试运行的需要：

```python
def sample(question: str, *, max_turns: int = 100) -> dict:
    """Run one question to completion through the agentic search loop."""
    # cache_control on the user message turns on prompt caching for the whole
    # request, so the server-side tool loop caches between iterations.
    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": USER_PROMPT_TEMPLATE.format(question=question),
                    "cache_control": {"type": "ephemeral"},
                }
            ],
        }
    ]
    request = {
        "model": MODEL,
        "max_tokens": 64_000,
        "tools": TOOLS,
        "betas": BETAS,
        "thinking": THINKING,
        "output_config": OUTPUT_CONFIG,
        "context_management": CONTEXT_MANAGEMENT,
        "messages": messages,
    }

    usage = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
    transcript: list[str] = []
    tool_calls = 0
    start = time.time()

    for turn in range(max_turns):
        # Stream so the per-event read-timeout applies, not a per-response one.
        with client.beta.messages.stream(**request) as stream:
            response = stream.get_final_message()

        usage["input_tokens"] += response.usage.input_tokens
        usage["output_tokens"] += response.usage.output_tokens
        usage["cache_read_input_tokens"] += (
            getattr(response.usage, "cache_read_input_tokens", 0) or 0
        )
        tool_calls += sum(
            1 for b in response.content if getattr(b, "type", "") == "server_tool_use"
        )
        transcript.append(f"--- turn {turn} ---\n" + summarize_response(response))

        # Persist the code-execution container so state survives across turns.
        if getattr(response, "container", None) is not None:
            request["container"] = response.container.id

        # Round-trip: append assistant content, drop pre-compaction history.
        messages.append(
            {
                "role": "assistant",
                "content": [b.model_dump(exclude_none=True) for b in response.content],
            }
        )
        messages[:] = truncate_to_last_compaction(messages)

        if response.stop_reason == "end_turn":
            final_text = "".join(
                b.text for b in response.content if getattr(b, "type", "") == "text"
            )
            return {
                "text": final_text,
                "result": extract_result_tag(final_text),
                "turns": turn + 1,
                "tool_calls": tool_calls,
                "elapsed_s": time.time() - start,
                "usage": usage,
                "transcript": transcript,
            }
        if response.stop_reason not in ("pause_turn", "max_tokens"):
            raise RuntimeError(f"unexpected stop_reason={response.stop_reason}")

    raise RuntimeError(f"did not finish within {max_turns} turns")
```


### 重试 {#retries}

SDK 会在连接错误、`408`、`409`、`429` 和 `≥500` 响应时自动进行[重试](https://platform.claude.com/docs/en/api/sdks/python#retries)，使用指数退避，并遵从 API 在速率限制响应中发送的 `Retry-After` 标头。默认重试 2 次；运行完整基准测试时，我们会在客户端（见上文*设置*）设置 `max_retries=20`，这样运行过程中短暂过载就不会导致某个问题得分为零。

> **发现静默的工具限流**：服务端工具的速率限制与模型 token 限制相互独立。达到工具速率限制不会引发 API 错误；`too_many_requests` 会作为工具结果错误出现在响应中，Claude 通常会在沙箱内重试。如果完整基准测试运行的分数意外偏低且没有异常，请检查 `result["transcript"]`，查找打印出 `rate_limit_error` 或 `too_many_requests` 的代码执行单元格。客户端的解决方法是降低并发量（或联系 Anthropic 支持以提高工具速率限制）；客户端重试无济于事，因为 API 调用已返回 200。
>
> 同样，请使用 `try/except` 包装每个问题的 `sample()` 调用，这样单个 `stop_reason="refusal"` 或无法恢复的错误只会让该问题得分为零，而不会中止整个运行。

## 4. 端到端运行一个问题 {#4-run-one-question-end-to-end}

我们来运行第一个问题。预计这个单元格需要一两分钟：在这次 `stream()` 调用背后，Claude 会多次编写并执行搜索代码。

```python
result = sample(SAMPLE_QUESTIONS[0]["problem"])

print(f"tool_calls={result['tool_calls']}  elapsed={result['elapsed_s']:.0f}s")
print(
    f"tokens: in={result['usage']['input_tokens']:,}  out={result['usage']['output_tokens']:,}  "
    f"cache_read={result['usage']['cache_read_input_tokens']:,}"
)
print()
print("Final <result>:", result["result"])
```


运行记录展示了整个过程的结构。每一轮都是在一批沙箱内工具调用之后，通过 `pause_turn` 返回的检查点：

```python
for line in result["transcript"]:
    print(line + "\n")
```


## 5. 评分 {#5-grading}

基准测试采用模型裁判式 F1 评分器。评分器会读取问题、标准答案和提取出的 `<result>` 文本，然后报告找到了哪些标准答案条目，以及出现了哪些不在标准答案集合中的额外条目。基于此，我们计算精确率、召回率和 F1。

有两点需要做好：

- **对 `<result>` 标签评分，而不是对整个响应评分。** 完整响应包含规划文字和搜索摘要；将这些内容交给评分器会增加误报和漏报。`extract_result_tag()` 只提取最终答案。
- **固定评分器模型。** 无论 `MODEL` 是什么，我们都使用 `GRADER_MODEL = "claude-opus-4-6"`。使用被测模型评分，会导致不同模型的分数无法比较。

评分器提示很简单：

~~~text
Your task is to evaluate whether a given response arrived at the correct answer.

Question: <question>{question}</question>
Correct answer (type: {answer_type}): <correct_answer>{answer}</correct_answer>
Response to evaluate: <response>{response}</response>

For each expected answer item, indicate whether it appears in the response.
Then list any answers in the response that are NOT in the correct-answer list.
Wording does not need to match exactly.

Reply in this exact XML format:
<evaluation>
  <explanation>one sentence</explanation>
  <correctness_details>
    <item answer="expected_item_1" correct="true|false"/>
  </correctness_details>
  <excessive_answers>
    <item>extra_item_if_any</item>
  </excessive_answers>
</evaluation>
~~~

解析以及精确率/召回率/F1 的计算都在 [`utils/agentic_search.py`](https://github.com/anthropics/claude-cookbooks/blob/main/evals/agentic_search/utils/agentic_search.py) 中；这里我们只需调用它：

```python
grade = grade_response(client, GRADER_MODEL, SAMPLE_QUESTIONS[0], result["text"])
print(f"answer    : {grade['extracted_answer']}")
print(f"precision : {grade['precision']:.2f}")
print(f"recall    : {grade['recall']:.2f}")
print(f"F1        : {grade['f1']:.2f}")
```


## 6. 运行演示集 {#6-run-the-demo-set}

现在运行全部三个问题，并在对比表中列出用量和 F1。（要运行完整的 900 题基准测试，请将 `SAMPLE_QUESTIONS` 替换为完整数据集并添加并发处理；请见*后续步骤*。）

```python
rows = []
for q in SAMPLE_QUESTIONS:
    r = sample(q["problem"])
    g = grade_response(client, GRADER_MODEL, q, r["text"])
    rows.append(
        {
            "id": q["example_id"],
            "tool_calls": r["tool_calls"],
            "in_tokens": r["usage"]["input_tokens"],
            "out_tokens": r["usage"]["output_tokens"],
            "f1": g["f1"],
            "answer": g["extracted_answer"][:60],
        }
    )

df = pd.DataFrame(rows)
print(df.to_string(index=False))
print(f"\nMean F1: {df['f1'].mean():.2f}")
# in_tokens is the uncached billed input; with caching on, most of the actual
# context is cache reads (tracked separately in usage.cache_read_input_tokens).
print(f"Total tokens: {df['in_tokens'].sum():,} in / {df['out_tokens'].sum():,} out")
```


## 7. 扩展到完整基准测试 {#7-scaling-to-the-full-benchmark}

使用本 notebook 的配置运行完整的 DeepSearchQA-900 和 BrowseComp-1266 数据集，可以复现 model card 中发布的分数。如需查看不同模型发布的智能体搜索分数，请参阅各模型的 [Claude model cards](https://www.anthropic.com/system-cards)。

## 8. 改造以用于 BrowseComp {#8-adapting-to-browsecomp}

BrowseComp 问题要求单一答案（例如“哪部 1995 年的电影……”），而非一组答案，因此运行框架唯一需要更改的是评分器：

```python
from utils.agentic_search import grade_browsecomp

# Grading: a single-letter judge (A=correct, B=incorrect, C=abstain).
# accuracy = fraction of "A" verdicts.
bc_grade = grade_browsecomp(client, GRADER_MODEL, SAMPLE_QUESTIONS[0], result["text"])
print(bc_grade)
```


工具、测试版功能和 `sample()` 循环都不需要改变。如果你想严格复现，请查看 model card，确认报告 BrowseComp 分数时使用的确切努力等级和压缩触发阈值；第 2 节中的取值是很好的默认配置。

这正是关键所在：循环一旦正确，切换基准测试只需更换数据集、几行配置和评分器。

## 回顾 {#recap}

你构建了一个智能体搜索循环，它能够：

- **通过代码执行以程序化方式**调用 `web_search` 和 `web_fetch`，避免 50 多次页面获取结果挤占上下文（第 1 节）。
- 告诉 Claude **投入多少精力**（`effort`、`task_budget`）以及**如何思考**（`adaptive`）（第 2 节）。
- 通过**在压缩提示中重述问题**来应对压缩；在压缩频率较高时，这是影响最大的措施（第 2 节）。
- 正确处理 `pause_turn` 响应的往返传递，保留代码容器并裁剪压缩前的历史记录（第 3 节）。
- 使用模型裁判式 F1 评分器进行评分，并复现已发布的 DeepSearchQA 分数（第 5–7 节）。

## 后续步骤 {#next-steps}

- **扩展到完整基准测试**：将 `sample()` 放入 `concurrent.futures.ThreadPoolExecutor` 中运行（客户端支持线程安全）；SDK 内置的重试机制已涵盖 429/529。在并发量为 50 时，DeepSearchQA-900 大约 2 小时即可完成。
- **尝试多智能体方案**：[异步多智能体编排指南](https://platform.claude.com/cookbook/patterns-agents-async-multi-agent-orchestration)展示了 N 智能体团队如何以更低的延迟，取得高于此单智能体循环的准确率。
- **移植到你自己的基准测试**：约定的数据格式是 `[{problem, answer, answer_type}]` 行，再加上几行配置和一个评分器函数。循环本身无需更改。
- **阅读 model card**：各模型的 [Claude model cards](https://www.anthropic.com/system-cards)记录了每项已发布基准分数所使用的配置。
