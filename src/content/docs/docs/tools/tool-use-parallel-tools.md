---
title: '使用批处理工具鼓励并行调用工具'
description: '默认情况下，Claude 可以在单个助手轮次中调用多个工具（除非设置了 disable_parallel_tool_use，否则并行工具调用处于启用状态），而且当前模型通常会在请求明显需要多个工具时自行这样做。不过，在某些提示下，模型仍可能选择逐个调用工具，导致每次调用都多耗费一次往返。一种明确启用批处理的方法是使用“…'
lastUpdated: 2025-03-05
sidebar:
  order: 9
---

默认情况下，Claude 可以在单个助手轮次中调用多个工具（除非设置了 `disable_parallel_tool_use`，否则并行工具调用处于启用状态），而且当前模型通常会在请求明显需要多个工具时自行这样做。不过，在某些提示下，模型仍可能选择逐个调用工具，导致每次调用都多耗费一次往返。一种明确启用批处理的方法是使用“批处理工具”：一种元工具，其唯一作用是封装对其他工具的多次调用，然后由你的代码拆解并一并执行。

本笔记本先展示普通的多工具调用场景，以及一个用于回应某轮中每个 `tool_use` 区块的循环，随后再加入批处理工具供你比较。请将批处理工具视为一种可选模式：如果模型已经在一轮中返回了你需要的所有调用（就像下面记录的运行结果一样），你就不需要它。

```python
from anthropic import Anthropic

client = Anthropic()
MODEL_NAME = "claude-sonnet-5-5"
```


## 使用多个工具调用执行查询 {#performing-a-query-with-multiple-tool-calls}

回顾一下，默认行为是允许 Claude 并行调用工具。结合默认的 `tool_choice`（即 `auto`），这意味着 Claude 可以调用指定的任意工具，也可以在单个助手轮次中调用多个工具。

我们来为 Claude 设置 `get_weather` 和 `get_time` 工具。

```python
def get_weather(location):
    # Pretend to get the weather, and just return a fixed value.
    return f"The weather in {location} is 72 degrees and sunny."


def get_time(location):
    # Pretend to get the time, and just return a fixed value.
    return f"The time in {location} is 12:32 PM."


weather_tool = {
    "name": "get_weather",
    "description": "Gets the weather for in a given location",
    "input_schema": {
        "type": "object",
        "properties": {
            "location": {
                "type": "string",
                "description": "The city and state, e.g. San Francisco, CA",
            },
        },
        "required": ["location"],
    },
}

time_tool = {
    "name": "get_time",
    "description": "Gets the time in a given location",
    "input_schema": {
        "type": "object",
        "properties": {
            "location": {
                "type": "string",
                "description": "The city and state, e.g. San Francisco, CA",
            },
        },
        "required": ["location"],
    },
}


def process_tool_call(tool_name, tool_input):
    if tool_name == "get_weather":
        return get_weather(tool_input["location"])
    elif tool_name == "get_time":
        return get_time(tool_input["location"])
    else:
        raise ValueError(f"Unexpected tool name: {tool_name}")
```


接下来，为 Claude 提供这些工具并执行查询。

```python
def make_query_and_print_result(messages, tools=None):
    response = client.messages.create(
        model=MODEL_NAME,
        messages=messages,
        max_tokens=1000,
        tool_choice={"type": "auto"},
        tools=tools or [weather_tool, time_tool],
    )

    for block in response.content:
        match block.type:
            case "text":
                print(block.text)
            case "tool_use":
                print(f"Tool: {block.name}({block.input})")
            case "thinking" | "redacted_thinking":
                pass  # the model may emit a leading thinking block; nothing to print
            case _:
                raise ValueError(f"Unexpected block type: {block.type}")

    return response


MESSAGES = [{"role": "user", "content": "What's the weather and time in San Francisco?"}]

response = make_query_and_print_result(MESSAGES)
```


在记录的运行中，Claude 在同一轮中请求了两个工具；这在当前模型中很常见。对于其他提示或模型，你可能会先收到一次调用，等你返回第一个结果后才收到第二次调用，因此要多耗费一次往返。

无论哪种情况，正确的客户端模式都相同：在同一条用户消息中，为该轮的**每个** `tool_use` 区块提供对应的 `tool_result`，然后继续。

```python
# Answer every tool_use block in the turn (there may be one or several)
tool_calls = [block for block in response.content if block.type == "tool_use"]

MESSAGES.append({"role": "assistant", "content": response.content})
MESSAGES.append(
    {
        "role": "user",
        "content": [
            {
                "type": "tool_result",
                "tool_use_id": tool_call.id,
                "content": process_tool_call(tool_call.name, tool_call.input),
            }
            for tool_call in tool_calls
        ],
    }
)

response = make_query_and_print_result(MESSAGES)
```


两个结果一并返回后，Claude 会在一次后续回复中作答。如果你的运行中工具调用是逐个发出的，那么你就多付出了一次请求/响应周期；下面的批处理工具正是为了避免这种顺序“来回交互”而设计的。

## 引入批处理工具 {#introducing-a-batch-tool}

我们来引入一个 `batch_tool`，让 Claude 有机会用它将多次工具调用合并为一次。

```python
import json

batch_tool = {
    "name": "batch_tool",
    "description": "Invoke multiple other tool calls simultaneously",
    "input_schema": {
        "type": "object",
        "properties": {
            "invocations": {
                "type": "array",
                "description": "The tool calls to invoke",
                "items": {
                    "types": "object",
                    "properties": {
                        "name": {
                            "types": "string",
                            "description": "The name of the tool to invoke",
                        },
                        "arguments": {
                            "types": "string",
                            "description": "The arguments to the tool",
                        },
                    },
                    "required": ["name", "arguments"],
                },
            }
        },
        "required": ["invocations"],
    },
}


def process_tool_with_maybe_batch(tool_name, tool_input):
    if tool_name == "batch_tool":
        results = []
        for invocation in tool_input["invocations"]:
            results.append(
                process_tool_call(invocation["name"], json.loads(invocation["arguments"]))
            )
        return "\n".join(results)
    else:
        return process_tool_call(tool_name, tool_input)
```


现在，我们尝试在提供现有的天气和时间工具的同时，也提供这个新的批处理工具，看看在执行一个需要天气和时间信息的查询时会发生什么。

```python
MESSAGES = [{"role": "user", "content": "What's the weather and time in San Francisco?"}]

response = make_query_and_print_result(MESSAGES, tools=[weather_tool, time_tool, batch_tool])
```


有了批处理工具，Claude 可以通过一次 `batch_tool` 调用来封装这些调用，也可以像记录的运行结果那样，直接并行调用 `get_weather` 和 `get_time`。这两种方式都能让你在一轮中收到所有调用。下面的辅助程序可以处理这两种情况，在出现 `batch_tool` 调用时将其拆解。

```python
# Answer every tool_use block in the turn; batch_tool invocations are unpacked by the helper
tool_calls = [block for block in response.content if block.type == "tool_use"]

MESSAGES.append({"role": "assistant", "content": response.content})
MESSAGES.append(
    {
        "role": "user",
        "content": [
            {
                "type": "tool_result",
                "tool_use_id": tool_call.id,
                "content": process_tool_with_maybe_batch(tool_call.name, tool_call.input),
            }
            for tool_call in tool_calls
        ],
    }
)

response = make_query_and_print_result(MESSAGES)
```
