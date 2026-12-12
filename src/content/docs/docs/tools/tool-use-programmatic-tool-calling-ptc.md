---
title: '使用 Claude API 进行程序化工具调用（PTC）'
description: '程序化工具调用（PTC）允许 Claude 在代码执行环境中编写代码，以编程方式调用工具，而不必每次调用工具都通过模型往返处理。对于多次工具调用，这可以大幅降低端到端延迟；同时，还可以让模型编写代码，在内容进入模型上下文窗口之前去除无关信息（例如，在大型且杂乱的文件中搜索关键内容），从而显著减少 token 消耗。'
lastUpdated: 2025-11-24
sidebar:
  order: 2
---

程序化工具调用（PTC）允许 Claude 在代码执行环境中编写代码，以编程方式调用工具，而不必每次调用工具都通过模型往返处理。对于多次工具调用，这可以大幅降低端到端延迟；同时，还可以让模型编写代码，在内容进入模型上下文窗口之前去除无关信息（例如，在大型且杂乱的文件中搜索关键内容），从而显著减少 token 消耗。

当面对可能无法直接修改的第三方 API 和工具时，PTC 可以让 Claude 编写能够在代码执行环境中运行的代码，从而减少上下文用量。

在本教程中，我们将使用一个用于团队费用管理的模拟 API。该 API 需要多次调用，并会返回大量结果，有助于展示程序化工具调用的优势。

## 完成本教程后，你将能够： {#by-the-end-of-this-cookbook-youll-be-able-to}

- 了解常规工具调用与程序化工具调用（PTC）之间的区别
- 编写能够利用 PTC 的智能体

## 前提条件 {#prerequisites}

开始本指南之前，请确保你具备：

**所需知识**

- Python 基础知识——熟悉 async/await、函数和基本数据结构
- 对智能体模式和工具调用有基本了解

**所需工具**

- Python 3.11 或更高版本
- Anthropic API 密钥
- Anthropic Python SDK >= 0.72

## 设置 {#setup}

首先，安装所需依赖项：

```python
# %pip install -r requirements.txt
```


注意：确保你的 .env 文件包含：

`ANTHROPIC_API_KEY=your_key_here`

加载环境变量并配置客户端。我们还会加载一个用于可视化 Claude 消息响应的辅助工具。

```python
from dotenv import load_dotenv
from utils.visualize import visualize

load_dotenv()

MODEL = "claude-sonnet-5-5"

viz = visualize(auto_show=True)
```


## 了解第三方 API {#understanding-the-third-party-api}

