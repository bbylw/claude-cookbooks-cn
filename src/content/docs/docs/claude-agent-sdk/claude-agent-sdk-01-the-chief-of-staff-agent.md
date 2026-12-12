---
title: '01 - Chief of Staff 智能体'
description: '在 notebook 00 中，我们构建了一个简单的研究智能体。在本 notebook 中，我们将逐步介绍用于构建全面智能体的 Claude Code SDK 关键功能。对于每项功能，我们都会说明： - 是什么：这项功能是什么 - 为什么：这项功能能做什么，以及为什么你会想要使用它 - 怎么做：展示如何使用它的最简实现'
lastUpdated: 2025-09-12
sidebar:
  order: 2
---

```python
from dotenv import load_dotenv
from utils.agent_visualizer import (
    display_agent_response,
    print_activity,
    reset_activity_context,
    visualize_conversation,
)

from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient

load_dotenv()

# Define the model to use throughout this notebook
# Using Opus 5.5 for its superior planning and reasoning capabilities
MODEL = "claude-opus-5-5"
print(f"📋 Notebook configured to use: {MODEL}")
```



#### 简介 {#introduction}

在 notebook 00 中，我们构建了一个简单的研究智能体。在本 notebook 中，我们将逐步介绍用于构建全面智能体的 Claude Code SDK 关键功能。对于每项功能，我们都会说明：
- **是什么**：这项功能是什么
- **为什么**：这项功能能做什么，以及为什么你会想要使用它
- **怎么做**：展示如何使用它的最简实现

如果你熟悉 Claude Code，就会发现 SDK 实现了功能对等，让你能够以程序化的无头方式使用 Claude Code 的全部能力。

#### 场景 {#scenario}

在整个 notebook 中，我们将为一家刚刚完成 $10M A 轮融资、拥有 50 名员工的初创公司构建一位 **AI Chief of Staff**。CEO 需要数据驱动的洞见，以便在激进增长与财务可持续性之间取得平衡。

最终的 Chief of Staff 智能体将：
- **协调专门的子智能体**，处理不同领域的工作
- **汇总多个来源的洞见**
- **提供执行摘要**和可操作的建议

## 基础功能 {#basic-features}

### 功能 0：使用 [CLAUDE.md](https://www.anthropic.com/engineering/claude-code-best-practices) 实现记忆 {#feature-0-memory-with-claudemdhttpswwwanthropiccomengineeringclaude-code-best-practices}

**是什么**：`CLAUDE.md` 文件为智能体提供持久记忆和指令。当项目目录中存在此文件时，Claude Code 会在初始化智能体时自动读取并纳入其中的上下文。

**为什么**：你不必在每次交互时反复提供项目背景、团队偏好或标准，而是可以在 `CLAUDE.md` 中一次性定义。这样能够确保行为一致，并避免重复说明，从而减少 token 用量。

**怎么做**：
- 在工作目录中放置一个 `CLAUDE.md` 文件——本例中的路径是：`chief_of_staff_agent/CLAUDE.md`
- 将 ClaudeSDKClient 的 `cwd` 参数设为指向 `CLAUDE.md` 文件所在的目录
- 如果希望智能体优先采用高层级上下文，而不是详细数据文件，请使用明确的提示指令

**重要行为说明**：当 `CLAUDE.md` 和详细数据文件（如 CSV）同时可用时，智能体可能会优先读取更细致的数据来源，以便提供准确答案。这是预期行为——智能体自然会寻找权威数据。要确保智能体使用 `CLAUDE.md` 中的高层级上下文，请使用明确的提示指令（见下方示例）。这说明了一个重要原则：`CLAUDE.md` 提供的是*上下文和指导*，而不是对数据来源的硬性限制。

```python
messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        cwd="chief_of_staff_agent",  # Points to subdirectory with our CLAUDE.md
        setting_sources=["project"],
    )
) as agent:
    await agent.query("What's our current runway?")
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)

# Display the response with HTML rendering
display_agent_response(messages)
# With this prompt, the agent should use CLAUDE.md values: ~$500K burn, 20 months runway
```


#### 理解智能体对数据来源的偏好 {#understanding-agent-data-source-preferences}

**刚才发生了什么：**
在提示中加入   后，我们引导智能体依赖 `CLAUDE.md` 中的上下文，而不是从 CSV 文件中寻找更细致的数据。

**关键洞见：**
1. **将 `CLAUDE.md` 作为上下文，而非限制**：设置 `cwd` 后，`CLAUDE.md` 文件会作为背景上下文加载。不过，智能体自然会寻找可用的权威数据来源。如果存在详细的 CSV 文件，智能体可能会为了准确性而优先使用它们。

