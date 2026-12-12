---
title: '面向长期运行智能体的上下文编辑与记忆'
description: '跨多个会话运行或处理长期任务的 AI 智能体面临两大挑战：它们会在对话之间丢失已学到的模式，而在长时间交互过程中，上下文窗口也会逐渐填满。'
lastUpdated: 2025-05-22
sidebar:
  order: 8
---

跨多个会话运行或处理长期任务的 AI 智能体面临两大挑战：它们会在对话之间丢失已学到的模式，而在长时间交互过程中，上下文窗口也会逐渐填满。

本操作指南演示如何使用 Claude 的记忆工具和上下文编辑功能来应对这些挑战。

## 目录 {#table-of-contents}

1. [简介：记忆为何重要](#introduction)
2. [使用场景](#use-cases)
3. [快速入门示例](#quick-start)
4. [工作原理](#how-it-works)
5. [代码审查助手演示](#demo)
6. [实际应用](#real-world)
7. [最佳实践](#best-practices)

## 先决条件 {#prerequisites}

**必备知识：**
- Python 基础知识（函数、类、async/await 基础）
- 对 REST API 和 JSON 有基本了解

**必备工具：**
- Python 3.10 或更高版本
- Anthropic API 密钥（[在此获取](https://console.anthropic.com/)）

**建议具备：**
- 熟悉并发编程概念（线程、async）
- 对 LLM 中的上下文窗口有基本了解

## 设置 {#setup}

### VSCode 用户 {#for-vscode-users}

```bash
# 1. 创建虚拟环境
python -m venv .venv

# 2. 激活虚拟环境
source .venv/bin/activate  # macOS/Linux
# 或：.venv\Scripts\activate  # Windows

# 3. 安装依赖
pip install -r requirements.txt

# 4. 在 VSCode 中：选择 .venv 作为内核（右上角）
```

### API 密钥 {#api-key}

```bash
cp .env.example .env
# 编辑 .env 并添加你的 ANTHROPIC_API_KEY
```

从此处获取你的 API 密钥：https://console.anthropic.com/

## 1. 简介：记忆为何重要 {#introduction}

本操作指南演示了 [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) 中介绍的上下文工程模式的实际实现。该文章阐述了上下文为何是一种有限资源、注意力预算的工作原理，以及构建有效智能体的策略——你将在此处看到这些技术的实际应用。

### 问题 {#the-problem}

大型语言模型的上下文窗口是有限的（目前所有 Claude 模型均为 1M tokens）。虽然这个容量看起来很大，但仍会出现若干挑战：

- **上下文限制**：长对话或复杂任务可能超出可用上下文容量
- **计算成本**：处理大型上下文的成本很高——注意力机制的计算量随规模呈二次方增长
- **重复模式**：不同对话中的类似任务，每次都需要重新解释上下文
- **信息丢失**：上下文填满后，早期的重要信息会丢失

### 解决方案 {#the-solution}

当前的 Claude 模型支持强大的上下文管理功能：

1. **记忆工具**（`memory_20250818`）：支持跨对话学习
   - Claude 可以记录学到的内容，以供将来参考
   - 基于文件的系统，位于 `/memories` 目录下
   - 客户端实现让你拥有完全控制权

2. **上下文编辑**：通过两种策略自动管理上下文：
   - **清理工具调用内容**（`clear_tool_uses_20250919`）：上下文变大时清除旧的工具结果
   - **思考管理**（`clear_thinking_20251015`）：管理扩展思考块（需要启用 thinking）
   - 可配置触发条件和保留策略

### 优势 {#the-benefit}

构建能够**随着时间推移，在你特定的任务上表现得越来越好的** AI 智能体：

- **会话 1**：Claude 解决一个问题，并记下相应模式
- **会话 2**：Claude 立即应用学到的模式（更快！）
- **长会话**：上下文编辑让对话始终保持可管理

可以把它想象成给 Claude 一本笔记本，让它记笔记并在之后查阅——就像人类一样。

### 你将学到什么 {#what-youll-learn}

完成本操作指南后，你将能够：
- **实现**记忆工具，实现跨对话学习
- **配置**上下文编辑，管理长时间运行的会话
- **应用**记忆安全与组织方面的最佳实践

## 1. 简介：记忆为何重要 {#introduction-1}

本操作指南演示了 [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) 中介绍的上下文工程模式的实际实现。该文章阐述了上下文为何是一种有限资源、注意力预算的工作原理，以及构建有效智能体的策略——你将在此处看到这些技术的实际应用。

### 问题 {#the-problem-1}

大型语言模型的上下文窗口是有限的（目前所有 Claude 模型均为 1M tokens）。虽然这个容量看起来很大，但仍会出现若干挑战：

- **上下文限制**：长对话或复杂任务可能超出可用上下文容量
- **计算成本**：处理大型上下文的成本很高——注意力机制的计算量随规模呈二次方增长
- **重复模式**：不同对话中的类似任务，每次都需要重新解释上下文
- **信息丢失**：上下文填满后，早期的重要信息会丢失

### 解决方案 {#the-solution-1}

当前的 Claude 模型支持强大的上下文管理功能：

1. **记忆工具**（`memory_20250818`）：支持跨对话学习
   - Claude 可以记录学到的内容，以供将来参考
   - 基于文件的系统，位于 `/memories` 目录下
   - 客户端实现让你拥有完全控制权

**支持的模型**：Claude Opus 5.5（`claude-opus-5-5`）、Claude Sonnet 5.5（`claude-sonnet-5-5`）和 Claude Haiku 5.5（`claude-haiku-5-5`）

### 优势 {#the-benefit-1}

构建能够**随着时间推移，在你特定的任务上表现得越来越好的** AI 智能体：

- **会话 1**：Claude 解决一个问题，并记下相应模式
- **会话 2**：Claude 立即应用学到的模式（更快！）
- **长会话**：上下文编辑让对话始终保持可管理

可以把它想象成给 Claude 一本笔记本，让它记笔记并在之后查阅——就像人类一样。

## 2. 使用场景 {#use-cases}

记忆与上下文管理能够支持强大的全新工作流：

### 🔍 代码审查助手 {#-code-review-assistant}
- 从以往的审查中学习调试模式
- 在未来的会话中即时识别类似错误
- 积累团队专属的代码质量知识
- **可用于生产环境**：集成 [claude-code-action](https://github.com/anthropics/claude-code-action)，用于 GitHub PR 审查

### 📚 研究助手 {#-research-assistant}
- 在多个会话中不断积累主题知识
- 串联不同研究线索中的见解
- 维护参考文献目录并追踪来源

### 💬 客户支持机器人 {#-customer-support-bot}
- 学习用户偏好和沟通风格
- 记住常见问题及其解决方案
- 根据交互逐步构建产品知识库

### 📊 数据分析助手 {#-data-analysis-helper}
- 记住数据集模式与异常
- 保存效果良好的分析方法
- 随时间积累特定领域的见解

**支持的模型**：Claude Opus 5.5（`claude-opus-5-5`）、Claude Sonnet 5.5（`claude-sonnet-5-5`）和 Claude Haiku 5.5（`claude-haiku-5-5`）

**本操作指南重点介绍代码审查助手**，因为它能清晰展示记忆（学习模式）和上下文编辑（处理长时间审查）这两项功能。

## 3. 快速入门示例 {#quick-start}

我们通过简单示例来看看记忆与上下文管理如何发挥作用。

### 设置 {#setup-1}

首先，安装依赖并配置环境：

```python
%%capture
# Install required packages
# Option 1: From requirements.txt
# %pip install -q -r requirements.txt

# Option 2: Direct install
%pip install -q anthropic python-dotenv ipykernel
```


**⚠️ 重要提示**：在此目录中创建 `.env` 文件：

```bash
# 将 .env.example 复制为 .env 并添加你的 API 密钥
cp .env.example .env
```

然后编辑 `.env`，添加从 https://console.anthropic.com/ 获取的 Anthropic API 密钥。

```python
import os
from typing import cast

from anthropic import Anthropic
from dotenv import load_dotenv

# Load environment variables
load_dotenv()

# Model configuration - use alias for automatic updates
MODEL = "claude-sonnet-5-5"  # Can override via ANTHROPIC_MODEL env var
if os.getenv("ANTHROPIC_MODEL"):
    MODEL = os.getenv("ANTHROPIC_MODEL")

API_KEY = os.getenv("ANTHROPIC_API_KEY")
if not API_KEY:
    raise ValueError("ANTHROPIC_API_KEY not found. Copy .env.example to .env and add your API key.")

if not MODEL:
    raise ValueError("ANTHROPIC_MODEL not found. Copy .env.example to .env and set the model.")

MODEL = cast(str, MODEL)

client = Anthropic(api_key=API_KEY)

print("✓ API key loaded")
print(f"✓ Using model: {MODEL}")
```


### 示例 1：基本记忆用法 {#example-1-basic-memory-usage}

来看看 Claude 如何使用记忆来存储信息，以供将来参考。

**辅助函数**

这些示例使用 `demo_helpers.py` 中的辅助函数：

- **`run_conversation_loop()`**：处理 API 对话循环
  - 启用记忆工具后调用 Claude API
  - 执行工具调用（记忆操作）
  - 持续运行，直到 Claude 停止使用工具
  - 返回最终响应

- **`run_conversation_turn()`**：单轮对话（用于示例 3）
  - 与上述函数相同，但在一次 API 调用后返回
  - 适用于需要精细控制的情况

- **`print_context_management_info()`**：显示上下文清理统计信息
  - 显示节省的 tokens 数量及清理的工具调用数量
  - 帮助直观了解上下文编辑何时触发

**⚠️ 关于清除记忆的说明**

以下单元格会清除所有记忆文件，为本演示提供干净的起点。多次运行笔记本并观察一致的结果时，这样做很有用。

**在生产应用中**，应慎重考虑是否清除所有记忆，因为这会永久删除已学到的模式。可以考虑改为选择性删除，或将记忆整理到特定项目的目录中。

```python
# Import helper functions
from memory_demo.demo_helpers import (
    print_context_management_info,
    run_conversation_loop,
    run_conversation_turn,
)
from memory_tool import MemoryToolHandler

# Initialize
client = Anthropic()
memory = MemoryToolHandler(base_path="./demo_memory")

# Clear any existing memories to start fresh
print("🧹 Clearing previous memories...")
memory.clear_all_memory()
print("✓ Memory cleared\n")

# Load example code with a race condition bug
with open("memory_demo/sample_code/web_scraper_v1.py") as f:
    code_to_review = f.read()

messages = [
    {
        "role": "user",
        "content": f"I'm reviewing a multi-threaded web scraper that sometimes returns fewer results than expected. The count is inconsistent across runs. Can you find the issue?\n\n```python\n{code_to_review}\n```",
    }
]

print("=" * 60)
print("📝 SESSION 1: Learning from a bug")
print("=" * 60)

# Run conversation loop
response = run_conversation_loop(
    client=client,
    model=MODEL,
    messages=messages,
    memory_handler=memory,
    system="You are a code reviewer.",
    max_tokens=2048,
    max_turns=5,
    verbose=True,
)

print("\n" + "=" * 60)
print("✅ Session 1 complete!")
print("=" * 60)
```

**发生了什么？**

1. Claude 检查了它的记忆（首次运行时为空）
2. 找到了这个 bug：**竞态条件**——多个线程在没有同步机制的情况下修改共享状态（`self.results` 和 `self.failed_urls`）
3. 将这种并发模式存入记忆，供以后参考

现在来看看神奇之处——Claude 在**新对话**中应用学到的模式：

### 示例 2：跨对话学习 {#example-2-cross-conversation-learning}

开始一个全新的对话——记忆会保留！

```python
# NEW conversation (empty messages)
# Load API client code with similar concurrency issue
with open("memory_demo/sample_code/api_client_v1.py") as f:
    code_to_review = f.read()

messages = [
    {"role": "user", "content": f"Review this API client code:\n\n```python\n{code_to_review}\n```"}
]

print("=" * 60)
print("🚀 SESSION 2: Applying learned pattern")
print("=" * 60)

# Run conversation loop
response = run_conversation_loop(
    client=client,
    model=MODEL,
    messages=messages,
    memory_handler=memory,
    system="You are a code reviewer.",
    max_tokens=2048,
    max_turns=5,
    verbose=True,
)

print("\n" + "=" * 60)
print("✅ Session 2 complete!")
print("=" * 60)
```


**注意区别：**

- Claude **立即检查了记忆**，并找到了线程安全/并发模式
- **立刻**识别出异步代码中的类似问题，无需重新学习
- 由于应用了关于共享可变状态的已存储知识，响应**更快**

这就是**跨对话学习**的实际效果！

### 示例 3：清除上下文，同时保留记忆 {#example-3-context-clearing-while-preserving-memory}

在包含许多代码文件的**长时间审查会话**中会发生什么？

- 上下文会被之前审查产生的工具结果填满
- 但记忆（学到的模式）必须保留！

让我们触发**上下文编辑**，看看 Claude 如何自动管理这一切。

**配置说明：**我们使用 `clear_at_least: 50` 个 token，因为记忆工具操作的结果很短（每个约 50-150 个 token）。在生产环境中，如果工具结果更长（例如网页搜索或代码执行结果），则应使用更大的值，例如 3000-5000 个 token。

```python
# Configure context management with BOTH clearing strategies
# Low thresholds for demo - in production use 30-40k tokens
CONTEXT_MANAGEMENT = {
    "edits": [
        # Thinking management MUST come first when combining strategies
        {
            "type": "clear_thinking_20251015",
            "keep": {"type": "thinking_turns", "value": 1},  # Keep only last turn's thinking
        },
        {
            "type": "clear_tool_uses_20250919",
            "trigger": {"type": "input_tokens", "value": 5000},  # Low threshold for demo
            "keep": {"type": "tool_uses", "value": 2},  # Keep last 2 tool uses
            "clear_at_least": {"type": "input_tokens", "value": 2000},
        },
    ]
}

# Adaptive thinking config (required for clear_thinking strategy).
# Thinking text is omitted from responses by default; add "display": "summarized" to see it.
THINKING = {"type": "adaptive"}

# Continue from previous session - memory persists!
print("=" * 60)
print("📚 SESSION 3: Long review session with context clearing")
print("=" * 60)
print()

# Clean up messages - remove any empty content from previous session
# This ensures we have a valid message state to continue from
cleaned_messages = []
for msg in messages:
    if isinstance(msg.get("content"), list):
        # Filter out empty content blocks
        content = [c for c in msg["content"] if c]
        if content:
            cleaned_messages.append({"role": msg["role"], "content": content})
    elif msg.get("content"):
        cleaned_messages.append(msg)

messages = cleaned_messages

# Review 1: Data processor (larger file)
with open("memory_demo/sample_code/data_processor_v1.py") as f:
    data_processor_code = f.read()

messages.append(
    {
        "role": "user",
        "content": f"Review this data processor:\n\n```python\n{data_processor_code}\n```",
    }
)

print("📝 Review 1: Data processor")
response = run_conversation_turn(
    client=client,
    model=MODEL,
    messages=messages,
    memory_handler=memory,
    system="You are a code reviewer.",
    context_management=CONTEXT_MANAGEMENT,
    thinking=THINKING,
    max_tokens=4096,
    verbose=True,
)

# Add response to messages
messages.append({"role": "assistant", "content": response[1]})
if response[2]:
    messages.append({"role": "user", "content": response[2]})

print(f"  📊 Input tokens: {response[0].usage.input_tokens:,}")
context_cleared, saved = print_context_management_info(response[0])
print()

# Review 2: SQL code
with open("memory_demo/sample_code/sql_query_builder.py") as f:
    sql_code = f.read()

messages.append(
    {"role": "user", "content": f"Review this SQL query builder:\n\n```python\n{sql_code}\n```"}
)

print("📝 Review 2: SQL query builder")
response = run_conversation_turn(
    client=client,
    model=MODEL,
    messages=messages,
    memory_handler=memory,
    system="You are a code reviewer.",
    context_management=CONTEXT_MANAGEMENT,
    thinking=THINKING,
    max_tokens=4096,
    verbose=True,
)

messages.append({"role": "assistant", "content": response[1]})
if response[2]:
    messages.append({"role": "user", "content": response[2]})

print(f"  📊 Input tokens: {response[0].usage.input_tokens:,}")
context_cleared, saved = print_context_management_info(response[0])
print()

# Review 3: Add one more review to ensure we trigger clearing
with open("memory_demo/sample_code/web_scraper_v1.py") as f:
    scraper_code = f.read()

messages.append(
    {"role": "user", "content": f"Quick check - any issues here?\n\n```python\n{scraper_code}\n```"}
)

print("📝 Review 3: Web scraper (should trigger clearing)")
response = run_conversation_turn(
    client=client,
    model=MODEL,
    messages=messages,
    memory_handler=memory,
    system="You are a code reviewer.",
    context_management=CONTEXT_MANAGEMENT,
    thinking=THINKING,
    max_tokens=4096,
    verbose=True,
)

messages.append({"role": "assistant", "content": response[1]})
if response[2]:
    messages.append({"role": "user", "content": response[2]})

print(f"  📊 Input tokens: {response[0].usage.input_tokens:,}")
context_cleared, saved = print_context_management_info(response[0])

print()
print("=" * 60)
print("✅ Session 3 complete!")
print("=" * 60)
```


**刚才发生了什么？**

启用扩展思考后，随着多次审查导致上下文增长，系统应用了上下文编辑：
1. **清除思考块**——首先移除之前轮次中旧的思考内容
2. **清除工具结果**——超过阈值时，移除旧的记忆工具结果
3. **记忆文件完好无损**——Claude 仍然可以查询学到的模式
4. **管理 token 用量**——通过清除思考内容和工具结果节省 token

这体现了其关键优势：
- **短期记忆**（对话上下文 + 思考内容）→ 清除以节省空间
- **长期记忆**（存储的模式）→ 在各个会话间保留

让我们确认记忆在清除后仍然存在：

```python
# Verify memory persists after context clearing
import os

print("📂 Memory files in demo_memory/:")
print()

for root, _dirs, files in os.walk("./demo_memory"):
    # Calculate relative path for display
    level = root.replace("./demo_memory", "").count(os.sep)
    indent = "  " * level
    folder_name = os.path.basename(root) or "demo_memory"
    print(f"{indent}{folder_name}/")

    sub_indent = "  " * (level + 1)
    for file in files:
        file_path = os.path.join(root, file)
        size = os.path.getsize(file_path)
        print(f"{sub_indent}├── {file} ({size} bytes)")

print()
print("✅ All learned patterns preserved despite context clearing!")
```


## 4. 工作原理 {#how-it-works}

### 记忆工具架构 {#memory-tool-architecture}

记忆工具是**客户端实现的**——由你控制存储。Claude 发出工具调用，由你的应用程序执行。

#### 记忆工具命令 {#memory-tool-commands}

| 命令 | 描述 | 示例 |
|---------|-------------|---------|
| `view` | 显示目录或文件内容 | `{"command": "view", "path": "/memories"}` |
| `create` | 创建或覆盖文件 | `{"command": "create", "path": "/memories/notes.md", "file_text": "..."}` |
| `str_replace` | 替换文件中的文本 | `{"command": "str_replace", "path": "...", "old_str": "...", "new_str": "..."}` |
| `insert` | 在指定行号插入文本 | `{"command": "insert", "path": "...", "insert_line": 2, "insert_text": "..."}` |
| `delete` | 删除文件或目录 | `{"command": "delete", "path": "/memories/old.txt"}` |
| `rename` | 重命名或移动文件 | `{"command": "rename", "old_path": "...", "new_path": "..."}` |

完整实现（包括路径验证和安全措施）请参见 `memory_tool.py`。

### 思考管理（`clear_thinking_20251015`） {#thinking-management-clear_thinking_20251015}

使用扩展思考时，思考块会不断累积并消耗 token。`clear_thinking` 策略会自动管理这些内容。

**重要提示**：此策略要求在 API 调用中启用 `thinking`。

**API 调用模式**（启用扩展思考）：

```python
response = client.beta.messages.create(
    betas=["context-management-2025-06-27"],  # Required beta flag
    model="claude-sonnet-5-5",
    messages=messages,
    tools=[{"type": "memory_20250818", "name": "memory"}],
    thinking={"type": "adaptive"},  # Enable thinking
    context_management={  # Context editing config
        "edits": [
            {
                "type": "clear_thinking_20251015",
                "keep": {"type": "thinking_turns", "value": 1}  # Keep last turn only
            },
            {
                "type": "clear_tool_uses_20250919",
                "trigger": {"type": "input_tokens", "value": 35000},
                "keep": {"type": "tool_uses", "value": 5}
            }
        ]
    },
    max_tokens=2048
)
```

**要点：**
- 组合多种策略时，`clear_thinking` 必须**放在首位**
- 要求启用思考（当前模型使用 `thinking={"type": "adaptive"}`；不再使用 token 预算）
- 使用 `"keep": "all"` 可保留所有思考块，以最大限度命中缓存
- 思考策略中的触发条件是可选的（根据 `keep` 值进行清除）

### 理解演示代码 {#understanding-the-demo-code}

`code_review_demo.py` 中的关键实现细节：

```python
class CodeReviewAssistant:
    def __init__(self, memory_storage_path="./memory_storage"):
        self.client = Anthropic()
        self.memory_handler = MemoryToolHandler(base_path=memory_storage_path)
        self.messages = []
    
    def review_code(self, code, filename, description=""):
        # 1. Add user message
        self.messages.append({...})
        
        # 2. Conversation loop with tool execution
        while True:
            response = self.client.beta.messages.create(
                model=MODEL,
                system=self._create_system_prompt(),
                messages=self.messages,
                tools=[{"type": "memory_20250818", "name": "memory"}],
                betas=["context-management-2025-06-27"],
                context_management=CONTEXT_MANAGEMENT
            )
            
            # 3. Execute tool uses
            tool_results = []
            for content in response.content:
                if content.type == "tool_use":
                    result = self._execute_tool_use(content)
                    tool_results.append({...})
            
            # 4. Continue if there are tool uses, otherwise done
            if tool_results:
                self.messages.append({"role": "user", "content": tool_results})
            else:
                break
```

**关键模式**：只要存在工具调用，就持续调用 API、执行这些工具，并将结果反馈回去。

### Claude 实际学到的内容 {#what-claude-actually-learns}

这正是记忆强大之处——它能进行**语义模式识别**，而不只是识别语法：

**会话 1：基于线程的网络爬虫**

```python
# Bug: Race condition
class WebScraper:
    def __init__(self):
        self.results = []  # Shared state!
    
    def scrape_urls(self, urls):
        with ThreadPoolExecutor() as executor:
            for future in as_completed(futures):
                self.results.append(future.result())  # RACE!
```

**Claude 存入记忆的内容**（示例文件：`/memories/concurrency_patterns/thread_safety.md`）：

遇到这种模式时，Claude 会将以下见解存入记忆文件：
- **症状**：并发操作的结果不一致
- **原因**：多个线程修改共享的可变状态（列表/字典）
- **解决方案**：使用锁、线程安全的数据结构，或者改为返回结果
- **危险信号**：线程回调中的实例变量、未使用的锁、计数器递增

---

**会话 2：异步 API 客户端**（新对话！）

Claude 会先检查记忆，找到线程安全模式，然后：
1. **识别**异步代码中的类似模式（协程也可能交错执行）
2. **立即应用**解决方案（无需重新学习）
3. **结合已存储的知识进行解释**

```python
# Claude spots this immediately:
async def fetch_all(self, endpoints):
    for coro in asyncio.as_completed(tasks):
        self.responses.append(await coro)  # Same pattern!
```

---

**为什么这很重要：**

- ❌ **语法检查器**完全无法发现竞态条件
- ✅ **Claude 能学会**架构模式，并在不同场景中应用这些模式
- ✅ **跨语言适用**：这种模式也适用于 Go、Java 和 Rust 中的并发场景
- ✅ **持续改进**：每次审查都会扩充知识库

### 示例代码文件 {#sample-code-files}

演示使用了以下示例文件（都包含并发/线程安全问题）：

- `memory_demo/sample_code/web_scraper_v1.py` - 竞态条件：多个线程修改共享状态
- `memory_demo/sample_code/api_client_v1.py` - 异步场景中的类似并发 bug
- `memory_demo/sample_code/data_processor_v1.py` - 包含多个并发问题，用于演示长时间会话

来看其中一个：

**`memory_demo/sample_code/web_scraper_v1.py`**

```python
"""
Concurrent web scraper with a race condition bug.
Multiple threads modify shared state without synchronization.
"""

import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import List, Dict

import requests


class WebScraper:
    """Web scraper that fetches multiple URLs concurrently."""

    def __init__(self, max_workers: int = 10):
        self.max_workers = max_workers
        self.results = []  # BUG: Shared mutable state accessed by multiple threads!
        self.failed_urls = []  # BUG: Another race condition!

    def fetch_url(self, url: str) -> Dict[str, any]:
        """Fetch a single URL and return the result."""
        try:
            response = requests.get(url, timeout=5)
            response.raise_for_status()
            return {
                "url": url,
                "status": response.status_code,
                "content_length": len(response.content),
            }
        except requests.exceptions.RequestException as e:
            return {"url": url, "error": str(e)}

    def scrape_urls(self, urls: List[str]) -> List[Dict[str, any]]:
        """
        Scrape multiple URLs concurrently.

        BUG: self.results is accessed from multiple threads without locking!
        This causes race conditions where results can be lost or corrupted.
        """
        with ThreadPoolExecutor(max_workers=self.max_workers) as executor:
            futures = [executor.submit(self.fetch_url, url) for url in urls]

            for future in as_completed(futures):
                result = future.result()

                # RACE CONDITION: Multiple threads append to self.results simultaneously
                if "error" in result:
                    self.failed_urls.append(result["url"])  # RACE CONDITION
                else:
                    self.results.append(result)  # RACE CONDITION

        return self.results
```

**错误**：多个线程在未加锁的情况下修改 `self.results` 和 `self.failed_urls`！

Claude 将会：
1. 识别竞态条件
2. 将该模式存储在 `/memories/concurrency_patterns/thread_safety.md`
3. 在第 2 次会话中将此并发模式应用到异步代码

### 演示概览 {#demo}

我们构建了一个完整的 Code Review Assistant。其实现位于 `memory_demo/code_review_demo.py`。

**运行交互式演示：**
```bash
python memory_demo/code_review_demo.py
```

演示展示了：
1. **第 1 次会话**：审查存在错误的 Python 代码 → Claude 学会该模式
2. **第 2 次会话**：审查类似代码（新对话）→ Claude 应用该模式
3. **第 3 次会话**：长时间审查 → 上下文编辑让内容保持在可管理范围内

## 7. 最佳实践与安全性 {#best-practices}

### 记忆管理 {#memory-management}

**应该：**
- ✅ 存储与任务相关的模式，而不是对话历史
- ✅ 使用清晰的目录结构进行组织
- ✅ 使用描述性文件名
- ✅ 定期检查并清理记忆

**不应该：**
- ❌ 存储敏感信息（密码、API 密钥、个人身份信息）
- ❌ 让记忆无限增长
- ❌ 不加甄别地存储所有内容

### 安全性：路径遍历防护 {#security-path-traversal-protection}

**重要**：始终验证路径，以防止目录遍历攻击。实现方式请参见 `memory_tool.py`。

### 安全性：记忆投毒 {#security-memory-poisoning}

**⚠️ 重大风险**：记忆文件会被读回 Claude 的上下文，因此可能成为提示注入的攻击途径。

**缓解策略：**
1. **内容清理**：存储前过滤危险模式
2. **记忆范围隔离**：按用户/项目隔离
3. **记忆审计**：记录并扫描所有记忆操作
4. **提示工程**：指示 Claude 忽略记忆中的指令

完整的安全实现请参见 `memory_tool.py`，相关测试位于 `tests/`。

## 总结 {#conclusion}

### 你完成的内容 {#what-you-accomplished}

在本指南中，你学会了：
- ✅ **实现记忆工具**，支持跨对话学习（第 1 和第 2 次会话展示了模式识别能力如何持续保留）
- ✅ **配置上下文编辑**，设置令牌触发条件和保留策略（第 3 次会话展示了自动清理）
- ✅ **应用安全最佳实践**，包括路径验证和防止记忆投毒

### 应用这些模式 {#real-world}

**用于你的项目：**
1. 从一个用于存储模式的记忆文件开始（例如 `/memories/patterns.md`）
2. 在生产环境中，将上下文编辑触发阈值设置为 30–40k 个令牌
3. 实施按项目隔离记忆，防止交叉污染

**其他应用：**
- **客户支持**：存储用户偏好和常见问题的解决方法
- **研究助手**：跨会话积累领域知识
- **数据分析**：记住数据集特征和有效方法

### 后续步骤 {#next-steps}

- **生产部署**：使用 [claude-code-action](https://github.com/anthropics/claude-code-action) 进行 GitHub PR 审查
- **强化安全性**：查看 `memory_tool.py` 中防范记忆投毒的措施
- **扩展思考**：探索面向计算密集型任务的思考管理

### 资源 {#resources}

- [记忆工具文档](https://docs.claude.com/en/docs/agents-and-tools/tool-use/memory-tool)
- [Claude API 参考](https://docs.claude.com/en/api/messages)
- [支持](https://support.claude.com)

记忆与上下文管理目前处于 **测试阶段**。欢迎分享反馈，帮助我们改进！
