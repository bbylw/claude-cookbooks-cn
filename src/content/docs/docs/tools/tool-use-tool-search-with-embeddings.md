---
title: '使用嵌入向量进行工具搜索：将 Claude 扩展到数千种工具'
description: '使用数十种专用工具构建 Claude 应用，很快就会遇到瓶颈：预先提供所有工具定义会占用上下文窗口、增加延迟和成本，也会让 Claude 更难找到合适的工具。工具数量超过约 100 种后，这种方式就不切实际了。'
lastUpdated: 2025-11-24
sidebar:
  order: 3
---

使用数十种专用工具构建 Claude 应用，很快就会遇到瓶颈：预先提供所有工具定义会占用上下文窗口、增加延迟和成本，也会让 Claude 更难找到合适的工具。工具数量超过约 100 种后，这种方式就不切实际了。

语义工具搜索将工具视为可发现的资源，从而解决这一问题。你无需预先加载数百个工具定义，只需为 Claude 提供一个 `tool_search` 工具，让它按需返回相关能力。这样既能将上下文用量减少 90% 以上，也能让应用扩展到数千种工具。

**完成本教程后，你将能够：**
- 实现客户端工具搜索，将 Claude 应用从数十种工具扩展到数千种
- 使用语义嵌入向量，根据任务上下文动态发现相关工具
- 将这一模式应用于特定领域的工具库（API、数据库、内部系统）

管理大型工具生态系统、且对上下文效率要求很高的团队已在生产环境中使用这一模式。为便于说明，我们会使用一小组工具进行演示；同样的方法也能轻松扩展到包含数百或数千种工具的工具库。

## 前置条件 {#prerequisites}

开始本指南前，请确保你具备以下条件：

