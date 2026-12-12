---
title: '构建一个单行研究代理'
description: '研究任务会耗费专家数小时：市场分析师手动收集竞争情报，法律团队跟踪监管变化，工程师查阅文档调查错误报告。核心挑战不在于找到信息，而在于根据刚刚发现的内容，判断接下来该搜索什么。'
lastUpdated: 2025-09-12
sidebar:
  order: 1
---

研究任务会耗费专家数小时：市场分析师手动收集竞争情报，法律团队跟踪监管变化，工程师查阅文档调查错误报告。核心挑战不在于找到信息，而在于根据刚刚发现的内容，判断接下来该搜索什么。

Claude Agent SDK 让构建能够自主探索外部系统、无需预定义工作流程的代理成为可能。与遵循固定步骤的传统工作流自动化不同，研究代理会根据发现调整策略——追踪有希望的线索、综合相互矛盾的来源，并判断何时已有足够信息来回答问题。

## 完成本教程后，你将能够： {#by-the-end-of-this-cookbook-youll-be-able-to}

- 用几行代码构建一个能够自主搜索并综合信息的研究代理

这一基础适用于任何所需信息无法预先获得的任务：竞争分析、技术故障排查、投资研究或文献综述。

## 为什么要使用研究代理？ {#why-research-agents}

研究是理想的智能体应用场景，原因有二：

1. **信息并非自成一体**。仅凭输入的问题并不包含答案。代理必须与外部系统（搜索引擎、数据库、API）交互，收集所需信息。
2. **探索过程中才会逐渐显现路径**。你无法预先确定工作流程。代理应该搜索公司财务数据还是监管文件，取决于它对商业模式的发现。最佳策略会在调查过程中逐渐显现。

最简单的研究代理会搜索网络并综合调查结果。下面我们将只用几行代码，借助 Claude Agent SDK 内置的网络搜索工具来构建这样一个代理。

