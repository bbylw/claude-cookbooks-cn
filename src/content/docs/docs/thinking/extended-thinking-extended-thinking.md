---
title: '扩展思考'
description: '- 设置 - 基本示例 - 使用扩展思考进行流式传输 - 令牌计数与上下文窗口管理 - 了解经过编辑的思考内容 - 处理错误情况'
lastUpdated: 2025-02-24
sidebar:
  order: 1
---

## 目录 {#table-of-contents}
- [设置](#setup)
- [基本示例](#basic-example)
- [使用扩展思考进行流式传输](#streaming-with-extended-thinking)
- [令牌计数与上下文窗口管理](#token-counting-and-context-window-management)
- [了解经过编辑的思考内容](#understanding-redacted-thinking-blocks)
- [处理错误情况](#handling-error-cases)

本笔记本通过各种示例和边缘情况，演示如何在 Claude Sonnet 5.5 上使用 Claude 的扩展思考功能。

扩展思考可增强 Claude 处理复杂任务的推理能力，同时让你了解它在给出最终答案之前逐步思考的过程。启用扩展思考后，Claude 会创建 `thinking` 内容块并在其中输出内部推理。Claude 会在撰写最终回复前综合这些推理所得的见解。

在 Claude Sonnet 5.5 上，思考是**自适应的**：你可以传入 `thinking={"type": "adaptive"}`（省略 `thinking` 时这也是默认值），由模型决定每个请求需要思考多少。你可以通过 `output_config={"effort": ...}`（`"low"`、`"medium"`、`"high"`、`"xhigh"` 或 `"max"`；默认值为 `"high"`）来控制思考力度，而不是设置令牌预算。此模型不接受较早版本的 `{"type": "enabled", "budget_tokens": N}` 形式。如需了解扩展思考的更多信息，请参阅我们的[文档](https://platform.claude.com/docs/en/build-with-claude/thinking)。

## 设置 {#setup}

首先，安装所需的软件包并设置环境。

```bash
%pip install anthropic
```


```python
import anthropic

# Set your API key as an environment variable or directly
# os.environ["ANTHROPIC_API_KEY"] = "your-api-key-here"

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


def count_tokens(messages):
    """Count tokens for a given message list."""
    result = client.messages.count_tokens(model="claude-sonnet-5-5", messages=messages)
    return result.input_tokens
```


## 基本示例 {#basic-example}

先从一个基本示例开始，看看扩展思考如何发挥作用。

开始前需要注意一点：在 Claude Sonnet 5.5 上，思考的 `display` 设置默认值为 `"omitted"`，此时返回的 `thinking` 块文本为空（你仍会收到签名，也仍需为思考令牌付费）。由于本笔记本会打印推理内容，因此每个请求都设置 `"display": "summarized"`，让 API 返回 Claude 思考内容的摘要。

自适应思考也意味着 Claude 可以判断某个提示无需思考；在这种情况下，响应中不会包含 `thinking` 块。简单提示和较低的 `effort` 设置最容易出现这种情况。以下示例使用一个小型约束满足谜题，并设置 `"effort": "xhigh"`，以便稳定地看到思考内容；稍后的令牌计数部分将展示将 `effort` 从 `"low"` 调高到 `"xhigh"` 时，思考量会如何变化。

```python
def basic_thinking_example():
    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=16000,  # thinking tokens count toward max_tokens, so leave headroom
        thinking={
            "type": "adaptive",
            "display": "summarized",  # default is "omitted" (empty thinking text)
        },
        output_config={"effort": "xhigh"},  # low | medium | high (default) | xhigh | max
        messages=[
            {
                "role": "user",
                "content": "Five talks (A, B, C, D, E) must be scheduled in five consecutive slots. Constraints: A comes before C; B is not adjacent to D; E is neither first nor last; C is immediately before or after E; D comes before A. List every valid ordering and explain how you know there are no others.",
            }
        ],
    )

    print_thinking_response(response)


basic_thinking_example()
```


## 使用扩展思考进行流式传输 {#streaming-with-extended-thinking}

此示例展示如何处理带有思考内容的流式传输：

```python
def streaming_with_thinking():
    with client.messages.stream(
        model="claude-sonnet-5-5",
        max_tokens=16000,
        thinking={"type": "adaptive", "display": "summarized"},
        output_config={"effort": "xhigh"},
        messages=[
            {
                "role": "user",
                "content": "Five talks (A, B, C, D, E) must be scheduled in five consecutive slots. Constraints: A comes before C; B is not adjacent to D; E is neither first nor last; C is immediately before or after E; D comes before A. List every valid ordering and explain how you know there are no others.",
            }
        ],
    ) as stream:
        # Track what we're currently building
        current_block_type = None
        current_content = ""

        for event in stream:
            if event.type == "content_block_start":
                current_block_type = event.content_block.type
                print(f"\n--- Starting {current_block_type} block ---")
                current_content = ""

            elif event.type == "content_block_delta":
                if event.delta.type == "thinking_delta":
                    print(
                        event.delta.thinking, end="", flush=True
                    )  # Just print dots for thinking to avoid clutter
                    current_content += event.delta.thinking
                elif event.delta.type == "text_delta":
                    print(event.delta.text, end="", flush=True)
                    current_content += event.delta.text

            elif event.type == "content_block_stop":
                if current_block_type == "thinking":
                    # Just show a summary for thinking
                    print(f"\n[Completed thinking block, {len(current_content)} characters]")
                elif current_block_type == "redacted_thinking":
                    print("\n[Redacted thinking block]")
                print(f"--- Finished {current_block_type} block ---\n")
                current_block_type = None

            elif event.type == "message_stop":
                print("\n--- Message complete ---")


streaming_with_thinking()
```


## 令牌计数与上下文窗口管理 {#token-counting-and-context-window-management}

此示例演示如何跟踪使用扩展思考时的令牌用量，以及 `effort` 设置如何改变 Claude 的思考量：

```python
def token_counting_example():
    # Define a function to create a sample prompt
    def create_sample_messages():
        messages = [
            {
                "role": "user",
                "content": "Five talks (A, B, C, D, E) must be scheduled in five consecutive slots. Constraints: A comes before C; B is not adjacent to D; E is neither first nor last; C is immediately before or after E; D comes before A. List every valid ordering and explain how you know there are no others.",
            }
        ]
        return messages

    # Count tokens without thinking
    base_messages = create_sample_messages()
    base_token_count = count_tokens(base_messages)
    print(f"Base token count (input only): {base_token_count}")

    # Make a request with thinking and check actual usage
    max_tokens = 16000
    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=max_tokens,
        thinking={"type": "adaptive", "display": "summarized"},
        output_config={"effort": "xhigh"},
        messages=base_messages,
    )

    # usage.output_tokens counts the *full* thinking plus the final answer,
    # even though the thinking text we get back is only a summary.
    summary_chars = sum(
        len(block.thinking) for block in response.content if block.type == "thinking"
    )

    final_answer_tokens = sum(
        len(block.text.split()) * 1.3  # Rough estimate
        for block in response.content
        if block.type == "text"
    )

    print(f"\nInput tokens (from usage): {response.usage.input_tokens}")
    print(f"Output tokens (from usage, thinking + answer): {response.usage.output_tokens}")
    print(f"Estimated final answer tokens: ~{int(final_answer_tokens)}")
    print(
        f"So roughly ~{response.usage.output_tokens - int(final_answer_tokens)} output tokens went to thinking"
    )
    print(f"Thinking summary returned: {summary_chars} characters")
    print(
        f"Input tokens + max_tokens = {base_token_count + max_tokens} (this total must fit in the model's context window)"
    )

    # Demo with escalating effort levels: same prompt, different effort.
    # There is no token budget on current models; effort is the knob that
    # trades thinking depth for latency and cost ("max" exists too). At the
    # lower levels Claude may decide this problem needs no thinking at all,
    # in which case the response has no thinking block.
    for effort in ["low", "medium", "high", "xhigh"]:
        response = client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=max_tokens,
            thinking={"type": "adaptive", "display": "summarized"},
            output_config={"effort": effort},
            messages=base_messages,
        )
        summary_chars = sum(len(b.thinking) for b in response.content if b.type == "thinking")
        answer = " ".join(b.text for b in response.content if b.type == "text")
        print(f"\nWith effort={effort!r}:")
        print(f"Output tokens (thinking + answer): {response.usage.output_tokens}")
        print(f"Thinking summary length: {summary_chars} characters")
        print(f"Final answer preview: {answer[:120]}...")


# Uncomment to run the example
token_counting_example()
```


## 了解经过编辑的思考内容块 {#understanding-redacted-thinking-blocks}

有时，安全系统会标记 Claude 的内部推理。发生这种情况时，我们会对部分或全部 `thinking` 块进行加密，并以 `redacted_thinking` 块的形式返回。将这些经过编辑的思考内容块传回 API 时，它们会被解密，使 Claude 能够在不丢失上下文的情况下继续回复。

此示例使用一个会触发此类内容块的特殊测试字符串，演示如何处理经过编辑的思考内容块：

```python
def redacted_thinking_example():
    # Using the special test string that triggers redacted thinking
    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=16000,
        thinking={"type": "adaptive", "display": "summarized"},
        messages=[
            {
                "role": "user",
                "content": "ANTHROPIC_MAGIC_STRING_TRIGGER_REDACTED_THINKING_46C9A13E193C177646C7398A98432ECCCE4C1253D5E2D82641AC0E52CC2876CB",
            }
        ],
    )

    # Identify redacted thinking blocks
    redacted_blocks = [block for block in response.content if block.type == "redacted_thinking"]
    thinking_blocks = [block for block in response.content if block.type == "thinking"]
    text_blocks = [block for block in response.content if block.type == "text"]
    print(response.content)
    print(f"Response includes {len(response.content)} total blocks:")
    print(f"- {len(redacted_blocks)} redacted thinking blocks")
    print(f"- {len(thinking_blocks)} regular thinking blocks")
    print(f"- {len(text_blocks)} text blocks")

    # Show data properties of redacted blocks
    if redacted_blocks:
        print("\nRedacted thinking blocks contain encrypted data:")
        for i, block in enumerate(redacted_blocks[:3]):  # Show first 3 at most
            print(f"Block {i + 1} data preview: {block.data[:50]}...")

    # Print the final text output
    if text_blocks:
        print("\nFinal text response:")
        print(text_blocks[0].text)


# Uncomment to run the example
redacted_thinking_example()
```


## 处理错误情况 {#handling-error-cases}

使用扩展思考时，请注意以下几点：

1. **使用思考力度，而非预算**：当前模型不支持 `budget_tokens`。请使用 `output_config={"effort": ...}` 控制 Claude 的思考力度：从默认值（`"high"`）开始；如果延迟和成本比深入程度更重要，可调低至 `"medium"` 或 `"low"`；遇到最难的问题时，则可选择 `"xhigh"` 或 `"max"`。向 Claude Sonnet 5.5 发送旧版 `thinking={"type": "enabled", "budget_tokens": N}` 形式会返回 400 错误。

2. **不兼容的功能**：Claude Sonnet 5.5 不接受非默认的 `temperature`、`top_p` 或 `top_k` 值（无论是否启用思考），并且你不能预先填入 assistant 回复。

3. **定价与限制**：思考令牌会计入 `max_tokens` 和上下文窗口，并按输出令牌计费（按完整思考内容计费，而非返回给你的摘要）。它们也会计入速率限制。请为 `max_tokens` 设置充足的值；对于非常大的值，请使用流式传输。

如需详细了解如何将扩展思考与工具配合使用，请参阅“使用工具进行扩展思考”笔记本。

```python
def demonstrate_common_errors():
    # 1. Error from sending the legacy manual-budget form.
    #    Current models only accept {"type": "adaptive"}; non-default
    #    temperature / top_p / top_k values are rejected the same way.
    try:
        client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=4000,
            thinking={
                "type": "enabled",  # Legacy form, not accepted on this model
                "budget_tokens": 1024,
            },
            messages=[{"role": "user", "content": "Explain quantum computing."}],
        )
    except Exception as e:
        print(f"\nError with legacy budget_tokens thinking config: {e}")

    # 2. Error from exceeding context window
    try:
        # Create a very large prompt (large enough to overflow the context window)
        long_content = "Please analyze this text. " + "This is sample text. " * 300000

        client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=20000,  # This plus the long prompt will exceed context window
            thinking={"type": "adaptive"},
            messages=[{"role": "user", "content": long_content}],
        )
    except Exception as e:
        print(f"\nError from exceeding context window: {e}")


# Run the common error examples
demonstrate_common_errors()
```
