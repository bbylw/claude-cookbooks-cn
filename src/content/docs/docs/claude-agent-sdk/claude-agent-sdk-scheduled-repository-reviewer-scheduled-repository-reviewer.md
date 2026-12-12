---
title: '构建定时运行的仓库审查器'
description: '把反复进行的审查工作变成由你掌控、无人值守的任务。即使一个仓库已经经过良好审查，两次审查之间也会发生变化，而这些变化可能带来此前审查未发现的问题。本示例将这项工作交给一个 agent。'
lastUpdated: 2026-08-26
sidebar:
  order: 9
---

## 简介 {#introduction}

把反复进行的审查工作变成由你掌控、无人值守的任务。即使一个仓库已经经过良好审查，两次审查之间也会发生变化，而这些变化可能带来此前审查未发现的问题。本示例将这项工作交给一个 agent。

按照你选择的计划，agent 会扫描仓库，并返回程序可读取的判定和发现。运行之间的连续性来自恢复会话，这是本示例的核心 Agent SDK 功能。恢复会话是构建定时审查器的一种设计选择：恢复后的会话会带上此前整轮审查的全部内容，无须另建存储。每次运行开始时，先前的发现以及审查器读过的所有内容都已载入，而不是从空白状态开始。*何时恢复会话、何时从头开始*一节会说明每种选择适用于哪些任务。

第一次运行时，仓库会接受一次完整的基线审查。此后每次运行都会恢复上一次运行的会话，并从 agent 已报告的发现开始。每个周期你都会收到简短的后续报告，而每份后续报告都会复述先前审查的发现，以证明连续性。本 notebook 会手动运行前两个周期，最后再将同一个审查器设为定时任务。

## 你将学到什么 {#what-youll-learn}

完成本示例后，你将能够：

- 在无人值守的情况下运行有界、只读的审查 agent：设置 `permission_mode="dontAsk"`，并为调度器配置 `max_turns` 和 `max_budget_usd`
- 通过使用 `ClaudeAgentOptions(resume=...)` 恢复会话，并检查 `output_format` 架构回复中的 `RESUME-LINK` 字段，证明不同运行之间的连续性：确认已修复的发现进入 `resolved`，并捕获新植入的 bug
- 使用 `scheduled_review.py` 通过 cron 定时运行审查器，输出可供 grep 检索的 `VERDICT` 和完成标记，并通过范围狭窄的 `except ResultError` 处理路径以非零状态退出

## 何时使用此示例 {#when-to-use-this-recipe}

如果你需要周期性审查，并希望审查器记住上一次的结果，例如依赖项审计或文档时效性检查，可以使用此示例。调度器由你自行运行，Claude Code 则提供读取工具、权限规则和可恢复会话。

如果你不想自行运行调度器或管理基础设施，以下托管选项可能更合适：