注意：你也可以查看 [Claude Code 内置工具](https://docs.claude.com/en/docs/claude-code/settings#tools-available-to-claude)的完整列表。

## 前提条件 {#prerequisites}

开始本指南之前，请确保你具备以下条件：

**必备知识**

* Python 基础知识——熟悉 async/await、函数和基本数据结构
* 对智能体模式有基本了解——如果你是智能体新手，建议先阅读[构建有效的智能体](https://www.anthropic.com/engineering/building-effective-agents)

**必备工具**

* Python 3.11 或更高版本
* Anthropic API key（[在此获取](https://console.anthropic.com)）

**建议具备：**

* 熟悉 Claude Agent SDK 的概念
* 了解 LLM 中的工具使用模式

## 设置 {#setup}

首先，安装所需依赖：

```python
%%capture
%pip install -U claude-agent-sdk python-dotenv
```


注意：确保你的 .env 文件包含：

```bash
ANTHROPIC_API_KEY=your_key_here
```

加载环境变量并配置客户端：

```python
from dotenv import load_dotenv

load_dotenv()

MODEL = "claude-opus-5-5"
```


## 构建你的第一个研究代理 {#building-your-first-research-agent}

让我们从最简单的实现开始：一个可以搜索网络并综合调查结果的研究代理。使用 Claude Agent SDK，只需几行代码即可完成。

关键在于 query() 函数，它会创建一次无状态的代理交互。我们将向 Claude 提供一个工具 WebSearch，让它根据研究问题自主决定何时以及如何使用该工具。

```python
from utils.agent_visualizer import (
    display_agent_response,
    print_activity,
)

from claude_agent_sdk import ClaudeAgentOptions, query

messages = []
async for msg in query(
    prompt="Research the latest trends in AI agents and give me a brief summary and relevant citiations links.",
    options=ClaudeAgentOptions(model=MODEL, allowed_tools=["WebSearch"], setting_sources=[]),
):
    print_activity(msg)
    messages.append(msg)
```


```python
display_agent_response(messages)
```


## 这里发生了什么： {#whats-happening-here}

- `query()` 创建一次单轮代理交互（没有对话记忆）
- `allowed_tools=["WebSearch"]` 授予 Claude 搜索网络的权限，无需请求批准
- `setting_sources=[]` 确保运行自成一体：自 claude-agent-sdk 0.2 起，SDK 原本会加载你的用户和项目 Claude Code 设置（CLAUDE.md、MCP 服务器、钩子），与交互式 CLI 的行为相同
- 代理会自主决定何时搜索、运行哪些查询，以及如何综合结果

**`utils.agent_visualizer` 中的可视化工具：**

- `print_activity()` - 实时显示代理的操作（工具调用、思考过程）
- `display_agent_response()` - 将最终响应呈现为样式化的 HTML 卡片
- `visualize_conversation()` - 为完整对话创建时间线视图

就是这样！只用几行代码就构建出了一个可用的研究代理。代理会搜索相关信息、跟进有希望的线索，并提供带引用的综合摘要。

query() 函数会创建一次无状态的代理交互。每次调用都是独立的——没有对话记忆，也不包含先前查询的上下文。因此，它非常适合只需快速获得答案、无需维护状态的一次性研究任务。

**工具权限的工作方式：**

`allowed_tools=["WebSearch"]` 参数授予 Claude 搜索权限，无需请求批准。这对于自主运行至关重要：

- `Allowed tools` - Claude 可以自由使用这些工具（此处为 WebSearch）
- `Other tools` - 工具可用，但使用前需要批准
- `Read-only tools` - Read 等工具默认始终允许使用
- `Disallowed tools` - 将工具添加到 disallowed_tools 中，即可将其从 Claude 的上下文中完全移除

**适合使用无状态查询的场景：**

- 无需考虑上下文的一次性研究问题
- 并行处理相互独立的研究任务
- 希望每次查询都使用全新上下文的场景

**不适合使用无状态查询的场景：**

- 基于先前发现逐步推进的多轮调查
- 根据初始结果迭代完善研究
- 需要持续上下文的复杂分析

让我们使用 visualize_conversation 辅助函数，检查代理实际执行了哪些操作：

```python
from utils.agent_visualizer import visualize_conversation

visualize_conversation(messages)
```


## 从原型到生产：三项关键改进 {#from-prototype-to-production-three-key-improvements}

我们的单行研究代理能够运行，但功能有限。没有记忆的单次查询无法处理迭代研究（“找到 X，然后根据发现分析 Y”）。让我们看看如何通过三种方式进一步改进实现。

**1. 使用 ClaudeSDKClient 保留对话记忆**：无状态查询无法基于先前发现继续开展研究。如果你先问“顶尖的 AI 初创公司有哪些？”，再问“它们如何获得融资？”，第二个查询并不知道你指的是哪些初创公司。我们可以使用 `ClaudeSDKClient` 在多次查询之间保留对话历史。

**2. 使用系统提示词实现专门行为**：不同研究领域通常有特定要求。金融分析需要的严谨程度不同于科技新闻摘要。使用系统提示词来设定研究标准、首选来源、引用格式或输出结构。有关针对研究任务的示例，请参阅我们的[代理提示词指南](https://github.com/anthropics/anthropic-cookbook/tree/main/patterns/agents/prompts)。

**3. 使用 Read 工具开展多模态研究**：真实的研究不只有文本。市场报告中有图表，技术文档中有示意图，竞争分析需要比较截图。启用 `Read` 工具，让 Claude 能够分析图像、PDF 和其他视觉内容。

让我们为研究代理实现这三项改进。

```python
from claude_agent_sdk import ClaudeSDKClient

# System prompt with citation requirements for research quality
RESEARCH_SYSTEM_PROMPT = """You are a research agent specialized in AI.

When providing research findings:
- Always include source URLs as citations
- Format citations as markdown links: [Source Title](URL)
- Group sources in a "Sources:" section at the end of your response"""

messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model=MODEL,
        cwd="research_agent",
        system_prompt=RESEARCH_SYSTEM_PROMPT,
        allowed_tools=["WebSearch", "Read"],
        max_buffer_size=10 * 1024 * 1024,  # Increase to 10MB for image handling
        setting_sources=[],
    )
) as research_agent:
    # First query: Analyze the chart image
    await research_agent.query("Analyze the chart in research_agent/projects_claude.png")
    async for msg in research_agent.receive_response():
        print_activity(msg)
        messages.append(msg)

    # Second query: Use web search to validate/contextualize the chart findings
    await research_agent.query(
        "Based on the chart analysis, search for recent news or data that validates or provides context for these findings. Include source URLs."
    )
    async for msg in research_agent.receive_response():
        print_activity(msg)
        messages.append(msg)
```


### 🔧 处理大型响应和缓冲区限制 {#-handling-large-responses-and-buffer-limits}

处理图像或大型数据时，你可能会遇到缓冲区溢出错误：

```
Fatal error in message reader: Failed to decode JSON: JSON message exceeded maximum buffer size of 1048576 bytes
```

**发生此问题的原因：**

- 默认的 `max_buffer_size` 为 1MB（1,048,576 字节）
- 消息中的图像采用 base64 编码，会显著增加数据大小
- 图表图像在磁盘上约为 200KB，经过 base64 编码后会增至约 270KB 以上，此外还有消息本身的开销

**解决方案：**

处理图像或大型工具输出时，在 `ClaudeAgentOptions` 中将 `max_buffer_size` 设置为更大的值（例如 10MB）。

**最佳实践：**

- 根据使用场景设置缓冲区大小：常见多模态任务使用 10MB，处理大型文档时则设置更大的值
- 考虑是否确实需要传入完整图像——有时文字描述或较小的缩略图就足够了
- 监控缓冲区错误，并相应调整设置
- 在系统提示词中加入引用要求，确保研究结果可核查

## 这里发生了什么： {#whats-happening-here-1}

此示例结合了三项改进：对话记忆、支持引用的系统提示词，以及多模态分析。

**关键组件：**

| 组件 | 用途 |
|-----------|---------|
| `ClaudeSDKClient` | 在多次查询之间维护对话状态 |
| `RESEARCH_SYSTEM_PROMPT` | 强制采用引用格式并附上来源 URL |
| `allowed_tools=["WebSearch", "Read"]` | 启用网络搜索和图像/文档分析 |
| `max_buffer_size=10MB` | 处理 base64 编码的图像，避免缓冲区溢出 |

**执行流程：**

1. **第一次查询** - 使用 `Read` 工具分析图表图像
2. **第一次响应循环** - 收集所有消息，直到代理完成
3. **第二次查询** - 搜索网络，以验证图表发现或补充相关背景
4. **上下文继承** - 第二次查询会记住第一次查询中进行的图表分析

**为什么使用 `ClaudeSDKClient` 而不是 `query()`：**

`async with ClaudeSDKClient()` 上下文管理器会维护对话状态。每次调用 `receive_response()` 都会基于先前上下文继续进行。这与 `query()` 不同，后者会创建相互独立、无状态的会话。

```python
visualize_conversation(messages)
```


## 面向生产环境进行构建 {#building-for-production}

Jupyter 笔记本非常适合学习，但生产系统需要可复用的模块。我们将研究代理封装在 `research_agent/agent.py` 中，并提供简洁的接口：

### 核心函数： {#core-functions}

- `print_activity()` - 实时显示代理正在执行的操作（从共享工具中导入）
- `get_activity_text()` - 提取活动文本，供自定义处理程序使用，例如日志记录或监控
- `send_query()` - 研究查询的主要入口，内置活动显示功能

### 内置最佳实践： {#built-in-best-practices}

该模块包含 `RESEARCH_SYSTEM_PROMPT`，以确保：

- 始终将来源 URL 作为引用提供
- 将引用格式化为 markdown 链接，以便清晰呈现
- 使用“Sources:”部分汇总所有参考资料

### 显示控制： {#display-control}

`send_query()` 函数包含一个 `display_result` 参数（默认值：`True`）：

- `display_result=True` - 在 Jupyter 笔记本中呈现样式化的 HTML 卡片
- `display_result=False` - 仅返回文本结果，供程序使用

现在可以在任何 Python 脚本中使用此代理！

适用于不需要对话上下文的独立问题。

该模块会自动处理：

- 执行期间的活动显示
- 新对话的上下文重置
- 最终响应的样式化 HTML 呈现

```python
from research_agent.agent import send_query

# The module handles activity display, context reset, and result visualization internally
result = await send_query("What is the Claude Code SDK? Only do one websearch and be concise")
```


现在我们来测试一个会继续使用同一段对话历史的多轮对话。

多轮对话可以无缝进行——只需传入 `continue_conversation=True`：

```python
result1 = await send_query("What is Anthropic? Only do one websearch and be concise")
```


```python
# Continue the conversation to dig deeper by setting continue_conversation=True
result2 = await send_query(
    "What are some of their products?",
    continue_conversation=True,
)
```


## 总结 {#conclusion}

### 你构建的内容 {#what-you-built}

在本教程中，你构建了三个逐步增强的研究代理：

- 无状态研究代理 - 用于独立研究任务的单行查询
- 带记忆的有状态代理 - 基于先前发现开展多轮调查
- 生产模块 - 可集成到应用程序中的可复用研究函数

### 关键要点 {#key-takeaways}

**适合使用无状态查询（query()）的场景：**

- 独立的研究问题
- 并行处理互不相关的任务
- 每次都需要全新上下文的场景

**适合使用有状态代理（ClaudeSDKClient）的场景：**

- 基于先前发现开展多轮调查
- 迭代完善研究
- 需要持续上下文的复杂分析

当信息并非自成一体，且最佳工作流程会在探索过程中逐渐显现时，研究代理最能发挥作用——竞争分析、技术故障排查、文献综述和调查新闻都符合这种模式。

### 后续步骤 {#next-steps}

这一自主研究基础将帮助你进一步构建企业级多智能体系统。在下一个笔记本中，你将学习如何：

在协调代理的统筹下编排专用子代理
通过钩子和自定义命令实现治理
针对不同利益相关者（高管与技术团队）调整输出风格

下一篇：[01_The_chief_of_staff_agent.ipynb](/docs/claude-agent-sdk/claude-agent-sdk-01-the-chief-of-staff-agent/) - 从单个代理到多智能体编排。