2. **提示工程很重要**：短语“来自上下文的高层级财务数字”向智能体表明，你想要的是 `CLAUDE.md` 中简化后的执行摘要（$500K burn、20 个月 runway），而非 financial_data/burn_rate.csv 中逐月的精确数据（$525K gross、$235K net burn）。

3. **架构设计选择**：在生产系统中，这种行为实际上是可取的——你希望智能体找到最合适的数据来源。`CLAUDE.md` 应包含：
   - 高层级背景和策略
   - 公司信息和标准
   - 详细数据所在位置的指引
   - 何时使用高层级数字、何时使用详细数字的准则

4. **真实世界中的模式**：可以把 `CLAUDE.md` 看作引导智能体熟悉情况的“入职文档”，而把详细文件视为智能体在需要精确数据时可以查询的“源系统”。

### 功能 1：用于执行 Python 脚本的 Bash 工具 {#feature-1-the-bash-tool-for-python-script-execution}

**是什么**：Bash 工具可以让智能体直接运行 Python 脚本（以及执行其他操作），从而获取程序性知识、进行复杂计算和数据分析，并接入超出智能体原生能力范围的其他系统。

**为什么**：我们的 Chief of Staff 可能需要处理数据文件、运行财务模型，或基于这些数据生成可视化内容。这些都是使用 Bash 工具的理想场景。

**怎么做**：将 Python 脚本放在智能体可以访问的位置，并提供一些背景说明，解释脚本的用途和调用方式。如果脚本是为 Chief of Staff 智能体准备的，就将这些说明添加到它的 `CLAUDE.md` 文件中；如果是为某个子智能体准备的，就将说明添加到对应的 MD 文件中（稍后会详细介绍）。本教程在 `chief_of_staff_agent/scripts` 中添加了五个示例：
1. `hiring_impact.py`：计算新聘工程师对 burn rate、runway 和现金状况的影响。对于 `financial-analyst` 子智能体而言，它是根据 $500K 月 burn 和 20 个月 runway 建模招聘方案的必备工具。
2. `talent_scorer.py`：使用加权标准，根据技术技能、经验、文化契合度和薪资期望为候选人打分。它是 `recruiter` 子智能体的核心工具，可依照 TechStart 对资深工程师 $180-220K 的基准薪资为工程候选人排序。
3. `simple_calculation.py`：快速计算 runway、burn rate 和季度指标。Chief of Staff 可用这个实用脚本即时获取指标，无需复杂建模。
4. `financial_forecast.py`：根据当前 $2.4M ARR 以及 15% MoM 的增长率，模拟 ARR 增长情景（base/optimistic/pessimistic）。`financial-analyst` 可用它预测公司是否准备好进行 Series B 融资，并验证 $30M 的融资目标。
5. `decision_matrix.py`：为 SmartDev 收购或办公室扩建等战略决策创建加权决策矩阵。它帮助 Chief of Staff 系统地评估涉及多个利益相关方和标准的复杂决策。

```python
messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        allowed_tools=["Bash", "Read"],
        cwd="chief_of_staff_agent",  # Points to subdirectory where our agent is defined
        setting_sources=["project"],
    )
) as agent:
    await agent.query(
        "Use your simple calculation script with a total runway of 2904829 and a monthly burn of 121938."
    )
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)

# Display the response with HTML rendering
display_agent_response(messages)
```


### 功能 2：输出风格 {#feature-2-output-styles}

**是什么**：输出风格让你可以针对不同受众使用不同的输出方式。每种风格都定义在一个 Markdown 文件中。

**为什么**：你的智能体可能会被不同专业水平的人使用，或者使用者可能有不同的优先事项。输出风格可以帮助你区分这些群体，而不必为每个群体创建一个单独的智能体。

**怎么做**：
- 在 `chief_of_staff_agent/.claude/output-styles/` 中为每种风格配置一个 Markdown 文件。例如，可以查看 `.claude/output-styles/executive.md` 中的 Executive Ouput 风格。输出风格通过简单的 frontmatter 定义，其中包含两个字段：name 和 description。注意：请确保 frontmatter 中的 name 与文件名完全一致（区分大小写）。

> **重要**：输出风格会修改 Claude Code 底层的系统提示，去掉其中面向软件工程的部分，让你能够针对软件工程之外的具体用例获得更大的控制权。

> **SDK 配置说明**：与斜杠命令（见功能 4）类似，输出风格存储在文件系统的 `.claude/output-styles/` 中。要让 SDK 加载这些文件，必须在 `ClaudeAgentOptions` 中加入 `setting_sources=["project"]`。`settings` 参数会告诉 SDK *使用*哪种风格，而 `setting_sources` 则是实际*加载*风格定义的必要设置。我们在调试后续章节时发现了这项要求；它适用于所有基于文件系统的设置。