- [Claude Code routines](https://code.claude.com/docs/en/routines) 适合希望定期审查自己 GitHub 仓库的个人开发者。只需配置一次提示词、仓库和连接器，Claude 就会在托管基础设施上运行 routine。Routines 目前处于研究预览阶段，并通过 Claude 订阅计划提供。
- [Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) 适合希望通过 Claude API 配置托管环境的场景。它负责托管 agent 循环及其工作区，而[定时部署](https://platform.claude.com/docs/en/managed-agents/scheduled-deployments)会按照你设置的 cron 周期启动会话。Managed Agents 目前处于 beta 阶段，待审查的仓库会进入托管会话的工作区。

如果你希望自行运行调度器和审查环境，请使用此示例。

## 前提条件 {#prerequisites}

开始本指南前，请确保你具备以下条件：

**所需知识：**

- 了解 Python 基础：熟悉 async/await、函数和基本数据结构
- 了解 agentic 模式的基础知识：建议阅读[构建高效的 agents](https://www.anthropic.com/engineering/building-effective-agents)
- 基本熟悉 Agent SDK 的 `query()` 函数：如果你刚开始接触 SDK，可参阅[单行研究 agent](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/)

**所需工具：**

- Python 3.11 或更高版本
- claude-agent-sdk 0.2.140 或更高版本；该版本加入了本示例在失败路径中捕获的带类型 `ResultError`
- Anthropic API key（[在此获取](https://platform.claude.com/settings/keys)）

请从 notebook 所在目录运行它，这样生成的文件就会写在 notebook 旁边。

**费用说明：**本 notebook 的实时运行通常每轮 API 使用费用约为一角钱，配套脚本的运行费用也相近。每次运行都会在摘要行中打印自己的费用。

## 设置 {#setup}

首先，安装所需依赖：

```python
%%capture
%pip install -U "claude-agent-sdk>=0.2.140" python-dotenv
```


**注意：**确保你的 `.env` 文件包含：

```bash
ANTHROPIC_API_KEY=your_key_here
```

加载环境变量：

```python
from dotenv import load_dotenv

_ = load_dotenv()
```


## 创建用于审查的示例仓库 {#create-a-sample-repository-to-review}

创建一个含有已知缺陷的仓库，以便检查审查器报告的内容。下面的代码会在 `demo_repo/` 中创建一个小型服务，供本 notebook 中的审查运行使用。每个文件的源代码都以字符串常量的形式出现，再由代码写入磁盘。文件不会被导入，因此其中的 bug 不会实际运行；完成后，末尾的“清理”部分会删除 `demo_repo/`。服务的两个应用文件各包含一个真实 bug：

- `app/config.py` 会通过复制整个环境来构建配置，然后打印结果。这两行代码会把进程持有的所有环境变量（包括机密）都写入日志。
- `app/math_utils.py` 通过除以 `len(values)` 来计算平均值。传入空列表时会触发 `ZeroDivisionError`。

```python
from pathlib import Path

REPO_DIR = Path("demo_repo").resolve()

README_MD = """# sample-repo

A small service kept here so the scheduled reviewer has something to read.
"""

CONFIG_PY = """import os


def load_config(path):
    config = {"source": path}
    config["environment"] = dict(os.environ)
    print("loaded config:", config)
    return config
"""

MATH_UTILS_PY = """def divide(numerator, denominator):
    return numerator / denominator


def average(values):
    return divide(sum(values), len(values))
"""

SAMPLE_REPO_FILES = {
    "README.md": README_MD,
    "app/config.py": CONFIG_PY,
    "app/math_utils.py": MATH_UTILS_PY,
}

for relative_path, body in SAMPLE_REPO_FILES.items():
    target = REPO_DIR / relative_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(body, encoding="utf-8")

seeded = sorted(str(path.relative_to(REPO_DIR)) for path in REPO_DIR.rglob("*") if path.is_file())
print("sample repo:", seeded)
```


## 定义审查结果的格式 {#define-what-a-review-returns}

示例仓库准备就绪后，接下来要定义审查结果的契约。定时审查的所有使用方都是程序，因此审查器会返回一个可按字段读取的 JSON 对象。`output_format` 接受 JSON schema，回复会通过 `ResultMessage.structured_output` 返回，并且已经符合该 schema 的结构。

每份审查结果都包含一个审查 id、一个来自固定集合的判定，以及若干发现；每条发现也有自己的 id。

发现 id 用于证明连续性。后续审查会列出上一次运行的 id，表明审查器延续了先前的发现。

```python
from enum import StrEnum


class Verdict(StrEnum):
    """The two verdicts a scheduled review may report."""

    OK = "ok"
    CONCERNS = "concerns"


VERDICT_VALUES = [verdict.value for verdict in Verdict]

FINDING_SCHEMA = {
    "type": "object",
    "properties": {
        "id": {"type": "string"},
        "file": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["id", "file", "summary"],
}

FIRST_REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "review_id": {"type": "string"},
        "verdict": {"type": "string", "enum": VERDICT_VALUES},
        "findings": {"type": "array", "items": FINDING_SCHEMA},
    },
    "required": ["review_id", "verdict", "findings"],
}
```


## 扩展后续审查的 schema {#extend-the-schema-for-the-follow-up}

本示例会运行两次审查，第二次需要一种方式指回第一次审查。`previous_review_id` 和 `previous_finding_ids` 用于指向第一次审查；`resolved` 则列出已不再适用的先前发现 id。合并第一个 schema 可以让两者的共用部分集中在一处，避免两个 schema 逐渐不一致。

`previous_review_id` 和 `previous_finding_ids` 承载连续性断言。当审查器延续先前的审查时，这些字段会返回第一次运行的审查 id 和发现 id。如果审查器从头开始，这些字段也会体现出来，你可以从该次运行的日志行中发现这一点。

```python
CONTINUITY_PROPERTIES = {
    "previous_review_id": {"type": "string"},
    "previous_finding_ids": {"type": "array", "items": {"type": "string"}},
    "resolved": {"type": "array", "items": {"type": "string"}},
}

FOLLOW_UP_REVIEW_SCHEMA = FIRST_REVIEW_SCHEMA | {
    "properties": FIRST_REVIEW_SCHEMA["properties"] | CONTINUITY_PROPERTIES,
    "required": [*FIRST_REVIEW_SCHEMA["required"], *CONTINUITY_PROPERTIES.keys()],
}

print("follow-up required fields:", FOLLOW_UP_REVIEW_SCHEMA["required"])
```


## 配置有界、只读的审查器 {#configure-the-bounded-read-only-reviewer}

定义好两个 schema 后，接下来配置 agent。以下选项适用于无人值守运行的 agent：

- **`tools`**：决定 agent 可以使用哪些内置工具。仅允许 `Read`、`Glob` 和 `Grep`，审查器便无法使用写入工具。
- **`allowed_tools`**：决定哪些工具调用可以在没有权限提示的情况下运行。`Read` 授权范围限定为仓库路径；在 `dontAsk` 模式下，仓库范围以外的读取会作为工具错误被拒绝。`Glob` 和 `Grep` 以不带范围限制的授权形式加入，因此负责限制它们的是 `deny_reads_outside_repo` hook。运行摘要中的 `StructuredOutput` 项来自 `output_format`，而不是此列表；它只承载回复。
- **`permission_mode="dontAsk"`**：不显示提示，并拒绝所有未预先批准的操作。`auto` 权限模式也会在不显示常规提示的情况下运行，但它会在运行时使用模型分类器逐个批准或拒绝调用。本审查器使用 `dontAsk`，以便工具范围始终由允许规则固定。
- **`model`**：将审查固定到指定模型。如果不固定，SDK 会使用环境默认模型，而默认值可能随时间变化。固定模型可让定时任务的成本和审查行为维持在你设定的状态，直到你主动更改。
- **`strict_mcp_config=True`**：将会话限制为此配置声明的 MCP 服务器；此处没有声明任何服务器。如果不启用此设置，机器或账户中配置的 MCP 服务器会附加到会话，其工具定义也会进入每次请求。
- **`max_turns` 和 `max_budget_usd`**：限制 agent 循环和支出。超过任一限制都会以终止错误结果结束运行，错误类型为 `error_max_turns` 或 `error_max_budget_usd`，SDK 会将其作为 `ResultError` 抛给代码。运行会在支出已经超过预算后才停止，因此一个周期最终可能超出上限。
- **`hooks`**：将 `deny_reads_outside_repo` 注册为 [`PreToolUse`](https://code.claude.com/docs/en/agent-sdk/hooks) 回调。该回调会检查每次 `Read`、`Grep` 和 `Glob` 调用，并拒绝解析后位于仓库之外的路径，以及以 `/` 或 `~` 开头、包含 `..` 路径段或带有 `{` 花括号的任何 Glob 模式。
- **`setting_sources=[]`**：避免运行读取机器文件系统中的设置。这样，定时审查在你的笔记本电脑和运行 cron 任务的主机上表现一致。空列表也会将被审查仓库自己的 `.claude/settings.json` 和 `CLAUDE.md` 排除在会话之外。审查器的 `cwd` 就是该仓库；对于你并不控制的仓库，不应让它配置自己的审查器。
- **`output_format` 和 `resume`**：`output_format` 要求回复符合传入的 schema，`resume` 则在运行之间保持连续性。首次运行时传入 `None`，后续定时运行时传入上一次运行的 session id。

### 这些选项实现的安全措施 {#the-safeguards-these-options-implement}

上述选项实现了多项无人值守运行 agent 的安全措施。只读工具授权、MCP 与设置隔离，以及轮次和预算上限，共同限制了运行可以执行的操作。定时重置会话则限制了会话上下文的保留时间。

读取权限受到双重限制。`allowed_tools` 授权在 notebook 和脚本中都将 `Read` 限定到仓库路径，且读取操作仍遵循任务用户自身的文件访问权限。部署步骤应由文件访问范围仅限于审查所需内容的用户执行。

Claude Code 尽力将 `Read` 规则应用于 `Grep` 和 `Glob`。`deny_reads_outside_repo` 则确保读取范围限制生效，而不依赖这项覆盖能力。

配套脚本也安装了相同的 hook；该 hook 已经会拒绝读取服务目录。脚本还增加了一条独立的 `disallowed_tools` 规则，禁止 `Read` 工具读取存放环境文件和会话文件的服务目录，作为第二层防护。只有传入 `service_dir` 参数时才会设置该规则；notebook 中的调用不会设置它。

同样的安全措施也能防范提示注入，详见[防范提示注入](https://code.claude.com/docs/en/security#protect-against-prompt-injection)。当 `tools` 仅限于 `Read`、`Glob` 和 `Grep` 时，会话没有 shell 或网络工具，审查器读取的内容只能进入回复。因此，答案校验会检查本 notebook 中的回复；`review.log` 也应像被审查的仓库一样妥善处理。

```python
from typing import Any

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    HookContext,
    HookMatcher,
    ProcessError,
    ResultError,
    ResultMessage,
    TextBlock,
    ToolUseBlock,
    query,
)

READ_ONLY_TOOLS = ["Read", "Glob", "Grep"]
MODEL = "claude-sonnet-5-5"
FIRST_RUN_BUDGET_USD = 0.25
FOLLOW_UP_BUDGET_USD = 0.20
FIRST_RUN_MAX_TURNS = 20
FOLLOW_UP_MAX_TURNS = 14
TEXT_LOG_CHARS = 400


def clip(text: Any) -> str:
    """Flatten text onto one bounded log line, marking the cut when one happens.

    Findings arrive as free text and land in a log other tools grep. Dropping
    unprintable characters and collapsing whitespace keeps each field on one
    log line of its own.
    """
    printable = "".join(char if char.isprintable() else " " for char in str(text))
    flat = " ".join(printable.split())
    return flat if len(flat) <= TEXT_LOG_CHARS else flat[:TEXT_LOG_CHARS] + "..."


REVIEWER_SYSTEM_PROMPT = (
    "You are a repository review agent running on a schedule with nobody "
    "watching. Inspect the files with your read-only tools, keep the review "
    "short, and answer with the JSON object the caller's schema describes."
)


def deny_reads_outside_repo(repo: Path):
    """Deny any Read, Grep, or Glob call whose path resolves outside repo.

    The hook confines Grep and Glob deterministically instead of relying
    on Read-rule coverage of those tools. Candidate paths resolve
    symlinks, so a Read through an in-repository link is denied when it
    lands outside. Absolute Glob patterns, patterns carrying a `..` segment, and
    patterns carrying brace syntax the segment check can't reason about are
    denied rather than trusted to stay inside their search root.
    """

    def denial(reason: str) -> dict[str, Any]:
        return {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            }
        }

    async def deny(
        input_data: dict[str, Any], tool_use_id: str | None, context: HookContext
    ) -> dict[str, Any]:
        tool_input = input_data.get("tool_input") or {}
        raw = tool_input.get("file_path") or tool_input.get("path")
        if raw:
            candidate = Path(raw).expanduser()
            if not candidate.is_absolute():
                candidate = repo / candidate
            candidate = candidate.resolve()
            if not candidate.is_relative_to(repo):
                return denial(f"path outside the repository under review: {candidate}")
        if input_data.get("tool_name") == "Glob":
            pattern = tool_input.get("pattern")
            if isinstance(pattern, str) and (
                pattern.startswith(("/", "~")) or "{" in pattern or ".." in pattern.split("/")
            ):
                return denial(f"glob pattern may leave the repository under review: {pattern}")
        return {}

    return deny


def review_options(
    repo: Path,
    schema: dict[str, Any],
    max_turns: int,
    resume_session_id: str | None = None,
    service_dir: Path | None = None,
) -> ClaudeAgentOptions:
    """Build the options for one scheduled review pass."""
    options = ClaudeAgentOptions(
        # The agent works inside the reviewed repository.
        cwd=str(repo),
        system_prompt=REVIEWER_SYSTEM_PROMPT,
        tools=READ_ONLY_TOOLS,
        # The //-anchored form is deliberate: with a single leading slash
        # the rule anchors at the settings source, not the filesystem
        # root, matches nothing, and every read is denied under dontAsk.
        # repo is absolute, so the rendered rule keeps the double slash.
        allowed_tools=[f"Read(/{repo}/**)", "Glob", "Grep"],
        permission_mode="dontAsk",
        model=MODEL,
        # Keep machine- and account-configured MCP servers out of the
        # session.
        strict_mcp_config=True,
        max_turns=max_turns,
        max_budget_usd=FOLLOW_UP_BUDGET_USD if resume_session_id else FIRST_RUN_BUDGET_USD,
        hooks={
            "PreToolUse": [
                HookMatcher(matcher="Read|Grep|Glob", hooks=[deny_reads_outside_repo(repo)])
            ]
        },
        # Same behavior on a laptop and on the box that runs the cron job.
        setting_sources=[],
        output_format={"type": "json_schema", "schema": schema},
        # None on a cold run, and the persisted session id on a follow-up.
        resume=resume_session_id,
    )
    if service_dir is not None:
        # A second, independent layer beside the hook, which already
        # denies these reads: block the Read tool on the service
        # directory, where the env and session files live.
        options.disallowed_tools = [f"Read(/{service_dir}/**)"]
    return options
```


## 读取回复并提供回退值 {#read-the-reply-with-fallbacks}

回复到达时已经通过审查 schema 验证。下面两个读取器 `verdict_of` 和 `finding_ids` 会在实际使用 `verdict` 和 `findings` 这两个字段时再次检查其格式；代码会根据字段所需的结构进行匹配，否则使用固定的默认值。本单元还定义了 `RunOutcome`（运行器填充的容器）以及 `string_items`（连续性检查使用的列表读取器）。

缺失或无法识别的判定会被视为 `concerns`，也就是需要引起注意的状态。如果发现列表的格式不正确，则不会猜测部分 id，而是返回空列表。代码最后会用格式错误的输入测试这两种默认处理，因此下面的输出会显示回退结果。

```python
from dataclasses import asdict, dataclass, field


@dataclass
class RunOutcome:
    """What one scheduled run reported back."""

    session_id: str | None = None
    subtype: str = "no_result"
    num_turns: int = 0
    total_cost_usd: float | None = None
    denials: int = 0
    payload: dict[str, Any] = field(default_factory=dict)
    tools_attempted: list[str] = field(default_factory=list)


def sequence_of(value: Any) -> list[Any]:
    """Return a list-shaped field's items, or nothing when it isn't one."""
    match value:
        case [*items]:
            return items
        case _:
            return []


def verdict_of(payload: dict[str, Any]) -> Verdict:
    """Read the verdict from the structured reply, falling back to concerns
    when the field is missing or unrecognized."""
    match payload:
        case {"verdict": str(value)} if value in VERDICT_VALUES:
            return Verdict(value)
        case _:
            return Verdict.CONCERNS


def finding_ids(payload: dict[str, Any]) -> list[str]:
    """Collect finding ids from the structured reply."""
    ids: list[str] = []
    for finding in sequence_of(payload.get("findings")):
        match finding:
            case {"id": str(finding_id)}:
                ids.append(finding_id)
    return ids


def string_items(value: Any) -> list[str]:
    """Collect the plain strings from a list-shaped field."""
    return [item for item in sequence_of(value) if isinstance(item, str)]


print("fallbacks:", verdict_of({}), finding_ids({"findings": "not-a-list"}))
```


## 构建审查运行器 {#build-the-review-runner}

schema、选项和读取器会在运行器中组合起来。运行器会流式处理消息、打印审查器的发言、列出审查器尝试使用的工具，并保留最终 `ResultMessage` 的 `session_id` 和 `structured_output`。

每次运行结束时，报告会打印判定，然后通过回复读取器读取每条发现，并将其单独列出。每个消息块的打印内容都设有上限，超出部分会用醒目标记标出；这个上限可防止一条过长的回复淹没定时任务日志。结构化输出运行通常不会生成太多文字，运行器也可能在调用工具前先输出一两行说明。在记录下来的运行中，两个周期都只流式输出了工具调用。无论如何，日志中的发现都来自回复的 payload，而不是流式输出的文本。

同一运行器也随 notebook 一起提供，文件名为 [`scheduled_review.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/scheduled_repository_reviewer/scheduled_review.py)。将审查器设为定时任务时，你会部署这个配套脚本。

失败的运行会以非零状态退出，且不会打印完成行。以下两类失败都会如此：

- **超出限制**：超过 `max_turns` 或 `max_budget_usd` 会以终止错误结果结束运行，并使 CLI 返回非零退出状态。SDK 会将该结果作为 `ResultError` 抛给代码，其中包含结果的 subtype。
- **没有终止结果的失败**：CLI 进程在运行中途被终止，或连接始终无法建立，会抛出自己的异常类型；它不会被指定类型的捕获处理，因此不会打印失败行。

每次审查运行都会在 `run_review` 调用周围捕获 `ResultError`，打印一行 `REVIEW-CYCLE-INCOMPLETE`，然后重新抛出。notebook 会在失败时停止，而不会继续打印成功行。“验证失败路径”一节中触发的运行会捕获 `ResultError`，但不会重新抛出；该单元的目的就是触发这次失败。

```python
async def run_review(
    *,
    repo: Path,
    label: str,
    prompt: str,
    schema: dict[str, Any],
    max_turns: int,
    resume_session_id: str | None = None,
    service_dir: Path | None = None,
) -> RunOutcome:
    """Run one review pass and return its structured result."""
    options = review_options(repo, schema, max_turns, resume_session_id, service_dir)
    outcome = RunOutcome()
    # The raw payload of a terminal error result, kept so the except branch
    # below can re-raise it typed.
    error_result: dict[str, Any] | None = None
    try:
        async for message in query(prompt=prompt, options=options):
            match message:
                case AssistantMessage(content=blocks):
                    for block in blocks:
                        match block:
                            case TextBlock(text=text):
                                line = text.strip()
                                if line:
                                    # Cap what a scheduled log absorbs per block.
                                    print(f"[{label}] {clip(line)}")
                            case ToolUseBlock(name=tool_name):
                                outcome.tools_attempted.append(tool_name)
                case ResultMessage() as result:
                    outcome.session_id = result.session_id
                    outcome.subtype = result.subtype
                    outcome.num_turns = result.num_turns
                    outcome.total_cost_usd = result.total_cost_usd
                    outcome.denials = len(result.permission_denials or [])
                    if isinstance(result.structured_output, dict):
                        outcome.payload = result.structured_output
                    error_result = asdict(result) if result.is_error else None
    except ProcessError as exc:
        # The SDK raises ResultError itself when the error result is the last
        # frame the CLI emits. CLI 2.1.301 (bundled with claude-agent-sdk
        # 0.2.168) sends a task_summary frame after it, and the SDK then falls
        # back to a bare ProcessError; re-raise it typed from the result this
        # loop already saw, so callers keep one narrow `except ResultError`.
        if isinstance(exc, ResultError) or error_result is None:
            raise
        reason = "; ".join(error_result.get("errors") or []) or error_result.get("result")
        message = f"Claude Code returned an error result: {reason or error_result.get('subtype')}"
        raise ResultError(message, data=error_result, exit_code=exc.exit_code) from exc
    return outcome


def report(label: str, outcome: RunOutcome) -> Verdict:
    """Print the scheduler-shaped lines for one run and return its verdict."""
    cost = f"{outcome.total_cost_usd:.4f}" if outcome.total_cost_usd is not None else "n/a"
    print(
        f"{label} session={outcome.session_id} subtype={outcome.subtype} "
        f"turns={outcome.num_turns} denials={outcome.denials} "
        f"cost_usd={cost} "
        f"tools_attempted={','.join(dict.fromkeys(outcome.tools_attempted)) or 'none'}"
    )
    verdict = verdict_of(outcome.payload)
    print(f"VERDICT: {verdict}")
    for finding in sequence_of(outcome.payload.get("findings")):
        match finding:
            case {"id": str(finding_id), "file": str(file_path), "summary": str(summary)}:
                print(f"  {clip(finding_id)} {clip(file_path)}: {clip(summary)}")
    return verdict
```


## 运行首次审查 {#run-the-cold-review}

从这里开始，手动运行两次实时审查，分别作为定时任务的前两个周期，只是把周期间隔省略了。第一次审查从全新状态开始。由于没有设置 `resume`，运行会读取整个仓库，并按第一次审查的 schema 返回结果。运行结束时会得到判定、一组发现 id，以及供下一次运行恢复的 `session_id`。

**预期输出：**一行带有 `subtype=success` 的 `RUN-1` 摘要，随后是 `VERDICT: concerns`，下面列出覆盖两个植入缺陷的发现。一个缺陷可能被拆成多条发现，不过记录的运行中，每个植入缺陷各对应一条。摘要行中的 session id 会由第二次运行恢复使用。

摘要行中 `denials` 计数不为零，说明读取范围限制正在生效。hook 会拒绝以根目录为锚点的 `Read` 尝试，例如 `/app/config.py`，审查器随后会改用仓库内的路径重试。使用花括号展开的 `Glob` 模式，例如 `**/*.{py,md}`，也会计入同一计数。运行是否出现拒绝，取决于审查器最先尝试的路径和模式。

拒绝会在轮次预算内造成重试开销。如果你的仓库审查经常依赖花括号模式，可以调整 hook：展开这些模式，并对每个展开结果执行相同的检查，而不是直接拒绝整个模式。

```python
import uuid

FIRST_REVIEW_ID = f"review-{uuid.uuid4().hex[:8]}"
FIRST_PROMPT = (
    f"Scheduled review {FIRST_REVIEW_ID} of the repository in the current "
    "directory. "
    "Read the source files and report correctness or security problems you can "
    "point at a specific file and function. Give each finding a summary of "
    "one or two sentences and an id of the form "
    'F1, F2, and so on. Use the verdict "concerns" when you report at least one '
    'finding and "ok" when the repository looks clean. Echo '
    f"{FIRST_REVIEW_ID} back as review_id."
)

try:
    first = await run_review(
        repo=REPO_DIR,
        label="run-1",
        prompt=FIRST_PROMPT,
        schema=FIRST_REVIEW_SCHEMA,
        max_turns=FIRST_RUN_MAX_TURNS,
    )
except ResultError as exc:
    cost = (exc.data or {}).get("total_cost_usd")
    cost_str = f"{cost:.4f}" if isinstance(cost, (int, float)) else "n/a"
    print(
        f"REVIEW-CYCLE-INCOMPLETE stage=run-1 subtype={exc.subtype} "
        f"reason={exc.terminal_reason} cost_usd={cost_str}"
    )
    raise

if first.subtype != "success" or first.session_id is None or not first.payload:
    print(f"REVIEW-CYCLE-INCOMPLETE stage=run-1 subtype={first.subtype}")
    raise RuntimeError("run 1 did not complete; there is no session to resume")
first_verdict = report("RUN-1", first)
```


## 在两个周期之间更改仓库 {#change-the-repository-between-cycles}

在实际部署中，周期之间提交的更改可能修复审查器报告的问题，也可能引入审查器此前未见过的问题。下面的代码会在后续审查运行前各做一项更改。

代码会修复 `app/math_utils.py` 中的零值保护问题；该发现应在后续审查中被列为已解决。代码还会新增 `app/retry.py`，其中的重试循环没有上限；后续审查应将其作为新问题捕获。这个新问题位于第一次运行从未读取的文件中。捕获它即可证明后续审查查看了当前仓库，而不是仅仅根据已读过的文件作答。

```python
MATH_UTILS_FIXED = """def divide(numerator, denominator):
    if denominator == 0:
        raise ValueError("denominator must be non-zero")
    return numerator / denominator


def average(values):
    if not values:
        return 0.0
    return divide(sum(values), len(values))
"""

RETRY_PY = """import time


def fetch_with_retry(fetch):
    while True:
        try:
            return fetch()
        except ConnectionError:
            time.sleep(1)
"""

(REPO_DIR / "app/math_utils.py").write_text(MATH_UTILS_FIXED, encoding="utf-8")
(REPO_DIR / "app/retry.py").write_text(RETRY_PY, encoding="utf-8")
changed = sorted(str(path.relative_to(REPO_DIR)) for path in REPO_DIR.rglob("*") if path.is_file())
print("repository now:", changed)
```


## 运行恢复会话后的审查 {#run-the-resumed-review}

下一次定时运行会将第一次运行的 `session_id` 作为 `resume` 传入，并使用后续审查 schema。提示词的第一条指令是重新列出仓库文件。否则，恢复会话的 agent 可能只根据第一次运行读过的文件作答，完全注意不到新加入的 `app/retry.py`。

下面的代码会将回复与第一次运行进行比较，并打印一行 `RESUME-LINK`，在三个字段中给出连续性证明：

- `same_session`：两次运行共享同一个会话，以证明恢复操作本身成功
- `prior_review_id_echoed`：后续审查返回了第一次审查的 id
- `recalled_findings`：后续审查带回了第一次运行的多少个发现 id

三项条件都成立时，说明审查器是基于已经完成的审查作答。如果其中任何一项不成立，代码会单独打印一行 `RESUME-LINK-BROKEN` 标记。回复还会列出 `resolved`，即不再适用的先前发现 id。

**预期输出：**

- 一行 `RESUME-LINK`，其中 `same_session=True`、`prior_review_id_echoed=True`，且 `recalled_findings` 数量完整
- `resolved` 列表包含零值保护问题的发现 id
- 发现列表保留配置泄露问题，并新增重试 bug
- 最后打印 `REVIEW-CYCLE-COMPLETE` 行，结束本周期

```python
SECOND_REVIEW_ID = f"review-{uuid.uuid4().hex[:8]}"
FOLLOW_UP_PROMPT = (
    f"Scheduled review {SECOND_REVIEW_ID} of the same repository, one cycle "
    "later. List the repository's files again, then read the source files as "
    "they stand now. Answer from the most recent review you did in this "
    "conversation: put its review id in previous_review_id and the ids of the "
    "findings it reported in previous_finding_ids. Report the findings that "
    "still apply, keeping the ids you gave them earlier, list in resolved the "
    "ids of previous findings that no longer apply, and report anything newly "
    "wrong as a new finding with a summary of one or two sentences. Echo "
    f"{SECOND_REVIEW_ID} back as review_id."
)

try:
    second = await run_review(
        repo=REPO_DIR,
        label="run-2",
        prompt=FOLLOW_UP_PROMPT,
        schema=FOLLOW_UP_REVIEW_SCHEMA,
        max_turns=FOLLOW_UP_MAX_TURNS,
        resume_session_id=first.session_id,
    )
except ResultError as exc:
    cost = (exc.data or {}).get("total_cost_usd")
    cost_str = f"{cost:.4f}" if isinstance(cost, (int, float)) else "n/a"
    print(
        f"REVIEW-CYCLE-INCOMPLETE stage=run-2 subtype={exc.subtype} "
        f"reason={exc.terminal_reason} cost_usd={cost_str}"
    )
    raise

if second.subtype != "success" or second.session_id is None or not second.payload:
    print(f"REVIEW-CYCLE-INCOMPLETE stage=run-2 subtype={second.subtype}")
    raise RuntimeError("run 2 did not complete")
second_verdict = report("RUN-2", second)

prior_ids = finding_ids(first.payload)
recalled_ids = string_items(second.payload.get("previous_finding_ids"))
matched = sorted(set(recalled_ids) & set(prior_ids))
echoed = second.payload.get("previous_review_id") == FIRST_REVIEW_ID
print(
    f"RESUME-LINK run1_session={first.session_id} "
    f"run2_session={second.session_id} "
    f"same_session={second.session_id == first.session_id} "
    f"prior_review_id_echoed={echoed} "
    f"recalled_findings={len(matched)}/{len(set(prior_ids))}"
)
print(f"resolved={[clip(i) for i in string_items(second.payload.get('resolved'))]}")
if second.session_id != first.session_id or not echoed or (prior_ids and not matched):
    # Prints on a completed run by design, mirroring the script's marker.
    print(
        f"RESUME-LINK-BROKEN same_session={second.session_id == first.session_id} "
        f"recalled_findings={len(matched)}/{len(set(prior_ids))}"
    )
print(f"REVIEW-CYCLE-COMPLETE runs=2 verdicts={first_verdict},{second_verdict}")
```

## 对照预设变更检查发现 {#check-the-findings-against-the-planted-changes}

仓库中的 bug 和周期之间的变更都是预先已知的，因此它们可以作为两次运行的答案依据。

### 检查第 1 次运行的报告 {#check-run-1s-report}

第 1 次运行至少报告了两个预设 bug：

* `app/config.py`：加载器将整个环境复制到配置中，并将其打印出来
* `app/math_utils.py`：`divide` 没有零值保护，因此 `average([])` 会引发 `ZeroDivisionError`

`config["environment"] = dict(os.environ)` 是一行看似无害的代码。泄露之所以发生，是因为下一行的 `print` 将其公开了，而部署环境正是保存机密信息的地方。报告这一问题，说明审查者串联起了文件中的这三个事实。零值保护问题则只测试审查者是否仔细阅读。

### 检查后续运行的差异 {#check-the-follow-ups-delta}

后续运行的报告将周期之间的变更分成了三部分：

* 配置泄露仍保留在 `findings` 中，并沿用之前的 id
* 已修复的零值保护问题，其 id 转移到 `resolved`
* `app/retry.py` 中无上限的重试作为新发现出现

`prior_review_id_echoed=True` 表示恢复审查的审查者说出了第 1 次运行中提供给它的 id，而 `recalled_findings` 统计了第 1 次运行中有多少个发现的 id 被重新提及。

### 预期不同运行之间会有差异 {#expect-variation-between-runs}

模型每次运行的输出都可能不同。审查者可能会：

* 用不同措辞描述发现
* 分配不同的 id
* 将一个预设 bug 拆分成多个发现（零值保护问题可能作为一个发现出现，也可能拆分成针对 `divide` 和 `average` 的不同发现）
* 报告其他严重程度较低的问题

`resolved` 中的 id 取决于变更修复了什么，与审查者如何拆分问题无关。无论措辞如何，正确的首次运行都会报告两个预设 bug，正确的后续运行都会报告由三部分组成的差异，而 `RESUME-LINK` 字段则提供连续性证明。

在 `demo_repo/` 中更改其他内容，然后再次运行后续流程，观察差异如何变化。Notebook 会将基线固定为第 1 次运行，因此重复运行后续流程时，即使恢复成功，也会报告 `prior_review_id_echoed=False` 并打印 `RESUME-LINK-BROKEN` 标记。配套脚本则会在每次运行后保存新的基线，因此在该脚本中重复运行后续流程时，链接仍会保持完整。

## 验证失败路径 {#prove-the-failure-path}

Runner 部分说明了一次失败运行的表现。下面的单元格会故意触发一次失败：在同一个仓库上使用 `max_turns=1` 进行全新的审查，而一次完整审查无法在这一上限内完成。运行最终会返回终止错误结果，SDK 会将其作为 `ResultError` 抛出，而 `except` 块会打印失败行，其中包含结果的 `subtype` 和 `terminal_reason`。

**预期输出：**一行 `REVIEW-CYCLE-INCOMPLETE`，其中包含 `stage=induced subtype=error_max_turns reason=max_turns` 以及失败运行所消耗的成本；不会出现完成行。

```python
try:
    await run_review(
        repo=REPO_DIR,
        label="induced",
        prompt=FIRST_PROMPT,
        schema=FIRST_REVIEW_SCHEMA,
        max_turns=1,
    )
except ResultError as exc:
    cost = (exc.data or {}).get("total_cost_usd")
    cost_str = f"{cost:.4f}" if isinstance(cost, (int, float)) else "n/a"
    print(
        f"REVIEW-CYCLE-INCOMPLETE stage=induced subtype={exc.subtype} "
        f"reason={exc.terminal_reason} cost_usd={cost_str}"
    )
else:
    raise RuntimeError("the run completed under max_turns=1")
```

## 为审查器设置定时任务 {#put-the-reviewer-on-a-schedule}

上面的两个周期都是手动运行的。设置定时任务后，每个周期就是对 [`scheduled_review.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/scheduled_repository_reviewer/scheduled_review.py) 的一次调用。它是与此笔记本放在一起的配套脚本。脚本从自己的服务目录运行，将要审查的仓库作为参数，并使用相同的架构和回复读取器。

脚本的标记行使用 `REVIEW-RUN`，而笔记本的周期使用 `REVIEW-CYCLE`；笔记本的标记不会出现在定时任务日志中。如果服务目录中没有会话文件 `.last_review_session`，脚本就会从头开始审查；如果文件存在，则会继续之前的审查。这里由笔记本变量代替的持久化功能，由脚本的 `read_state` 函数负责。

安排定时任务前，请先完整阅读一次脚本。

请在持久运行的主机上运行审查器。为任务指定一个用户，并将该用户的文件访问权限限制在审查所需范围内；以下所有步骤都应以该用户身份执行。要在周期之间继续审查，必须保留两个本地文件：

* `.last_review_session`：脚本保存在服务目录中的会话文件
* SDK 写入 `~/.claude/projects/` 下的会话记录；如果设置了 `CLAUDE_CONFIG_DIR`，则写入该目录下的 `projects/` 目录

请将服务目录放在被审查的仓库之外。这样，清理工作区或切换分支都不会删除会话文件，而且审查器读取的文件中也不会出现该文件。从本教程所在目录试运行 `python scheduled_review.py demo_repo` 时，脚本会在启动时拒绝运行，并输出带有 `reason=repository-inside-service-directory` 的用法提示行。如果服务目录位于仓库内部，脚本也会以同样方式拒绝运行，并输出带有 `reason=service-directory-inside-repository` 的用法提示行。

### 安排脚本运行 {#schedule-the-script}

1. 创建服务目录，并为其配置独立的环境。笔记本中的 `%pip` 安装只会作用于笔记本自身的环境，而 cron 会运行命令指定的解释器。服务目录应自带安装了 SDK 的虚拟环境：

   ```bash
   sudo mkdir -p /srv/reviewer && sudo chown $USER /srv/reviewer && cd /srv/reviewer
   python3 -m venv .venv
   .venv/bin/pip install "claude-agent-sdk>=0.2.140"
   cp /path/to/scheduled_review.py .
   ```

   请使用 3.11 或更高版本的 `python3`。前置条件要求的最低版本就是 3.11，因为较旧的解释器会在脚本首次导入时失败。

2. 创建 cron 任务要加载的环境文件 `/srv/reviewer/reviewer.env`。由于 cron 启动时几乎没有环境变量，调度器必须提供所需环境。请使用 `export` 行；普通的 `KEY=value` 赋值只会设置 shell 变量，Python 进程无法继承该变量。cron 会将 `PATH` 缩减到最低限度，请将其设置为包含任务所需二进制文件所在目录：

   ```bash
   # /srv/reviewer/reviewer.env, sourced by the cron job
   export PATH=/usr/local/bin:$PATH
   export ANTHROPIC_API_KEY=your_key_here
   ```

   在写入密钥之前，先创建空文件并限制其权限：`touch /srv/reviewer/reviewer.env && chmod 600 /srv/reviewer/reviewer.env`，然后再添加上述行。默认情况下，脚本也会拒绝自身对服务目录的 `Read` 访问权限，从而避免在任何审查发现中暴露密钥文件。若要审查服务目录中的仓库，同样的限制会妨碍审查；因此脚本会直接拒绝这种目录布局。不要将密钥写入 crontab 行本身，因为任何能查看 crontab 的人都能读取它。

3. 在服务目录中手动运行一次脚本，并将要审查的仓库作为目标：

   ```bash
   cd /srv/reviewer && . ./reviewer.env && .venv/bin/python scheduled_review.py /path/to/your/repo
   ```

   首次运行会从头开始审查，打印 `REVIEW-RUN-COMPLETE: cold`，并创建 `.last_review_session` 文件以及每次定时运行都会继续使用的会话记录。如果运行因 `error_max_budget_usd` 以状态码 1 退出，请在安排定时任务前调高 `FIRST_RUN_BUDGET_USD`。如果从头开始的运行预算不足，就无法建立基线，之后每个定时周期都会重复同样的失败。

4. 使用 `crontab -e` 添加一条 crontab 项，每晚 02:00 执行审查。任务应以执行第 3 步的同一用户身份运行，因为会话记录保存在该用户的主目录下：

   ```bash
   0 2 * * * cd /srv/reviewer && . ./reviewer.env && flock -n -E 99 .review.lock .venv/bin/python scheduled_review.py /path/to/your/repo >> /srv/reviewer/review.log 2>&1 || echo "REVIEW-RUN-EXIT: $?" >> /srv/reviewer/review.log
   ```

   该命令末尾会将失败调用的退出状态写入日志。两个重定向都使用绝对路径指定日志，因此标记不会写入 cron 启动目录下的文件。

   `flock -n` 会在上一次运行仍持有锁时跳过本次调用，而 `-E 99` 会为跳过的运行指定专属退出码。被跳过的运行会记录 `REVIEW-RUN-EXIT: 99`，不会被误认为是失败运行。在 Linux 主机上，`flock` 由 util-linux 提供。macOS 默认没有 flock，但 Homebrew 的 [flock 公式](https://formulae.brew.sh/formula/flock)提供了该工具。

   发现内容会引用仓库内容，因此应按照处理被审查仓库的方式保护 `review.log`。请像轮换其他服务日志一样轮换该日志。下一节的 `REVIEW-RUN-EXIT` 行会说明如何读取它。

### 读取输出行 {#read-the-output-lines}

调度器需要读取以下行：

| 行 | 出现时机 | 退出码 | 告警 |
|---|---|---|---|
| `VERDICT: ok` 或 `VERDICT: concerns` | 审查完成后报告结构化回复中的判定。运行失败时不会打印此行 | 0 | 对 `concerns` 告警 |
| `RESUME-LINK ...` | 每次继续审查时都会出现。`same_session=True` 且 `recalled_findings` 数量稳定，说明连续性正常；`current_findings` 统计本次后续审查自身的发现 | 0 | 在你自己的告警系统中为 `recalled_findings` 设置阈值。数量逐渐下降到零时不会打印标记，这是“按计划重置会话”一节所述的重置信号 |
| `RESUME-LINK-BROKEN ...` | 链接彻底中断时出现：会话丢失、回声丢失，或召回数量降为零。该标记位于行首，便于用 grep 查找 | 0 | 告警。运行已为下一个周期保存了新基线 |
| `REVIEW-RUN-COMPLETE: cold` 或 `: resumed` | 审查已确认成功 | 0 | 无。出现此行表示本周期已结束 |
| `REVIEW-RUN-INCOMPLETE ...` | 运行因终止性错误结果而结束，最常见的是超出上限。`subtype` 指明结束原因；超出上限和架构错误还会附带 `reason`。会话崩溃后，该行可能打印 `cost_usd=0.0000`，这表示费用未知，而非费用为零 | 1 | 告警。超出上限的失败会保留会话文件，修复方式是更改配置 |
| `REVIEW-RUN-INCOMPLETE ... subtype=error_max_structured_output_retries` | 回复反复未通过架构验证，或[模型回退](https://code.claude.com/docs/en/model-config#automatic-model-fallback)撤回了已完成的回复，但没有剩余重试次数可用于替换它。两者都不是会话问题 | 1 | 告警。会话文件会保留 |
| `REVIEW-RUN-INCOMPLETE stage=usage ...` | 调用本身有误，例如缺少仓库参数 | 2 | 告警。修复 crontab 项 |
| `SESSION-FILE-CLEARED: next run reviews cold` | 继续审查的运行以 `subtype=error_during_execution` 失败，最常见的情况是已保存的会话无法继续；临时连接故障也会触发此情况，以一次从头重建换取自动恢复 | 1 | 除失败告警外无需额外告警。下一个周期会从头重建基线 |
| `SESSION-STATE-NOT-SAVED ...` | 审查已完成，但状态无法写入，最常见的原因是磁盘已满或只读。标记上方的发现有效。之后出现 `SESSION-FILE-CLEARED` 表示下次运行会从头重建；出现 `SESSION-FILE-STALE` 则表示下次运行会继续上一个会话 | 1 | 告警。修复磁盘问题；无需重新运行审查 |
| `REVIEW-RUN-EXIT: <code>` | crontab 项末尾记录了非零退出状态，包括因跳过重叠运行而产生的 `99` | 不适用 | 除 `99` 外，任何退出码都应告警 |
| 完全没有输出行 | 运行在产生终止结果前就中止，例如进程被终止，或连接始终未能建立 | 非零 | 如果没有 `99` 说明是跳过运行，则对缺少完成行的情况告警 |

人为触发的 `max_turns=1` 运行会打印以 `REVIEW-RUN-INCOMPLETE stage=cold subtype=error_max_turns reason=max_turns` 开头的一行，可用此前缀进行 grep 查找；该行末尾还会包含运行的 `cost_usd`。笔记本中的“验证失败路径”一节触发了同样的终止结果。
一次成功的周期会在日志中留下 `REVIEW-RUN-COMPLETE`，失败的周期则会留下 `REVIEW-RUN-EXIT` 标记。对于任何非 99 的 `REVIEW-RUN-EXIT` 代码，或缺少完成行且没有 `99` 跳过记录作说明的周期，都应触发告警。跳过属于正常的重叠情况；反复跳过则意味着运行时间超过了计划间隔。对每个标记进行 grep 时，都要锚定在行首。发现文本会被裁剪到单行缩进内容中，因此标记只会出现在独立的行首。`stage=resumed` 失败后若出现 `SESSION-FILE-CLEARED` 行，意味着已保存的会话无法继续恢复，最常见的原因是 `~/.claude/projects/` 下的会话记录已被删除。

### 自定义审查器 {#customize-the-reviewer}

* **提示词**：将后续提示词指向审查应跟踪的内容，例如新增依赖、破坏性 API 变更或 TODO 积压。
* **架构**：添加告警所需的字段，例如每条发现的严重程度。回复会根据你声明的架构进行验证。脚本内置了架构和读取器的副本。自定义其中任一项时，两者都要修改。
* **边界**：`max_turns` 和 `max_budget_usd` 位于脚本顶部。本笔记本单元格中的两个边界是按这个三文件示例仓库设定的，并留有余量，高于已记录运行的 `cost_usd` 数值。脚本的默认值则为真实仓库留有余量。预算是防止失控运行的最后保障，并像轮次上限一样分开设置。基线审查使用 `FIRST_RUN_BUDGET_USD`，每次后续审查都使用 `FOLLOW_UP_BUDGET_USD`。计划任务会按后续审查的上限计算。按默认值计算，夜间任务最糟糕的一个月大约花费 30 × $0.50 = $15，另加偶尔的冷启动重建费用；而已记录的每次运行只花费几美分。观察几个周期的摘要行中的 `cost_usd` 数值，找出适合的上限。该数值是客户端估算值，并非账单数据。[跟踪成本和用量](https://code.claude.com/docs/en/agent-sdk/cost-tracking)介绍了两者的区别。[`effort` 选项](https://code.claude.com/docs/en/agent-sdk/agent-loop#effort-level)是另一个可以调节成本的手段。文档建议只读取文件的代理使用 `"low"`，而这个审查器正是如此。
* **模型**：替换 `MODEL` 别名，在成本与能力之间进行权衡。固定版本能确保这一变更是有意为之。

## 按计划重置会话 {#reset-the-session-on-a-schedule}

长期会话会有意积累上下文。这些上下文也会增加成本，还可能让审查器固守旧结论。定期删除脚本旁的会话文件，例如每周一次，或在仓库结构发生变化时删除。下一次运行就会从冷启动开始审查，并重建基线。

后续审查中的 `recalled_findings` 数量是一个运行状态信号。当该数量开始下降时，说明会话效果已经退化，该重置了。

## 何时恢复会话，何时重新开始 {#when-to-resume-and-when-to-start-fresh}

计划审查任务可以恢复上一次运行的会话、每个周期都重新开始，或从头开始并输入先前的发现。下表列出了各个选项适用的任务：

| 选择 | 适用情况 |
|---|---|
| 每次调用都使用新会话 | 每项工作都要独立评判。为拉取请求设置门禁的 CI 审查器就需要这种方式：不带入旧观点，也不让已有上下文影响当前结论。 |
| 使用新会话并输入先前的发现 | 任务只需要上次运行报告的内容。TODO 积压跟踪器若要报告上周的哪些事项仍未解决，就适合这种方式：回复中的发现 ID 已包含比较所需的全部信息；每个周期都会重新审查代码，也不会有已保存的会话在周期之间过期或丢失。 |
| 恢复会话 | 任务需要与上一次审查所看到的全部内容进行比较。夜间依赖项审计若只标记自上次审查以来新增或变更的软件包，就需要检查审查器读取的完整清单，而清单中的大部分内容都没有进入回复。若要自行传递这些内容，就得把审查器观察到的一切序列化；而恢复会话正好省去了这项工作。 |

## 清理 {#clean-up}

笔记本在 `demo_repo/` 中写入了四个文件，包括两周期测试样例和周期之间的变更。下面的代码会先检查目录中是否包含该测试样例，再将这些文件删除。若要先根据答案部分运行差异实验，请暂缓清理；之后如需恢复这些文件，再次运行示例仓库代码即可。

如果你也运行了配套脚本，请从其服务目录中删除 `.last_review_session` 文件。运行过程还会在 `~/.claude/projects/` 下写入会话记录。删除其中对应的项目文件夹即可将其移除。

```python
import shutil

config_path = REPO_DIR / "app" / "config.py"
if config_path.exists() and config_path.read_text(encoding="utf-8") == CONFIG_PY:
    shutil.rmtree(REPO_DIR, ignore_errors=True)
    print("removed", REPO_DIR.name)
else:
    print("left", REPO_DIR.name, "in place: it does not hold the seeded fixture")
```

## 你学到了什么 {#what-you-learned}

* **为无人值守代理设定边界**：`tools` 和 `allowed_tools` 决定代理可以使用哪些工具，以及哪些工具可以在未经提示的情况下运行；`max_turns` 和 `max_budget_usd` 则限制循环次数和开销，因此定时运行只能在你设定的范围内出错。
* **验证连续性**：恢复先前会话的代理会记得之前已经发现的内容。让每次运行都在回复中复述上一次运行的发现，以此验证这一点。恢复会话一旦失效，就会立刻在日志中显现。
* **安排审核器定时运行**：无人值守运行的审核会向程序报告结果，因此它的输出应为退出码和固定文本行，供调度程序使用 grep 检索。对于这个审核器，这意味着：用一行判定结果回答仓库的状态；仅在运行成功后输出完成行；任何失败都以非零退出码标记。

## 了解更多 {#learn-more}

* [获取代理的结构化输出](https://code.claude.com/docs/en/agent-sdk/structured-outputs)：完整介绍本示例回复所用的 `output_format` 架构和 `structured_output` 字段的文档
* [使用会话](https://code.claude.com/docs/en/agent-sdk/sessions)：介绍超出本示例所用恢复功能的会话生命周期，包括将会话分叉为两条路径
* [配置权限](https://code.claude.com/docs/en/agent-sdk/permissions)：介绍本示例中 `dontAsk` 背后的权限模式模型，以及为交互式使用设计的模式
* [安全性](https://code.claude.com/docs/en/security)：Claude Code 的安全防护措施，包括处理不可信内容的最佳实践
* [跟踪成本和用量](https://code.claude.com/docs/en/agent-sdk/cost-tracking)：介绍 `max_budget_usd` 背后的成本机制，以及摘要行中的成本数据
