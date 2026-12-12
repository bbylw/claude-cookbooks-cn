---
title: '从 OpenAI Agents SDK 迁移'
description: '如果你的应用基于 OpenAI Agents SDK，并想将其移植到 Claude Agent SDK，本笔记本将通过一个示例——费用审批代理——逐一映射各项基本构件。'
lastUpdated: 2026-03-09
sidebar:
  order: 5
---

如果你的应用基于 OpenAI Agents SDK，并想将其移植到 Claude Agent SDK，本笔记本将通过一个示例——费用审批代理——逐一映射各项基本构件。

**迁移后你将获得什么。** Claude Agent SDK 与 Claude Code 运行在相同的运行时上——你可以直接使用内置的 `Read`、`Edit`、`Bash` 和 `Grep` 工具、用于限制代理可操作内容的分层权限系统、自动提示词缓存，以及用于流式传输进度或在运行中拦截的事件流直接访问能力。工具定义是显式的（你需要声明架构，而不是依赖类型提示内省），循环由你驱动。大多数移植工作会让每个工具的样板代码有所增加，但其他地方的样板代码会减少。

## 完成本笔记本后，你将能够： {#by-the-end-of-this-notebook-youll-be-able-to}

- 用 Claude 的对应实现替换 `@function_tool`、护栏和 `Runner.run`，而无需重写业务逻辑
- 移植单代理应用：自定义工具、输入/输出护栏、多轮会话和持久化恢复
- 知道何时应使用 `ClaudeSDKClient`，何时应使用无状态的 `query()` 函数
- 将 SDK 的 OpenTelemetry 导出接入现有的可观测性技术栈

两个 SDK 都会实时运行。你需要在 `.env` 中配置 `OPENAI_API_KEY` 和 `ANTHROPIC_API_KEY`。

| OpenAI Agents SDK | Claude Agent SDK |
|---|---|
| `Agent(name, instructions, tools)` | `ClaudeAgentOptions` + system prompt |
| `@function_tool` | `@tool` + `create_sdk_mcp_server` |
| `@input_guardrail` | 循环前调用的普通函数（或 `UserPromptSubmit` hook） |
| `@output_guardrail` | 对 `ResultMessage.result` 调用的普通函数 |
| `Runner.run(agent, msg)` | `ClaudeSDKClient` 上下文管理器 |
| `Sessions`（由客户端管理） | 重用同一个 `ClaudeSDKClient` |
| `conversation_id`（由服务器管理） | `resume=session_id`（由磁盘支持） |
| 内置追踪仪表板 | 原生支持 OTel——可接入现有的 Grafana/Datadog/Honeycomb |
| `handoffs=[...]` | `AgentDefinition` + Agent 工具——参见附录 |

## 示例：费用审批 {#the-example-expense-approval}

一个用于批准或标记费用提交的代理。一个工具（`check_policy`），一个输入护栏（如果没有金额则拒绝），以及循环。

我们先用 OpenAI Agents SDK 构建一次，然后逐一移植各项基本构件。

## 前提条件 {#prerequisites}

**必备知识**

- 熟悉 Python 中的 `async`/`await`
- 熟悉你要迁移的 OpenAI Agents SDK 基本构件

**必备工具**

