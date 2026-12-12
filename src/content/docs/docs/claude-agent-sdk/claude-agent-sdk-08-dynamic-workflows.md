---
title: '使用动态工作流大规模编排子代理'
description: '要核查一份投资者更新草稿，就得检查许多彼此独立的说法，对每一项作出真正的判断，并确保核查确实执行：项目更多、判断更复杂、还要强制执行核查，这些工作远超一个上下文窗口所能轻松容纳的范围。动态工作流是 Claude Code 的一项功能，适用于这类需要的代理数量超过单次对话协调能力的任务。Claude 不再逐轮编排，而是为…'
lastUpdated: 2026-07-22
sidebar:
  order: 8
---

## 引言 {#introduction}

要核查一份投资者更新草稿，就得检查许多彼此独立的说法，对每一项作出真正的判断，并确保核查确实执行：项目更多、判断更复杂、还要强制执行核查，这些工作远超一个上下文窗口所能轻松容纳的范围。动态工作流是 Claude Code 的一项功能，适用于这类需要的代理数量超过单次对话协调能力的任务。Claude 不再逐轮编排，而是为任务编写 JavaScript 编排脚本，并将其交给 `Workflow` 工具，由该工具的运行时在后台执行。脚本可以并行或分阶段启动子代理，将它们的结果保存在变量中，并用普通代码实现各环节之间的逻辑（筛选、循环、核查轮次）。由于 Agent SDK 驱动的是 Claude Code 运行时，你可以直接从 Python 启动工作流。

每个子代理都是一个完整的 Claude Code 代理。它会从干净的上下文开始，只能看到脚本提供给它的提示，并在你的会话工作目录中使用你配置的工具允许列表。默认情况下，每个代理都使用你会话所用的模型，但脚本可以将某个阶段路由到其他模型：机械式提取任务使用较便宜的模型，棘手的判断任务则使用能力最强的模型。你可以通过提示来控制这一点，也可以通过 `CLAUDE_CODE_SUBAGENT_MODEL` 环境变量一次性覆盖所有代理。运行时最多可同时运行 16 个代理（CPU 核心数有限的机器上会更少），每次运行最多可启动 1,000 个代理；如果工作流计划的工作量超过并发上限，任务会排队等待空位。

由于计划存在于代码中，而不是模型的上下文窗口里，每个项目都会得到同样的处理；脚本要求执行的核查就一定会运行；一次运行可以协调数十至数百个代理；而脚本本身是一个可以阅读、编辑、保存并重新运行的文件。代价是 token：使用许多子代理会显著增加 token 消耗。当任务超出单个上下文窗口、必须通过结构强制执行核查，或编排过程本身值得保留时，使用工作流才划算。

**完成本教程后，你将能够：**

- 判断任务适合使用动态工作流，而不是单个代理或子代理
- 从 Python Agent SDK 触发动态工作流并跟踪其进度
- 阅读 Claude 编写的编排脚本，并识别其中的模式（扇出、对抗式核查）

本示例会根据源文档核查一份投资者更新草稿。同样的工作模式（许多内容、需要认真判断、包含核查步骤）也适用于文档审计、内容迁移、研究综合和分流队列。

> **注意：** 本笔记本中的所有公司名称、指标和客户数据均为虚构，仅用于演示。

## 前置条件 {#prerequisites}

**所需知识：**

- Python 基础知识，包括 `async`/`await`
- 熟悉 Claude Agent SDK 的基础用法（`query()` 和 `ClaudeAgentOptions`）。如果你刚接触该 SDK，请参阅[笔记本 00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/)。

**所需工具：**

