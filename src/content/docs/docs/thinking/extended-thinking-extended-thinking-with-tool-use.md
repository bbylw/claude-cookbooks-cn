---
title: '使用工具进行扩展思考'
description: '- 设置 - 基本示例 - 多次工具调用 - 保留思考块'
lastUpdated: 2025-02-24
sidebar:
  order: 2
---

## 目录 {#table-of-contents}
- [设置](#setup)
- [基本示例](#basic-example)
- [多次工具调用](#multiple-tool-calls-with-thinking)
- [保留思考块](#preserving-thinking-blocks)

本笔记本演示如何在 Claude Sonnet 5.5 上将 Claude 的扩展思考功能与工具结合使用。扩展思考功能允许你在 Claude 给出最终答案之前查看其逐步思考过程，从而了解它如何决定使用哪些工具，以及如何解读工具结果。

在 Claude Sonnet 5.5 上，思考是自适应的（`thinking={"type": "adaptive"}`），而 `output_config={"effort": ...}` 用于控制思考力度。模型可能会在首次请求工具之前进行思考，也可能在读取工具结果后、两次工具调用之间再次思考（交错思考）。此功能不需要 beta 标头。思考块带有签名，并与当前对话绑定，因此后续每次请求都必须原样传回之前的助手内容，包括 `thinking` 和 `redacted_thinking` 块。有关扩展思考的更多信息，请参阅我们的[文档](https://platform.claude.com/docs/en/build-with-claude/thinking)。

## 设置 {#setup}

首先，安装必要的软件包并设置环境。

```bash
%pip install anthropic
```


```python
import json

import anthropic

# Global variables for model, output limit, and thinking effort
MODEL_NAME = "claude-sonnet-5-5"
MAX_TOKENS = 16000  # thinking tokens count toward max_tokens, so leave headroom
EFFORT = "xhigh"  # how hard Claude thinks: low | medium | high (default) | xhigh | max.
# Adaptive thinking may skip thinking entirely on easy requests at lower effort; "xhigh"
# makes these small examples reliably produce thinking blocks you can inspect.

# Every request below passes thinking={"type": "adaptive", "display": "summarized"}.
# "display" defaults to "omitted" on this model, which returns thinking blocks with
# empty text; "summarized" returns a summary of the reasoning so we can print it.

# Set your API key as an environment variable or directly
# os.environ["ANTHROPIC_API_KEY"] = "your_api_key_here"

# Initialize the client
client = anthropic.Anthropic()


# Helper functions
def print_thinking_response(response):
    """Pretty print a message response with thinking blocks."""
    print("\n==== FULL RESPONSE ====")
    for block in response.content:
        if block.type == "thinking":
            print("\n🧠 THINKING BLOCK:")
            # Show truncated thinking for readability
            print(block.thinking[:500] + "..." if len(block.thinking) > 500 else block.thinking)
            print(f"\n[Signature available: {bool(getattr(block, 'signature', None))}]")
            if hasattr(block, "signature") and block.signature:
                print(f"[Signature (first 50 chars): {block.signature[:50]}...]")
        elif block.type == "redacted_thinking":
            print("\n🔒 REDACTED THINKING BLOCK:")
            print(f"[Data length: {len(block.data) if hasattr(block, 'data') else 'N/A'}]")
        elif block.type == "text":
            print("\n✓ FINAL ANSWER:")
            print(block.text)

    print("\n==== END RESPONSE ====")


def count_tokens(messages, tools=None):
    """Count tokens for a given message list with optional tools."""
    if tools:
        response = client.messages.count_tokens(model=MODEL_NAME, messages=messages, tools=tools)
    else:
        response = client.messages.count_tokens(model=MODEL_NAME, messages=messages)
    return response.input_tokens
```


## 使用思考进行单次工具调用 {#basic-example}

此示例演示如何将思考与单次工具调用结合使用，并使用一个模拟天气工具。

```python
def tool_use_with_thinking():
    # Define a weather tool
    tools = [
        {
            "name": "weather",
            "description": "Get current weather information for a location.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "location": {
                        "type": "string",
                        "description": "The location to get weather for.",
                    }
                },
                "required": ["location"],
            },
        }
    ]

    def weather(location):
        # Mock weather data, keyed by bare city name (the model may pass "Paris, FR")
        location = location.split(",")[0].strip()
        weather_data = {
            "New York": {"temperature": 72, "condition": "Sunny"},
            "London": {"temperature": 62, "condition": "Cloudy"},
            "Tokyo": {"temperature": 80, "condition": "Partly cloudy"},
            "Paris": {"temperature": 65, "condition": "Rainy"},
            "Sydney": {"temperature": 85, "condition": "Clear"},
            "Berlin": {"temperature": 60, "condition": "Foggy"},
        }

        return weather_data.get(location, {"error": f"No weather data available for {location}"})

    # A bare "what's the weather in Paris?" usually goes straight to the tool call with no
    # thinking. Giving Claude a small decision that depends on the result makes it reason first.
    user_message = {
        "role": "user",
        "content": "I'm hosting an outdoor dinner in Paris this evening and deciding whether to move it indoors. Work out what you need to check, use the tool, then give me a recommendation with your reasoning.",
    }

    # Initial request with tool use and thinking
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=MAX_TOKENS,
        thinking={"type": "adaptive", "display": "summarized"},
        output_config={"effort": EFFORT},
        tools=tools,
        messages=[user_message],
    )

    # Detailed diagnostic output of initial response
    print("\n=== INITIAL RESPONSE ===")
    print(f"Response ID: {response.id}")
    print(f"Stop reason: {response.stop_reason}")
    print(f"Model: {response.model}")
    print(f"Content blocks: {len(response.content)} blocks")

    for i, block in enumerate(response.content):
        print(f"\nBlock {i + 1}: Type = {block.type}")
        if block.type == "thinking":
            print(f"Thinking content: {block.thinking[:150]}...")
            print(f"Signature available: {bool(getattr(block, 'signature', None))}")
        elif block.type == "text":
            print(f"Text content: {block.text}")
        elif block.type == "tool_use":
            print(f"Tool: {block.name}")
            print(f"Tool input: {block.input}")
            print(f"Tool ID: {block.id}")
    print("=== END INITIAL RESPONSE ===\n")

    # Handle tool use until Claude gives its final answer
    full_conversation = [user_message]

    while response.stop_reason == "tool_use":
        # Keep the whole assistant turn (thinking, redacted_thinking, text and tool_use blocks,
        # in order) for the conversation history. Thinking blocks are signed and bound to the
        # conversation prefix, so pass the turn back exactly as received.
        full_conversation.append({"role": "assistant", "content": response.content})

        # Execute every tool_use block in this turn and answer each one
        tool_results = []
        for tool_use_block in (b for b in response.content if b.type == "tool_use"):
            print("\n=== EXECUTING TOOL ===")
            print(f"Tool name: {tool_use_block.name}")
            print(f"Location to check: {tool_use_block.input['location']}")
            tool_result = weather(tool_use_block.input["location"])
            print(f"Result: {tool_result}")
            print("=== TOOL EXECUTION COMPLETE ===\n")
            tool_results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": tool_use_block.id,
                    "content": json.dumps(tool_result),
                }
            )

        # Add the tool results to the conversation in a single user turn
        full_conversation.append({"role": "user", "content": tool_results})

        # Continue the conversation with the same thinking configuration
        print("\n=== SENDING FOLLOW-UP REQUEST WITH TOOL RESULT ===")
        response = client.messages.create(
            model=MODEL_NAME,
            max_tokens=MAX_TOKENS,
            thinking={"type": "adaptive", "display": "summarized"},
            output_config={"effort": EFFORT},
            tools=tools,
            messages=full_conversation,
        )
        print(f"Follow-up response received. Stop reason: {response.stop_reason}")

    print_thinking_response(response)


# Run the example
tool_use_with_thinking()
```


## 使用思考进行多次工具调用 {#multiple-tool-calls-with-thinking}

此示例演示如何处理多次工具调用，例如调用模拟新闻和天气服务，同时观察思考过程。

```python
def multiple_tool_calls_with_thinking():
    # Define tools
    tools = [
        {
            "name": "weather",
            "description": "Get current weather information for a location.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "location": {
                        "type": "string",
                        "description": "The location to get weather for.",
                    }
                },
                "required": ["location"],
            },
        },
        {
            "name": "news",
            "description": "Get latest news headlines for a topic.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "topic": {"type": "string", "description": "The topic to get news about."}
                },
                "required": ["topic"],
            },
        },
    ]

    def weather(location):
        # Mock weather data, keyed by bare city name (the model may pass "Paris, FR")
        location = location.split(",")[0].strip()
        weather_data = {
            "New York": {"temperature": 72, "condition": "Sunny"},
            "London": {"temperature": 62, "condition": "Cloudy"},
            "Tokyo": {"temperature": 80, "condition": "Partly cloudy"},
            "Paris": {"temperature": 65, "condition": "Rainy"},
            "Sydney": {"temperature": 85, "condition": "Clear"},
            "Berlin": {"temperature": 60, "condition": "Foggy"},
        }

        return weather_data.get(location, {"error": f"No weather data available for {location}"})

    def news(topic):
        # Mock news data
        news_data = {
            "technology": [
                "New AI breakthrough announced by research lab",
                "Tech company releases latest smartphone model",
                "Quantum computing reaches milestone achievement",
            ],
            "sports": [
                "Local team wins championship game",
                "Star player signs record-breaking contract",
                "Olympic committee announces host city for 2036",
            ],
            "weather": [
                "Storm system developing in the Atlantic",
                "Record temperatures recorded across Europe",
                "Climate scientists release new research findings",
            ],
        }

        # Loose matching so "London tech" or "technology news" resolve to a category
        topic = topic.lower()
        for key, headlines in news_data.items():
            if key in topic or (key == "technology" and "tech" in topic):
                return {"headlines": headlines}
        return {"headlines": ["No news available for this topic"]}

    # Initial request
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=MAX_TOKENS,
        thinking={"type": "adaptive", "display": "summarized"},
        output_config={"effort": EFFORT},
        tools=tools,
        messages=[
            {
                "role": "user",
                "content": "I run an outdoor tech meetup in London tomorrow evening and I'm deciding whether to move it indoors and what to open the talk with. Work out which of your tools you need and in what order, use them, then give me a recommendation with your reasoning.",
            }
        ],
    )

    # Print detailed information about initial response
    print("\n=== INITIAL RESPONSE ===")
    print(f"Response ID: {response.id}")
    print(f"Stop reason: {response.stop_reason}")
    print(f"Model: {response.model}")
    print(f"Content blocks: {len(response.content)} blocks")

    # Print each content block
    for i, block in enumerate(response.content):
        print(f"\nBlock {i + 1}: Type = {block.type}")
        if block.type == "thinking":
            print(f"Thinking content: {block.thinking[:150]}...")
            print(f"Signature available: {bool(getattr(block, 'signature', None))}")
        elif block.type == "text":
            print(f"Text content: {block.text}")
        elif block.type == "tool_use":
            print(f"Tool: {block.name}")
            print(f"Tool input: {block.input}")
            print(f"Tool ID: {block.id}")
    print("=== END INITIAL RESPONSE ===\n")

    # Handle potentially multiple tool calls
    full_conversation = [
        {
            "role": "user",
            "content": "I run an outdoor tech meetup in London tomorrow evening and I'm deciding whether to move it indoors and what to open the talk with. Work out which of your tools you need and in what order, use them, then give me a recommendation with your reasoning.",
        }
    ]

    # Track iteration count for multi-turn tool use
    iteration = 0

    while response.stop_reason == "tool_use":
        iteration += 1
        print(f"\n=== TOOL USE ITERATION {iteration} ===")

        # Keep the whole assistant turn (thinking, text and tool_use blocks, in order)
        # for the conversation history; pass it back exactly as received
        assistant_blocks = response.content

        # Add assistant response with thinking blocks and tool use
        full_conversation.append({"role": "assistant", "content": assistant_blocks})

        # Run every tool_use block in this turn (Claude may call several tools in parallel)
        tool_use_blocks = [block for block in response.content if block.type == "tool_use"]
        if tool_use_blocks:
            tool_results = []
            for tool_use_block in tool_use_blocks:
                print("\n=== EXECUTING TOOL ===")
                print(f"Tool name: {tool_use_block.name}")

                # Execute the appropriate tool
                if tool_use_block.name == "weather":
                    print(f"Location to check: {tool_use_block.input['location']}")
                    tool_result = weather(tool_use_block.input["location"])
                elif tool_use_block.name == "news":
                    print(f"Topic to check: {tool_use_block.input['topic']}")
                    tool_result = news(tool_use_block.input["topic"])
                else:
                    tool_result = {"error": "Unknown tool"}

                print(f"Result: {tool_result}")
                print("=== TOOL EXECUTION COMPLETE ===\n")
                tool_results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": tool_use_block.id,
                        "content": json.dumps(tool_result),
                    }
                )

            # Add all tool results to the conversation in a single user turn
            full_conversation.append({"role": "user", "content": tool_results})

            # Continue the conversation
            print("\n=== SENDING FOLLOW-UP REQUEST WITH TOOL RESULT ===")
            response = client.messages.create(
                model=MODEL_NAME,
                max_tokens=MAX_TOKENS,
                thinking={"type": "adaptive", "display": "summarized"},
                output_config={"effort": EFFORT},
                tools=tools,
                messages=full_conversation,
            )

            # Print follow-up response details
            print(f"\n=== FOLLOW-UP RESPONSE (ITERATION {iteration}) ===")
            print(f"Response ID: {response.id}")
            print(f"Stop reason: {response.stop_reason}")
            print(f"Content blocks: {len(response.content)} blocks")

            for i, block in enumerate(response.content):
                print(f"\nBlock {i + 1}: Type = {block.type}")
                if block.type == "thinking":
                    print(f"Thinking content preview: {block.thinking[:100]}...")
                elif block.type == "text":
                    print(f"Text content preview: {block.text[:100]}...")
                elif block.type == "tool_use":
                    print(f"Tool: {block.name}")
                    print(f"Tool input preview: {str(block.input)[:100]}")
            print(f"=== END FOLLOW-UP RESPONSE (ITERATION {iteration}) ===\n")

            if response.stop_reason != "tool_use":
                print("\n=== FINAL RESPONSE ===")
                print_thinking_response(response)
                print("=== END FINAL RESPONSE ===")
        else:
            print("No tool_use block found in response.")
            break


# Run the example
multiple_tool_calls_with_thinking()
```


## 保留思考块 {#preserving-thinking-blocks}

使用扩展思考和工具时，请确保：

1. **原样传回思考块及其签名。** 每个 `thinking` 块都带有一个针对完整（未摘要）推理内容的加密 `signature`。发送工具结果时，请按收到时的原样包含上一轮助手内容：依次包含 `thinking` / `redacted_thinking` / `text` / `tool_use` 块。签名验证失败的块会导致请求被拒绝并返回 400 错误。

2. **不要编辑之前的轮次。** 在 Claude Sonnet 5.5 上，思考块还会与生成它的对话前缀绑定（系统提示、`tools` 数组以及所有更早的消息）。如果你更改了其中任何内容后再重放思考块，该块就不再与当前对话匹配。2026 年 8 月 31 日或之后创建的账户默认会因此收到 400 错误；更早创建的账户可以通过 `thinking-binding-controls-2026-08-01` beta 标头选择启用，并将 `thinking.block_binding.prefix_mismatch_behavior` 设为 `"error"`（拒绝请求）或 `"drop_block"`（丢弃过期块并在 `input_transformations` 中报告）。下面的示例使用了 beta 标头，因此任何账户上的行为都相同。

3. **也不要默默丢弃思考块。** 在重放的轮次中省略思考块，API 会接受请求，但 Claude 随后会在没有工具调用前推理过程的情况下继续任务。请保留这些块。

4. **同时处理 `thinking` 和 `redacted_thinking` 块。** 即使脱敏块的内容无法供人阅读，也必须在对话历史中保留这两种块。

有关不使用工具进行扩展思考的更多详情，请参阅主“扩展思考”笔记本。

```python
def thinking_block_preservation_example():
    # Define a simple weather tool
    tools = [
        {
            "name": "weather",
            "description": "Get current weather information for a location.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "location": {
                        "type": "string",
                        "description": "The location to get weather for.",
                    }
                },
                "required": ["location"],
            },
        }
    ]

    def weather(location):
        # Mock weather data, keyed by bare city name (the model may pass "Paris, FR")
        location = location.split(",")[0].strip()
        weather_data = {
            "New York": {"temperature": 72, "condition": "Sunny"},
            "London": {"temperature": 62, "condition": "Cloudy"},
            "Tokyo": {"temperature": 80, "condition": "Partly cloudy"},
            "Paris": {"temperature": 65, "condition": "Rainy"},
            "Sydney": {"temperature": 85, "condition": "Clear"},
            "Berlin": {"temperature": 60, "condition": "Foggy"},
        }

        return weather_data.get(location, {"error": f"No weather data available for {location}"})

    question = "I'm about to cycle across Berlin to a meeting I can't be late for. Work out what you need to check, use the tool, then tell me whether to leave extra time and why."

    # Opt in to strict prefix binding so this demo behaves the same on every account
    # (accounts created on or after 2026-08-31 get this behavior by default).
    betas = ["thinking-binding-controls-2026-08-01"]
    strict_thinking = {
        "type": "adaptive",
        "display": "summarized",
        "block_binding": {"prefix_mismatch_behavior": "error"},
    }

    # Initial request with tool use and thinking. Adaptive thinking occasionally skips
    # thinking even here, so retry a couple of times until we have a thinking block to work with.
    for _ in range(3):
        response = client.beta.messages.create(
            model=MODEL_NAME,
            max_tokens=MAX_TOKENS,
            thinking=strict_thinking,
            output_config={"effort": EFFORT},
            tools=tools,
            betas=betas,
            messages=[{"role": "user", "content": question}],
        )
        thinking_blocks = [b for b in response.content if b.type == "thinking"]
        tool_use_blocks = [b for b in response.content if b.type == "tool_use"]
        if thinking_blocks and tool_use_blocks:
            break

    print("\n=== INITIAL RESPONSE ===")
    print("Response contains:")
    print(f"- {len(thinking_blocks)} thinking blocks")
    print(f"- {len(tool_use_blocks)} tool use blocks")

    if not (thinking_blocks and tool_use_blocks):
        print("\nClaude answered without a thinking block or without calling the tool this time;")
        print("re-run the cell to see the preservation checks below.")
        return

    tool_block = tool_use_blocks[0]
    print(f"\nTool called: {tool_block.name}")
    print(f"Location to check: {tool_block.input['location']}")

    # Execute the tool
    tool_result = weather(tool_block.input["location"])
    print(f"Tool result: {tool_result}")
    tool_result_turn = {
        "role": "user",
        "content": [
            {
                "type": "tool_result",
                "tool_use_id": tool_block.id,
                "content": json.dumps(tool_result),
            }
        ],
    }

    def follow_up(label, messages, thinking=strict_thinking):
        try:
            result = client.beta.messages.create(
                model=MODEL_NAME,
                max_tokens=MAX_TOKENS,
                thinking=thinking,
                output_config={"effort": EFFORT},
                tools=tools,
                betas=betas,
                messages=messages,
            )
            print(f"SUCCESS ({label}): stop_reason={result.stop_reason}")
            return result
        except anthropic.BadRequestError as e:
            print(f"ERROR ({label}): {e}")
            return None

    # TEST 1: tamper with the thinking block's signature -> rejected
    print("\n=== TEST 1: modified signature ===")
    tampered_turn = []
    for block in response.content:
        block_dict = block.model_dump()
        if block_dict["type"] == "thinking":
            block_dict["signature"] = block_dict["signature"][:-4] + "AAAA"
        tampered_turn.append(block_dict)
    follow_up(
        "tampered signature",
        [
            {"role": "user", "content": question},
            {"role": "assistant", "content": tampered_turn},
            tool_result_turn,
        ],
    )
    print("Thinking blocks must be passed back byte-for-byte, signature included.")

    # TEST 2: replay the thinking block unchanged but edit the earlier user message.
    # The block is bound to the original prefix, so with prefix_mismatch_behavior="error"
    # the request is rejected...
    print("\n=== TEST 2: edited earlier turn, prefix_mismatch_behavior='error' ===")
    edited_history = [
        {"role": "user", "content": question + " Thanks!"},  # <- not what Claude saw
        {"role": "assistant", "content": response.content},
        tool_result_turn,
    ]
    follow_up("edited prefix", edited_history)

    # ...and with "drop_block" the API drops the stale thinking block, tells you it did so
    # in input_transformations, and Claude continues without that reasoning.
    print("\n=== TEST 3: edited earlier turn, prefix_mismatch_behavior='drop_block' ===")
    lenient = {**strict_thinking, "block_binding": {"prefix_mismatch_behavior": "drop_block"}}
    dropped = follow_up("edited prefix, drop_block", edited_history, thinking=lenient)
    if dropped is not None:
        print(f"input_transformations: {dropped.to_dict().get('input_transformations')}")

    # TEST 4: the correct approach - every block from the first response, in order, unchanged,
    # on top of an unchanged prefix.
    print("\n=== TEST 4: WITH thinking block, unchanged history (correct approach) ===")
    complete_response = follow_up(
        "full replay",
        [
            {"role": "user", "content": question},
            {"role": "assistant", "content": response.content},
            tool_result_turn,
        ],
    )
    if complete_response is not None:
        second_thinking = [b for b in complete_response.content if b.type == "thinking"]
        second_text = [b for b in complete_response.content if b.type == "text"]
        print("\nSecond response contains:")
        print(f"- {len(second_thinking)} thinking blocks")
        print(f"- {len(second_text)} text blocks")
        if second_text:
            print(f"\nFinal answer: {second_text[0].text}")
        print(
            "\nNote: with adaptive thinking Claude may or may not think again after a tool result,"
        )
        print(
            "so the second response can contain thinking blocks. Either way, pass every earlier block back unchanged."
        )


# Run the example
thinking_block_preservation_example()
```


## 总结 {#conclusion}

本笔记本展示了如何将 Claude 的扩展思考功能与工具结合使用。主要优势包括：

1. 了解 Claude 使用工具时的思考过程
2. 观察 Claude 如何决定何时使用工具、何时依靠内部知识
3. 更好地理解涉及多次工具调用的多步骤任务
4. 深入了解 Claude 如何解读工具结果并将其融入回答

将扩展思考与工具结合使用时，请注意：
- 选择适合任务的 `effort` 级别（`"high"` 为默认值；`"low"` 和 `"medium"` 以较浅的思考换取更快的速度和更低的成本；`"xhigh"` 和 `"max"` 适用于最难的问题）。当前模型没有 token 预算限制。
- 如果想查看思考内容，请设置 `"display": "summarized"`；默认的 `"omitted"` 会返回空的思考文本。
- 传回工具结果时，始终保留思考块及其签名。
- 在对话历史中同时包含普通思考块和脱敏思考块。
- 确保不同调用之间的系统提示、工具和思考配置保持一致。
- Claude 可能会在两次工具调用之间再次思考（交错思考），因此请处理助手任意轮次中的 `thinking` 块，并将它们全部原样传回。
- 同时使用工具和思考可能会增加 token 用量和响应时间。