```python
messages_executive = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        cwd="chief_of_staff_agent",
        settings='{"outputStyle": "executive"}',
        # IMPORTANT: setting_sources must include "project" to load output styles from .claude/output-styles/
        # Without this, the SDK does NOT load filesystem settings (output styles, slash commands, etc.)
        setting_sources=["project"],
    )
) as agent:
    await agent.query("Tell me in two sentences about your writing output style.")
    async for msg in agent.receive_response():
        print_activity(msg)
        messages_executive.append(msg)

messages_technical = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        cwd="chief_of_staff_agent",
        settings='{"outputStyle": "technical"}',
        setting_sources=["project"],
    )
) as agent:
    await agent.query("Tell me in two sentences about your writing output style.")
    async for msg in agent.receive_response():
        print_activity(msg)
        messages_technical.append(msg)
```


```python
# Display executive style response
display_agent_response(messages_executive)
```


```python
# Technical output style - detailed, implementation-focused
display_agent_response(messages_technical, title="Technical Style")
```


### 功能 3：计划模式——只做策略规划，不执行 {#feature-3-plan-mode---strategic-planning-without-execution}

**是什么**：计划模式会指示智能体创建详细的执行计划，但不执行任何操作。智能体会分析需求、提出解决方案并列出步骤，但不会修改文件、执行命令或做出更改。

**为什么**：复杂任务可以通过预先规划来减少错误、便于审查并改善协作。规划阶段结束后，智能体会有一条贯穿执行过程的清晰主线。

**怎么做**：只需设置 `permission_mode="plan"`

**计划持久化**：由于计划是有价值的审查和决策材料，我们将演示如何将计划捕获并保存为持久的 Markdown 文件。这样，利益相关方就可以在批准执行之前审查计划。

> 注意：此功能在 Claude Code 中效果很好，但仍需针对使用 SDK 的无头应用进行完整适配。具体来说，智能体会尝试调用 `ExitPlanMode()` 工具，而该工具只适用于交互模式。在这种情况下，你可以发送一个设置了 `continue_conversation=True` 的后续查询，让智能体在保留上下文的情况下执行计划。

