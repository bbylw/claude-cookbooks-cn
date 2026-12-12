---
title: '自动上下文压缩'
description: '长时间运行的智能体任务往往会超出上下文限制。工具密集型工作流或长时间对话会迅速耗尽 token 上下文窗口。在 面向 AI 智能体的有效上下文工程 中，我们讨论了如何通过管理上下文来避免性能下降和上下文腐化。'
lastUpdated: 2025-11-24
sidebar:
  order: 4
---

长时间运行的智能体任务往往会超出上下文限制。工具密集型工作流或长时间对话会迅速耗尽 token 上下文窗口。在 [面向 AI 智能体的有效上下文工程](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) 中，我们讨论了如何通过管理上下文来避免性能下降和上下文腐化。

Anthropic Python SDK 的工具运行器可以帮助管理上下文：当你的循环判断对话已经变得过长时，只需调用一次 `runner.compact_before_next_turn()`，API 就会在服务器端总结历史记录，运行器则基于该摘要继续执行任务，让任务能够超出模型的上下文窗口限制继续进行。

在本指南中，我们将通过一个**智能体客户服务工作流**演示上下文压缩。想象一下，你构建了一个 AI 客户服务智能体，负责处理支持工单队列。对于每张工单，你都必须对问题分类、搜索知识库、设置优先级、将工单分派给合适的团队、起草回复，并将工单标记为已完成。随着你逐张处理工单，对话历史会不断积累分类结果、知识库搜索内容和回复草稿，很快就会消耗数千个 token。

## 什么是上下文压缩？ {#what-is-context-compaction}

在使用工具构建智能体工作流时，智能体会针对复杂任务不断迭代，对话可能变得非常庞大。由运行器驱动的压缩分为四个步骤：

1. 循环会监控对话中每轮的 token 使用量
2. 超过阈值时，调用 `runner.compact_before_next_turn()`
3. 当前轮次（包括其中的工具调用）结束后，运行器会发送压缩请求。API 在服务器端总结对话，并返回一个 `compaction` 块（`stop_reason == "compaction"`）
4. 运行器用该块替换对话历史，并使用压缩后的上下文继续执行任务

## 完成本指南后，你将能够： {#by-the-end-of-this-cookbook-youll-be-able-to}
 
 - 了解如何在迭代式工作流中有效管理上下文限制
 - 编写能够利用自动上下文压缩的智能体
 - 设计能在多轮迭代中保持专注的工作流

## 前置要求 {#prerequisites}

开始本指南之前，请确保你具备：

**必备知识**

- 对智能体模式和工具调用有基本了解

**必备工具**

- Python 3.11 或更高版本
- Anthropic API 密钥
- Anthropic SDK >= 2.0.0（使用 `compact-2026-09-04` beta）