- Python 3.11 或更高版本
- 在 `.env` 文件中设置的 Anthropic API 密钥 `ANTHROPIC_API_KEY`（[在此获取](https://platform.claude.com/)）

Agent SDK 附带其驱动的 Claude Code CLI，而动态工作流就在该运行时中运行。它们要求 CLI **v2.1.154 或更高版本**；`claude-agent-sdk` 0.2.90 及更高版本附带符合要求的 CLI。下面的安装单元格会设置这一最低版本，因此无需额外配置。

所有付费计划均可使用动态工作流，也支持 Anthropic API，以及 Amazon Bedrock、Google Cloud's Agent Platform 和 Microsoft Foundry；当前详情请参阅[动态工作流文档](https://code.claude.com/docs/en/workflows)。

> **成本提示：** 工作流会启动许多子代理，因此使用的 token 明显多于单代理会话。从头到尾运行本笔记本，API 用量成本约为 2 至 4 美元；如果某个阶段失败并触发重试，成本还会更高。工作流运行结束时会打印成本。

## 设置 {#setup}

安装 SDK 并载入 API 密钥。下面设置的版本下限确保 SDK 所附带的 Claude Code CLI 支持动态工作流，下一单元格会对此进行检查。如果你在已导入旧版本的内核中升级了 SDK，请重启内核，让 Python 使用新版本。

```python
%%capture
%pip install -U "claude-agent-sdk>=0.2.90" python-dotenv
```


```python
import re
import shutil
import time
from pathlib import Path

from dotenv import load_dotenv
from IPython.display import Markdown, display

import claude_agent_sdk
from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ResultMessage,
    TaskNotificationMessage,
    TaskProgressMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
    query,
)

load_dotenv()

MODEL = "claude-sonnet-5-5"

# Dynamic workflows require Claude Code v2.1.154+; SDK 0.2.90 and later bundle a compatible CLI.
version_match = re.match(r"(\d+)\.(\d+)\.(\d+)", claude_agent_sdk.__version__)
sdk_version = tuple(int(g) for g in version_match.groups()) if version_match else (0, 0, 0)
assert sdk_version >= (0, 2, 90), (
    f"claude-agent-sdk {claude_agent_sdk.__version__} is too old for dynamic workflows - "
    "re-run the install cell, then restart the kernel"
)
print(f"claude-agent-sdk {claude_agent_sdk.__version__}")
```


### 创建 OrbitCart 工作区 {#create-the-orbitcart-workspace}

我们虚构的公司是 **OrbitCart**，一家在线自行车装备商店。下一个单元格会在磁盘上创建一个小型工作区：`investor_update.md` 是一份包含 10 项事实性声明的投资者更新草稿；`sources/` 目录则存放这些声明应当依据的真实资料（月度销售 CSV、客户调查结果、正常运行时间报告，以及一份媒体报道文件）。

草稿中预先埋入了一些问题，让工作流有实际内容可供发现：

- **声明 1、4、5 和 6 与来源相矛盾。** 销售 CSV 显示第二季度收入为 461 万美元，比第一季度高 28%，而草稿声称收入为 480 万美元、增长 42%。调查显示 NPS 为 62，而非 71。正常运行时间报告显示本季度平均值为 99.71%（包括 5 月发生的一起持续六小时的故障），而非 99.99%。TechPedal 将 OrbitCart 称为“增长最快的在线自行车零售商之一”，而非“增长最快的自行车零售商”。
- **声明 7 和 8 无法核实。** 没有来源提到 6 月的限时促销或客服问题解决时间。
- **声明 2、3、9 和 10** 至少得到一个来源的支持。

代理需要处理文件，因此数据存储在磁盘上；不过我们会在笔记本中创建这些文件，让你能确切看到代理将会看到什么。运行结束后，我们会将工作流的判定与这份答案对照。

```python
WORKSPACE = Path("orbitcart_data").resolve()
SOURCES = WORKSPACE / "sources"
SOURCES.mkdir(parents=True, exist_ok=True)

# --- The draft investor update: 10 claims for the fact-check workflow ---
(WORKSPACE / "investor_update.md").write_text("""\
# OrbitCart - Q2 2026 Investor Update (DRAFT)

*Prepared by the founding team. Not yet reviewed.*

Dear investors,

Q2 was OrbitCart's strongest quarter yet. Highlights:

1. **Revenue:** Q2 revenue reached **$4.8M, up 42% from Q1**.
2. **Order volume:** We processed **over 38,000 orders** in the quarter.
3. **Customers:** Our active customer base grew to **12,400**.
4. **Customer love:** We earned a **Net Promoter Score of 71**.
5. **Reliability:** The platform maintained **99.99% uptime** across the quarter.
6. **Press:** TechPedal called us **"the fastest-growing cycling retailer in North America."**
7. **Growth:** Our June flash sale was **the biggest single sales day in company history**.
8. **Support:** Customer support resolution time improved to **under 4 hours**.
9. **Catalog:** We launched **3 new product categories** this quarter.
10. **Trust:** **Zero customer data was lost** during the brief May service interruption.

We look forward to discussing these results at the board meeting.

- The OrbitCart team
""")

# --- Source documents: the ground truth the claims should trace back to ---
(SOURCES / "monthly_sales.csv").write_text("""\
month,revenue_usd,orders,new_customers
2026-01,1150000,9800,1020
2026-02,1180000,10100,990
2026-03,1270000,9900,1100
2026-04,1480000,12800,1410
2026-05,1520000,12400,1380
2026-06,1610000,13200,1640
""")

(SOURCES / "customer_survey.txt").write_text("""\
OrbitCart Customer Survey - Q2 2026 Results
Survey window: June 10-17, 2026 | Responses: 2,140

Net Promoter Score (NPS): 62  (Q1: 58)
Active customers at end of Q2: 12,400
Support satisfaction (CSAT): 4.4 / 5

Selected verbatim feedback:
- "Ordering was painless and the bike arrived two days early." (Pro customer, Denver)
- "Great selection, but I wish there were more filter options." (Free customer, Toronto)
- "The team plan made it easy to outfit our whole shop." (Team customer, Portland)
""")

(SOURCES / "uptime_report.txt").write_text("""\
OrbitCart Platform Reliability Report - Q2 2026

April 2026:  99.97% uptime, no incidents
May 2026:    99.18% uptime
  - May 14: checkout degraded for 5h 58m during a database failover.
    No customer data was lost. Root cause: connection pool exhaustion.
June 2026:   99.98% uptime, no incidents

Quarter average: 99.71%
""")

(SOURCES / "press_coverage.md").write_text("""\
# Press mentions - Q2 2026

## TechPedal, May 3, 2026
"OrbitCart has quietly become one of the fastest-growing online cycling retailers
in North America, on the strength of a no-friction checkout and a generous
returns window."

## Gear & Grease Weekly, June 21, 2026
"The Portland-based startup recently expanded into bike maintenance tools, indoor
training equipment, and cycling apparel - three categories that traditional bike
shops have struggled to move online."
""")

print(f"Workspace: {WORKSPACE.name}/")
print(f"Investor update claims: 10 | Source documents: {len(list(SOURCES.iterdir()))}")
```


## 子代理与工作流的区别 {#subagents-vs-workflows}

Agent SDK 已经提供了两种执行多步骤任务的方式，动态工作流则增加了第三种。它们的区别归结为一个问题：**由谁掌握计划？**

|  | 单个代理 | 子代理 | 动态工作流 |
|---|---|---|---|
| **是什么** | 一个代理逐步完成工作 | 由主代理启动的工作代理 | 由运行时执行的脚本 |
| **由谁决定下一步运行什么** | Claude，逐轮决定 | Claude，逐轮决定 | 脚本 |
| **中间结果存放在哪里** | Claude 的上下文窗口 | 主代理的上下文窗口 | 脚本变量 |
| **什么内容可以复用** | 提示 | 工作代理定义 | 编排本身 |
| **规模** | 一个上下文窗口 | 每轮几个委派任务 | 每次运行数十至数百个代理 |
| **中断后如何处理** | 重新开始这一轮 | 重新开始这一轮 | 可在同一会话中恢复 |

使用**子代理**（[笔记本 01](/docs/claude-agent-sdk/claude-agent-sdk-01-the-chief-of-staff-agent/) 中介绍的模式）时，Claude 负责编排。它逐轮决定委派什么任务，但没有任何机制能保证它覆盖每个项目、在最后整合结果，或执行任何核查。每个工作代理的结果都会返回主代理的上下文；委派四项任务时这没问题，委派四百项时就不行了。计划也只存在于 Claude 的上下文中：如果运行被中断，工作就得从头开始。

**动态工作流**则颠倒了上述每一项特性。由脚本决定运行什么，中间结果存放在脚本变量中，而脚本本身是一份可以阅读、保存、编辑并重新运行的文件。代价是 token，因为工作流会启动许多子代理。当任务**超出一个上下文窗口的容量**、需要**通过结构强制执行核查**，或**编排过程本身值得保留**时，就可以考虑使用工作流。

## 动态工作流的构成 {#anatomy-of-a-dynamic-workflow}

从 Agent SDK 触发工作流需要做两件事：

1. 在 `allowed_tools` 中**允许使用 `Workflow` 工具**。Claude 会调用该工具来启动工作流；SDK 会自动批准此列表中的工具。
2. 在提示中用普通语言**要求使用工作流**，例如：“使用工作流来……”。Claude 会把这类明确请求视为选择使用脚本编排，而不是逐轮执行。（交互式 CLI 还提供关键词触发方式和 `/effort ultracode` 模式；从 SDK 启动时，只需清晰说明需求即可。）

Claude 调用 `Workflow` 工具时，会传入一份为任务编写的完整 JavaScript 编排脚本。运行时会在**后台**执行该脚本：你的 `query()` 流保持活动状态，代理运行期间会持续传回进度事件。由于启动和完成分别发生在两个轮次中，流会为每个轮次返回一条 `ResultMessage`。最后一条消息包含最终结果，下面的 `run_agent()` 辅助函数会保留这条消息。在 SDK 中不会出现交互式权限提示。工具调用遵循你配置的权限规则，因此我们设置了明确的 `allowed_tools` 列表。（你仍可能看到允许列表之外的只读调用，例如 `Bash`，成功执行：非交互式运行会自动允许只读命令，并拒绝其他命令。）工作流启动的子代理会以 `acceptEdits` 模式运行，并继承该允许列表。

首次运行之前，有三点值得了解：

- **脚本是真实存在的文件。** 运行时会将脚本写入 `~/.claude/projects/` 下的会话目录，并在工具结果中附上文件路径，供下面的 `run_agent()` 捕获。运行结束后，我们会读取该脚本。
- **发现结果会返回脚本，而不是写入报告文件。** 工作流代理会将发现的内容作为返回值交回，这样结果才能进入脚本变量。在我们的运行中，如果代理尝试写入 `SUMMARY.md` 这类报告文件，就会被要求直接返回内容。转换后的文档、代码、数据文件等实际工作产物仍会照常写入磁盘。
- **运行可能失败并恢复。** 如果某个阶段在中途失败（例如某个代理耗尽结构化输出重试次数），你会在日志中看到 `[Failed]` 通知，Claude 通常会重新启动工作流。已经完成的代理会返回缓存结果，因此重试大多只需重做失败的阶段；相应地，成本也可能增加。这正是恢复机制在发挥作用，并不代表笔记本出错。
- **行为与限制。** 工作流最多可同时运行 16 个代理（CPU 核心数有限的机器上会更少），每次运行最多可启动 1,000 个代理。编排脚本本身不能访问文件系统或 Shell；只有它启动的代理可以。停止的运行可在同一会话中恢复；新会话则会从头开始。

这里我们手写了一个小型日志记录器，而没有复用文件夹中的 `agent_visualizer` 辅助工具，因为这些工作流会发出它们无法处理的 `TaskProgressMessage` 和 `TaskNotificationMessage` 事件。下一个单元格会定义此次运行要用到的辅助函数：`run_agent()` 会执行查询并打印精简的活动日志，`workflow_options()` 会构建 `ClaudeAgentOptions`，`show_script()` 则会显示 Claude 生成的编排脚本。

```python
# The Workflow tool result mentions the persisted script path and task ID in plain
# text; these regexes scrape it. A convenience for this demo, not a stable API.
SCRIPT_PATH_RE = re.compile(r"Script file: (.+?\.js)")
TASK_ID_RE = re.compile(r"Task ID: (\S+)")


async def run_agent(prompt: str, options: ClaudeAgentOptions) -> dict:
    """Stream a query through the Agent SDK and print a compact activity log.

    Returns a dict with the final result text, the total cost, and - when a
    workflow ran - the path of the orchestration script Claude generated.
    """
    info = {"result": None, "cost_usd": None, "script_path": None}
    last_tool_count = 0  # throttle progress lines
    started = time.monotonic()

    async for msg in query(prompt=prompt, options=options):
        if isinstance(msg, AssistantMessage):
            for block in msg.content:
                if isinstance(block, TextBlock):
                    # Show the first line of Claude's narration
                    if narration := block.text.strip():
                        print(f"\nClaude: {narration.splitlines()[0]}")
                elif isinstance(block, ToolUseBlock):
                    if block.name == "Workflow":
                        script = block.input.get("script", "")
                        n_lines = len(script.splitlines())
                        print(
                            f"\n[Workflow tool] Claude wrote a {n_lines}-line orchestration script"
                        )
                    else:
                        print(f"  -> {block.name}")

        elif isinstance(msg, UserMessage):
            blocks = msg.content if isinstance(msg.content, list) else []
            for block in blocks:
                if not isinstance(block, ToolResultBlock):
                    continue
                text = block.content if isinstance(block.content, str) else str(block.content)
                if match := SCRIPT_PATH_RE.search(text):
                    info["script_path"] = match.group(1)
                    task = TASK_ID_RE.search(text)
                    task_id = task.group(1) if task else "?"
                    print(f"[Launched] Workflow running in the background (task {task_id})")

        elif isinstance(msg, TaskProgressMessage):
            # Progress arrives every few seconds; print a line every ~8 new agent tool calls
            tools = msg.usage.get("tool_uses", 0)
            if tools - last_tool_count >= 8:
                last_tool_count = tools
                tokens = msg.usage.get("total_tokens", 0)
                seconds = msg.usage.get("duration_ms", 0) / 1000
                print(
                    f"    ... {tools:>3} agent tool calls | {tokens:>9,} tokens | {seconds:>4.0f}s"
                )

        elif isinstance(msg, TaskNotificationMessage):
            print(f"[{msg.status.capitalize()}] {msg.summary}")

        elif isinstance(msg, ResultMessage):
            # A background workflow yields one result per turn: the launch turn, then the
            # final turn after the workflow completes. Keep the latest and report once.
            info["result"] = msg.result
            info["cost_usd"] = msg.total_cost_usd

    cost = f" | ${info['cost_usd']:.2f}" if info["cost_usd"] is not None else ""
    minutes = (time.monotonic() - started) / 60
    print(f"\n=== Run complete in {minutes:.1f} min{cost} ===")
    return info


def show_script(info: dict) -> None:
    """Render the orchestration script Claude generated during a run."""
    path = info.get("script_path")
    if not path or not Path(path).exists():
        print("No workflow script was generated in this run.")
        return
    display(Markdown(f"```javascript\n{Path(path).read_text()}\n```"))


def workflow_options() -> ClaudeAgentOptions:
    """ClaudeAgentOptions for a workflow-enabled agent working in the OrbitCart workspace."""
    return ClaudeAgentOptions(
        cwd=str(WORKSPACE),
        model=MODEL,
        allowed_tools=["Read", "Write", "Edit", "Glob", "Grep", "Workflow"],
        permission_mode="acceptEdits",
        max_turns=40,
        setting_sources=[],  # self-contained: don't load user/project Claude Code settings
    )
```


## 示例：核查投资者更新 {#example-fact-check-the-investor-update}

**任务：** 法务部门要等到 `investor_update.md` 中的每项声明都能追溯到源文档后，才会批准这份文件。这里有 10 项声明和 4 个来源文件。

**为什么使用工作流：** 如果让单个代理核查 10 项声明，它的上下文会积累所有源文件的内容，到第 7 项声明时就开始草草浏览。“再检查一遍你的结论”也只是一条指令；上下文压力一大，这一步就可能被跳过。下面的工作流通过**结构**来确保核查执行：

1. **提取：** 一个代理阅读草稿并提取所有事实性声明
2. **核实：** 每项声明各由一个代理核实；每个代理都在自己的干净上下文中重新阅读来源
3. **对抗式检查：** 一个持怀疑态度的代理逐项质疑所有判定，之后才接受判定结果
4. **报告：** 一个代理将判定汇总成一份是否放行的报告

这就是**扇出 + 对抗式核查**模式。请注意，下面的提示有很大一部分描述的是工作**形态**，而不是任务本身。使用工作流时，提示描述的是你希望采用的工作框架。

```python
FACT_CHECK_PROMPT = """\
Use a workflow to fact-check the draft investor update at investor_update.md against
the source documents in sources/.

Structure the workflow exactly like this:

1. EXTRACT: one agent reads investor_update.md and extracts its ten numbered
   highlights as structured output (claim number, claim text). Keep the draft's own
   numbering 1-10 and treat each numbered highlight as exactly one claim, even when it
   bundles two figures.

2. VERIFY: one agent per claim, running in parallel. Each verifier reads the source
   documents in sources/ and returns a verdict as structured output:
   - "confirmed" if a source directly supports the claim (quote the supporting line)
   - "contradicted" if a source conflicts with it (quote the conflicting line and
     state the correct figure)
   - "unverifiable" if no source covers it
   Verifiers must quote the exact lines they relied on. Pay attention to subtle
   differences between what a source says and what the draft claims it says.

3. SKEPTIC: for every "confirmed" verdict, one skeptic agent re-reads the cited
   source and tries to refute the confirmation. If the skeptic finds the citation
   does not actually support the claim, the verdict changes to "contradicted".

4. REPORT: one final agent compiles a markdown fact-check report: a table of every
   claim with its verdict and evidence, then a summary of what must be fixed before
   the update can be sent. Return this report as the workflow result.

The working directory is already set to the folder containing these files. Refer to
every file by relative path (e.g. investor_update.md, sources/monthly_sales.csv) in
the script and in agent prompts; do not embed absolute paths.
"""

factcheck_info = await run_agent(FACT_CHECK_PROMPT, workflow_options())
```


```python
display(Markdown(factcheck_info["result"] or "_(no result returned)_"))
```


请将判定与答案对照，查看我们预先埋入数据中的问题：

| 声明 | 预设事实 |
|---|---|
| 1. “480 万美元，增长 42%” | **相矛盾。** CSV 显示第二季度总额为 461 万美元，比第一季度的 360 万美元增长 28% |
| 4. “NPS 为 71” | **相矛盾。** 调查显示为 62 |
| 5. “正常运行时间为 99.99%” | **相矛盾。** 可靠性报告显示为 99.71%，并记录了 5 月一次持续 6 小时的故障 |
| 6. TechPedal 的引述 | **相矛盾。** 文章称 OrbitCart 是“增长最快的在线自行车零售商之一”，而非“增长最快的自行车零售商” |
| 7. 限时促销；8. 客服响应时间 | **无法核实。** 没有来源涉及其中任何一项 |
| 2、3、9、10 | **有来源支持** |

值得仔细看的，是声明 6。匆忙工作的单个代理往往会忽略“增长最快的”与“增长最快的……之一”之间的区别。专门的核实代理可以只在自己的上下文中处理这一项，再由持怀疑态度的代理质疑其结论，这样就更难让错误蒙混过关。这种精确度来自工作流结构，而不是更聪明的模型。

如果工作流对答案中原本有依据的声明判定得*更严格*，也不必惊讶。声明 3、9 和 10 都是容易被怀疑者质疑的类型：调查证实了 12,400 这个数字，但没有来源提供“有所增长”所需的基准数据（声明 3）；媒体文章称公司“近期扩展”至三个品类，却没有确认新品类是否在*第二季度内*推出（声明 9）；虽然 5 月没有数据丢失，怀疑者仍可能反对将持续六小时的服务中断称为“短暂”中断（声明 10）。无论你的运行是确认这些声明，还是将其标记出来，这都是对抗式核查发挥作用的表现。过于严格的标记只会多花一分钟人工复核；核查不够严格，则会损害投资者对公司的信任。

### 阅读 Claude 编写的脚本 {#reading-the-script-claude-wrote}

最值得学习的产物是脚本本身，因为它展示了工作是如何组织起来的。`Workflow` 工具的结果中包含已保存脚本的路径，`run_agent()` 也捕获了该脚本。阅读脚本时，请留意强制核实代理返回结构化判定结果的 `schema` 选项，以及各阶段之间的普通 JavaScript 逻辑：只将已确认的判定结果交给怀疑者，不需要消耗任何 token。

```python
show_script(factcheck_info)
```


### 如何阅读工作流脚本 {#how-to-read-a-workflow-script}

每个工作流脚本都使用相同的构件。完整选项集见 [Agent SDK 参考文档](https://code.claude.com/docs/en/agent-sdk/typescript)中的 Workflow 工具条目；要掌握大部分内容，只需将常见原语与上文示例对应起来：

| 原语 | 作用 |
|---|---|
| `export const meta = {name, description, phases}` | 声明工作流的名称和阶段；进度界面会按这些阶段对代理分组 |
| `agent(prompt, options)` | 启动一个**拥有干净上下文**的子代理：它只能看到提供给它的提示字符串，看不到其他内容。选项可设置 `label`、`phase`、用于结构化输出的 JSON `schema`，以及 `model` |
| `parallel([...])` | 并发运行一批代理，并在继续之前**等待所有代理完成**（设置屏障） |
| `pipeline(items, stage1, stage2, ...)` | 让每个项目独立地依次经过多个阶段，因此项目 A 进入阶段 2 时，项目 B 仍可处于阶段 1 |
| `phase("...")` | 标记后续代理所属的阶段 |
| 调用之间的普通 JavaScript | 用于筛选、去重、合并和循环；结果精确、即时且不产生 token 成本 |
| `return {...}` | 脚本返回的内容就是传回会话的内容 |

这种设计带来了三个特点：

1. **计划由代码强制执行。** 由于脚本的控制流程如此安排，怀疑者的核查阶段会在核实阶段之后运行。整个过程不依赖 Claude 是否记得某条指令。
2. **Claude 的上下文保持干净。** 每项判定和引用的来源原文都保存在脚本变量中。只有最终汇总的报告会返回到启动工作流的会话。
3. **脚本归你所有。** 它是磁盘上的一个文件。你可以阅读它（我们刚才已经这样做了）、编辑它、将其保存到项目的 `.claude/workflows/` 目录中，并按名称重新运行。编排由此成为团队可复用的资产。

## 何时使用工作流 {#when-to-reach-for-a-workflow}

动态工作流适用于难度曲线的高端任务；对于规模较小的任务，单个代理和子代理仍是合适的工具。可以参考以下判断指南：

| 选择…… | 适用场景…… |
|---|---|
| **单个代理** | 任务能装进一个上下文窗口，且不需要独立核查。大多数任务都属于这一类。 |
| **子代理** | 你需要几个专业工作代理（例如研究员、审阅者），并希望主代理根据不断返回的结果调整计划 |
| **动态工作流** | 任务超出一个上下文窗口的容量（项目多、来源多），需要强制执行、不能跳过的核查，或需要重复执行某个流程 |

本笔记本中值得保留的三条成本控制习惯：

1. **在提示中明确说明工作结构。** 你描述什么样的工作框架，就会得到什么样的框架，包括核查的程度以及哪些阶段可以使用更便宜的模型。
2. **留意每次运行的成本。** 上面的运行打印了成本。核查所有内容的工作流比完全不核查的工作流成本更高，而这项设置取决于提示。
3. **如实估算数据规模。** 本笔记本使用 10 项声明和 4 个来源，因此几分钟内就能运行完。同样的结构可扩展到数百个项目。脚本不在乎规模；你的 token 预算会在乎。

## 清理 {#cleanup}

移除本笔记本创建的工作区。如果你想先查看文件和事实核查证据，可以跳过此单元格；重新核查之前，请再次运行创建工作区的单元格。

```python
shutil.rmtree(WORKSPACE, ignore_errors=True)
print("Workspace removed.")
```


## 学到的内容 {#what-you-learned}

对照引言中的学习目标回顾一下：

- **何时使用工作流：** 当任务超出一个上下文窗口的容量、核查必须由结构保证而非可选执行，或编排过程本身值得保留时。对于规模更小的任务，单个代理和子代理仍是合适的工具。
- **如何从 Agent SDK 触发工作流：** 在 `allowed_tools` 中允许使用 `Workflow` 工具，在提示中要求使用工作流，并通过 `query()` 流式接收运行过程（启动、进度事件和完成结果）。
- **如何阅读 Claude 编写的脚本：** `meta` 声明阶段，`agent()` 启动干净上下文的工作代理，`parallel()` 设置等待屏障，`pipeline()` 让项目依次经过多个阶段，普通 JavaScript 则免费处理各阶段之间的逻辑。本次事实核查采用了**扇出 + 对抗式核查**模式；同样的原语也可以组合成流水线、竞赛和分流队列。
- **如何让工作流可复用：** 脚本是一个文件。将它保存到项目的 `.claude/workflows/` 目录中并提交，这样任何在该项目中工作的人员或代理都能按名称重新运行相同的编排。

## 后续步骤 {#next-steps}

- **用你自己的数据试试这个模式。** 事实核查工作流适用于任何“声明对照来源”的问题，例如报告、营销文案和文档。同样的结构（提取、并行核实、质疑、汇总）也适用于内容迁移、分流队列，以及“依据判断对大量项目排序”这类问题。
- **在 Claude Code CLI 中试用工作流**，通过 `/workflows` 交互式查看运行过程，并用一个按键保存工作流。请参阅[动态工作流文档](https://code.claude.com/docs/en/workflows)。
- **与本系列中的其他编排方法比较：** [笔记本 01](/docs/claude-agent-sdk/claude-agent-sdk-01-the-chief-of-staff-agent/) 深入介绍了子代理；[构建高效代理模式](https://github.com/anthropics/claude-cookbooks/blob/main/patterns/agents/README.md)则展示了如何直接使用 Messages API 实现相同的编排思路。
- **阅读 Anthropic 的多代理系统工程博客**：[我们如何构建多代理研究系统](https://www.anthropic.com/engineering/multi-agent-research-system)，了解多代理设置何时胜过单个代理，以及相应的成本。