在 [utils/team_expense_api.py](https://github.com/anthropics/claude-cookbooks/blob/main/tool_use/utils/team_expense_api.py) 中，定义了三个函数：`get_team_members`、`get_expenses` 和 `get_custom_budget`。`get_team_members` 函数可获取指定部门所有员工的角色、级别和联系信息。`get_expenses` 函数会返回某位员工在特定季度的所有费用明细——每位员工可能有数百条记录，每条记录都包含丰富的元数据，例如收据 URL、审批链、商家详情等。`get_custom_budget` 函数用于检查某位员工是否有自定义差旅预算例外额度（否则他们适用标准的 5,000 美元季度限额）。

在此场景中，我们需要分析团队费用，找出哪些员工超出了预算。传统做法是手动获取每个人的费用报告，按类别汇总费用，与预算限额进行比较（并检查是否有自定义预算例外），最后整理成报告。我们将改为让 Claude 使用现有工具执行这项分析：获取团队数据、检索可能包含数百条丰富元数据的费用明细，并判断哪些人超出了预算。

这里的主要挑战是，每位员工可能有 100 多条费用明细，需要获取、解析并汇总；而 `get_custom_budget` 工具只有在分析费用并发现有人超出标准预算后才能调用。这形成了一个顺序依赖链，因此非常适合用来展示程序化工具调用的优势。

我们将工具定义传递给 messages API，并让 Claude 执行分析。如果你不熟悉 Claude API 的工具使用方式，请阅读[实现工具使用](https://docs.claude.com/en/docs/agents-and-tools/tool-use/implement-tool-use)文档。

```python
import json

import anthropic
from utils.team_expense_api import get_custom_budget, get_expenses, get_team_members

client = anthropic.Anthropic()

# Tool definitions for the team expense API
tools = [
    {
        "name": "get_team_members",
        "description": 'Returns a list of team members for a given department. Each team member includes their ID, name, role, level (junior, mid, senior, staff, principal), and contact information. Use this to get a list of people whose expenses you want to analyze. Available departments are: engineering, sales, and marketing.\n\nRETURN FORMAT: Returns a JSON string containing an ARRAY of team member objects (not wrapped in an outer object). Parse with json.loads() to get a list. Example: [{"id": "ENG001", "name": "Alice", ...}, {"id": "ENG002", ...}]',
        "input_schema": {
            "type": "object",
            "properties": {
                "department": {
                    "type": "string",
                    "description": "The department name. Case-insensitive.",
                }
            },
            "required": ["department"],
        },
        "input_examples": [
            {"department": "engineering"},
            {"department": "sales"},
            {"department": "marketing"},
        ],
    },
    {
        "name": "get_expenses",
        "description": "Returns all expense line items for a given employee in a specific quarter. Each expense includes extensive metadata: date, category, description, amount (in USD), currency, status (approved, pending, rejected), receipt URL, approval chain, merchant name and location, payment method, and project codes. An employee may have 20-50+ expense line items per quarter, and each line item contains substantial metadata for audit and compliance purposes. Categories include: 'travel' (flights, trains, rental cars, taxis, parking), 'lodging' (hotels, airbnb), 'meals', 'software', 'equipment', 'conference', 'office', and 'internet'. IMPORTANT: Only expenses with status='approved' should be counted toward budget limits.\n\nRETURN FORMAT: Returns a JSON string containing an ARRAY of expense objects (not wrapped in an outer object with an 'expenses' key). Parse with json.loads() to get a list directly. Example: [{\"expense_id\": \"ENG001_Q3_001\", \"amount\": 1250.50, \"category\": \"travel\", ...}, {...}]",
        "input_schema": {
            "type": "object",
            "properties": {
                "employee_id": {
                    "type": "string",
                    "description": "The unique employee identifier",
                },
                "quarter": {
                    "type": "string",
                    "description": "Quarter identifier: 'Q1', 'Q2', 'Q3', or 'Q4'",
                },
            },
            "required": ["employee_id", "quarter"],
        },
        "input_examples": [
            {"employee_id": "ENG001", "quarter": "Q3"},
            {"employee_id": "SAL002", "quarter": "Q1"},
            {"employee_id": "MKT001", "quarter": "Q4"},
        ],
    },
    {
        "name": "get_custom_budget",
        "description": 'Get the custom quarterly travel budget for a specific employee. Most employees have a standard $5,000 quarterly travel budget. However, some employees have custom budget exceptions based on their role requirements. This function checks if a specific employee has a custom budget assigned.\n\nRETURN FORMAT: Returns a JSON string containing a SINGLE OBJECT (not an array). Parse with json.loads() to get a dict. Example: {"user_id": "ENG001", "has_custom_budget": false, "travel_budget": 5000, "reason": "Standard", "currency": "USD"}',
        "input_schema": {
            "type": "object",
            "properties": {
                "user_id": {
                    "type": "string",
                    "description": "The unique employee identifier",
                }
            },
            "required": ["user_id"],
        },
        "input_examples": [
            {"user_id": "ENG001"},
            {"user_id": "SAL002"},
            {"user_id": "MKT001"},
        ],
    },
]

tool_functions = {
    "get_team_members": get_team_members,
    "get_expenses": get_expenses,
    "get_custom_budget": get_custom_budget,
}
```


## 传统工具调用（基准） {#traditional-tool-calling-baseline}

在第一个示例中，我们将使用传统工具调用来建立基准。

我们会使用初始查询调用 `messages.create` API。当模型因 `tool_use` 原因而停止时，我们就按要求执行工具，然后将工具的输出添加到消息中，再次调用模型。

```python
import time

from anthropic.types import TextBlock, ToolUseBlock
from anthropic.types.beta import (
    BetaMessageParam as MessageParam,
)
from anthropic.types.beta import (
    BetaTextBlock,
    BetaToolUseBlock,
)

messages: list[MessageParam] = []


def run_agent_without_ptc(user_message):
    """Run agent using traditional tool calling"""
    messages.append({"role": "user", "content": user_message})
    total_tokens = 0
    start_time = time.time()
    api_counter = 0

    while True:
        response = client.beta.messages.create(
            model=MODEL,
            max_tokens=4000,
            tools=tools,
            messages=messages,
            betas=["advanced-tool-use-2025-11-20"],
        )

        api_counter += 1

        # Track token usage
        total_tokens += response.usage.input_tokens + response.usage.output_tokens
        viz.capture(response)
        if response.stop_reason == "end_turn":
            # Extract the first text block from the response
            final_response = next(
                (
                    block.text
                    for block in response.content
                    if isinstance(block, (BetaTextBlock, TextBlock))
                ),
                None,
            )
            elapsed_time = time.time() - start_time
            return final_response, messages, total_tokens, elapsed_time, api_counter

        # Process tool calls
        if response.stop_reason == "tool_use":
            # First, add the assistant's response to messages
            messages.append({"role": "assistant", "content": response.content})

            # Collect all tool results
            tool_results = []

            for block in response.content:
                if isinstance(block, (BetaToolUseBlock, ToolUseBlock)):
                    tool_name = block.name
                    tool_input = block.input
                    tool_use_id = block.id

                    result = tool_functions[tool_name](**tool_input)

                    content = str(result)

                    tool_result = {
                        "type": "tool_result",
                        "tool_use_id": tool_use_id,
                        "content": content,
                    }
                    tool_results.append(tool_result)

            # Append all tool results at once after collecting them
            messages.append({"role": "user", "content": tool_results})

        else:
            print(f"\nUnexpected stop reason: {response.stop_reason}")
            elapsed_time = time.time() - start_time

            final_response = next(
                (
                    block.text
                    for block in response.content
                    if isinstance(block, (BetaTextBlock, TextBlock))
                ),
                f"Stopped with reason: {response.stop_reason}",
            )
            return final_response, messages, total_tokens, elapsed_time, api_counter
```


我们向模型发送的初始查询包含一些指导模型的说明。为简洁起见，我们要求模型每个工具只调用一次。进行更深入的调查时，模型可能需要查看多个系统或时间范围。

```python
query = "Which engineering team members exceeded their Q3 travel budget? Standard quarterly travel budget is $5,000. However, some employees have custom budget limits. For anyone who exceeded the $5,000 standard budget, check if they have a custom budget exception. If they do, use that custom limit instead to determine if they truly exceeded their budget."
```


```python
# Run the agent
result, conversation, total_tokens, elapsed_time, api_count_without_ptc = run_agent_without_ptc(
    query
)

print(f"Result: {result}")
print(f"API calls made: {api_count_without_ptc}")
print(f"Total tokens used: {total_tokens:,}")
print(f"Total time taken: {elapsed_time:.2f}s")
```


很好！我们看到 Claude 成功使用了现有工具，找出了超出差旅预算的团队成员。不过，我们也能看到，为完成这项任务消耗了大量 token。Claude 必须在上下文窗口中读取所有费用明细——每位员工可能有 100 多条记录，每条都包含丰富的元数据，例如收据 URL、审批链、商家信息等——才能解析记录、按类别汇总金额并与预算限额进行比较。

此外，传统工具调用需要多次顺序往返：先获取团队成员，再获取每个人的费用，然后为超出标准限额的人检查自定义预算。每次往返都会增加延迟，而且费用记录中的所有丰富元数据都会经过模型上下文。

接下来看看能否通过 PTC 提升性能：让 Claude 编写代码，在代码执行环境中处理这些大型数据集。

若要为工具启用 PTC，必须先为所有应允许通过代码执行调用的工具添加 `allowed_callers` 字段。

**需要考虑的要点**

- 未设置 allowed_callers 的工具默认只能由模型调用
- 为工具指定多个调用方（`["direct", "code_execution_20250825"]`），即可允许模型和代码执行环境调用该工具
- 只应为适合以编程方式或重复调用的工具启用此功能。

```python
import copy

ptc_tools = copy.deepcopy(tools)
for tool in ptc_tools:
    tool["allowed_callers"] = ["code_execution_20250825"]  # type: ignore


# Add the code execution tool
ptc_tools.append(
    {
        "type": "code_execution_20250825",  # type: ignore
        "name": "code_execution",
    }
)
```


现在，我们已经更新工具定义以允许程序化工具调用，可以使用 PTC 运行智能体了。为此，我们需要对函数做一些调整。必须使用 `beta` messages API。

1. 我们在 betas 中添加了 `"advanced-tool-use-2025-11-20"`。
2. 如果定义了 `container_id`，就会在请求中传入。只有像我们这样的有状态工作流才需要这样做；单轮工作流不需要。
3. 我们可以检查 `tool_use` 块中的 `caller` 字段，判断工具调用是由模型直接发起，还是通过程序化方式发起。

请注意，在这两种情况下，我们都会通过 Claude API 发送工具结果；但只有 `direct` 调用的结果会被模型“看到”。`code_execution_20250825` 类型的结果只会被代码执行容器看到。

```python
messages = []


def run_agent_with_ptc(user_message):
    """Run agent using PTC"""
    messages.append({"role": "user", "content": user_message})
    total_tokens = 0
    start_time = time.time()
    container_id = None
    api_counter = 0

    while True:
        # Build request with PTC beta headers
        request_params = {
            "model": MODEL,
            "max_tokens": 4000,
            "tools": ptc_tools,
            "messages": messages,
        }

        response = client.beta.messages.create(
            **request_params,
            betas=[
                "advanced-tool-use-2025-11-20",
            ],
            extra_body={"container": container_id} if container_id else None,
        )
        viz.capture(response)
        api_counter += 1

        # Track container for stateful execution
        if hasattr(response, "container") and response.container:
            container_id = response.container.id
            print(f"\n[Container] ID: {container_id}")
            if hasattr(response.container, "expires_at"):
                # If the container has expired, we would need to restart our workflow. In our case, it completes before expiration.
                print(f"[Container] Expires at: {response.container.expires_at}")

        # Track token usage
        total_tokens += response.usage.input_tokens + response.usage.output_tokens

        if response.stop_reason == "end_turn":
            # Extract the first text block from the response
            final_response = next(
                (block.text for block in response.content if isinstance(block, BetaTextBlock)),
                None,
            )
            elapsed_time = time.time() - start_time
            return final_response, messages, total_tokens, elapsed_time, api_counter

        # As before, we process tool calls
        if response.stop_reason == "tool_use":
            # First, add the assistant's response to messages
            messages.append({"role": "assistant", "content": response.content})

            # Collect all tool results
            tool_results = []

            for block in response.content:
                if isinstance(block, BetaToolUseBlock):
                    tool_name = block.name
                    tool_input = block.input
                    tool_use_id = block.id

                    # We can use caller type to understand how the tool was invoked
                    caller_type = block.caller["type"]  # type: ignore

                    if caller_type == "code_execution_20250825":
                        print(f"[PTC] Tool called from code execution environment: {tool_name}")

                    elif caller_type == "direct":
                        print(f"[Direct] Tool called by model: {tool_name}")

                    result = tool_functions[tool_name](**tool_input)

                    # Format result as proper content for the API
                    if isinstance(result, list) and result and isinstance(result[0], str):
                        content = "\n".join(result)
                    elif isinstance(result, (dict, list)):
                        content = json.dumps(result)
                    else:
                        content = str(result)

                    tool_results.append(
                        {
                            "type": "tool_result",
                            "tool_use_id": tool_use_id,
                            "content": content,
                        }
                    )

            messages.append({"role": "user", "content": tool_results})

        else:
            print(f"\nUnexpected stop reason: {response.stop_reason}")
            elapsed_time = time.time() - start_time

            final_response = next(
                (block.text for block in response.content if isinstance(block, BetaTextBlock)),
                f"Stopped with reason: {response.stop_reason}",
            )
            return final_response, messages, total_tokens, elapsed_time, api_counter
```


```python
# Run the PTC agent
result_ptc, conversation_ptc, total_tokens_ptc, elapsed_time_ptc, api_count_with_ptc = (
    run_agent_with_ptc(query)
)
```


```python
print(f"\n{'=' * 60}")
print(f"Result: {result_ptc}")
print(f"\n{'=' * 60}")
print("Performance Metrics:")
print(
    f"  Total API calls to Claude: {len([m for m in conversation_ptc if m['role'] == 'assistant'])}"
)
print(f"  Total tokens used: {total_tokens_ptc:,}")
print(f"  Total time taken: {elapsed_time_ptc:.2f}s")
```


## 性能比较 {#performance-comparison}

下面比较传统工具调用与 PTC 的性能：

**关于 API 调用次数的说明：**你可能会注意到，在这个示例中，PTC 需要更多 API 调用。这是因为 PTC 会编写更有结构、遵循最佳实践的顺序代码，例如将获取费用与检查预算的步骤分开。传统工具调用有时可以在一轮中批量执行操作，但代价是需要将所有原始数据发送到模型上下文中。PTC 在 token 效率方面的收益远超少量增加的往返开销，尤其是在处理包含丰富元数据的大型数据集时。

```python
import pandas as pd

# Create comparison dataframe
comparison_data = {
    "Metric": [
        "API Calls",
        "Total Tokens",
        "Elapsed Time (s)",
        "Token Reduction",
        "Time Reduction",
    ],
    "Traditional": [
        api_count_without_ptc,
        f"{total_tokens:,}",
        f"{elapsed_time:.2f}",
        "-",
        "-",
    ],
    "PTC": [
        api_count_with_ptc,
        f"{total_tokens_ptc:,}",
        f"{elapsed_time_ptc:.2f}",
        f"{((total_tokens - total_tokens_ptc) / total_tokens * 100):.1f}%",
        f"{((elapsed_time - elapsed_time_ptc) / elapsed_time * 100):.1f}%",
    ],
}

df = pd.DataFrame(comparison_data)
print(df.to_string(index=False))
```


## 主要结论 {#key-takeaways}

在这个示例中，PTC 通过以下三项核心能力显著提升了性能：

### 1. 解析大型数据时保留上下文 {#1-context-preservation-through-large-data-parsing}

这是我们的工作流中展示的主要优势。Claude 编写代码，在代码执行环境中获取并处理数百条费用明细。通过以编程方式处理这些数据，Claude 解析 JSON、按状态筛选、按类别汇总金额，并与预算限额进行比较——整个过程中都无需将原始费用数据和元数据传入模型的上下文窗口。因此，**token 用量大幅减少**。

### 2. 优化顺序依赖 {#2-sequential-dependency-optimization}

该 API 存在顺序依赖：只有在分析费用并找出超出标准 5,000 美元预算的员工之后，才能调用 `get_custom_budget(user_id)`。传统工具调用需要多次往返——获取团队成员、获取每个人的费用、找出超预算的员工，然后逐一检查他们的自定义预算。使用 PTC 时，Claude 会编写代码，在代码执行环境中协调整个工作流，通过循环进行程序化工具调用，并在多次调用之间保留状态。这样一来，原本需要多次顺序 API 往返的流程，就转变为调用次数更少、编排更智能的流程。

### 3. 在代码执行环境中处理计算逻辑 {#3-computational-logic-in-code-execution}

Claude 不再需要在模型中记忆并加总数十笔带有复杂元数据的费用，而是将算术和汇总逻辑交给 Python 代码处理。这降低了模型的认知负担，确保计算精确，同时也让无关元数据（例如收据 URL 和商家位置）完全不进入模型上下文。

---

## 何时使用 PTC {#when-to-use-ptc}

在以下情况下，PTC 尤其有用：

- **处理需要筛选、解析或汇总的大型且包含丰富元数据的数据集**（例如本例中的费用分析，其中包含收据 URL、审批链、商家详情等）
- **存在顺序依赖**，即一次工具调用依赖于先前调用的结果（例如仅为超出标准限额的员工检查自定义预算）
- **需要按顺序或通过循环多次调用工具**（例如检查每位团队成员的费用和预算）
- **计算逻辑**可以减少需要传入模型上下文的内容
- **工具适合在无需人工监督的情况下进行程序化或重复调用**

## 结论 {#conclusion}

我们的团队费用分析展示了 PTC 的优势：**处理包含丰富元数据的大型数据集时，可大幅减少上下文消耗**；并且**可以优化存在顺序依赖的工作流**。通过让 Claude 编写代码来协调工具调用并以编程方式处理结果，我们在保持准确性和洞察质量的同时，大幅节省了 token。

对于涉及丰富元数据批量处理、带依赖关系的重复工具调用，或原始工具输出可能会挤占模型上下文的工作流，PTC 尤其有价值。

## 后续步骤 {#next-steps}

尝试将这种模式应用到你自己的使用场景：

- 通过顺序查询执行金融数据分析和报告
- 根据初始扫描结果开展涉及多个实体的健康检查
- 处理带有元数据的大型文件（解析 CSV、JSON、XML）
- 汇总数据库查询结果并执行后续查询
- 根据初始结果中的条件逻辑执行批量 API 操作