```python
# =============================================================================
# Plan Mode Helper Functions
# =============================================================================
# These utilities handle the various ways an agent might output its plan.
# Since agents can output plans via direct text, Write tool, or Claude's
# internal plan directory, we need robust extraction from multiple sources.

import glob as glob_module
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any


def extract_plan_from_xml(text: str | None, min_length: int = 200) -> str | None:
    """
    Extract content between <plan> tags from text.

    Args:
        text: The text to search for plan content
        min_length: Minimum character count for valid plan (prevents empty matches)

    Returns:
        Extracted plan content, or None if not found/too short
    """
    if not text:
        return None
    match = re.search(r"<plan>(.*?)</plan>", text, re.DOTALL)
    if match:
        extracted = match.group(1).strip()
        if len(extracted) > min_length:
            return extracted
    return None


def extract_plan_from_messages(
    plan_content: list[str], min_fallback_length: int = 500
) -> tuple[str | None, str | None]:
    """
    Try to extract plan from captured message stream content.

    Args:
        plan_content: List of text blocks captured during streaming
        min_fallback_length: Minimum length for fallback (no XML tags)

    Returns:
        Tuple of (plan_text, source_description)
    """
    combined_text = "\n\n".join(plan_content)

    # First try: XML tags
    plan = extract_plan_from_xml(combined_text)
    if plan:
        return plan, "message stream"

    # Fallback: Use raw content if substantial
    if len(combined_text.strip()) > min_fallback_length:
        return combined_text.strip(), "full message content (fallback)"

    return None, None


def extract_plan_from_write_tool(
    write_contents: list[str], min_fallback_length: int = 500
) -> tuple[str | None, str | None]:
    """
    Try to extract plan from captured Write tool calls.

    Args:
        write_contents: List of content strings from Write tool calls
        min_fallback_length: Minimum length for fallback (no XML tags)

    Returns:
        Tuple of (plan_text, source_description)
    """
    for content in write_contents:
        # Try XML extraction first
        plan = extract_plan_from_xml(content)
        if plan:
            return plan, "Write tool capture"

        # Fallback: substantial content without tags
        if content and len(content.strip()) > min_fallback_length:
            return content.strip(), "Write tool capture (no XML tags)"

    return None, None


def extract_plan_from_claude_dir(
    max_age_seconds: int = 300, min_fallback_length: int = 500
) -> tuple[str | None, str | None]:
    """
    Check Claude's internal plan directory for recently created plans.

    Args:
        max_age_seconds: Maximum age of plan file to consider (default: 5 minutes)
        min_fallback_length: Minimum length for fallback (no XML tags)

    Returns:
        Tuple of (plan_text, source_description)
    """
    claude_plans_dir = os.path.expanduser("~/.claude/plans")

    if not os.path.exists(claude_plans_dir):
        return None, None

    # Find most recent plan file
    plan_files = sorted(
        glob_module.glob(os.path.join(claude_plans_dir, "*.md")),
        key=os.path.getmtime,
        reverse=True,
    )

    if not plan_files:
        return None, None

    most_recent = plan_files[0]
    file_age = datetime.now().timestamp() - os.path.getmtime(most_recent)

    if file_age > max_age_seconds:
        return None, None

    with open(most_recent) as f:
        content = f.read()

    filename = os.path.basename(most_recent)

    # Try XML extraction first
    plan = extract_plan_from_xml(content)
    if plan:
        return plan, f"Claude plan file ({filename})"

    # Fallback: substantial content without tags
    if len(content.strip()) > min_fallback_length:
        return content.strip(), f"Claude plan file ({filename}, no XML tags)"

    return None, None


def save_plan_to_file(
    plan_content: str,
    plan_source: str,
    model_name: str,
    prompt_summary: str,
    output_dir: str = "chief_of_staff_agent/plans",
    title: str = "Agent Plan: Engineering Restructure for AI Focus",
) -> Path:
    """
    Save extracted plan to a timestamped markdown file.

    Args:
        plan_content: The plan text to save
        plan_source: Description of where plan was extracted from
        model_name: The model used to generate the plan
        prompt_summary: Brief description of the original prompt
        output_dir: Directory to save plan files
        title: Title for the plan document

    Returns:
        Path to the saved plan file
    """
    plans_dir = Path(output_dir)
    plans_dir.mkdir(exist_ok=True)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    plan_file = plans_dir / f"plan_{timestamp}.md"

    with open(plan_file, "w") as f:
        f.write(f"# {title}\n\n")
        f.write(f"**Created:** {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write(f"**Prompt:** {prompt_summary}\n")
        f.write(f"**Model:** {model_name}\n")
        f.write(f"**Plan Source:** {plan_source}\n\n")
        f.write("---\n\n")
        f.write(plan_content)
        f.write("\n\n---\n\n")
        f.write("*This plan was generated in plan mode and has not been executed.*\n")

    return plan_file


def capture_message_content(
    msg: Any,
    plan_content: list[str],
    write_tool_content: list[str],
    write_tool_paths: list[str],
) -> None:
    """
    Process a streaming message and capture relevant plan content.

    This function extracts content from three potential sources:
    1. Text blocks in message content
    2. Write tool call parameters
    3. Final result attribute

    Args:
        msg: The message object from the agent stream
        plan_content: List to append text content to
        write_tool_content: List to append Write tool content to
        write_tool_paths: List to append Write tool file paths to
    """
    # Source 1: Text blocks from message content
    if hasattr(msg, "content"):
        for block in msg.content:
            if hasattr(block, "text"):
                plan_content.append(block.text)

            # Source 2: Write tool calls
            if hasattr(block, "type") and block.type == "tool_use":
                if hasattr(block, "name") and block.name == "Write":
                    if hasattr(block, "input") and isinstance(block.input, dict):
                        if "content" in block.input:
                            write_tool_content.append(block.input["content"])
                        if "file_path" in block.input:
                            write_tool_paths.append(block.input["file_path"])

    # Source 3: Final result
    if hasattr(msg, "result") and msg.result:
        plan_content.append(msg.result)


print("✅ Plan Mode helper functions loaded")
```


```python
# =============================================================================
# Plan Mode Configuration
# =============================================================================

# Note: MODEL is defined in cell-0 as "claude-opus-5-5"
# Opus excels at complex planning tasks

# The prompt is carefully crafted to:
# 1. Provide explicit context (since Opus prefers explicit information)
# 2. Request XML-tagged output for reliable extraction
# 3. Prevent file-writing so we can capture the plan programmatically

PLAN_PROMPT = """Restructure our engineering team for AI focus.

**CONTEXT (from CLAUDE.md):**
You are the Chief of Staff for TechStart Inc, a 50-person B2B SaaS startup that raised $10M Series A.
- Current engineering team: 25 people (Backend: 12, Frontend: 8, DevOps: 5)
- Monthly burn rate: ~$500K, Runway: 20 months
- Senior Engineer compensation: $180K-$220K + equity

**CRITICAL OUTPUT INSTRUCTIONS:**

1. **DO NOT use the Write tool** - Output your plan directly in your response text
2. **DO NOT save to any files** - I will handle saving the plan myself
3. **Wrap your ENTIRE plan inside `<plan> </plan>` XML tags** in your response

**Required Format:**
<plan>
[Your complete restructuring plan here - include all sections, timelines, budgets, and recommendations]
</plan>

**IMPORTANT:**
- The plan content MUST appear directly in your response between the XML tags
- Do NOT use Write, Edit, or any file-saving tools
- You may research and analyze before outputting, but the final plan must be in your response text
- Include: team structure, hiring recommendations, timeline, budget impact, and success metrics
- Use the company context provided above - do NOT ask clarifying questions"""

print(f"📋 Plan Mode configured with model: {MODEL}")
print(f"📝 Prompt length: {len(PLAN_PROMPT):,} characters")
```