**必备知识**
- Python 基础知识——熟悉函数、字典和基本数据结构
- 了解 Claude 工具调用的基本概念——建议先阅读[工具使用指南](https://docs.anthropic.com/en/docs/build-with-claude/tool-use)

**必备工具**
- Python 3.11 或更高版本
- Anthropic API 密钥（[在此获取](https://docs.anthropic.com/claude/reference/getting-started-with-the-api)）

## 设置 {#setup}

首先，安装所需依赖：

```python
# Note: we use -q to avoid printing too much to stdout
# Use --only-binary to avoid build issues with pythran
%pip install --only-binary :all: -q anthropic sentence-transformers numpy python-dotenv
```


确保你的 `.env` 文件包含：

```
ANTHROPIC_API_KEY=your_key_here
```

加载环境变量并配置客户端：

```python
import json
import random
from datetime import datetime, timedelta
from typing import Any

import anthropic
import numpy as np
from dotenv import load_dotenv
from sentence_transformers import SentenceTransformer

# Load environment variables from .env file
load_dotenv()

# Define model constant for easy updates
MODEL = "claude-sonnet-5-5"

# Initialize Claude client (API key loaded from environment)
claude_client = anthropic.Anthropic()

# Load the SentenceTransformer model
# all-MiniLM-L6-v2 is a lightweight model with 384 dimensional embeddings
# It will be downloaded from HuggingFace on first use
print("Loading SentenceTransformer model...")
embedding_model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")

print("✓ Clients initialized successfully")
```


## 定义工具库 {#define-tool-library}

在实现语义搜索之前，我们需要一些可供搜索的工具。我们将创建一个包含 8 种工具的工具库，分为天气和金融两个类别。

在生产应用中，你可能需要管理数百或数千种工具，涵盖内部 API、数据库操作或第三方集成。语义搜索方法无需修改即可扩展到这些大型工具库——这里使用较小的工具集，只是为了让演示更清晰。

```python
# Define our tool library with 2 domains
TOOL_LIBRARY = [
    # Weather Tools
    {
        "name": "get_weather",
        "description": "Get the current weather in a given location",
        "input_schema": {
            "type": "object",
            "properties": {
                "location": {
                    "type": "string",
                    "description": "The city and state, e.g. San Francisco, CA",
                },
                "unit": {
                    "type": "string",
                    "enum": ["celsius", "fahrenheit"],
                    "description": "The unit of temperature",
                },
            },
            "required": ["location"],
        },
    },
    {
        "name": "get_forecast",
        "description": "Get the weather forecast for multiple days ahead",
        "input_schema": {
            "type": "object",
            "properties": {
                "location": {
                    "type": "string",
                    "description": "The city and state",
                },
                "days": {
                    "type": "number",
                    "description": "Number of days to forecast (1-10)",
                },
            },
            "required": ["location", "days"],
        },
    },
    {
        "name": "get_timezone",
        "description": "Get the current timezone and time for a location",
        "input_schema": {
            "type": "object",
            "properties": {
                "location": {
                    "type": "string",
                    "description": "City name or timezone identifier",
                }
            },
            "required": ["location"],
        },
    },
    {
        "name": "get_air_quality",
        "description": "Get current air quality index and pollutant levels for a location",
        "input_schema": {
            "type": "object",
            "properties": {
                "location": {
                    "type": "string",
                    "description": "City name or coordinates",
                }
            },
            "required": ["location"],
        },
    },
    # Finance Tools
    {
        "name": "get_stock_price",
        "description": "Get the current stock price and market data for a given ticker symbol",
        "input_schema": {
            "type": "object",
            "properties": {
                "ticker": {
                    "type": "string",
                    "description": "Stock ticker symbol (e.g., AAPL, GOOGL)",
                },
                "include_history": {
                    "type": "boolean",
                    "description": "Include historical data",
                },
            },
            "required": ["ticker"],
        },
    },
    {
        "name": "convert_currency",
        "description": "Convert an amount from one currency to another using current exchange rates",
        "input_schema": {
            "type": "object",
            "properties": {
                "amount": {
                    "type": "number",
                    "description": "Amount to convert",
                },
                "from_currency": {
                    "type": "string",
                    "description": "Source currency code (e.g., USD)",
                },
                "to_currency": {
                    "type": "string",
                    "description": "Target currency code (e.g., EUR)",
                },
            },
            "required": ["amount", "from_currency", "to_currency"],
        },
    },
    {
        "name": "calculate_compound_interest",
        "description": "Calculate compound interest for investments over time",
        "input_schema": {
            "type": "object",
            "properties": {
                "principal": {
                    "type": "number",
                    "description": "Initial investment amount",
                },
                "rate": {
                    "type": "number",
                    "description": "Annual interest rate (as percentage)",
                },
                "years": {"type": "number", "description": "Number of years"},
                "frequency": {
                    "type": "string",
                    "enum": ["daily", "monthly", "quarterly", "annually"],
                    "description": "Compounding frequency",
                },
            },
            "required": ["principal", "rate", "years"],
        },
    },
    {
        "name": "get_market_news",
        "description": "Get recent financial news and market updates for a specific company or sector",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Company name, ticker symbol, or sector",
                },
                "limit": {
                    "type": "number",
                    "description": "Maximum number of news articles to return",
                },
            },
            "required": ["query"],
        },
    },
]

print(f"✓ Defined {len(TOOL_LIBRARY)} tools in the library")
```


## 创建工具嵌入向量 {#create-tool-embeddings}

语义搜索通过比较文本的*含义*来进行搜索，而不只是查找关键词。要实现这一点，我们需要将每个工具定义转换为一个能体现其语义含义的**嵌入向量**。

由于工具定义是包含名称、描述和参数的结构化 JSON 对象，我们首先将每个工具转换为便于阅读的文本表示，然后使用 SentenceTransformer 的 `all-MiniLM-L6-v2` 模型生成嵌入向量。

我们选择这个模型，是因为它：
- **轻量且快速**（只有 384 维，而较大的模型有 768 维或更多）
- **可在本地运行**，无需 API 调用
- **足以用于工具搜索**（你也可以尝试更大的模型以提高准确率）

首先，创建一个将工具定义转换为可搜索文本的函数：

```python
def tool_to_text(tool: dict[str, Any]) -> str:
    """
    Convert a tool definition into a text representation for embedding.
    Combines the tool name, description, and parameter information.
    """
    text_parts = [
        f"Tool: {tool['name']}",
        f"Description: {tool['description']}",
    ]

    # Add parameter information
    if "input_schema" in tool and "properties" in tool["input_schema"]:
        params = tool["input_schema"]["properties"]
        param_descriptions = []
        for param_name, param_info in params.items():
            param_desc = param_info.get("description", "")
            param_type = param_info.get("type", "")
            param_descriptions.append(f"{param_name} ({param_type}): {param_desc}")

        if param_descriptions:
            text_parts.append("Parameters: " + ", ".join(param_descriptions))

    return "\n".join(text_parts)


# Test with one tool
sample_text = tool_to_text(TOOL_LIBRARY[0])
print("Sample tool text representation:")
print(sample_text)
```


现在，为所有工具创建嵌入向量：

```python
# Create embeddings for all tools
print("Creating embeddings for all tools...")

tool_texts = [tool_to_text(tool) for tool in TOOL_LIBRARY]

# Embed all tools at once using SentenceTransformer
# The model returns normalized embeddings by default
tool_embeddings = embedding_model.encode(tool_texts, convert_to_numpy=True)

print(f"✓ Created embeddings with shape: {tool_embeddings.shape}")
print(f"  - {tool_embeddings.shape[0]} tools")
print(f"  - {tool_embeddings.shape[1]} dimensions per embedding")
```


## 实现工具搜索 {#implement-tool-search}

将工具转换为向量后，我们就可以实现语义搜索了。如果两段文本的含义相近，它们的嵌入向量在向量空间中的距离也会很近。我们使用**余弦相似度**来衡量这种“接近程度”。

搜索流程如下：
1. **嵌入查询**：将 Claude 的自然语言搜索请求转换到与工具相同的向量空间
2. **计算相似度**：计算查询向量与每个工具向量之间的余弦相似度
3. **排序并返回**：按相似度分数对工具排序，并返回排名靠前的 N 个匹配项

使用语义搜索后，Claude 可以通过“我需要查询天气”或“计算投资回报”这样的自然语言来搜索，而不必精确输入工具名称。

现在，实现搜索函数，并使用一个示例查询进行测试：

```python
def search_tools(query: str, top_k: int = 5) -> list[dict[str, Any]]:
    """
    Search for tools using semantic similarity.

    Args:
        query: Natural language description of what tool is needed
        top_k: Number of top tools to return

    Returns:
        List of tool definitions most relevant to the query
    """
    # Embed the query using SentenceTransformer
    query_embedding = embedding_model.encode(query, convert_to_numpy=True)

    # Calculate cosine similarity using dot product
    # SentenceTransformer returns normalized embeddings, so dot product = cosine similarity
    similarities = np.dot(tool_embeddings, query_embedding)

    # Get top k indices
    top_indices = np.argsort(similarities)[-top_k:][::-1]

    # Return the corresponding tools with their scores
    results = []
    for idx in top_indices:
        results.append({"tool": TOOL_LIBRARY[idx], "similarity_score": float(similarities[idx])})

    return results


# Test the search function
test_query = "I need to check the weather"
test_results = search_tools(test_query, top_k=3)

print(f"Search query: '{test_query}'\n")
print("Top 3 matching tools:")
for i, result in enumerate(test_results, 1):
    tool_name = result["tool"]["name"]
    score = result["similarity_score"]
    print(f"{i}. {tool_name} (similarity: {score:.3f})")
```


## 定义 tool_search 工具 {#define-the-tool_search-tool}

接下来，我们将实现一个**元工具**，让 Claude 能够按需发现其他工具。当 Claude 需要某项自身不具备的能力时，它会使用 `tool_search` 工具搜索，接收结果中的工具定义，然后立即使用这些新发现的工具。

一开始，我们只向 Claude 提供这个工具：

```python
# The tool_search tool definition
TOOL_SEARCH_DEFINITION = {
    "name": "tool_search",
    "description": "Search for available tools that can help with a task. Returns tool definitions for matching tools. Use this when you need a tool but don't have it available yet.",
    "input_schema": {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "Natural language description of what kind of tool you need (e.g., 'weather information', 'currency conversion', 'stock prices')",
            },
            "top_k": {
                "type": "number",
                "description": "Number of tools to return (default: 5)",
            },
        },
        "required": ["query"],
    },
}

print("✓ Tool search definition created")
```


现在，实现用于处理 Claude 发出的 `tool_search` 调用并返回已发现工具的处理程序：

```python
def handle_tool_search(query: str, top_k: int = 5) -> list[dict[str, Any]]:
    """
    Handle a tool_search invocation and return tool references.

    Returns a list of tool_reference content blocks for discovered tools.
    """
    # Search for relevant tools
    results = search_tools(query, top_k=top_k)

    # Create tool_reference objects instead of full definitions
    tool_references = [
        {"type": "tool_reference", "tool_name": result["tool"]["name"]} for result in results
    ]

    print(f"\n🔍 Tool search: '{query}'")
    print(f"   Found {len(tool_references)} tools:")
    for i, result in enumerate(results, 1):
        print(f"   {i}. {result['tool']['name']} (similarity: {result['similarity_score']:.3f})")

    return tool_references


# Test the handler
test_result = handle_tool_search("stock market data", top_k=3)
print(f"\nReturned {len(test_result)} tool references:")
for ref in test_result:
    print(f"  {ref}")
```


## 模拟工具执行 {#mock-tool-execution}

在本演示中，我们将为工具执行创建模拟响应。在实际应用中，这些操作会调用真实的 API 或服务：

```python
def mock_tool_execution(tool_name: str, tool_input: dict[str, Any]) -> str:
    """
    Generate realistic mock responses for tool executions.

    Args:
        tool_name: Name of the tool being executed
        tool_input: Input parameters for the tool

    Returns:
        Mock response string appropriate for the tool
    """
    # Weather tools
    if tool_name == "get_weather":
        location = tool_input.get("location", "Unknown")
        unit = tool_input.get("unit", "fahrenheit")
        temp = random.randint(15, 30) if unit == "celsius" else random.randint(60, 85)
        conditions = random.choice(["sunny", "partly cloudy", "cloudy", "rainy"])
        return json.dumps(
            {
                "location": location,
                "temperature": temp,
                "unit": unit,
                "conditions": conditions,
                "humidity": random.randint(40, 80),
                "wind_speed": random.randint(5, 20),
            }
        )

    elif tool_name == "get_forecast":
        location = tool_input.get("location", "Unknown")
        days = int(tool_input.get("days", 5))
        forecast = []
        for i in range(days):
            date = (datetime.now() + timedelta(days=i)).strftime("%Y-%m-%d")
            forecast.append(
                {
                    "date": date,
                    "high": random.randint(20, 30),
                    "low": random.randint(10, 20),
                    "conditions": random.choice(["sunny", "cloudy", "rainy", "partly cloudy"]),
                }
            )
        return json.dumps({"location": location, "forecast": forecast})

    elif tool_name == "get_timezone":
        location = tool_input.get("location", "Unknown")
        return json.dumps(
            {
                "location": location,
                "timezone": "UTC+9",
                "current_time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "utc_offset": "+09:00",
            }
        )

    elif tool_name == "get_air_quality":
        location = tool_input.get("location", "Unknown")
        aqi = random.randint(20, 150)
        categories = {
            (0, 50): "Good",
            (51, 100): "Moderate",
            (101, 150): "Unhealthy for Sensitive Groups",
        }
        category = next(cat for (low, high), cat in categories.items() if low <= aqi <= high)
        return json.dumps(
            {
                "location": location,
                "aqi": aqi,
                "category": category,
                "pollutants": {
                    "pm25": random.randint(5, 50),
                    "pm10": random.randint(10, 100),
                    "o3": random.randint(20, 80),
                },
            }
        )

    # Finance tools
    elif tool_name == "get_stock_price":
        ticker = tool_input.get("ticker", "UNKNOWN")
        return json.dumps(
            {
                "ticker": ticker,
                "price": round(random.uniform(100, 500), 2),
                "change": round(random.uniform(-5, 5), 2),
                "change_percent": round(random.uniform(-2, 2), 2),
                "volume": random.randint(1000000, 10000000),
                "market_cap": f"${random.randint(100, 1000)}B",
            }
        )

    elif tool_name == "convert_currency":
        amount = tool_input.get("amount", 0)
        from_currency = tool_input.get("from_currency", "USD")
        to_currency = tool_input.get("to_currency", "EUR")
        # Mock exchange rate
        rate = random.uniform(0.8, 1.2)
        converted = round(amount * rate, 2)
        return json.dumps(
            {
                "original_amount": amount,
                "from_currency": from_currency,
                "to_currency": to_currency,
                "exchange_rate": round(rate, 4),
                "converted_amount": converted,
            }
        )

    elif tool_name == "calculate_compound_interest":
        principal = tool_input.get("principal", 0)
        rate = tool_input.get("rate", 0)
        years = tool_input.get("years", 0)
        frequency = tool_input.get("frequency", "monthly")

        # Calculate compound interest
        n_map = {"daily": 365, "monthly": 12, "quarterly": 4, "annually": 1}
        n = n_map.get(frequency, 12)
        final_amount = principal * (1 + rate / 100 / n) ** (n * years)
        interest_earned = final_amount - principal

        return json.dumps(
            {
                "principal": principal,
                "rate": rate,
                "years": years,
                "compounding_frequency": frequency,
                "final_amount": round(final_amount, 2),
                "interest_earned": round(interest_earned, 2),
            }
        )

    elif tool_name == "get_market_news":
        query = tool_input.get("query", "")
        limit = tool_input.get("limit", 5)
        news = []
        for i in range(min(limit, 5)):
            news.append(
                {
                    "title": f"{query} - News Article {i + 1}",
                    "source": random.choice(
                        [
                            "Bloomberg",
                            "Reuters",
                            "Financial Times",
                            "Wall Street Journal",
                        ]
                    ),
                    "published": (datetime.now() - timedelta(hours=random.randint(1, 24))).strftime(
                        "%Y-%m-%d %H:%M"
                    ),
                    "summary": f"Latest developments regarding {query}...",
                }
            )
        return json.dumps({"query": query, "articles": news, "count": len(news)})

    # Default fallback
    else:
        return json.dumps(
            {
                "status": "executed",
                "tool": tool_name,
                "message": f"Tool {tool_name} executed successfully with input: {json.dumps(tool_input)}",
            }
        )


print("✓ Mock tool execution function created")
```


## 实现对话循环 {#implement-conversation-loop}

现在，把所有内容整合起来！我们将创建一个对话循环，处理完整的工具搜索工作流程。

**对话流程：**
1. Claude 起初只能使用 `tool_search` 工具
2. 当 Claude 调用 `tool_search` 时，我们执行语义搜索，并返回匹配工具的定义
3. Claude 随后可以立即使用已发现的工具
4. 当 Claude 调用已发现的工具时，我们执行该工具（本演示中使用模拟响应）
5. 循环持续进行，直到 Claude 给出最终答案

```python
def run_tool_search_conversation(user_message: str, max_turns: int = 5) -> None:
    """
    Run a conversation with Claude using the tool search pattern.

    Args:
        user_message: The initial user message
        max_turns: Maximum number of conversation turns
    """
    print(f"\n{'=' * 80}")
    print(f"USER: {user_message}")
    print(f"{'=' * 80}\n")

    # Initialize conversation with only tool_search available
    messages = [{"role": "user", "content": user_message}]

    for turn in range(max_turns):
        print(f"\n--- Turn {turn + 1} ---")

        # Call Claude with current message history
        response = claude_client.messages.create(
            model=MODEL,
            max_tokens=1024,
            tools=TOOL_LIBRARY + [TOOL_SEARCH_DEFINITION],
            messages=messages,
            # IMPORTANT: This beta header enables tool definitions in tool results
            extra_headers={"anthropic-beta": "advanced-tool-use-2025-11-20"},
        )

        # Add assistant's response to messages
        messages.append({"role": "assistant", "content": response.content})

        # Check if we're done
        if response.stop_reason == "end_turn":
            print("\n✓ Conversation complete\n")
            # Print final response
            for block in response.content:
                if block.type == "text":
                    print(f"ASSISTANT: {block.text}")
            break

        # Handle tool uses
        if response.stop_reason == "tool_use":
            tool_results = []

            for block in response.content:
                if block.type == "text":
                    print(f"\nASSISTANT: {block.text}")

                elif block.type == "tool_use":
                    tool_name = block.name
                    tool_input = block.input
                    tool_use_id = block.id

                    print(f"\n🔧 Tool invocation: {tool_name}")
                    print(f"   Input: {json.dumps(tool_input, indent=2)}")

                    if tool_name == "tool_search":
                        # Handle tool search
                        query = tool_input["query"]
                        top_k = tool_input.get("top_k", 5)

                        # Get tool references
                        tool_references = handle_tool_search(query, top_k)

                        # Create tool result with tool_reference content blocks
                        tool_results.append(
                            {
                                "type": "tool_result",
                                "tool_use_id": tool_use_id,
                                "content": tool_references,
                            }
                        )
                    else:
                        # Execute the discovered tool with mock data
                        mock_result = mock_tool_execution(tool_name, tool_input)

                        # Print a preview of the result
                        if len(mock_result) > 150:
                            print(f"   ✅ Mock result: {mock_result[:150]}...")
                        else:
                            print(f"   ✅ Mock result: {mock_result}")

                        tool_results.append(
                            {
                                "type": "tool_result",
                                "tool_use_id": tool_use_id,
                                "content": mock_result,
                            }
                        )

            # Add tool results to messages
            if tool_results:
                messages.append({"role": "user", "content": tool_results})
        else:
            print(f"\nUnexpected stop reason: {response.stop_reason}")
            break

    print(f"\n{'=' * 80}\n")


print("✓ Conversation loop implemented")
```


## 示例 1：天气查询 {#example-1-weather-query}

我们先用一个简单的天气问题进行测试。Claude 应该会：
1. 调用 `tool_search` 查找天气工具
2. 在结果中接收天气工具的定义
3. 使用一个已发现的工具

```python
run_tool_search_conversation("What's the weather like in Tokyo?")
```


## 示例 2：金融查询 {#example-2-finance-query}

接下来，尝试一个需要发现并使用金融工具的金融计算查询：

```python
run_tool_search_conversation(
    "If I invest $10,000 at 5% annual interest for 10 years with monthly compounding, how much will I have?"
)
```


## 总结 {#conclusion}

在本教程中，我们实现了一个客户端工具搜索系统，让 Claude 能够高效地使用大型工具库。我们介绍了：

- **语义工具发现**：使用嵌入向量将自然语言查询与相关工具匹配，让 Claude 无需预先查看所有可用工具，就能找到合适的能力
- **动态加载工具**：利用 Claude 的工具搜索功能，在工具结果中返回工具定义，让 Claude 在对话过程中发现并立即使用新工具
- **优化上下文**：将初始上下文从数千个 token（19 种以上工具定义）缩减到仅包含一个 `tool_search` 定义，从而减少 90% 以上的上下文用量

### 将此方法应用于你的项目 {#applying-this-to-your-projects}

遇到以下情况时，可以考虑使用工具搜索：
- 你有**超过 20 种专用工具**，上下文用量开始成为问题
- 工具库**会随着时间不断增长**，手动整理变得不切实际
- 你需要支持包含数百个端点的**特定领域 API**（数据库操作、内部微服务、第三方集成）
- **优化成本和延迟**是应用的优先事项

### 后续步骤 {#next-steps}

你可以进一步完善这一实现：

1. **持久化嵌入向量**：将嵌入向量缓存到磁盘，避免每个会话都重新计算，从而缩短启动时间
2. **提高搜索质量**：尝试不同的嵌入模型（例如更大的模型 `all-mpnet-base-v2`），或实现结合语义匹配与关键词匹配（BM25）的混合搜索
3. **扩展到更大的工具库**：使用数百或数千种工具进行测试，了解这种模式在生产规模下的表现
4. **添加工具元数据**：在搜索排序中纳入使用统计、成本信息或可靠性评分
5. **实现缓存**：缓存常用的工具定义，减少重复搜索

### 延伸阅读 {#further-reading}

- [Claude 工具使用指南](https://docs.anthropic.com/en/docs/build-with-claude/tool-use)——使用工具构建应用的完整指南
- [SentenceTransformers 文档](https://www.sbert.net/)——了解更多有关嵌入模型和语义搜索的信息
- [工具搜索工具文档](https://docs.anthropic.com/en/docs/build-with-claude/tool-use#tool-search)——工具搜索模式的官方文档