- Python 3.11 或 3.12
- `ANTHROPIC_API_KEY`（[获取密钥](https://console.anthropic.com)）和 `OPENAI_API_KEY`（[获取密钥](https://platform.openai.com/api-keys)）——两个 SDK 都会实时运行

**建议：**

- 快速浏览[笔记本 00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/)，了解 `query()` 和 `ClaudeSDKClient` 的基础知识

> `openai-agents` 固定为 `0.9.3`——它还处于 1.0 之前，API 也经常变化。如果升级版本，请重新验证 `Agent`/`Runner`/`@function_tool` 的签名。

```python
%%capture
# openai-agents pinned to 0.9.3 — see prereqs note before bumping
%pip install "openai-agents==0.9.3" claude-agent-sdk python-dotenv
```


```python
import os
import re
from dataclasses import replace

from dotenv import load_dotenv

load_dotenv()

assert os.getenv("OPENAI_API_KEY"), "OPENAI_API_KEY missing from .env"
assert os.getenv("ANTHROPIC_API_KEY"), "ANTHROPIC_API_KEY missing from .env"

OAI_MODEL = "gpt-4.1"
CLAUDE_MODEL = "claude-sonnet-5-5"
```


```python
# ===== OpenAI Agents SDK — full implementation =====
from agents import Agent, GuardrailFunctionOutput, Runner, function_tool, input_guardrail


@function_tool
def check_policy(category: str, amount: float) -> dict:
    """Look up the expense policy for a category. Returns the approval limit. Valid categories: meals, travel, software, other."""
    limits = {"meals": 75.0, "travel": 500.0, "software": 200.0, "other": 50.0}
    return {
        "category": category,
        "limit": limits.get(category.lower(), 50.0),
        "requires_receipt": amount > 25.0,
    }


@input_guardrail
def has_dollar_amount(ctx, agent, user_input: str) -> GuardrailFunctionOutput:
    has_amount = bool(re.search(r"\$\d+", user_input))
    return GuardrailFunctionOutput(
        output_info={"has_amount": has_amount},
        tripwire_triggered=not has_amount,
    )


expense_agent = Agent(
    name="Expense Approver",
    instructions=(
        "You approve or flag expense submissions. "
        "Always call check_policy first to get the limit for the expense category. "
        "Approve if the amount is under the limit; otherwise flag for manager review."
    ),
    tools=[check_policy],
    input_guardrails=[has_dollar_amount],
    model=OAI_MODEL,
)


async def run_oai(msg: str) -> str:
    result = await Runner.run(expense_agent, msg)
    return result.final_output


print(await run_oai("Lunch with Acme, $47"))
```


## 逐项移植基本构件 {#porting-primitive-by-primitive}

### `@function_tool` → `@tool` + `create_sdk_mcp_server` {#function_tool-tool-create_sdk_mcp_server}

**OpenAI：** `@function_tool` 根据类型提示和文档字符串推导工具架构。装饰后的函数可直接放入 `tools=[...]`。

**Claude：** `@tool` 将名称、描述和架构作为显式参数——你写什么，模型就会看到什么。处理程序是 `async` 函数，接收一个 `args` 字典，并返回 `{"content": [{"type": "text", "text": ...}]}`。工具会被打包到一个进程内 MCP 服务器中（尽管名称如此，它不使用子进程或网络传输）；这是传给代理的基本单元。

函数内部的逻辑无需改变，只需更换包装层。

```python
import json

from claude_agent_sdk import create_sdk_mcp_server, tool


@tool(
    "check_policy",
    "Look up the expense policy for a category. Returns the approval limit. Valid categories: meals, travel, software, other.",
    {"category": str, "amount": float},
)
async def check_policy_claude(args):
    limits = {"meals": 75.0, "travel": 500.0, "software": 200.0, "other": 50.0}
    category, amount = args["category"], args["amount"]
    result = {
        "category": category,
        "limit": limits.get(category.lower(), 50.0),
        "requires_receipt": amount > 25.0,
    }
    return {"content": [{"type": "text", "text": json.dumps(result)}]}


policy_server = create_sdk_mcp_server(name="expense", tools=[check_policy_claude])
```


### `Agent(...)` → `ClaudeAgentOptions` {#agent-claudeagentoptions}

`ClaudeAgentOptions` 包含模型、工具和系统提示词——这些配置会实际发送给 Claude。护栏逻辑保留在应用代码中，而不是注册到框架对象上。OpenAI 的 `Agent` 则将这些内容整合在一起。

| `Agent(...)` 字段 | `ClaudeAgentOptions` 对应项 |
|---|---|
| `instructions=...` | `system_prompt=...` |
| `tools=[fn]` | `mcp_servers={...}` + `allowed_tools=[...]` |
| `model=...` | `model=...` |
| `name=...` | 不需要——options 是配置值，而不是具名实体。子代理名称设置在 `AgentDefinition` 上（参见附录）。 |
| `input_guardrails=[...]` | 在运行函数中调用——参见下一节 |

`allowed_tools` 中的工具名称遵循 `mcp__{server_name}__{tool_name}` 模式。

> **关于权限的说明：** `allowed_tools` 是一条允许规则——它让代理可以使用该工具。代理是否可以在无需用户批准的情况下调用它，取决于 `permission_mode`。像 `check_policy` 这样的只读自定义工具默认可以自由运行；会写入文件或运行 shell 命令的工具则会提示确认，除非你设置 `permission_mode="acceptEdits"` 或 `"bypassPermissions"`。如果你的工具不只是读取内容，请参阅[权限指南](https://platform.claude.com/docs/en/agent-sdk/permissions)。

```python
from claude_agent_sdk import ClaudeAgentOptions

expense_system_prompt = (
    "You approve or flag expense submissions. "
    "Always call check_policy first to get the limit for the expense category. "
    "Approve if the amount is under the limit; otherwise flag for manager review."
)

expense_options = ClaudeAgentOptions(
    model=CLAUDE_MODEL,
    system_prompt=expense_system_prompt,
    mcp_servers={"expense": policy_server},
    allowed_tools=["mcp__expense__check_policy"],
    # Be explicit: since claude-agent-sdk 0.2, leaving these unset loads your user and
    # project Claude Code settings and lets the CLI choose the permission mode.
    setting_sources=[],
    permission_mode="default",
)
```


> **内置工具。** 费用代理只使用自定义工具，但 SDK 还提供 `Read`、`Edit`、`Bash`、`Grep` 等工具——按名称将它们添加到 `allowed_tools` 中（例如，`allowed_tools=["Read", "Grep", "mcp__expense__check_policy"]`）。文件系统用法请参阅[笔记本 00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/)。

### `@input_guardrail` / `@output_guardrail` → 调用前/后的检查 {#input_guardrail-output_guardrail-prepost-call-checks}

**OpenAI：** `@input_guardrail` 验证用户消息；`@output_guardrail` 验证代理的最终回答。两者都会返回 `GuardrailFunctionOutput(tripwire_triggered=True)` 来阻止请求，并引发 `InputGuardrailTripwireTriggered`（或对应的输出异常）。输入护栏与代理并发运行。

**Claude：** 检查逻辑是普通函数。在启动客户端之前调用输入检查，并在循环结束后对 `ResultMessage.result` 调用输出检查。

| OAI | Claude |
|---|---|
| `@input_guardrail` 装饰器 | 循环前调用的普通函数 |
| `@output_guardrail` 装饰器 | 循环后对 `result.result` 调用的普通函数 |
| `tripwire_triggered=True` 会引发异常 | 提前返回（输入）或覆盖结果（输出） |
| 注册在 `Agent(input_guardrails=[...])` 上 | 在运行函数中调用 |

#### `UserPromptSubmit` hook 替代方案 {#the-userpromptsubmit-hook-alternative}

SDK 的 `UserPromptSubmit` hook 会在提示词到达 Claude 之前触发，并可以阻止提示词——这是结构上最接近 `@input_guardrail` 的实现。下面会展示两种方式，但示例使用普通函数，原因有二：拒绝消息仍由你控制（hook 阻止请求时，`ResultMessage.result` 会为空——拒绝原因不会传递给调用方），而且护栏逻辑会清楚地保留在运行函数中，而不是注册在 options 对象上。`@output_guardrail` 没有直接对应的 hook——`Stop` 会在响应完成后触发，但不会改写输出。关于用于限制工具调用的 `PreToolUse` hooks（这是另一种用例），请参阅[笔记本 03](/docs/claude-agent-sdk/claude-agent-sdk-03-the-site-reliability-agent/)。

```python
def has_dollar_amount_check(user_input: str) -> tuple[bool, str | None]:
    """Input check — returns (allowed, rejection_message)."""
    if re.search(r"\$\d+", user_input):
        return True, None
    return False, "I need a dollar amount to process this. Please include one (e.g., '$47')."


def has_decision_check(result: str) -> tuple[bool, str | None]:
    """Output check — returns (allowed, override_message)."""
    # Stem match is intentionally permissive for a demo; tighten for production.
    if re.search(r"\b(approv|flag|review)", result, re.IGNORECASE):
        return True, None
    return False, "I couldn't reach a clear approve/flag decision. Please resubmit."
```


作为对比，下面展示将相同的检查接入 `UserPromptSubmit` hook 的方式。回调会收到 `input_data["prompt"]`，返回 `{}` 表示允许，返回 `{"decision": "block", "reason": "..."}` 表示阻止。此处 `HookMatcher` 不接受 `matcher` 参数，因为 `UserPromptSubmit` 会针对每个提示词触发——没有可用于筛选的工具名称。

若要试用此方式，请在下一节的 `ClaudeSDKClient(...)` 调用中将 `options=expense_options` 替换为 `options=hooked_options`。需要注意的是：当 `UserPromptSubmit` hook 阻止请求时，阻止原因目前不会显示在 `ResultMessage.result` 中——你会得到一个空字符串，而不是拒绝文本。因此，演示循环使用了普通函数，由它自行控制返回内容。

有关工具级护栏——限制代理*执行的操作*，而不是用户*发送的内容*——请参阅[笔记本 03](/docs/claude-agent-sdk/claude-agent-sdk-03-the-site-reliability-agent/)中的 `PreToolUse` hook 模式。

```python
from claude_agent_sdk import HookMatcher


async def has_dollar_amount_hook(input_data, tool_use_id, context):
    # tool_use_id is None for UserPromptSubmit — it's a uniform signature across all hook types.
    if re.search(r"\$\d+", input_data["prompt"]):
        return {}
    return {"decision": "block", "reason": "I need a dollar amount to process this."}


hooked_options = ClaudeAgentOptions(
    model=CLAUDE_MODEL,
    system_prompt=expense_system_prompt,
    mcp_servers={"expense": policy_server},
    allowed_tools=["mcp__expense__check_policy"],
    hooks={"UserPromptSubmit": [HookMatcher(hooks=[has_dollar_amount_hook])]},
    setting_sources=[],
    permission_mode="default",
)
```


### `Runner.run()` → `ClaudeSDKClient` {#runnerrun-claudesdkclient}

**OpenAI：** `result = await Runner.run(agent, msg)` 运行循环并返回一个结果对象。读取 `result.final_output` 可获取文本。

**Claude：** `ClaudeSDKClient` 是一个异步上下文管理器。调用 `.query(msg)` 发送消息，然后遍历 `.receive_response()`，即可按事件到达顺序接收事件——你会依次看到每次工具调用、每个文本块和最终结果。事件类型如下：

| 事件 | 内容 |
|---|---|
| `SystemMessage` | 会话初始化元数据 |
| `AssistantMessage` | 文本块或工具使用块 |
| `UserMessage` | 工具结果块 |
| `ResultMessage` | 始终是最后一个：`.result`、`.usage`、`.total_cost_usd` |

最终回答是 `messages[-1].result`。

> SDK 还提供无状态的 `query()` 函数（参见[笔记本 00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/)），可使用内置工具进行单次调用。当你通过 `create_sdk_mcp_server` 使用自定义工具时，`ClaudeSDKClient` 是更合适的选择，因为它的持久化传输会处理进程内 MCP 握手。

```python
from utils.agent_visualizer import display_agent_response, print_activity, reset_activity_context

from claude_agent_sdk import ClaudeSDKClient


async def run_claude(msg: str) -> None:
    # Input guardrail — short-circuit before the agent runs
    allowed, rejection = has_dollar_amount_check(msg)
    if not allowed:
        print(rejection)
        return

    reset_activity_context()
    messages = []
    async with ClaudeSDKClient(options=expense_options) as client:
        await client.query(msg)
        async for event in client.receive_response():
            print_activity(event)
            messages.append(event)

    # receive_response() guarantees ResultMessage is the last event yielded
    final = messages[-1].result
    ok, override = has_decision_check(final or "")
    if not ok:
        print(override)
        return

    display_agent_response(messages)


await run_claude("Lunch with Acme, $47")
```


### 会话 → `ClaudeSDKClient`（内存中）或 `resume=`（由磁盘支持） {#sessions-claudesdkclient-in-memory-or-resume-disk-backed}

OpenAI 提供两种会话模式：

| OAI 模式 | 持久性 | Claude 对应方式 |
|---|---|---|
| `result.to_input_list()` + 重新发送 | 客户端在内存中保存历史记录 | 重用同一个 `ClaudeSDKClient`——在同一个打开的上下文中再次调用 `.query()` |
| `conversation_id` | 服务端管理，进程重启后仍然保留 | `resume=session_id`——对话记录写入本地磁盘，进程重启后仍然保留 |

**内存模式（如下）：** 保持 `ClaudeSDKClient` 上下文打开并再次调用 `.query()`。无需重新发送历史记录。进程结束时，记录也会消失。

**磁盘持久化模式：** 每次运行都会生成一个 `session_id`（位于 `ResultMessage.session_id`）。保存它，然后在下次运行时传入 `ClaudeAgentOptions(resume=session_id, ...)`。对话记录保存在本地文件系统，而非 Anthropic 的服务器上——它能在重启后保留，但无法跨机器使用。

如果任一模式下的对话超出上下文窗口，请参阅 [`../misc/session_memory_compaction.ipynb`](/docs/agent-patterns/misc-session-memory-compaction/)。

```python
# --- In-memory: reuse the same client ---
async def run_claude_multiturn():
    async with ClaudeSDKClient(options=expense_options) as client:
        await client.query("Lunch with Acme, $47")
        async for _ in client.receive_response():
            pass  # consume the stream

        # Same client — remembers turn 1
        await client.query("What about $90?")
        turn2 = [m async for m in client.receive_response()]
        # receive_response() guarantees ResultMessage is the last event yielded
        return turn2[-1].result


print(await run_claude_multiturn())
```


```python
# --- Disk-backed: capture session_id, resume later ---

# Turn 1: capture the session_id from the ResultMessage (always the last event)
async with ClaudeSDKClient(options=expense_options) as client:
    await client.query("Lunch with Acme, $47")
    turn1 = [m async for m in client.receive_response()]
session_id = turn1[-1].session_id

# Turn 2: new client, new process — resume from disk
resume_opts = replace(expense_options, resume=session_id)
async with ClaudeSDKClient(options=resume_opts) as client:
    await client.query("What about $90?")
    turn2 = [m async for m in client.receive_response()]
print(f"[resumed {session_id[:8]}...] {turn2[-1].result}")
```


## 并排比较 {#side-by-side-comparison}

将三个测试输入分别交给两个 SDK 运行。我们预期两者都会批准 47 美元的午餐费用、标记 650 美元的机票费用，并拒绝没有金额的输入。

```python
from agents.exceptions import InputGuardrailTripwireTriggered


async def run_claude_quiet(msg: str) -> str:
    # Same guardrail as run_claude — duplicated here for a minimal comparison helper
    allowed, rejection = has_dollar_amount_check(msg)
    if not allowed:
        return rejection
    async with ClaudeSDKClient(options=expense_options) as client:
        await client.query(msg)
        messages = [m async for m in client.receive_response()]
        # receive_response() guarantees ResultMessage is the last event yielded
        return messages[-1].result or ""


test_inputs = [
    ("Lunch with Acme, $47", "approve"),
    ("Flight to NYC, $650", "flag"),
    ("Need approval for the thing", "guardrail"),
]

for msg, expected in test_inputs:
    print(f"\n{'=' * 60}\nINPUT: {msg}  (expect: {expected})\n{'=' * 60}")

    try:
        oai_out = await run_oai(msg)
    except InputGuardrailTripwireTriggered:
        oai_out = "[guardrail: InputGuardrailTripwireTriggered]"

    claude_out = await run_claude_quiet(msg)

    print(f"OAI:    {str(oai_out)[:200]}")
    print(f"Claude: {str(claude_out)[:200]}")
```


## 追踪 {#tracing}

Claude 会将数据发送到团队已经使用的标准系统。

**每次运行的指标已触手可及。** 每个 `ResultMessage` 都包含 `.total_cost_usd` 和 `.usage`——输入/输出 token 数、缓存读取、缓存写入和轮次计数。你将在下面的缓存代码单元中看到这些内容。有关以编程方式跟踪成本，请参阅 [`../observability/usage_cost_api.ipynb`](/docs/observability/observability-usage-cost-api/)。

**原生支持 OpenTelemetry。** SDK 与 Claude Code 运行时共用；启用后，该运行时会导出 OTel 指标和事件：

```bash
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export OTEL_METRICS_EXPORTER=otlp
export OTEL_LOGS_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_PROTOCOL=grpc
export OTEL_EXPORTER_OTLP_ENDPOINT=http://your-collector:4317
```

移植应用不需要进行这些设置——无论遥测开启还是关闭，你的代理都以相同方式运行。

每次工具调用和 API 请求都会发出一个带有 `prompt.id` 标签的事件，因此你可以将所有活动关联回最初的提示词。将其接入现有的 Grafana / Datadog / Honeycomb / Langfuse 技术栈。有关完整事件架构，请参阅[监控文档](https://code.claude.com/docs/en/monitoring-usage)。

## Claude 专属：提示词缓存 {#claude-only-prompt-caching}

首次调用后，系统提示词和工具架构会自动缓存——无需配置。后续调用使用相同前缀时，该前缀的输入 token 成本约为原来的 10%。

> 由于前面的代码单元已经使用 `expense_options` 运行过，到这里缓存已经预热——因此即使运行 1，也会显示大量 `cache_read_input_tokens`。在全新的笔记本中，运行 1 主要会产生 `cache_creation`，运行 2 则主要会产生 `cache_read`。工具调用循环会让每个查询发出多个 API 请求，每次请求都会扩展缓存前缀——因此即便重复运行，`cache_creation` 也不会降到零，但其数值应该会缩小，同时 `cache_read` 会增加。

```python
for i in range(2):
    async with ClaudeSDKClient(options=expense_options) as client:
        await client.query("Coffee, $6")
        messages = [m async for m in client.receive_response()]
    # receive_response() guarantees ResultMessage is the last event yielded
    usage = messages[-1].usage or {}
    print(
        f"Run {i + 1}: cache_creation={usage.get('cache_creation_input_tokens', 0):>5}  "
        f"cache_read={usage.get('cache_read_input_tokens', 0):>5}  "
        f"input={usage.get('input_tokens', 0):>5}"
    )
```


---
## 附录：迁移 `handoffs` {#appendix-migrating-handoffs}

如果你的 OpenAI Agents SDK app 使用 `handoffs=[...]`，这里的心智模型会有所变化。

**OpenAI：** `handoffs=[specialist]` 会公开一个 `transfer_to_specialist` 工具。调用后，专门代理会**接管**对话。第一个代理的工作就此结束。

**Claude：** 以编程方式通过 `AgentDefinition` 定义子代理，并将其传入 `ClaudeAgentOptions(agents={...})`。协调器通过 Agent 工具进行**委派**，取回结果，并继续掌控流程。

对于纯路由场景（分诊 → 专家），差异很小。如果应用的关键依赖是“代理 B 接管后，代理 A 不会再运行”，可以考虑使用一个精简的 Python 分发器，而不是由 LLM 决定路由。

> 在 Claude Code CLI 工作流中，你可能还会看到以 `.claude/agents/*.md` 文件定义子代理的方式（例如[笔记本 01](/docs/claude-agent-sdk/claude-agent-sdk-01-the-chief-of-staff-agent/)）。这是面向交互式使用的文件系统方式。对于以代码形式交付的 SDK 应用，下面的程序化 `agents=` 参数是更自然的选择——无需依赖文件系统。

```python
from claude_agent_sdk import AgentDefinition

approver = AgentDefinition(
    description="Approves expenses under policy limits. Use for any submission where the amount is at or under the limit returned by check_policy.",
    prompt="You approve expense submissions that are within policy. Confirm the amount and category, and remind the submitter if a receipt is required.",
    tools=["mcp__expense__check_policy"],
)

escalator = AgentDefinition(
    description="Escalates over-limit expenses to a manager. Use when the submitted amount exceeds the policy limit for its category.",
    prompt="You escalate over-limit expenses. Draft a one-line note to the manager: include the amount, the category, and how far over the limit it is.",
    tools=["mcp__expense__check_policy"],
)

triage_options = ClaudeAgentOptions(
    model=CLAUDE_MODEL,
    system_prompt="Route each expense to the appropriate subagent. Delegate to approver if under limit, escalator if over.",
    mcp_servers={"expense": policy_server},
    allowed_tools=["Agent", "mcp__expense__check_policy"],
    agents={"approver": approver, "escalator": escalator},
    setting_sources=[],
    permission_mode="default",
)

print(f"Orchestrator configured with subagents: {list(triage_options.agents)}")

# Config only — not executed here. For a full end-to-end multi-agent run,
# see ./01_The_chief_of_staff_agent.ipynb
```


## 结论 {#conclusion}

### 你构建的内容 {#what-you-built}

一个费用审批代理，逐项移植了各个基本构件：`@function_tool` → `@tool`、`Agent` → `ClaudeAgentOptions`、`@input_guardrail`/`@output_guardrail` → 普通的调用前/调用后检查、`Runner.run` → `ClaudeSDKClient`，以及内存和磁盘持久化会话。

### 关键要点 {#key-takeaways}

- **工具：** 显式架构意味着你写什么，模型就会看到什么——不会出现内省带来的意外。将工具打包为进程内 MCP 服务器，并通过 `ClaudeSDKClient` 传入。
- **护栏：** 普通函数让拒绝流程保留在你的代码中，而不是交给框架。需要将护栏注册到 options 上时，可以使用 `UserPromptSubmit` hook。
- **会话：** 使用一个 `ClaudeSDKClient` 实现内存中的多轮会话。使用 `resume=session_id` 实现可在重启后保留的磁盘持久化对话。
- **追踪：** 原生支持 OpenTelemetry，因此可以接入你现有的技术栈。每个 `ResultMessage` 都包含每轮的成本和 token 用量——无需额外接线。

### 后续步骤 {#next-steps}

- 多代理编排：[01_The_chief_of_staff_agent.ipynb](/docs/claude-agent-sdk/claude-agent-sdk-01-the-chief-of-staff-agent/)
- 工具生命周期 hooks（`PreToolUse`/`PostToolUse`）：[03_The_site_reliability_agent.ipynb](/docs/claude-agent-sdk/claude-agent-sdk-03-the-site-reliability-agent/)
- 成本和用量跟踪模式：[../observability/usage_cost_api.ipynb](/docs/observability/observability-usage-cost-api/)