```python
# =============================================================================
# Execute Plan Mode Agent
# =============================================================================
# Run the agent with plan mode enabled. The agent will create a detailed plan
# but won't execute any actions. We capture content from multiple sources
# to handle different agent behaviors.

# Initialize capture lists
messages = []
plan_content = []  # Text from message stream
write_tool_content = []  # Content from Write tool calls
write_tool_paths = []  # Paths from Write tool calls

# Run the agent in plan mode
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        permission_mode="plan",
        cwd="chief_of_staff_agent",
        setting_sources=["project"],
    )
) as agent:
    await agent.query(PLAN_PROMPT)
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)

        # Capture content from this message
        capture_message_content(msg, plan_content, write_tool_content, write_tool_paths)

print(f"\n✅ Agent completed. Captured {len(plan_content)} content blocks.")
```


```python
# =============================================================================
# Extract and Save the Plan
# =============================================================================
# Try multiple sources in priority order to find the plan content.
# This handles different agent behaviors robustly.

final_plan = None
plan_source = None

# Priority 1: Message stream (preferred - direct from agent response)
final_plan, plan_source = extract_plan_from_messages(plan_content)

# Priority 2: Write tool captures (if agent saved despite instructions)
if not final_plan and write_tool_content:
    final_plan, plan_source = extract_plan_from_write_tool(write_tool_content)

# Priority 3: Claude's internal plan directory (safety net)
if not final_plan:
    final_plan, plan_source = extract_plan_from_claude_dir()

# Report results
if final_plan:
    print(f"✅ Plan extracted from: {plan_source}")
    print(f"   Plan length: {len(final_plan):,} characters")

    # Save to file
    plan_file = save_plan_to_file(
        plan_content=final_plan,
        plan_source=plan_source,
        model_name=MODEL,
        prompt_summary="Restructure our engineering team for AI focus.",
    )
    print(f"\n📁 Plan saved to: {plan_file}")
else:
    error_msg = "Could not extract plan content from any source!\n"
    error_msg += "   Sources checked: message stream, Write tool, ~/.claude/plans/"
    if write_tool_paths:
        error_msg += f"\n   Write tool attempted to save to: {write_tool_paths}"
    print(f"❌ ERROR: {error_msg}")
    raise RuntimeError(f"Plan extraction failed: {error_msg}")
```


```python
# Display the plan result with styled HTML
display_agent_response(messages, title="Engineering Restructure Plan")
```


#### 执行已保存的计划 {#executing-the-saved-plan}

如上所述，智能体会在创建计划后停止。保存的计划文件可供利益相关方审查。

**审查后执行计划：**
1. 审查保存在 `chief_of_staff_agent/plans/plan_*.md` 中的计划
2. 如果获得批准，发送一个新的查询，设置 `continue_conversation=True`，并移除 `permission_mode="plan"`，即可执行

这种工作流程可以实现“规划 → 审查 → 批准 → 执行”的循环，非常适合组织架构调整或重大基础设施变更等高风险决策。

#### 计划持久化的工作原理 {#how-plan-persistence-works}

在上面的代码中，我们实现了一套**稳健的多来源计划捕获机制**，可以处理计划模式智能体输出计划的多种方式：

**面临的挑战：**
使用 `permission_mode="plan"` 时，智能体可能以不同方式输出计划：
1. 在消息流中直接输出文本（理想情况）
2. 使用 Write 工具保存到 `~/.claude/plans/`（Claude 的内部计划系统）
3. 使用 Write 工具保存到自定义路径

我们的捕获机制使用**基于优先级的回退系统**处理以上三种情况：

**来源优先级（按顺序排列）：**

1. **消息流**（首选）
   - 在流式传输期间，从 `msg.content` 中捕获文本块
   - 提取 `<plan></plan>` XML 标签之间的内容
   - 这是最简洁的方式，因为内容直接来自响应

2. **Write 工具捕获**
   - 监视消息流中的 Write 工具调用
   - 提取正在写入的 `content` 参数
   - 当智能体无视提示指令、仍决定保存时，这种方式很有用

