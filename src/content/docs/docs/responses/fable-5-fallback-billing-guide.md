---
title: '分类器回退与计费'
description: 'Claude Fable 5 在网络安全、生物学和化学等领域的先进能力确实存在被滥用的风险：让它有用的同一套技能，也可能帮助不法分子发动网络攻击或制造危险武器。因此，Claude Fable 5 在这些特定领域配备了防护措施，并会对每个请求运行自动安全检查。这些检查会拦截包括以下内容的请求：'
lastUpdated: 2026-06-09
sidebar:
  order: 11
---

Claude Fable 5 在网络安全、生物学和化学等领域的先进能力确实存在被滥用的风险：让它有用的同一套技能，也可能帮助不法分子发动网络攻击或制造危险武器。因此，Claude Fable 5 在这些特定领域配备了防护措施，并会对每个请求运行自动安全检查。这些检查会拦截包括以下内容的请求：

- **进攻性网络安全技术** — 构建漏洞利用工具、恶意软件或攻击工具
- **生物学与生命科学** — 实验室方法或分子机制
- **开发竞争性 AI 模型** — 可能协助构建前沿 AI 系统的请求
- **提取模型的[摘要化思考](https://platform.claude.com/docs/en/build-with-claude/extended-thinking#summarized-thinking)**

这些防护措施有意采取保守策略。它们首先针对稳健性进行调优，因此有时会误触发，拦截无害的技术工作。我们发布 Fable 5 时，会将所有与生物学和网络安全相关的主题回退到 Opus 4.8，以便让你更快地在其他所有领域用上 Fable 的 Mythos 级能力。发布后，我们会继续降低 Fable 5 的误报率。

**API 客户应配置从 Claude Fable 5 回退到 Opus 4.8**——可以使用[内置的服务器端回退](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#server-side-fallback)功能（适用于原生 Claude API 和 AWS 上的 Claude Platform），也可以使用基于 Anthropic SDK 辅助工具构建的[客户端回退](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#client-side-fallback)逻辑。

有些在输出任何内容之前就被拦截的请求仍会计费；传递给回退请求的缓存提示前缀则按较低的缓存读取费率计费，而不是作为新的缓存写入计费。**如果你不使用服务器端回退**，要享受这一较低费率，需要使用回退信用令牌；SDK 的回退中间件会为你兑换该令牌——见[下文](#4-计费变化)。

## 本指南涵盖的内容 {#what-this-guide-covers}

1. [分类器拦截的表现形式](#1-分类器拦截的表现形式)
2. [服务器端回退（推荐）](#2-服务器端回退推荐)
3. [流式传输](#3-流式传输)
4. [计费变化](#4-计费变化)
5. [使用 SDK 进行客户端回退](#5-使用-sdk-进行客户端回退)
6. [常见反模式](#6-常见反模式)

```python
%%capture
%pip install -U "anthropic>=0.108.0"
```


```python
import os

from dotenv import load_dotenv

load_dotenv()

PRIMARY_MODEL = "claude-fable-5"
FALLBACK_MODEL = "claude-opus-4-8"
SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-06-01"
FALLBACK_CREDIT_BETA = "fallback-credit-2026-06-01"

# Anthropic() reads ANTHROPIC_API_KEY from the environment. Add it to a .env
# file (loaded above) or export it in your shell before running the live examples.
if not os.environ.get("ANTHROPIC_API_KEY"):
    print(
        "ANTHROPIC_API_KEY is not set - add it to .env or export it."
    )
```


## 1. 分类器拦截的表现形式 {#1}

当请求似乎违反我们的防护措施时，API 返回的结果称为*分类器拦截*。API 会返回 `200`，并带有 `stop_reason: "refusal"` 和一个用于说明类别的 `stop_details` 对象：

```json
{
  "stop_reason": "refusal",
  "stop_details": {
    "type": "refusal",
    "category": "cyber",
    "explanation": "This request triggered restrictions on violative cyber content and was blocked under Anthropic's Usage Policy..."
  },
  "content": [...]
}
```

请根据 **`stop_reason` 而非 `content` 或 `stop_details`** 来分支处理逻辑。`stop_details` 仅提供信息，也可能为 `null`；此时应将其视为一般性拒绝（不属于下文列出的特定类别）。

如果存在，`category` 的值为 `"cyber"`、`"bio"`、`"frontier_llm"` 或 `"reasoning_extraction"`。这有助于你细化回退选择：

| category | 触发条件 |
| --- | --- |
| `cyber` | 进攻性网络安全内容（漏洞利用工具、恶意软件、攻击工具） |
| `bio` | 生物学／生命科学内容（实验室方法、分子机制） |
| `frontier_llm` | 可能协助开发竞争性 AI 模型的请求 |
| `reasoning_extraction` | 试图提取模型[摘要化思考](https://platform.claude.com/docs/en/build-with-claude/extended-thinking#summarized-thinking)的请求 |

分类器拦截不同于**模型拒绝**（模型因其他政策原因自行拒绝）。两者都会显示为 `stop_reason: "refusal"`，但 `stop_details.category` 会告诉你是哪个分类器拦截了请求。

> **注意：** 如果你**不使用**服务器端回退功能，`stop_details` 还会包含 `fallback_credit_token`，你可以用它将回退模型请求按缓存读取计费——见[计费变化](#4-计费变化)。

## 2. 服务器端回退（推荐） {#2}

Messages API 可以代你执行回退。传入 `fallbacks`，值为 `[{"model": "claude-opus-4-8"}]`，并设置 `server-side-fallback-2026-06-01` beta 标头。如果 Fable 的分类器拦截了这轮请求，API 会自动使用 Opus 4.8 重试，并添加标记，方便你了解发生了什么。

目前，自动回退功能支持 **Claude API** 和 **AWS 上的 Claude Platform**。目前它仅支持从 Fable 5 回退到 Opus 4.8；我们预计之后会扩展支持范围。

```bash
curl https://api.anthropic.com/v1/messages \
  -H "x-api-key: $ANTHROPIC_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "anthropic-beta: server-side-fallback-2026-06-01" \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-fable-5",
    "max_tokens": 1024,
    "fallbacks": [
      { "model": "claude-opus-4-8" }
    ],
    "messages": [
      { "role": "user", "content": "Hello, world" }
    ]
  }'
```

### 无法执行回退时 {#when-the-fallback-cant-run}

如果你已配置 `fallbacks`，但 API 无法访问回退模型——例如其速率限制已耗尽或模型负载过高——该轮请求仍会以拒绝结果返回，而 `stop_details.recommended_model` 会给出可直接重试的规范模型 ID：

```json
{
  "stop_reason": "refusal",
  "stop_details": {
    "type": "refusal",
    "category": "cyber",
    "recommended_model": "claude-opus-4-8"
  }
}
```

只有在这种情况下（已配置 `fallbacks`，**且**回退无法执行），才会填入 `recommended_model`。如果未配置回退而发生普通拦截，该字段不会出现——这就是它没有出现在[第 1 节](#1-分类器拦截的表现形式)基本示例中的原因。

```python
# Fable applies extra safety filters. With a fallback chain configured, the API
# retries blocked turns on the next model server-side. A stop_reason of "refusal"
# means the whole chain refused.

from anthropic import Anthropic

client = Anthropic()


def chat_turn(messages, max_tokens=1024):
    """One API call; the server handles the fallback."""
    return client.beta.messages.create(
        model=PRIMARY_MODEL,
        max_tokens=max_tokens,
        messages=messages,
        betas=[SERVER_SIDE_FALLBACK_BETA],
        fallbacks=[{"model": FALLBACK_MODEL}],
    )
```


### 检测回退（非流式） {#detecting-fallback-non-streaming}

回退响应会在每个切换点附带一个 `{"type": "fallback"}` 内容块，而 `usage.iterations` 会记录各模型的用量。请注意，**粘性路由**的一轮请求——即因为对话中较早的一轮已发生回退，而直接路由到回退模型的请求——不会附带回退内容块，因为请求是直接路由过去的，`content` 中没有可用于标记切换点的边界。要判断该轮请求是否由回退模型处理，可靠的依据是 `usage.iterations`。

```python
def fallback_hops(response):
    """(from_model, to_model) for each hop that ran and blocked this turn."""
    hops = []
    for b in response.content:
        if getattr(b, "type", None) == "fallback":
            d = b.model_dump() if hasattr(b, "model_dump") else dict(b)
            hops.append((d["from"]["model"], d["to"]["model"]))
    return hops


def served_by_fallback(response):
    """True whenever a fallback model served the response, INCLUDING a
    sticky-served turn (which carries no fallback block). usage.iterations is
    the best way to check whether a turn was served by a fallback model."""
    iters = getattr(response.usage, "iterations", None) or []
    return any(
        (i.get("type") if isinstance(i, dict) else getattr(i, "type", None))
        == "fallback_message"
        for i in iters
    )


response = chat_turn([{"role": "user", "content": "Hello, world"}])
hops = fallback_hops(response)
for from_model, to_model in hops:
    print(f"[{from_model} blocked \u2014 continued on {to_model}]")
if not hops and served_by_fallback(response):
    print(f"[sticky: served directly by {response.model}]")
```


### 在流式传输期间检测回退 {#detecting-fallback-while-streaming}

留意 `content_block_start` 事件，其内容块为 `{"type": "fallback"}`——这标记了流中的切换点。不过，要获得该轮请求的最终确定结果，请检查**最终**消息中的 `usage.iterations`，与非流式响应的做法完全相同。此检查在所有情况下都可靠，包括由回退模型直接处理的流，因此应以它为准，而不要只依赖流中的事件。

```python
with client.beta.messages.stream(
    model=PRIMARY_MODEL,
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello, world"}],
    betas=[SERVER_SIDE_FALLBACK_BETA],
    fallbacks=[{"model": FALLBACK_MODEL}],
) as stream:
    for event in stream:
        if (
            getattr(event, "type", None) == "content_block_start"
            and getattr(event.content_block, "type", None) == "fallback"
        ):
            fb = event.content_block
            fb = fb.model_dump() if hasattr(fb, "model_dump") else dict(fb)
            print(f"[switching: {fb['from']['model']} -> {fb['to']['model']}]")
    final = stream.get_final_message()

# Definitive per-turn check, same as non-streaming: usage.iterations also
# catches a stream served directly by the fallback model (no in-stream event).
if served_by_fallback(final):
    print(f"[fallback model served this stream: {final.model}]")
```


### 回退响应的结构 {#the-fallback-response-shape}

回退响应包含 `message.model`（最终作答的模型）、标记每个切换点的 `{"type": "fallback"}` 内容块，以及记录每次尝试用量的 `usage.iterations`：

```json
{
  "id": "msg_01Ab...",
  "type": "message",
  "role": "assistant",
  "model": "claude-opus-4-8",
  "content": [
    { "type": "fallback", "from": { "model": "claude-fable-5" }, "to": { "model": "claude-opus-4-8" } },
    { "type": "text", "text": "..." }
  ],
  "stop_reason": "end_turn",
  "stop_details": null,
  "usage": {
    "input_tokens": 412, "output_tokens": 264,
    "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0,
    "iterations": [
      { "type": "message", "model": "claude-fable-5", "input_tokens": 408, "output_tokens": 0,
        "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0 },
      { "type": "fallback_message", "model": "claude-opus-4-8", "input_tokens": 412, "output_tokens": 264,
        "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0 }
    ]
  }
}
```

**单次尝试的覆盖设置。** 每个回退条目都可以单独为该次尝试覆盖 `max_tokens`、`thinking`、`output_config` 和 `speed`（`output_config` 和 `speed` 还需要与相应顶层字段相同的 beta 标头）。合并条目覆盖设置后的请求，必须是格式正确、直接发往该条目所指定模型的请求。

```json
{
  "model": "claude-fable-5",
  "max_tokens": 1024,
  "fallbacks": [
    { "model": "claude-opus-4-8", "max_tokens": 8192, "thinking": {"type": "disabled"}, "speed": "fast" }
  ],
  "messages": [
    { "role": "user", "content": "Hello, world" }
  ]
}
```

**计费。** `usage.input_tokens` 在每轮请求中只计一次。`usage.output_tokens` 反映答案的用量。如需精确区分各模型的用量，请使用 `usage.iterations`。

## 3. 流式传输 {#3}

在流式传输中，回退会自动运行。如果分类器在你收到任何输出**之前**拦截请求，流会直接以回退模型的响应开始。这次重试对你不可见，也不会发出回退 SSE 事件。

如果分类器在**流传输过程中**拦截请求，也会在同一条流上重试：保留已产生的部分输出，用 `{"type": "fallback"}` 内容块标记边界，并由回退模型从部分输出处继续。已经流出的内容不会被丢弃。

```python
def stream_turn(messages, max_tokens=1024):
    with client.beta.messages.stream(
        model=PRIMARY_MODEL,
        max_tokens=max_tokens,
        messages=messages,
        betas=[SERVER_SIDE_FALLBACK_BETA],
        fallbacks=[{"model": FALLBACK_MODEL}],
    ) as stream:
        # Nothing streamed is ever discarded: after a mid-stream block, the
        # final message is partial + fallback block + continuation.
        final = stream.get_final_message()

    if final.stop_reason == "refusal":
        return final  # the whole chain refused
    text = "".join(b.text for b in final.content if b.type == "text")
    print(f"{final.model}: {text}")
    return final
```


## 4. 计费变化 {#4}

本节介绍被拦截的请求和回退如何计费。使用回退和 Anthropic SDK 辅助工具时，这些行为会自动生效。**只有在采用缓存读取计费变化，且不使用服务器端回退时，才需要采取操作。**

**1. 有些流开始前被拦截的请求仍会计费。** 如果请求在返回任何输出令牌之前被拦截，且其 `stop_details.category` 为 `"bio"`、`"frontier_llm"` 或 `"reasoning_extraction"`，则会按照请求所用模型的费率计费，与其他请求相同。截至 2026 年 9 月 23 日，其他类别或没有类别的流开始前拦截请求不计费；当前列表请参见[拒绝与回退](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback#how-refusals-are-billed)。只有误报率较低的防护类别才会计费，其主要作用是提高反复尝试绕过防护措施的成本。如果你在一次计费拦截后进行回退，回退请求也会计费，因此两次请求都会收费，不过下文第 2 点会抵消重试的提示缓存成本。

如果请求在流传输过程中（输出令牌开始传输后）被拦截，无论类别是什么，输入令牌和已传输的输出令牌都会按正常费率计费。

**2. Fable 5 → Opus 4.8 回退的输入令牌按缓存命中计费。** 通常，切换到另一模型会按[缓存*写入*](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#how-prompt-caching-works)计费，费用比基础输入令牌成本高 1.25 倍（5 分钟 TTL）或 2 倍（60 分钟 TTL）。而这些 Opus 令牌会按其已经缓存的情况计费，即按缓存*读取*计费，费用为基础输入令牌价格的 10%。

- **使用服务器端回退功能：** 此计费变化会自动应用。
- **不使用服务器端回退功能：** 请参见下方的信用令牌流程。

### 兑换回退信用令牌（仅适用于客户端回退） {#redeeming-the-fallback-credit-token-client-side-fallback-only}

被安全分类器拦截的 Fable 请求会在 `stop_details` 中包含 `fallback_credit_token`。只有在被拦截的请求包含可计费的缓存前缀时，才会提供该令牌；否则该值为 `null`。

兑换步骤：

1. 发送后续 Opus 4.8 请求时，添加 `anthropic-beta: fallback-credit-2026-06-01` 标头。
2. 将令牌作为顶层 `fallback_credit_token` 参数传入。
3. 保持提示词构造字段与被拦截的请求**完全一致**——`system`、`messages` 和 `tools` 必须完全相同。

这样，Fable 请求中缓存的前缀会按缓存读取费率计费，而不是按缓存写入计费。切换成本会退还，因此重试的费用相当于整个对话从一开始就在 Opus 上进行。

**有效期：** 该令牌仅适用于被拦截的 Fable 5 请求发生后 **5 分钟内**发起、且来自**同一组织和工作区**的 Opus 4.8 请求。

**流传输过程中拦截。** 如果 Fable 5 请求在输出令牌流传输过程中被拦截，`stop_details` 还会在信用令牌旁包含 `fallback_has_prefill_claim: true`。这表示你可以在后续的 Opus 4.8 请求中，将部分输出作为 assistant 预填内容追加进去，并从 Fable 停下的位置继续——这通常是 Opus 4.8 请求中[不允许的做法](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/increase-consistency#prefill-claudes-response)。

```python
def redeem_credit_after_block(blocked_response, messages, system=None, tools=None, max_tokens=1024):
    """Retry a classifier-blocked Fable turn on Opus 4.8, redeeming the
    fallback credit token so the cached prefix is billed at the cache-read
    rate. Use this only when you are NOT using server-side fallback.

    Pass the same `system`, `messages`, and `tools` as the blocked request."""
    details = blocked_response.stop_details
    credit = getattr(details, "fallback_credit_token", None) if details else None

    # The system, messages, and tools must be IDENTICAL to the blocked request.
    kwargs = {"model": FALLBACK_MODEL, "max_tokens": max_tokens, "messages": messages}
    if system is not None:
        kwargs["system"] = system
    if tools is not None:
        kwargs["tools"] = tools
    if credit is not None:  # present only when the blocked request had a cached prefix
        kwargs["betas"] = [FALLBACK_CREDIT_BETA]
        kwargs["extra_body"] = {"fallback_credit_token": credit}

    return client.beta.messages.create(**kwargs)
```


## 5. 使用 SDK 进行客户端回退 {#5---sdk}

服务器端回退适用于原生 Claude API 和 AWS 上的 Claude Platform，但目前不适用于 Amazon Bedrock、Vertex AI、Microsoft Foundry 或 Message Batches API。对于这些平台，或任何希望在客户端实现回退逻辑的情况，Anthropic SDK（Python、TypeScript、Go、Java、C#）均提供**拒绝回退中间件**。

在客户端上配置一次回退模型列表和 `BetaFallbackState`，之后照常调用 `client.beta.messages`。该中间件会：

- 在 `stop_reason: "refusal"` 时使用列表中的下一个模型重试该轮请求（如果回退模型也拒绝，则继续沿链尝试；如果所有条目都拒绝，则返回最初的拒绝，而不是抛出异常）；
- **自动在每个请求中发送 `fallback-credit-2026-06-01` beta 标头**，因此无需自行管理令牌，就能享受[第 4 节](#4-计费变化)所述的缓存读取计费变化；
- 自动管理对话历史中的 `fallback` 内容块；
- 在 `BetaFallbackState` 中记录接受请求的模型，以便后续轮次继续固定使用该模型。

它与服务器端 `fallbacks` 参数**不能同时使用**；请选择其中一种。（如果应用安装了该中间件，但要发送服务器端 `fallbacks` 请求，请使用不带该中间件的另一个客户端实例。）

```python
from anthropic import Anthropic, BetaFallbackState, BetaRefusalFallbackMiddleware

# Install the middleware once, with your fallback chain. No per-request betas needed.
client = Anthropic(
    middleware=[BetaRefusalFallbackMiddleware([{"model": FALLBACK_MODEL}])],
)

state = BetaFallbackState()  # reuse across turns to pin follow-ups to the accepting model

# Non-streaming: a refused Fable turn is retried on Opus 4.8 transparently.
with state:
    message = client.beta.messages.create(
        model=PRIMARY_MODEL,
        max_tokens=1024,
        messages=[{"role": "user", "content": "Hello, Claude"}],
    )
print(f"served by: {message.model}")

# Streaming: on a refusal the middleware splices the fallback model's events
# onto the same open stream.
with (
    state,
    client.beta.messages.stream(
        model=PRIMARY_MODEL,
        max_tokens=1024,
        messages=[{"role": "user", "content": "Hello, Claude"}],
    ) as stream,
):
    for event in stream:
        if event.type == "text":
            print(event.text, end="", flush=True)
    final = stream.get_final_message()
print(f"\nserved by: {final.model}")
```


## 6. 常见反模式 {#6}

**每个请求都要设置回退，而不是每个账户只设置一次。** 没有账户级或会话级开关可以启用 Opus 4.8 回退。每次 API 调用都必须包含回退配置。未启用回退的调用会返回拒绝，而不会静默地在回退模型上重试。

**审查所有构造请求的代码路径。** 重试按钮、重新生成消息和工具调用续接等功能通常会自行构造请求，而这些请求可能会悄悄漏掉回退配置。请在每个入口都明确设置回退。（如需快速为整个代码库添加回退，请参见[迁移指南](https://platform.claude.com/docs/en/about-claude/models/migration-guide)和 [claude-api skill](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/claude-api-skill)。）

**对子代理调用也配置回退，并注意各代理的行为彼此独立。** 如果应用在一个会话中运行多个代理，每个代理的调用都需要回退配置。发生拒绝时，只有收到拒绝的代理会切换到回退模型，其他代理仍留在 Fable。不要假定一个代理的回退会应用于整个会话。（Claude Code 中的子代理也是如此：只有遇到拒绝的子代理会回退到 Opus，其余会话继续使用 Fable 5。）

**拒绝后重新提交相同请求，只会再次被拒绝。** 被拒绝的内容仍在对话历史中，因此向同一模型重新提交会再次触发拦截。当 `stop_reason: "refusal"` 时，请在回退模型上重试，并设置单独的标记，让路由器知道对话其余部分应继续使用回退模型。

**应根据 `usage.iterations` 而不是请求时指定的模型，构建实际服务模型的分析数据。** 响应中的 `model` 字段表示实际作答的模型，因此由回退模型处理的轮次会报告 Opus 4.8。使用*请求的*模型记录分析数据，在发生回退时就会出错。要可靠地判断每轮请求使用的模型，应检查最终用量记录中的 `usage.iterations`。

**谨慎处理流式传输被截断的情况。** 流中途遇到分类器拦截时，请省略回退之前出现的任何 `thinking`、`tool_use` 或其他内容块。被截断的 `tool_use` 块会变成无法解析的 JSON，而另一个模型的 `thinking` 块会导致后续调用失败。如果继续处理且未使用服务器端回退，请使用 `stop_details` 中的 `fallback_has_prefill_claim` 授权信息，而不要将部分响应粘贴到已完成的 assistant 轮次中。
