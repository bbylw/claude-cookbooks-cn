---
title: '使用 OpenTelemetry 跟踪 Claude API 请求和 Managed Agents 会话'
description: 'Claude 请求速度慢或成本高，并不能告诉你时间和令牌都花在了哪里。OpenTelemetry (OTel) span 可以，而它们来自两个地方。Claude SDK 会在你的进程内为每个发出的请求生成 span。Claude API 会在 Anthropic 侧为每个请求内部执行的工作生成 span，并将其直接发送…'
lastUpdated: 2026-10-13
sidebar:
  order: 3
---

Claude 请求速度慢或成本高，并不能告诉你时间和令牌都花在了哪里。OpenTelemetry (OTel) span 可以，而它们来自两个地方。Claude SDK 会在你的进程内为每个发出的请求生成 span。Claude API 会在 Anthropic 侧为每个请求内部执行的工作生成 span，并将其直接发送到你的可观测性后端。SDK 会为每个请求添加 `traceparent` 标头，API 则将自己的 span 挂接在它之下，因此两者会与您自己的处理程序和数据库 span 一起出现在同一条 trace 中。

本 notebook 会实时打印 SDK span。API 的 span 不会经过你的进程，因此在这里会以参考树的形式显示。两部分功能都处于 beta 阶段：span 名称和属性可能会随版本变化。

*Span* 是一个有名称、类型、状态和键值属性的计时步骤。*Trace* 是共享同一 trace ID 的 span 树。

| | SDK span | API span |
|---|---|---|
| 由谁生成 | 你的进程内的 `anthropic` 包 | Anthropic 内部的 Claude API |
| 覆盖范围 | SDK 发出的每个请求，以及其工具运行器辅助函数执行的每个工具（第 5 节） | API 在请求内部执行的工作：每次模型运行、每个服务器端工具（如 `web_search`）、每次上下文压缩，以及每个 Managed Agents 轮次（第 6 节） |
| Span 类型 | 请求为 `CLIENT`，工具为 `INTERNAL` | 请求为 `SERVER`，内部步骤为 `INTERNAL` |
| 接收方式 | 你自己的 OTel exporter（第 7 节） | 一个*目标端*：在 Console 中注册一次的后端 OTLP (OpenTelemetry Protocol) HTTPS 端点和身份验证标头（第 8 节） |
| 关联方式 | 每个请求上的 `traceparent` 标头 | API 读取该标头，并将自己的 span 设为 SDK span 的子级 |
| 适用范围 | Claude API、Amazon Bedrock、Google Vertex AI、Microsoft Foundry | 仅限 Claude API |