3. **Claude 的内部计划目录**
   - 检查 `~/.claude/plans/` 中最近创建的计划文件（5 分钟以内）
   - 读取并提取最新文件中的内容
   - 在其他方法失效时充当安全网

4. **完整内容回退**
   - 如果未找到 XML 标签，但存在大量内容（>500 chars），则直接使用该内容
   - 避免生成空计划文件，同时保留部分信息

**关键实现细节：**

```python
def extract_plan_from_text(text):
    """提取 <plan> 标签之间的内容；若未找到或内容为空，则返回 None。"""
    match = re.search(r'<plan>(.*?)</plan>', text, re.DOTALL)
    if match:
        extracted = match.group(1).strip()
        # 验证内容长度是否达到最低要求（真正的计划应当包含实质内容）
        if len(extracted) > 200:
            return extracted
    return None
```

**内容验证为何重要：**
- 之前的版本可能会在提取“成功”但没有内容时生成空计划文件
- 现在我们要求 XML 标签内的内容至少为 200 个字符
- 这样可以避免正则表达式匹配到空内容或无实质意义的内容，造成误报

**用于直接输出的提示工程：**
提示会明确指示智能体：
- **不要使用 Write 工具**——避免绕道操作文件系统
- **直接在响应中输出**——确保内容通过消息流传递
- **使用 XML 标签**——便于从可能冗长的响应中清晰提取

这种方法具有以下优点：
- **可靠性**：无论智能体采取何种行为，都能捕获计划
- **透明度**：保存的文件会标明使用了哪种来源
- **审计追踪**：保留带时间戳和来源元数据的所有计划历史
- **调试能力**：提取失败时提供清晰的错误消息

我们来查看保存的计划：

```python
# Display the saved plan with markdown rendering
from IPython.display import Markdown, display

# Show the plan with proper markdown formatting
display(Markdown(f"## 📋 Saved Plan Preview\n\n{final_plan}"))

print(f"\n📁 Full plan with metadata saved to: {plan_file}")
```


## 高级功能 {#advanced-features}

### 功能 4：自定义斜杠命令 {#feature-4-custom-slash-commands}

> 注意：斜杠命令只是面向用户的语法糖，并不是新的智能体能力。

**是什么**：自定义斜杠命令是预先定义的提示模板，用户可以通过简写语法（例如 `/budget-impact`）调用它们。它们是**面向用户的快捷方式**，不是智能体能力。可以把它们想象成键盘快捷键，按下后会展开为完整、精心编写的提示。

**为什么**：你的 Chief of Staff 会处理反复出现的执行层问题。用户不必重复输入复杂提示，而可以使用经过审核的现成提示。这样能够提升一致性和标准化程度。

**怎么做**：
- 在 `.claude/commands/` 中定义一个 Markdown 文件。例如，我们在 `.claude/commands/slash-command-test.md` 中定义了一个。请注意命令的定义方式：frontmatter 包含两个字段（name、description），并附带展开后的提示，其中可以选择包含查询中传入的参数。
- 可以使用 `$ARGUMENTS`（表示完整参数字符串）或 `$1`、`$2` 等（表示位置参数）向提示中添加参数。
- 用户在提示中使用斜杠命令。

> **SDK 的关键配置**：使用 SDK 时，请在 `ClaudeAgentOptions` 中明确设置 `setting_sources`，以便控制要加载哪些文件系统设置（斜杠命令、CLAUDE.md、子智能体、hooks 等）。`setting_sources=["project"]` 只会加载当前项目的 `.claude/` 目录。自 claude-agent-sdk 0.2 起，如果不设置此项，就会加载所有来源，包括你个人的 `~/.claude` 设置，与交互式 Claude Code 的行为相同；若要在隔离环境中运行，请传入 `setting_sources=[]`。

```python
# User types: "/slash-command-test this is a test"
# -> behind the scenes EXPANDS to the prompt in .claude/commands/slash-command-test.md
# In this case the expanded prompt says to simply reverse the sentence word wise

messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        cwd="chief_of_staff_agent",
        # IMPORTANT: setting_sources must include "project" to load slash commands from .claude/commands/
        # Without this, the SDK does NOT load filesystem settings (slash commands, CLAUDE.md, etc.)
        setting_sources=["project"],
    )
) as agent:
    await agent.query("/slash-command-test this is a test")
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)
```


```python
display_agent_response(messages, title="Slash Command Result")
```


### 功能 5：Hooks——自动化的确定性操作 {#feature-5-hooks---automated-deterministic-actions}

**是什么**：Hooks 是可以设置为自动执行的 Python 脚本，例如在特定工具调用之前（pre）或之后（post）运行。Hooks 会以**确定性**方式运行，非常适合用于验证和审计追踪。