> **只想让压缩自动发生？** 通过 `context_management` 使用[服务器端压缩](https://platform.claude.com/docs/en/build-with-claude/compaction)，当输入 token 达到你设置的触发阈值（50k token 或更多）时，它会自行压缩，无需任何循环逻辑。
>
> 本指南介绍的是**由运行器驱动的压缩**，即由你的代码决定*何时*压缩：适用于较低阈值、自然的事项边界（每处理 N 张工单后压缩），或自定义摘要指令。

## 设置 {#setup}

首先，安装所需的依赖项：

```python
# %pip install -qU anthropic python-dotenv
```


注意：确保你的 .env 文件包含：

`ANTHROPIC_API_KEY=your_key_here`

加载环境变量并配置客户端。我们还会加载一个辅助工具，用于直观呈现 Claude 的消息响应。

```python
from dotenv import load_dotenv

load_dotenv()

MODEL = "claude-sonnet-5-5"
```


## 准备工作场景 {#setting-the-stage}

在 [utils/customer_service_tools.py](https://github.com/anthropics/claude-cookbooks/blob/main/tool_use/utils/customer_service_tools.py) 中，我们定义了几个用于处理客户支持工单的函数：

- `get_next_ticket()` - 从队列中获取下一张尚未处理的工单
- `classify_ticket(ticket_id, category)` - 将问题归类为 billing、technical、account、product 或 shipping
- `search_knowledge_base(query)` - 查找相关的帮助文章和解决方案
- `set_priority(ticket_id, priority)` - 设置优先级（low、medium、high、urgent）
- `route_to_team(ticket_id, team)` - 将工单分派给合适的支持团队
- `draft_response(ticket_id, response_text)` - 起草面向客户的回复
- `mark_complete(ticket_id)` - 完成已处理工单的收尾操作

对于客户服务智能体，这些工具能够让工单得到系统化处理。每张工单都需要分类、调研、确定优先级、分派和起草回复。连续处理 20-30 张工单时，对话历史会积累每次分类、每次知识库搜索和每份回复草稿的工具结果，导致 token 数量线性增长。

这些工具使用 `beta_tool` 装饰器，以便 Claude 智能体能够使用它们。该装饰器会提取函数参数和文档字符串，并将其作为工具元数据提供给 Claude。

```python
import anthropic
from anthropic import beta_tool

@beta_tool
def get_next_ticket() -> dict:
    """Retrieve the next unprocessed support ticket from the queue."""
    ...
```

```python
import anthropic
from utils.customer_service_tools import (
    classify_ticket,
    draft_response,
    get_next_ticket,
    initialize_ticket_queue,
    mark_complete,
    route_to_team,
    search_knowledge_base,
    set_priority,
)

client = anthropic.Anthropic()

tools = [
    get_next_ticket,
    classify_ticket,
    search_knowledge_base,
    set_priority,
    route_to_team,
    draft_response,
    mark_complete,
]
```


## 基线：不使用压缩运行 {#baseline-running-without-compaction}

我们先从一个真实的客户服务场景开始：处理支持工单队列。

工作流如下：

**对每张工单：**
1. 使用 `get_next_ticket()` 获取工单
2. 对问题类别进行分类（billing、technical、account、product、shipping）
3. 搜索知识库，查找相关信息
4. 设置合适的优先级（low、medium、high、urgent）
5. 将工单分派给正确的团队
6. 起草客户回复
7. 将工单标记为已完成
8. 继续处理下一张工单

**面临的挑战**：如果队列中有 5 张工单，且每张需要 7 次工具调用，Claude 将进行 35 次或更多工具调用。每个步骤的结果——包括分类、知识库搜索和回复草稿——都会积累在对话历史中。如果不进行压缩，所有这些数据都会在处理每张工单时保留在内存中。处理到第 5 张工单时，上下文中会包含前 4 张工单的完整详情。

先来运行这个工作流，**不启用压缩**，看看会发生什么：

```python
from anthropic.types.beta import BetaMessageParam

num_tickets = 5
initialize_ticket_queue(num_tickets)

messages: list[BetaMessageParam] = [
    {
        "role": "user",
        "content": f"""You are an AI customer service agent. Your task is to process support tickets from a queue.

For EACH ticket, you must complete ALL these steps:

1. **Fetch ticket**: Call get_next_ticket() to retrieve the next unprocessed ticket
2. **Classify**: Call classify_ticket() to categorize the issue (billing/technical/account/product/shipping)
3. **Research**: Call search_knowledge_base() to find relevant information for this ticket type
4. **Prioritize**: Call set_priority() to assign priority (low/medium/high/urgent) based on severity
5. **Route**: Call route_to_team() to assign to the appropriate team
6. **Draft**: Call draft_response() to create a helpful customer response using KB information
7. **Complete**: Call mark_complete() to finalize this ticket
8. **Continue**: Immediately fetch the next ticket and repeat

IMPORTANT RULES:
- Process tickets ONE AT A TIME in sequence
- Complete ALL 7 steps for each ticket before moving to the next
- Keep fetching and processing tickets until you get an error that the queue is empty
- There are {num_tickets} tickets total - process all of them
- Be thorough but efficient

Begin by fetching the first ticket.""",
    }
]

total_input = 0
total_output = 0
turn_count = 0

runner = client.beta.messages.tool_runner(
    model=MODEL,
    max_tokens=4096,
    tools=tools,
    messages=messages,
)

for message in runner:
    messages_list = list(runner._params["messages"])
    turn_count += 1
    total_input += message.usage.input_tokens
    total_output += message.usage.output_tokens
    print(
        f"Turn {turn_count:2d}: Input={message.usage.input_tokens:7,} tokens | "
        f"Output={message.usage.output_tokens:5,} tokens | "
        f"Messages={len(messages_list):2d} | "
        f"Cumulative In={total_input:8,}"
    )

print(f"\n{'=' * 60}")
print("BASELINE RESULTS (NO COMPACTION)")
print(f"{'=' * 60}")
print(f"Total turns:   {turn_count}")
print(f"Input tokens:  {total_input:,}")
print(f"Output tokens: {total_output:,}")
print(f"Total tokens:  {total_input + total_output:,}")
print(f"{'=' * 60}")
```


现在有了基线，我们就能更清楚地了解不进行压缩时上下文是如何增长的。可以看到，每一轮都会导致 token 数量线性增长，因为每轮都会向输入中添加更多 token。

这会导致 token 消耗量很高，也可能很快达到上下文限制：仅处理 5 张工单，累计输入 token 就会超过十万。

我们来查看不使用压缩处理完全部 5 张工单后，Claude 的最终回复：

```python
print("".join(block.text for block in message.content if block.type == "text"))
```


### 理解问题 {#understanding-the-problem}

在上面的基线工作流中，Claude 必须：
- 按顺序处理 **5 张支持工单**
- 每张工单完成 **7 个步骤**（获取、分类、调研、确定优先级、分派、起草、完成）
- 进行 **35 次工具调用**，且调用结果会不断积累在对话历史中
- 将**每次分类、每次知识库搜索和每份回复草稿**都保留在内存中

**问题产生的原因**：
1. **Token 数量线性增长** - 每次使用工具时，Claude 都会收到完整的对话历史（包括之前所有工具调用的结果）
2. **上下文污染** - 处理工单 B 时，工单 A 的分类和回复草稿仍保留在上下文中
3. **成本累积** - 处理到第 5 张工单时，每次 API 调用都会发送前 4 张工单的数据
4. **响应变慢** - 处理庞大的上下文需要更长时间
5. **存在触及限制的风险** - 最终会达到上下文窗口限制


**我们真正需要的内容**：工单 A 处理完成后，我们只需要一份**简短摘要**（工单已解决、类别、优先级），而不需要完整的分类结果、知识库搜索内容和完整的回复草稿。应丢弃详细的工作流内容，只保留完成情况摘要。

下面来看看自动上下文压缩如何解决这个问题。

## 启用自动上下文压缩 {#enabling-automatic-context-compaction}

现在运行完全相同的客户服务工作流，但启用上下文压缩。只需对工具运行器循环进行两处修改：

- 传入 **`betas=["compact-2026-09-04"]`**，以便运行器可以发送压缩请求
- 每轮结束后，将 `message.usage.input_tokens` 与阈值进行比较，超过阈值时调用 **`runner.compact_before_next_turn()`**。该调用只会*安排*压缩：运行器会先完成当前轮次中的工具调用，然后再请求摘要。它接受一个可选配置 `{"type": "summarize", "instructions": "..."}`，用于替换服务器默认的摘要提示词（见下文的*自定义摘要指令*）

运行器会像返回其他消息一样返回压缩轮次，其 `stop_reason == "compaction"`，并包含一个保存摘要的 `compaction` 内容块。它的 token 使用量会报告在 `usage.iterations` 中，而不是顶层计数器中；下方的辅助函数会对此进行处理。

在这个客户服务工作流中，我们将使用 **5,000 token 阈值**。这意味着处理几张工单后就会触发压缩。这使 Claude 能够：
1. **保留完成情况摘要**（已解决的工单、类别、处理结果）
2. **丢弃详细的工具结果**（完整的知识库文章、完整的分类结果、回复文本草稿）
3. 处理下一批工单时**重新开始**

这模拟了真实支持人员的工作方式：解决工单、简要记录，然后处理下一个案例。

```python
# Re-initialize queue and run with compaction
initialize_ticket_queue(num_tickets)

COMPACTION_THRESHOLD = 5000  # input tokens; low on purpose for the demo


def turn_tokens(message) -> tuple[int, int]:
    """Input/output tokens for one runner turn.

    A compaction turn reports zero top-level tokens and lists the summarization
    call under usage.iterations, so sum those instead.
    """
    if message.stop_reason == "compaction" and message.usage.iterations:
        return (
            sum(it.input_tokens for it in message.usage.iterations),
            sum(it.output_tokens for it in message.usage.iterations),
        )
    return message.usage.input_tokens, message.usage.output_tokens


total_input_compact = 0
total_output_compact = 0
turn_count_compact = 0
compaction_count = 0

runner = client.beta.messages.tool_runner(
    model=MODEL,
    max_tokens=4096,
    tools=tools,
    messages=messages,
    betas=["compact-2026-09-04"],
)

for message in runner:
    turn_count_compact += 1
    input_tokens, output_tokens = turn_tokens(message)
    total_input_compact += input_tokens
    total_output_compact += output_tokens
    messages_list = list(runner._params["messages"])

    if message.stop_reason == "compaction":
        # Before its next request the runner replaces the whole history with this single block.
        compaction_count += 1
        summary = next(block.content for block in message.content if block.type == "compaction")
        print(f"\n{'=' * 60}")
        print(
            f"🔄 Compaction occurred! {len(messages_list)} messages condensed into one summary block"
        )
        print("   Summary after compaction:")
        print(summary)
        print(f"\n{'=' * 60}")
    elif message.stop_reason == "tool_use" and input_tokens > COMPACTION_THRESHOLD:
        # Schedule a compaction; it runs once this turn's tool calls are answered.
        # (Only on tool_use turns: the final end_turn answer needs no compaction.)
        runner.compact_before_next_turn()

    print(
        f"Turn {turn_count_compact:2d}: Input={input_tokens:7,} tokens | "
        f"Output={output_tokens:5,} tokens | "
        f"Messages={len(messages_list):2d} | "
        f"Cumulative In={total_input_compact:8,}"
    )

print(f"\n{'=' * 60}")
print("OPTIMIZED RESULTS (WITH COMPACTION)")
print(f"{'=' * 60}")
print(f"Total turns:   {turn_count_compact}")
print(f"Compactions:   {compaction_count}")
print(f"Input tokens:  {total_input_compact:,}")
print(f"Output tokens: {total_output_compact:,}")
print(f"Total tokens:  {total_input_compact + total_output_compact:,}")
print(f"{'=' * 60}")
```


启用上下文压缩后，每轮的 token 使用量不再线性增长：每次压缩后，token 使用量都会回落，后续轮次则基于摘要而非完整历史继续进行。

与基线相比，这次运行使用的输入 token 少得多（总量见下方的对比表）。我们还打印了每次压缩返回的摘要，展示之前的工单详情是如何浓缩的。

来看看启用压缩处理完全部 5 张工单后的最终回复。

```python
print("".join(block.text for block in message.content if block.type == "text"))
```


### 比较结果 {#comparing-results}

启用压缩后，可以明显看出两次运行在节省 token 方面的差异，同时工作流质量和最终摘要质量都得到了保留。

自动上下文压缩带来了以下变化：

1. **处理几张工单后重置上下文** - 几张工单的工具结果会让某一轮的输入超过 5k token，此时循环会调用 `compact_before_next_turn()`，运行器将：
   - 先完成当前轮次的工具调用，然后发送压缩请求
   - 收到服务器生成的摘要，形式为 `compaction` 块
   - 用该块替换对话历史（详细分类、知识库搜索和回复内容）
   - 仅使用摘要继续执行

2. **输入 token 数量保持在合理范围内** - 处理更多工单时，输入 token 不会不断累积到 100k 以上，而是在每次压缩后重置。处理第 5 张工单时，我们不会携带工单 #1-4 的完整工具结果。

3. **任务成功完成** - 工作流能顺利处理所有工单，不会触及上下文限制

4. **质量得到保留** - 摘要保留了关键信息：
   - 已处理工单及其 ID
   - 分配的类别和优先级
   - 工单分派给的团队
   - 整体进度状态
   
   所有工单仍会得到妥善分类、确定优先级、分派和回复。

5. **工作流程自然** - 这与真实支持人员的工作方式一致：解决工单，在系统中简要记录，关闭工单，然后处理下一个。处理新工单时，不必一直保留所有知识库文章和完整回复草稿。

我们来直观地看看节省的 token：

```python
# Compare baseline vs compaction
print("=" * 70)
print("TOKEN USAGE COMPARISON")
print("=" * 70)
print(f"{'Metric':<30} {'Baseline':<20} {'With Compaction':<20}")
print("-" * 70)
print(f"{'Input tokens:':<30} {total_input:>19,} {total_input_compact:>19,}")
print(f"{'Output tokens:':<30} {total_output:>19,} {total_output_compact:>19,}")
print(
    f"{'Total tokens:':<30} {total_input + total_output:>19,} {total_input_compact + total_output_compact:>19,}"
)
print(f"{'Compactions:':<30} {'N/A':>19} {compaction_count:>19}")
print("=" * 70)

# Calculate savings
token_savings = (total_input + total_output) - (total_input_compact + total_output_compact)
savings_percent = (
    (token_savings / (total_input + total_output)) * 100 if (total_input + total_output) > 0 else 0
)

print(f"\n💰 Token Savings: {token_savings:,} tokens ({savings_percent:.1f}% reduction)")
```


## 压缩的底层工作原理 {#how-compaction-works-under-the-hood}

调用 `runner.compact_before_next_turn()` 时，工具运行器会：

1. **让当前轮次完成** - 先运行待处理的工具调用并附加其结果，因为 API 无法压缩以未响应的工具调用结束的对话
2. **发送压缩请求** - 使用相同的模型、系统提示词、工具和消息，并附上 `compaction={"type": "summarize"}`。摘要生成后不会继续采样，因此该请求只会返回摘要
3. **接收 `compaction` 块** - API 在服务器端总结对话（已完成的工单、进度和后续操作），并将其作为单个内容块返回，且 `stop_reason == "compaction"`
4. **替换历史记录** - 运行器将整个消息列表（包括所有工具结果）替换为该单个块；在发送回 API 时必须将它放在首位且保持不变
5. **恢复处理** - 下一个请求基于压缩后的上下文继续执行，Claude 会接着处理下一张工单

## 自定义压缩配置 {#customizing-compaction-configuration}

你可以自定义压缩方式，以适应具体用例。以下是几个关键参数：

### 调整阈值 {#adjusting-the-threshold}

使用运行器驱动的压缩时，阈值由你自己的循环逻辑决定，因此可以设置为任意值或任意条件（例如，“每调用第三次 `mark_complete` 后压缩一次”）：

```python
COMPACTION_THRESHOLD = 5000  # Compact after processing a few tickets

for message in runner:
    if message.stop_reason == "tool_use" and message.usage.input_tokens > COMPACTION_THRESHOLD:
        runner.compact_before_next_turn()
```

阈值不应设置得太低，否则摘要本身可能会触发压缩。我们将阈值设为 5,000 token 以作演示；实际使用时，可以尝试不同设置，找出最适合工作流的值。

以下是一些一般性建议：

- **低阈值（5k-20k）**：
  - 适用于边界清晰的迭代式任务处理
  - 压缩频率较高，上下文累积较少
  - 最适合按顺序处理实体
  
- **中等阈值（50k-100k）**：
  - 适用于阶段较多、自然检查点较少但规模较大的工作流
  - 平衡上下文保留和管理
  - 适用于工具调用成本较高的工作流
  
- **高阈值（100k-150k）**：
  - 适用于需要大量历史上下文的任务
  - 压缩频率较低，能保留更多原始细节
  - 单次调用成本较高，但压缩次数较少

如果你只需要固定的 50k 或更高 token 触发值，就完全不需要循环逻辑：传入一个 `context_management` 压缩 edit，API 就会自动压缩（参见[压缩文档](https://platform.claude.com/docs/en/build-with-claude/compaction)）。运行器不会将该 edit 与 `compact_before_next_turn()` 结合使用，因此每个运行器只能选择一种方式。

**对于工单处理**：5k 阈值效果很好，因为每张工单的工作流都会产生大量工具结果，但工单之间彼此独立。解决工单 A 后，处理工单 B 时就不再需要 A 的详细知识库搜索内容。

### 自定义摘要指令 {#custom-summary-instructions}

你可以传入 `instructions`，替换服务器默认的摘要提示词。对于需要保留特定信息的客户服务工作流，这一点尤其有用。

例如，我们可以根据需求定义自定义提示词：
- 所有已完成工单的**工单摘要**
- 分配的**类别和优先级**
- **分派到的团队**
- **进度状态**（已完成工单数、剩余工单数）
- 工作流的**后续步骤**

```python
runner.compact_before_next_turn(
    {
        "type": "summarize",
        "instructions": """You are processing customer support tickets from a queue.

Create a focused summary that preserves:

1. **COMPLETED TICKETS**: For each ticket you've fully processed:
   - Ticket ID and customer name
   - Issue category and priority assigned
   - Team routed to
   - Brief outcome

2. **PROGRESS STATUS**: 
   - How many tickets you've completed
   - Approximately how many remain in the queue

3. **NEXT STEPS**: Continue processing the next ticket

Format with clear sections.""",
    }
)
```

## 不使用工具的压缩：简单聊天循环 {#compaction-without-tools-simple-chat-loop}

上面的示例主要介绍工具密集型智能体工作流，但上下文压缩对于**由用户推动对话的简单对话应用**同样有价值。

**注意：** `compact_before_next_turn()` 是工具运行器的方法。在普通聊天循环中，你可以在 `client.beta.messages.create()` 调用中自行发送 `compaction={"type": "summarize"}`，并将返回的块放在 `messages` 的首位；也可以像下面那样手动实现摘要，这种方式适用于任何模型，并能让你完全控制摘要提示词。

设想这样一种聊天应用：用户与 Claude 进行长时间对话，讨论复杂主题、反复完善想法，或共同解决问题。随着对话增长，你会遇到同样的上下文累积问题。

**区别**：此时 token 增长不是由工具使用触发，而是由对话本身的来回交流造成。每轮交流都会向历史记录中添加消息：
- 用户提出问题
- Claude 给出详细答复
- 用户要求澄清或详细说明
- Claude 提供更多上下文并作出回复
- 这一过程重复数十次或数百次

如果不进行压缩，到第 50 轮时，每次 API 调用都会发送完整的对话历史（全部 50 轮交流）。

**解决方案**：使用相同模式，在聊天循环中手动实现压缩：
1. 跟踪每轮后的 token 使用量
2. 超过阈值时，请求生成摘要
3. 用摘要替换对话历史
4. 使用压缩后的上下文继续对话

下面来看看如何实现：

```python
#!/usr/bin/env python3
"""
Simple Compaction Example - User-Driven Chat Loop

This shows the basic pattern for a chat application with compaction.
No tools required - just a simple loop where the user drives continuation.
"""

# Configuration
COMPACTION_THRESHOLD = 3000  # Compact when tokens exceed this (low for demo purposes)

# Structured summarization prompt for compaction
SUMMARY_PROMPT = """You have been working on the task described above but have not yet completed it. Write a continuation summary that will allow you (or another instance of yourself) to resume work efficiently in a future context window where the conversation history will be replaced with this summary. Your summary should be structured, concise, and actionable. Include:

1. **Task Overview**
   - The user's core request and success criteria
   - Any clarifications or constraints they specified

2. **Current State**
   - What has been completed so far
   - Files created, modified, or analyzed (with paths if relevant)
   - Key outputs or artifacts produced

3. **Important Discoveries**
   - Technical constraints or requirements uncovered
   - Decisions made and their rationale
   - Errors encountered and how they were resolved
   - What approaches were tried that didn't work (and why)

4. **Next Steps**
   - Specific actions needed to complete the task
   - Any blockers or open questions to resolve
   - Priority order if multiple steps remain

5. **Context to Preserve**
   - User preferences or style requirements
   - Domain-specific details that aren't obvious
   - Any promises made to the user

Be concise but complete—err on the side of including information that would prevent duplicate work or repeated mistakes.
 Write in a way that enables immediate resumption of the task.

Wrap your summary in <summary></summary> tags."""

# Message history
messages = []

print("Chat with Claude (type 'quit' to exit, or just hit Enter to continue)")
print("This is a demonstration - try having a conversation and watch compaction trigger")
print("=" * 60)

# Simulate a conversation for demo purposes
demo_messages = [
    "Help me understand how Python decorators work",
    "Can you show me an example with a timing decorator?",
    "How would I make a decorator that takes arguments?",
]

for user_input in demo_messages:
    print(f"\nYou: {user_input}")

    # Add user message
    messages.append({"role": "user", "content": user_input})

    # Get Claude's response
    response = client.messages.create(
        model=MODEL,
        max_tokens=2048,
        messages=messages,
    )

    messages.append(
        {
            "role": "assistant",
            "content": response.content,
        }
    )

    print("\nClaude: ", end="")
    for block in response.content:
        if block.type == "text":
            print(f"{block.text[:300]} ...")

    # Check if we should compact
    usage = response.usage

    # Calculate total tokens (includes cache tokens)
    total_input_tokens = (
        usage.input_tokens
        + (usage.cache_creation_input_tokens or 0)
        + (usage.cache_read_input_tokens or 0)
    )
    total_tokens = total_input_tokens + usage.output_tokens

    cache_info = ""
    if usage.cache_creation_input_tokens or usage.cache_read_input_tokens:
        cache_info = f" (cache: {usage.cache_creation_input_tokens or 0} write + {usage.cache_read_input_tokens or 0} read)"

    print(
        f"\n[Tokens: {total_input_tokens} in{cache_info} + {usage.output_tokens} out = {total_tokens} total]"
    )

    if total_tokens > COMPACTION_THRESHOLD:
        print(f"\n{'=' * 60}")
        print(f"🔄 Compacting conversation... {len(messages)} messages → ", end="", flush=True)

        # Get summary using structured prompt
        summary_response = client.messages.create(
            model=MODEL,
            max_tokens=4096,
            messages=messages + [{"role": "user", "content": SUMMARY_PROMPT}],
        )

        summary_text = "".join(
            block.text for block in summary_response.content if block.type == "text"
        )

        # Replace history with summary
        messages = [{"role": "user", "content": summary_text}]

        print("1 message")
        print(f"{'=' * 60}\n")

print(f"Final conversation messages: {messages[-1].get('content')}")

print("\nDemo complete! In a real application, this loop would continue with user input.")
```


### 理解聊天循环模式 {#understanding-the-chat-loop-pattern}

上面的示例演示了如何在对话场景中手动进行压缩。具体工作方式如下：

**关键组件**：

1. **Token 跟踪**：每次响应后，计算 token 总量（输入 + 输出 + 缓存 token）
2. **阈值检查**：总量超过阈值时触发压缩
3. **摘要请求**：向 Claude 发送相同的结构化 SUMMARY_PROMPT
4. **替换历史记录**：用摘要替换整个消息历史
5. **继续对话**：下一条用户消息基于摘要，而非完整历史

**适用场景**：

- **长时间头脑风暴**：用户与 Claude 多轮交流，探索各种想法
- **学习对话**：跨越数十轮交流的教程或讲解
- **迭代优化**：用户对草稿、设计或解决方案提供反馈
- **聊天应用**：任何多轮对话界面

**与工具运行器的主要区别**：

| 方面 | 工具运行器（`compact_before_next_turn`） | 聊天循环（手动） |
|--------|------------------------|-------------------|
| **触发方式** | 由你的阈值检查安排压缩；运行器选择执行时机 | 由你实现阈值检查 |
| **摘要生成** | 在服务器端生成，并作为 `compaction` 块返回 | 你使用自定义提示词显式调用 API |
| **历史记录管理** | 运行器替换消息 | 你手动替换列表 |
| **适用场景** | 使用工具的智能体工作流 | 用户驱动的对话 |

**生产环境注意事项**：

1. **调整阈值**：实际应用中使用更大的阈值
2. **自定义摘要提示词**：根据对话类型调整提示词（头脑风暴、技术支持或辅导）
3. **向用户显示提示**：显示类似“正在总结对话……”的消息，让用户了解暂停原因
4. **保留关键信息**：确保摘要提示词能涵盖用户关心的特定领域信息

这种模式让你能够完全控制何时以及如何进行压缩，因此非常适合不使用工具运行器的对话应用。

## 局限性与注意事项 {#limitations-and-considerations}

自动上下文压缩功能虽然强大，但也存在一些重要局限性，需要了解：

### 衡量阈值 {#measuring-the-threshold}

**注意你统计的内容**：本指南通过 `usage.input_tokens` 触发压缩。启用提示词缓存后，大部分历史记录会计入 `cache_read_input_tokens`；而服务器端工具循环（网页搜索、代码执行）每轮会报告多条 `usage.iterations`。请对照工作流中的实际历史记录大小汇总相关计数器，否则触发时机可能过晚或过早。

**时机**：已安排的压缩只有在当前轮次的工具调用均得到响应后才会运行；如果一次运行以存在未响应工具调用的轮次结束，则压缩会被跳过（并发出警告）。

### 信息丢失 {#information-loss}

**权衡**：摘要本质上会丢失一些信息。Claude 善于识别要点，但仍会压缩或省略部分细节。

**在工单处理中**：
- ✅ **保留**：工单 ID、类别、优先级、团队、处理结果、进度状态
- ❌ **丢失**：完整的知识库文章文本、完整的回复草稿文本、详细的分类推理

这通常可以接受：你不需要永久保留每篇知识库文章和完整回复文本，只需要保留完成记录。

**缓解方法**：
- 使用自定义摘要提示词保留关键信息
- 对需要大量历史上下文的任务设置更高阈值
- 将任务设计为模块化结构（每个阶段基于摘要而非原始细节继续）

### 不适合使用压缩的场景 {#when-not-to-use-compaction}

以下情况应避免使用压缩：

1. **短任务**：如果任务可在 50k-100k token 内完成，压缩会带来不必要的开销
2. **需要完整审计记录的任务**：某些任务需要访问所有以前的细节
3. **高度迭代的优化任务**：每个步骤都严重依赖之前所有步骤的精确细节

### 适合使用压缩的场景 {#when-to-use-compaction}

以下场景非常适合使用压缩：

1. **顺序处理**：例如我们的工单工作流，按顺序逐项处理
2. **多阶段工作流**：每个阶段都可以先总结进度，再继续下一阶段
3. **迭代式数据处理**：分块处理大型数据集，或一次处理一个实体
4. **长时间分析任务**：对多个实体进行数据分析
5. **批量操作**：处理数百个相互独立的事项

**工单处理是非常理想的用例**，因为：
- 每张工单的工作流基本独立
- 你需要的是完成情况摘要，而非完整工具结果
- 存在自然的压缩节点（处理完几张工单后）
- 工作流具有迭代性和顺序性

## 总结 {#summary}

自动上下文压缩是一项强大功能，能让长时间运行的智能体工作流突破通常的上下文限制。在本指南中，我们通过客户服务工单处理工作流探讨了压缩。

### 后续步骤 {#next-steps}

尝试在自己的工作流中实现压缩：
1. 找出自然的压缩节点（处理完每项内容、完成每个阶段后等）
2. 如果每项内容都有明确边界，可以从较激进的阈值（5k-10k）开始
3. 使用自定义摘要提示词保留关键信息
4. 监控压缩的触发时机，并确认质量得到保留
5. 根据具体需求调整阈值

如需了解更多有效管理上下文的方法，请参阅[面向 AI 智能体的有效上下文工程](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)。