两部分都使用 [OpenTelemetry GenAI 语义约定](https://github.com/open-telemetry/semantic-conventions-genai)，因此能够识别 `gen_ai.*` 属性的后端无需自定义映射，就能呈现模型、令牌计数和消息。各官方 SDK 的 span 名称和属性相同。

完成后，你将能够：

- 逐个读取 SDK span 的属性，并了解应针对哪些属性设置告警、分组和求和
- 将 SDK span 嵌套在你自己的请求、流式响应、工具循环和 Managed Agents 会话 span 之下
- 导出到 OTLP 后端，并添加 Console 目标端，使 API 的 span 出现在同一条 trace 中

**文档**

- [Claude API 的 OpenTelemetry](https://platform.claude.com/docs/en/manage-claude/opentelemetry)：概览、内容模式、示例 trace、令牌计数
- [在 Claude SDK 中使用 OpenTelemetry](https://platform.claude.com/docs/en/manage-claude/opentelemetry/sdk)：所有语言的设置方法、每个客户端选项和环境变量
- [在 Claude API 中使用 OpenTelemetry](https://platform.claude.com/docs/en/manage-claude/opentelemetry/api)：目标端、投递方式、对完整对话进行采样
- [OpenTelemetry span 参考](https://platform.claude.com/docs/en/api/opentelemetry/spans)：所有 span、属性和父子关系

## 1. 设置 {#1-set-up}

**前提条件**

- Claude API 凭证：`ANTHROPIC_API_KEY`（设置在环境变量中，或放在此 notebook 同目录的 `.env` 文件中），或者通过 `ant auth login` 登录的配置文件。`anthropic.Anthropic()` 会自动查找两者
- Python 3.11+
- 熟悉 [Messages API](https://platform.claude.com/docs/en/api/messages)。第 6 节假定你了解 [Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) 的基础知识，需要具备 Managed Agents beta 使用权限，并会创建一个云环境和一个简短会话
- 可选，第 7 节需要：OTLP 端点及其身份验证标头
- 可选，第 8 节需要：Anthropic 组织的管理员角色

`anthropic` 包只依赖接口包 `opentelemetry-api`，它本身不会记录任何内容。请同时安装 `opentelemetry-sdk` 和一个 exporter：

```python
%%capture
%pip install -qU "anthropic>=1.14.0" opentelemetry-sdk opentelemetry-exporter-otlp-proto-http python-dotenv
```


*Tracer provider* 会创建 span 并将其交给 *span processor*，再由后者传给 *exporter*。本 notebook 会在同一个 provider 上注册两个 processor：

- 内存 exporter，用于在每个小节中打印其生成的 span
- 仅在设置了 `OTEL_EXPORTER_OTLP_ENDPOINT` 时添加的 OTLP exporter，这样同一批 span 也会发送到你的后端（第 7 节）

`trace.set_tracer_provider()` 会将该 provider 设为全局 provider。SDK 会向全局 provider 写入数据，因此 `anthropic.Anthropic()` 无需任何追踪参数。请在首次需要追踪的调用之前注册 provider。

```python
import json
import os
from collections import defaultdict

import anthropic
from dotenv import load_dotenv
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

load_dotenv()

MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
BETAS = ["managed-agents-2026-04-01"]  # beta header for the Managed Agents calls in section 6

# service.name is how your backend labels these spans. The API's spans arrive as "claude-platform".
provider = TracerProvider(resource=Resource.create({"service.name": "otel-cookbook"}))

memory_exporter = InMemorySpanExporter()
provider.add_span_processor(SimpleSpanProcessor(memory_exporter))

if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    # Reads OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS from the environment.
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))

trace.set_tracer_provider(provider)
tracer = trace.get_tracer("otel-cookbook")

client = anthropic.Anthropic()
print("anthropic", anthropic.__version__)
client.open_telemetry
```


`client.open_telemetry` 会显示合并构造函数参数和 `ANTHROPIC_OPEN_TELEMETRY*` 环境变量后的追踪设置。[SDK 指南](https://platform.claude.com/docs/en/manage-claude/opentelemetry/sdk)列出了所有选项，包括用于关闭单个客户端 span 的 `open_telemetry=False`。追踪和 `traceparent` 传播均已启用，且 `content_mode` 为 `metadata_only`：span 会携带标识符、时间信息、令牌计数，以及你的工具和代理的名称与描述，但不包含提示词或响应。

下一个单元格会定义 `print_traces()`，将收集到的 span 按树形结构打印，并显示 `KEY_ATTRIBUTES` 中列出的属性，然后清空缓冲区。传入 `show="all"` 可打印所有属性。

```python
KEY_ATTRIBUTES = [
    "gen_ai.operation.name",
    "gen_ai.request.model",
    "gen_ai.request.stream",
    "gen_ai.response.model",
    "gen_ai.conversation.id",
    "gen_ai.agent.id",
    "gen_ai.agent.name",
    "anthropic.session.id",
    "anthropic.session.environment.id",
    "anthropic.environment.id",
    "gen_ai.tool.name",
    "gen_ai.tool.call.id",
    "anthropic.message.stop_reason",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.cache_read.input_tokens",
    "gen_ai.usage.output_tokens",
    "gen_ai.response.time_to_first_chunk",
    "anthropic.request.id",
    "http.response.status_code",
    "error.type",
    "gen_ai.system_instructions",
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.tool.call.arguments",
    "anthropic.tool_result.content",
    "anthropic.content.truncated",
]


def print_traces(show: str = "key") -> None:
    spans = sorted(memory_exporter.get_finished_spans(), key=lambda s: s.start_time or 0)
    memory_exporter.clear()
    span_ids = {s.context.span_id for s in spans}
    children = defaultdict(list)
    roots = []
    for s in spans:
        parent_id = s.parent.span_id if s.parent else None
        (children[parent_id] if parent_id in span_ids else roots).append(s)

    def walk(span, depth):
        pad = "    " * depth
        seconds = (span.end_time - span.start_time) / 1e9
        kind, status = span.kind.name, span.status.status_code.name
        print(f"{pad}{span.name}  [{kind}  {status}  {seconds:.2f}s]")
        if show == "all":
            keys = list(span.attributes)
        else:
            keys = [k for k in KEY_ATTRIBUTES if k in span.attributes]
        for k in keys:
            print(f"{pad}  │ {k} = {span.attributes[k]}")
        for child in children[span.context.span_id]:
            walk(child, depth + 1)

    for root in roots:
        print(f"── trace {root.context.trace_id:032x}")
        walk(root, 0)
        print()
```


## 2. 跟踪一次 Messages API 请求 {#2-trace-a-messages-api-request}

发送一个请求，并打印其 span 的每个属性。这里使用 `with_raw_response` 只是为了展示 SDK 添加的 `traceparent` 标头。普通的 `client.messages.create()` 会生成相同的 span。

```python
raw = client.messages.with_raw_response.create(
    model=MODEL,
    max_tokens=100,
    messages=[{"role": "user", "content": "In one word, what is the capital of France?"}],
)
message = raw.parse()
print("Claude:", message.content[0].text)
print("traceparent sent:", raw.http_response.request.headers["traceparent"])
print()
print_traces(show="all")
```


### 如何读取此 span {#how-to-read-this-span}

**名称和类型。** 名称由 `anthropic.` 加上去掉 `beta` 的 API 方法名（点号保留）组成：`client.messages.create()` 会变成 `anthropic.messages.create`，而 `client.beta.sessions.events.send()` 会变成 `anthropic.sessions.events.send`。类型为 `CLIENT`，因为这是 SDK 对出站请求的记录。针对同一请求的 API span 名称相同，类型为 `SERVER`；当它到达你的后端时，会直接挂在此 span 之下（第 8 节）。

**状态。** `OK` 表示调用成功返回。`ERROR` 表示调用引发异常，`error.type` 会说明原因：例如 `rate_limit_error` 或 `overloaded_error` 这样的 API 错误类型、`502` 这样的 HTTP 状态码，或者传输失败时的 `connection_error` / `client_timeout_error`。一个 span 覆盖整个调用过程，包括重试；如果 SDK 执行了重试，就会出现 `http.request.resend_count`。

**`traceparent` 标头**是 API 查找此 span 的方式。其格式为 `00-<trace id>-<span id>-<flags>`。Trace ID 与下方打印的 ID 相同，span ID 则是此 span 的 ID，因此 API 会将自己的 `SERVER` span 设为此 span 的子级。`flags` 中的第 0 位是采样标志，第 1 位用于标记 trace ID 是随机生成的，因此 `03` 表示两者均已设置。SDK 会通过应用程序的全局 *propagator*（将 trace 上下文序列化到标头中的 OTel 组件）写入此标头；因此，如果系统其余部分配置了 B3 等其他格式，请同时添加 W3C trace-context propagator，否则 API 将无法读取该标头。

**属性，按组分类：**

| 分组 | 属性 | 含义 |
|---|---|---|
| 操作 | `gen_ai.operation.name=chat`、`gen_ai.provider.name=anthropic` | GenAI 约定标记，后端用它们识别 LLM 调用 |
| 请求 | `gen_ai.request.model`、`gen_ai.request.max_tokens`，以及在你设置时出现的 `gen_ai.request.temperature`、`gen_ai.request.top_p`、`gen_ai.request.top_k`、`gen_ai.request.stream`、`gen_ai.request.reasoning.level`（即 `effort` 设置）、`anthropic.thinking.type`、`anthropic.beta` | 你提出的请求内容 |
| 响应 | `gen_ai.response.id`（`msg_` ID）、`gen_ai.response.model`、`anthropic.message.stop_reason`、`anthropic.response.service_tier` | 返回的内容。如果你传入了别名，或请求由回退模型处理，`response.model` 就会与 `request.model` 不同。针对 `stop_reason=max_tokens` 设置告警，以发现被截断的回答 |
| 用量 | `gen_ai.usage.input_tokens`、`gen_ai.usage.output_tokens`、`gen_ai.usage.cache_read.input_tokens`、`gen_ai.usage.cache_write.input_tokens`、`anthropic.usage.cache_creation.ephemeral_5m_input_tokens` 和 `ephemeral_1h_input_tokens`、`gen_ai.usage.reasoning.output_tokens` | 令牌计数。`gen_ai.usage.input_tokens` 是 `Message` 对象中的 `usage.input_tokens + cache_read_input_tokens + cache_creation_input_tokens`，因此已包含缓存属性，不应再次将它们相加。推理（thinking）令牌属于 `output_tokens` 的一部分 |
| 关联信息 | `anthropic.request.id`、`anthropic.organization.id`、`anthropic.workspace.id` | `anthropic.request.id` 是响应标头中的 `request-id`：向支持团队求助时请提供此 ID，并用它将此 span 与 API 的 `SERVER` span 配对。组织 ID 和工作区 ID 可让你在共享后端中按工作区拆分流量 |
| HTTP | `http.request.method`、`http.route`、`http.response.status_code`、`url.full`，以及其他 `url.*` 和 `server.*` 客户端属性 | 标准 HTTP 客户端语义，因此通用 HTTP 仪表板也能使用 |

## 3. 将 SDK span 嵌套在你自己的 span 之下，并记录内容 {#3-nest-sdk-spans-under-your-own-and-record-content}

与第 2 节相比：

1. 调用在 `tracer.start_as_current_span("answer_question")` 中运行，因此 SDK span 会成为它的子级。在生产环境中，外层 span 通常是你的请求处理程序或后台任务。
2. 第二个客户端将 `traces.content_mode` 设为 `content`。它的 span 会增加 `gen_ai.system_instructions`、`gen_ai.input.messages` 和 `gen_ai.output.messages`。环境变量 `ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE=content` 可对每个客户端执行同样的设置。
3. `with_options()` 会为调用添加 `conversation_id` 标签，并将其写入 `gen_ai.conversation.id`。多轮对话中的每个请求都使用相同的 ID，以便后端将它们分组。即使在 `metadata_only` 模式下也会导出此 ID，因此不要在其中放入用户数据。`with_options()` 会替换整个 `open_telemetry` 选项，而不是合并选项，因此应将客户端当前的值展开到新选项中，如单元格中对 `content_client.open_telemetry` 的处理方式。

```python
content_client = anthropic.Anthropic(open_telemetry={"traces": {"content_mode": "content"}})
conversation = content_client.with_options(
    open_telemetry={**content_client.open_telemetry, "conversation_id": "conv_sky_0001"}
)

with tracer.start_as_current_span("answer_question"):
    reply = conversation.messages.create(
        model=MODEL,
        max_tokens=200,
        system="Answer in one short sentence.",
        messages=[{"role": "user", "content": "Why is the sky blue?"}],
    )
print("Claude:", reply.content[0].text)
print()
print_traces()
```


你的 `answer_question` span 的状态为 `UNSET`，因为你的代码没有设置状态。后端会将 `UNSET` 视为成功，因此这不会造成问题。

这三个内容属性是 GenAI conventions 消息格式中的 JSON 字符串，而不是 Messages API 格式。每条消息都是 `{"role", "parts": [...]}`，每个 part 都有一个 `type`：

| Messages API 块 | span 中的 Part |
|---|---|
| `text` | `{"type": "text", "content": "..."}` |
| `thinking` | `{"type": "reasoning", "content": "..."}`（块的 `signature` 字段会被丢弃） |
| `tool_use`、`server_tool_use`、`mcp_tool_use` | `{"type": "tool_call", "id", "name", "arguments"}` |
| `tool_result` 和服务器工具结果 | `{"type": "tool_call_response", "id", "response": [...]}` |
| `image`、`document`，以及其他任何内容 | `{"type": "anthropic_image"}` 等：仅记录类型，绝不记录数据 |

SDK 会将每个 span 的内容限制为 750,000 字节（`traces.max_content_bytes`）。超过上限时，它会保留最新的轮次，也就是你调试时最需要查看的内容：它会先移除 system prompt 和最早的消息，并设置 `anthropic.content.truncated=true`。字段限制较小的后端需要设置更低的上限，例如 Honeycomb 的字段限制为 64 KB，可设置为 `{"traces": {"max_content_bytes": 50_000}}`。

提示和响应通常包含用户数据；导出后，这些数据会按照你的后端保留策略存储，而不是按照 Anthropic 的策略存储。除非你的数据处理政策涵盖提示导出，否则生产环境应保持 `metadata_only`。`metadata_only` 仍会导出工具名称和描述、代理名称、MCP（Model Context Protocol）服务器名称，以及你的 `conversation_id`。

## 4. 跟踪流式传输 {#4-trace-a-stream}

流式请求使用相同的 span 名称，并额外包含两个属性：`gen_ai.request.stream=true`，以及 `gen_ai.response.time_to_first_chunk`，即从发送请求到收到第一个 `content_block_delta` 事件所经过的秒数。将后者用作首 token 延迟指标。当扩展思考内容以流式方式传输时，第一个 delta 是思考内容的 delta，而不是可见文本。

```python
with tracer.start_as_current_span("stream_haiku"):
    with content_client.messages.stream(
        model=MODEL,
        max_tokens=2000,
        messages=[{"role": "user", "content": "Write a haiku about distributed tracing."}],
    ) as stream:
        for text in stream.text_stream:
            print(text, end="", flush=True)
print("\n")
print_traces()
```


如果模型在回答前进行了思考，`gen_ai.output.messages` 会在 `text` part 之前包含一个 `reasoning` part。这就是 span 形式的 `thinking` 块（见第 3 节中的表格），其 token 计入 `gen_ai.usage.output_tokens`，这也是为什么一首 17 音节的俳句可能会消耗一百多个输出 token。

流式 span 的规则：

- span 会在流读取完毕或关闭时结束，而不是在收到响应头时结束。它的持续时间是整个响应的挂钟时间。如果你提前停止读取，请关闭流（`with` 块会执行此操作），否则 span 会保持打开状态。提前关闭的流会以 `UNSET` 而非 `OK` 状态结束。
- 只有 `messages.stream()` 会记录 `gen_ai.output.messages`，因为它会累积最终消息。`messages.create(stream=True)` 会产生原始事件，因此它的 span 有用量和停止原因，但没有输出内容。
- 你在读取循环内启动的 span 是 SDK span 的同级 span，而不是其子 span，因为循环体运行时，SDK span 并非当前 span。若要将每个数据块的处理与请求关联起来，请像这里的 `stream_haiku` 一样，用你自己的 span 包住调用和循环。

## 5. 跟踪工具运行器 {#5-trace-the-tool-runner}

`client.beta.messages.tool_runner()` 会在 Claude 与你的工具之间循环，直到 Claude 不再请求调用工具。启用跟踪后，循环、每个请求和每次工具执行都会各自产生 span。跟踪树会显示一个问题经历了多少次往返，以及时间花在了哪里。

```python
from anthropic import beta_tool


@beta_tool
def get_weather(city: str) -> str:
    """Get the current weather for a city."""
    # A real tool would call a weather API here. With HTTP client instrumentation
    # installed, that call would get its own span under this tool's span.
    return json.dumps({"city": city, "temp_c": 18, "conditions": "fog"})


with tracer.start_as_current_span("weather_question"):
    runner = content_client.beta.messages.tool_runner(
        model=MODEL,
        max_tokens=500,
        tools=[get_weather],
        messages=[{"role": "user", "content": "Weather in San Francisco? One sentence."}],
    )
    final = runner.until_done()
print("Claude:", final.content[-1].text)
print()
print_traces()
```


- **`anthropic.messages.tool_runner`**（`INTERNAL`，`gen_ai.operation.name=invoke_agent`）涵盖整个循环。其持续时间就是问题的端到端延迟。它没有用量属性，因此应将其子 span 的用量相加来计算成本。如果你停止运行器且不打算恢复，请调用 `runner.close()`，这也会结束此 span。
- **第一个 `anthropic.messages.create`** 以 `anthropic.message.stop_reason=tool_use` 结束；在内容模式下，它的 `gen_ai.output.messages` 会包含一个 `tool_call` part，其中带有 Claude 选定的参数。
- **`anthropic.custom_tool_use get_weather`**（`INTERNAL`，`gen_ai.operation.name=execute_tool`）是你的函数运行时产生的 span。工具 span 的名称由工具类型、一个空格和工具名称组成。`gen_ai.tool.call.id` 是三个 span 之间的关联键：同一个 `toolu_` ID 会出现在前一个请求输出中的 `tool_call` part，以及下一个请求输入中的 `tool_call_response` part。在内容模式下，`gen_ai.tool.call.arguments` 和 `anthropic.tool_result.content` 分别保存输入和输出。如果函数抛出异常，此 span 的状态会变为 `ERROR`，并带有 `error.type=tool_error`，循环则会将错误文本作为工具结果继续执行。
- **第二个 `anthropic.messages.create`** 以 `end_turn` 结束。它的 `gen_ai.usage.input_tokens` 因工具调用和结果而增加，这就是这次往返中可见的成本。

工具 span 有三种：

- `anthropic.custom_tool_use <name>`：由你定义并由 SDK 工具运行器运行的工具。仅有 SDK span。
- `anthropic.mcp_tool_use <name>`：来自 MCP 服务器、由 SDK 的 MCP 辅助工具或 API 的 MCP 连接器运行的工具。
- `anthropic.tool_use <name>`：由 API 运行的服务器工具（例如 `web_search`），或 Managed Agents 预置工具集中的工具（例如 `bash`）。仅有 API span；在 Messages API 中，它们位于请求的 `SERVER` span 下，在 Managed Agents 会话中则位于 turn span 下。

## 6. 跟踪 Managed Agents 会话 {#6-trace-a-managed-agents-session}

Managed Agents 会话会在 Anthropic 的基础设施上运行代理循环，并在一个 *环境*（代理工具执行所在的容器）中执行，因此 turn、模型请求和工具集工具 span 都是 API span。SDK 会为每个 Sessions API 请求提供一个 span，而其中的 `traceparent` 标头会将 API 的 turn span 纳入你的跟踪中。你在本地运行的自定义工具，则会产生你为其指定的 span。

此示例使用预置工具集（`agent_toolset_20260401`：bash、文件读取/写入/编辑和搜索工具）以及一个自定义工具来定义代理，然后将 `initial_events` 传给 `sessions.create`，使会话及其第一个 turn 在一次请求中启动。API 会将 turn 设为启动该 turn 的请求的子级，因此第一个 `anthropic.session.turn` span 位于 `anthropic.sessions.create` 之下。如果没有 `initial_events`，它就会位于第一个 `sessions.events.send` 之下。

```python
agent = client.beta.agents.create(
    name="release-notes-helper",
    description="Looks up a package version and reports on it.",
    model=MODEL,
    system="You are concise. Use tools when they help. Reply in two sentences or fewer.",
    tools=[
        {"type": "agent_toolset_20260401"},
        {
            "type": "custom",
            "name": "get_latest_version",
            "description": "Return the latest released version of a package on the internal registry.",
            "input_schema": {
                "type": "object",
                "properties": {"package": {"type": "string"}},
                "required": ["package"],
            },
        },
    ],
    betas=BETAS,
)
environment = client.beta.environments.create(
    name="otel-cookbook",
    config={
        "type": "anthropic_cloud",
        "networking": {"type": "limited"},
    },  # no outbound network needed
    betas=BETAS,
)
print(f"agent {agent.id} v{agent.version}, environment {environment.id}")
print_traces()
```


创建资源的调用会将新 ID 放到各自的 span 上（`gen_ai.agent.id`、`anthropic.environment.id`），因此你可以找到创建任意资源的请求。

下面的代码单元会像 Web 处理程序或队列消费者一样，用一个 `handle_ticket` span 包住整个会话。在其中：

1. 使用 `initial_events` 调用 `sessions.create`，创建一个已处于 `running` 状态的会话。
2. 循环读取事件流，直到出现 `session.status_idle`。当停止原因是 `requires_action` 时，表示代理正在等待自定义工具，因此代码会在该工具自己的 span 中运行它，并发送一个 `user.custom_tool_result`。此 `events.send` 请求会启动第二个 turn，循环随后会重新打开流来读取它，因此输出中会有两个 `events.stream` span。
3. 出现其他任何停止原因（`end_turn`、`retries_exhausted`）时，循环就会退出。

```python
import datetime


def get_latest_version(package: str) -> str:
    released = datetime.date.today() - datetime.timedelta(days=3)
    return json.dumps({"package": package, "version": "4.2.0", "released": released.isoformat()})


with tracer.start_as_current_span("handle_ticket") as span:
    session = client.beta.sessions.create(
        agent=agent.id,
        environment_id=environment.id,
        title="OTel cookbook demo",
        initial_events=[
            {
                "type": "user.message",
                "content": [
                    {
                        "type": "text",
                        "text": "Find the latest version of the `acme-billing` package with your tool, "
                        f"then use bash to compute how many days ago it was released (today is {datetime.date.today()}).",
                    }
                ],
            }
        ],
        betas=BETAS,
    )
    span.set_attribute("anthropic.session.id", session.id)
    print(f"session {session.id} is {session.status}\n")

    pending_tool_calls = {}
    done = False
    while not done:
        with client.beta.sessions.events.stream(session.id, betas=BETAS) as events:
            for event in events:
                if event.type == "agent.custom_tool_use":
                    pending_tool_calls[event.id] = event
                elif event.type == "agent.tool_use":
                    print(f"[{event.name}] {json.dumps(event.input)[:80]}")
                elif event.type == "agent.message":
                    print("".join(b.text for b in event.content if b.type == "text"))
                elif event.type == "session.status_idle":
                    if event.stop_reason.type != "requires_action":
                        done = True
                        break
                    results = []
                    for event_id in event.stop_reason.event_ids:
                        call = pending_tool_calls.pop(event_id)
                        with tracer.start_as_current_span(
                            f"run_tool {call.name}",
                            attributes={
                                "gen_ai.operation.name": "execute_tool",
                                "gen_ai.tool.name": call.name,
                                "gen_ai.tool.call.id": call.id,
                                "anthropic.session.id": session.id,
                            },
                        ):
                            output = get_latest_version(**call.input)
                        print(f"[{call.name}] {call.input} -> {output}")
                        results.append(
                            {
                                "type": "user.custom_tool_result",
                                "custom_tool_use_id": call.id,
                                "content": [{"type": "text", "text": output}],
                            }
                        )
                    client.beta.sessions.events.send(session.id, events=results, betas=BETAS)
                    break  # reopen the stream for the next turn

print()
print_traces()
```


### 如何读取会话跟踪 {#how-to-read-a-session-trace}

`handle_ticket` 下的 SDK span：

- **`anthropic.sessions.create`** 包含 `anthropic.session.id`、`gen_ai.agent.id`、`gen_ai.agent.name`、`gen_ai.request.model` 和 `anthropic.session.environment.id`。此会话后续的 SDK 和 API span 都会带有相同的 `anthropic.session.id`。按此 ID 分组，即可查看跨请求和跟踪的同一个会话。也应在你自己的 span 上设置此 ID（此代码单元会在 `handle_ticket` 上设置），这样同一个查询也能找到它们。请求会在 turn 开始后立即返回，因此 API 的 turn span 会比它所属的请求 span 持续更久。
- **`anthropic.sessions.events.stream`** 的状态是 `UNSET`，而不是 `OK`。事件流没有自然结束点，因此关闭它代表取消，而非成功（规则与第 4 节相同）。预期每个 `events.stream` span 都是 `UNSET`，仅对 `ERROR` 发出告警。
- **`run_tool get_latest_version`** 是你自己的 span。SDK 并未运行此工具，因此名称和属性由你决定。此代码单元沿用 SDK 的惯例（`gen_ai.operation.name=execute_tool`、`gen_ai.tool.name`、`gen_ai.tool.call.id`、`anthropic.session.id`），使其能在仪表板中与工具运行器 span 对应。`client.beta.sessions.events.tool_runner()` 辅助工具会替你运行工具，并产生带有这些属性的 `anthropic.custom_tool_use <name>` span。

添加目标后，API 会补充以下内容（见第 8 节）。*线程*是一个代理在会话中的对话：单代理会话有一个线程，多代理会话则每个子代理各有一个线程。这些 span 会以 `service.name=claude-platform` 到达，并通过 `traceparent` 挂接到 SDK span 之下：

```
handle_ticket                                      INTERNAL  (yours)
├── anthropic.sessions.create                      CLIENT    (SDK)
│   └── anthropic.sessions.create                  SERVER    (API)
│       └── anthropic.session.turn                 INTERNAL  stop_reason=requires_action
│           └── anthropic.model_request            INTERNAL  gen_ai.usage.*  (asks for get_latest_version)
├── anthropic.sessions.events.stream               CLIENT    (SDK)
│   └── anthropic.sessions.events.stream           SERVER    (API)
├── run_tool get_latest_version                    INTERNAL  (yours)
├── anthropic.sessions.events.send                 CLIENT    (SDK)
│   └── anthropic.sessions.events.send             SERVER    (API)
│       └── anthropic.session.turn                 INTERNAL  stop_reason=end_turn
│           ├── anthropic.model_request            INTERNAL  gen_ai.usage.*
│           ├── anthropic.tool_use bash            INTERNAL  gen_ai.tool.call.id
│           └── anthropic.model_request            INTERNAL  gen_ai.usage.*  (final answer)
└── anthropic.sessions.events.stream               CLIENT    (SDK)
    └── anthropic.sessions.events.stream           SERVER    (API)
```

- **`anthropic.session.turn`**（`gen_ai.operation.name=invoke_agent`）是在一个线程上的一次智能体轮次，从 `running` 到空闲。它的父级是启动它的请求：`initial_events` 对应 `sessions.create`，后续消息和工具结果对应 `sessions.events.send`。`anthropic.session.turn.stop_reason` 与循环从空闲事件中读取到的停止原因相同（`end_turn`、`requires_action`、`retries_exhausted`）。当目标的内容模式为完整内容时，该轮次包含 `gen_ai.input.messages` 和 `gen_ai.output.messages`；线程的第一轮还包含 `gen_ai.system_instructions`。SDK 客户端的 `content_mode` 不会影响 API span。
- **`anthropic.model_request`** 是该轮次中的一次模型调用，包含 `gen_ai.usage.*` 属性。要统计某个会话的 token 总数，请对其 `anthropic.model_request` span 求和（如果使用评估结果，还要加上 `anthropic.session.outcome_evaluation` span）。轮次 span 不包含使用量属性，因此对整个 trace 求和不会重复计数。
- **`anthropic.tool_use <name>`** 是 API 在环境中运行的预构建工具集工具。`anthropic.mcp_tool_use <name>` 是 MCP 工具，包含 `anthropic.mcp.server.name`。
- API 的轮次、模型请求和工具 span 上的 **`gen_ai.conversation.id`** 是线程 ID。按它分组并按开始时间排序，就能将一个线程作为对话记录阅读。在多智能体会话中，另一个线程上的轮次会嵌套在调用它的轮次下；因另一个线程回复而启动的轮次没有父请求，因此会开始一条新 trace，可通过 `anthropic.session.id` 找到。此线程 ID 与第 3 节中设置的 `conversation_id` 不同，后者只用于标记 SDK span。

## 7. 将 span 发送到你的后端 {#7-send-spans-to-your-backend}

SDK 没有自己的导出器设置。它会将数据发送到你注册的 provider，因此发送 span 使用的是标准 OTel 配置。启动内核前设置 OTLP 环境变量；设置单元格中的 `BatchSpanProcessor(OTLPSpanExporter())` 会导出此笔记本生成的每个 span：

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318"          # base URL, the exporter appends /v1/traces
export OTEL_EXPORTER_OTLP_HEADERS="authorization=Bearer <token>"    # comma-separated key=value pairs, if your backend needs auth
export OTEL_SERVICE_NAME="ticket-service"                           # optional, overrides the Resource in code
```

`http://localhost:4318` 是本地 OpenTelemetry Collector 的默认 OTLP/HTTP 端口。它是与供应商无关的代理，可批处理、重试、脱敏，并将 span 分发到一个或多个后端。各主要后端也都提供直接的 OTLP/HTTP 端点及认证标头文档。在生产环境中，应在服务与供应商之间部署 Collector，这样应用程序代码就无需保存供应商凭据；使用 `BatchSpanProcessor` 而不是 `SimpleSpanProcessor`，并在退出时调用 `provider.shutdown()`，以确保刷新最后一批数据。

```python
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    provider.force_flush()
    print("Flushed SDK spans to", os.environ["OTEL_EXPORTER_OTLP_ENDPOINT"])
else:
    print("OTEL_EXPORTER_OTLP_ENDPOINT is not set, spans stayed in memory.")
```


## 8. 将 API 的 spans 加入同一条 trace {#8-add-the-apis-spans-to-the-same-trace}

SDK spans 会在网络边界处停止。模型运行、服务器工具、上下文压缩和 Managed Agents 轮次都发生在 API 内部。API 会将这些内容作为自己的 spans 导出到一个*目标端点*：一个 OTLP/HTTP 端点，以及你在组织中注册的请求头（最多 10 个，每个目标端点可应用于所有或部分工作区）。目标端点无需更改代码，且适用于组织中的所有客户端，无论是否使用 SDK。

要添加目标端点（仅限组织管理员），请前往 Console 中的 [Settings > Telemetry destinations](https://platform.claude.com/settings/telemetry-destinations)，选择 **Add destination**，选取你的服务提供商或 **Custom**，然后填写：

| 字段 | 值 |
|---|---|
| OTLP endpoint URL | 后端 OTLP/HTTP 端点的 HTTPS 基础 URL：使用 443 端口、主机名而非 IP 地址，且不能发生重定向。API 只会向公共 HTTPS 主机发送数据，因此目标端点不能指向内部基础设施。不要追加 `/v1/traces` |
| Request headers | 后端的身份验证请求头。保存后，值只能写入，无法读取 |
| Content mode | **Metadata only** 或 **Full content**。此设置独立于 SDK 的 `traces.content_mode`，因此请分别仔细设置 |
| Workspaces | 全部、指定工作区，或全部但排除指定工作区 |
| Maximum content size | 可选。留空表示每个 span 最多 8 MiB。若后端的字段大小限制较小，请调低此值 |

API 会以 gzip 压缩的 OTLP/HTTP protobuf 格式至少投递一次（通过 trace ID 与 span ID 去重），并在收到第一个 span 后约一分钟内将目标端点标记为 **Healthy**。如果目标端点发生重定向、解析到私有 IP，或连续 24 小时投递失败，API 就会将其禁用。

### 将 API spans 与 SDK spans 配对 {#pair-api-spans-with-sdk-spans}

在后端按 `service.name = claude-platform` 筛选，即可只查看 API spans。对于 Messages API 请求，API 会发出一个与 SDK span 同名的 `SERVER` span，并在其下为执行的每个步骤各发出一个 span：

```
anthropic.messages.create                SERVER    parented under the SDK CLIENT span by traceparent
├── anthropic.model_request              INTERNAL  one per model run, with gen_ai.usage.*
├── anthropic.tool_use web_search        INTERNAL  one per server-tool use (anthropic.mcp_tool_use <name> for the MCP connector)
├── anthropic.model_request              INTERNAL  the run after the tool result
└── anthropic.compaction                 INTERNAL  when context compaction ran, with its own usage
```

配置好目标端点并将 `web_search` 添加到其工具后，第 5 节中的工具运行器 trace 会变成：

```
weather_question                                   INTERNAL  (yours)
└── anthropic.messages.tool_runner                 INTERNAL  (SDK)
    ├── anthropic.messages.create                  CLIENT    (SDK)
    │   └── anthropic.messages.create              SERVER    (API)
    │       ├── anthropic.model_request            INTERNAL
    │       ├── anthropic.tool_use web_search      INTERNAL
    │       └── anthropic.model_request            INTERNAL  asks for get_weather
    ├── anthropic.custom_tool_use get_weather      INTERNAL  (SDK)
    └── anthropic.messages.create                  CLIENT    (SDK)
        └── anthropic.messages.create              SERVER    (API)
            └── anthropic.model_request            INTERNAL  final answer
```

启用两种来源后，请遵循以下四条规则，确保查询正确：

- **按类型或服务区分成对的 spans。** SDK span 的类型是 `CLIENT`，来自你的 `service.name`。API span 的类型是 `SERVER`，来自 `claude-platform`。两者都带有相同的 `anthropic.request.id`。
- **每个请求只从一个来源统计 token。** `CLIENT` span、`SERVER` span 及其下的 `anthropic.model_request` spans 都会报告相同的用量。请汇总 `SERVER` spans 或其 `anthropic.model_request` 子 spans，绝不要两者都汇总；如果存在 `anthropic.compaction` spans，也要将其计入。对于 Managed Agents，请汇总 `anthropic.model_request` 和 `anthropic.session.outcome_evaluation`。
- **你的采样器决定 API span 的数量。** 如果采样器丢弃某条 trace，`traceparent` 中的采样位就会关闭，API 不会为该请求发出任何内容。没有 `traceparent` 的请求会在一条新 trace 中获得 API spans。
- **不要根据 spans 计算费用。** 投递至少一次，因此可能出现重复；目标端点被禁用或 trace 未被采样时，也会丢失 spans。请使用 [Usage and Cost API](/docs/observability/observability-usage-cost-api/) 进行核算。

## 9. 清理 {#9-clean-up}

归档操作不可撤销。跳过此单元格，即可保留 agent 和环境以供复用。`provider.shutdown()` 会结束此内核的 tracing，因此在重新运行前面的单元格之前，请重启内核。

```python
client.beta.sessions.archive(session.id, betas=BETAS)
client.beta.agents.archive(agent.id, betas=BETAS)
client.beta.environments.archive(environment.id, betas=BETAS)
memory_exporter.clear()
provider.shutdown()  # flushes the OTLP batch processor if one was added
print("archived and flushed")
```


## 将其用于生产环境 {#taking-this-to-production}

- 将每个工作单元（请求处理程序、队列消息、定时任务运行）包装在一个你创建的 span 中，并在其中调用 SDK，这样 SDK 和 API spans 就会归入触发该操作的 span 下。
- 通过带有 `BatchSpanProcessor` 的 OpenTelemetry Collector 导出；在数据策略另有规定之前，将 `content_mode` 保持为 `metadata_only`；并在 Console 中为每个后端注册一个目标端点。
- 针对 `ERROR` 状态和 `anthropic.message.stop_reason=max_tokens` 设置告警。对于 stream 和 event-stream spans，`UNSET` 属于正常情况。
- 每个请求只从一个来源构建成本视图：使用 `SERVER` spans 或 `anthropic.model_request`，不要再与 `CLIENT` span 的数据叠加。请与 Usage and Cost API 的数据进行核对。

## 文档 {#documentation}

- [Claude API 的 OpenTelemetry](https://platform.claude.com/docs/en/manage-claude/opentelemetry)：概览、内容模式、trace 示例、token 统计
- [在 Claude SDK 中使用 OpenTelemetry](https://platform.claude.com/docs/en/manage-claude/opentelemetry/sdk)：各语言的设置方法、所有客户端选项和环境变量
- [在 Claude API 中使用 OpenTelemetry](https://platform.claude.com/docs/en/manage-claude/opentelemetry/api)：目标端点、投递、对整个对话进行采样
- [OpenTelemetry span 参考](https://platform.claude.com/docs/en/api/opentelemetry/spans)：所有 span、属性及父子关系