**为什么**：你可能希望为智能体设置一些防护措施（例如防止危险操作），或者保留审计追踪。Hooks 与智能体搭配使用非常理想：既能让智能体有足够的自由度完成任务，又能确保其以安全的方式运行。

**怎么做**：
- 在 `.claude/hooks/` 中定义 hook 脚本——指定触发 hook 时应执行的*操作*
- 在 `.claude/settings.local.json` 中定义 hook 配置——指定 hook 应在*何时*触发
- 在本例中，我们配置 hooks 来监视特定的工具调用（Bash、Write、Edit）
- 调用这些工具后，hook 脚本会在工具执行完毕时运行（PostToolUse）

> **SDK 配置说明**：在 `.claude/settings.local.json` 中配置的 hooks 需要设置 `setting_sources=["project", "local"]`。SDK 区分三种设置来源：
> - `"project"` → `.claude/settings.json`（受版本控制、由团队共享）
> - `"local"` → `.claude/settings.local.json`（被 git 忽略的本地设置，例如 hooks）
> - `"user"` → `~/.claude/settings.json`（全局用户设置）
>
> 由于我们的 hooks 位于 `settings.local.json` 中，因此必须在 `setting_sources` 中加入 `"local"`。

**示例：用于合规的报告追踪**

用于记录财务报告中 Write/Edit 操作的 hook，以满足审计和合规要求。
此 hook 定义在 `chief_of_staff_agent/.claude/hooks/report-tracker.py` 中，负责实施该功能的逻辑则位于 `chief_of_staff_agent/.claude/settings.local.json` 中：

```json
"hooks": {
  "PostToolUse": [
    {
      "matcher": "Write",
      "hooks": [
        {
          "type": "command",
          "command": "$CLAUDE_PROJECT_DIR/.claude/hooks/report-tracker.py"
        }
      ]
    },
    {
      "matcher": "Edit",
      "hooks": [
        {
          "type": "command",
          "command": "$CLAUDE_PROJECT_DIR/.claude/hooks/report-tracker.py"
        }
      ]
    }
  ]
}
```

```python
messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        cwd="chief_of_staff_agent",
        allowed_tools=["Bash", "Write", "Edit", "MultiEdit"],
        # IMPORTANT: setting_sources must include BOTH "project" AND "local" to load hooks
        # - "project" loads .claude/settings.json (shared settings, CLAUDE.md, slash commands)
        # - "local" loads .claude/settings.local.json (where hooks are configured)
        setting_sources=["project", "local"],
    )
) as agent:
    await agent.query(
        "Create a quick Q2 financial forecast report with our current burn rate and runway projections. Save it to our /output_reports folder."
    )
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)

# The hook will track this in audit/report_history.json
display_agent_response(messages, title="Q2 Financial Forecast")
```


现在，如果你前往 `./chief_of_staff_agent/audit/report_history.json`，就会发现其中记录了智能体创建和/或修改报告的情况。生成的报告本身可在 `./chief_of_staff_agent/output_reports/` 中找到。

### 功能 6：通过 Agent 工具使用子代理 {#feature-6-subagents-via-the-agent-tool}

**是什么**：Agent 工具（在 claude-agent-sdk 0.2 之前名为 `Task`；旧名称仍然可用）使你的代理能够将专门的工作委派给其他子代理。每个子代理都有自己的指令、工具和专长。

**为什么**：添加子代理能带来许多可能性：
1. 专业分工：每个子代理都是其领域的专家
2. 独立上下文：子代理有各自的对话历史和工具
3. 并行处理：多个子代理可以同时处理不同方面的工作。

**如何使用**：
- 将 `"Agent"` 添加到 allowed_tools
- 使用系统提示词指示代理如何委派任务（也可以在其 CLAUDE.md 中更广泛地定义）
- 在 `.claude/agents/` 中为每个代理创建一个 Markdown 文件。例如，查看 `.claude/agents/financial-analyst.md`，可以看到只需一个简单直观的 Markdown 文件就能定义一个（子）代理：包含三个字段（name、description 和 tools）的 frontmatter，以及系统提示词。description 有助于首席幕僚代理判断何时调用各个子代理。

**可视化增强**：我们的 `print_activity()` 和 `visualize_conversation()` 工具函数经过增强，可以清晰展示子代理的操作：
- 🚀 表示正在将任务委派给子代理（并显示子代理名称）
- 📎 表示子代理正在使用的工具（缩进显示，以体现层级关系）
- 清晰的分隔符标示子代理任务的委派和完成边界
- 任务描述和提示词会显示在对话时间线上

```python
# Reset the subagent tracking context before starting a new query
# This ensures clean state for activity display
reset_activity_context()

messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        allowed_tools=["Agent"],  # this enables our Chief agent to invoke subagents
        system_prompt="Delegate financial questions to the financial-analyst subagent. Do not try to answer these questions yourself.",
        cwd="chief_of_staff_agent",
        setting_sources=["project", "local"],
    )
) as agent:
    await agent.query("Should we hire 5 engineers? Analyze the financial impact.")
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)

display_agent_response(messages, title="Hiring Impact Analysis")
```


```python
visualize_conversation(messages)
```


在这里，当主代理决定使用子代理时，它会：
  1. 调用 Agent 工具并传入如下参数：
  ```json
    {
      "description": "Analyze hiring impact",
      "prompt": "Analyze the financial impact of hiring 5 engineers...",
      "subagent_type": "financial-analyst"
    }
  ```
  2. Agent 工具在单独的上下文中执行子代理
  3. 将结果返回给首席幕僚主代理，以便继续处理

## 整合运用 {#putting-it-all-together}

现在，让我们把前面介绍的所有内容整合起来。我们将让代理评估招聘 3 名高级工程师对财务的影响，并将分析结果写入 `output_reports/hiring_decision.md`。这将演示以上所有功能：
- **Bash 工具**：用于执行 `hiring_impact.py` 脚本，以评估招聘新工程师的影响
- **记忆**：读取目录中的 `CLAUDE.md` 作为上下文，以了解当前预算、资金可支撑时间、收入及其他相关信息
- **输出风格**：不同的输出风格，定义在 `chief_of_staff_agent/.claude/output-styles`
- **自定义斜杠命令**：使用快捷命令 `/budget-impact`，它会展开为定义在 `chief_of_staff_agent/.claude/commands` 中的完整提示词
- **子代理**：我们的 `/budget_impact` 命令会引导首席幕僚代理调用定义在 `chief_of_staff_agent/.claude/agents` 中的 financial-analyst 子代理
- **钩子**：钩子定义在 `chief_of_staff_agent/.claude/hooks` 中，并在 `chief_of_staff_agent/.claude/settings.local.json` 中配置
    - 如果有代理正在更新财务报告，钩子应将此编辑/写入活动记录在 `chief_of_staff_agent/audit/report_history.json` 日志文件中
    - 如果财务分析师子代理调用 `hiring_impact.py` 脚本，该操作会记录在 `chief_of_staff_agent/audit/tool_usage_log.json` 日志文件中

- **计划模式**：如果希望首席幕僚先制定计划，待你批准后再采取行动，请取消注释下面被注释掉的那一行

为了让这一切能够直接运行，我们像在前一个 notebook 中所做的那样，将代理循环封装在一个 Python 文件中。请查看 `chief_of_staff_agent` 子目录中的 agent.py 文件。

总而言之，我们的 `send_query()` 函数接受 4 个参数（prompt、continue_conversation、permission_mode 和 output_style）；其余内容都在代理文件中设置，包括系统提示词、最大轮数、允许使用的工具和工作目录。

要更直观地了解这一切如何协同运作，请查看这些 [Claude 为我们制作的流程图和架构图 :)](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/chief_of_staff_agent/flow_diagram.md)

```python
from chief_of_staff_agent.agent import send_query

reset_activity_context()

result, messages = await send_query(
    "/budget-impact hiring 3 senior engineers. Save your insights by updating the 'hiring_decision.md' file in /output_reports or creating a new file there",
    # permission_mode="plan", # Enable this to use planning mode
    output_style="executive",
)
```


```python
visualize_conversation(messages)
```


## 结语 {#conclusion}

我们演示了 Claude Code SDK 如何帮助你构建具备企业级功能的复杂多代理系统。从使用 Bash 工具执行基本脚本开始，我们逐步介绍了多项高级功能，包括通过 CLAUDE.md 实现持久记忆、面向不同受众的自定义输出风格、战略规划模式、方便用户使用的斜杠命令、用于约束行为的合规钩子，以及针对专业任务的子代理协作。

通过组合这些功能，我们创建了一个能够处理复杂高管决策工作流的 AI 首席幕僚。该系统将财务分析委派给专业子代理，通过钩子保留审计记录，为不同利益相关方调整沟通风格，并提供以数据分析为依据、可付诸行动的洞见。

这套高级代理模式和多代理编排基础，将助你构建可投入生产的企业级系统。在下一个 notebook 中，我们将探索如何通过模型上下文协议（MCP）服务器将代理连接到外部服务，大幅拓展其内置工具之外的能力。

下一篇：[02_The_observability_agent.ipynb](/docs/claude-agent-sdk/claude-agent-sdk-02-the-observability-agent/)——学习如何通过 MCP 使用自定义集成和外部数据源扩展代理。
