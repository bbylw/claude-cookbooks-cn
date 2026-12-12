---
title: '超越最大令牌数限制从 Claude 采样生成响应'
description: '模型说明：本 notebook 使用 claude-haiku-4-5，这是一个旧版模型，因为 assistant-message prefill（下文展示的续写技巧）仅适用于 Claude Haiku 4.5。所有当前模型（Claude Opus 5.5、Claude Sonnet 5.5、Claude Fable…'
lastUpdated: 2024-05-08
sidebar:
  order: 7
---

> **模型说明：**本 notebook 使用 `claude-haiku-4-5`，这是一个旧版模型，因为 assistant-message prefill（下文展示的续写技巧）仅适用于 Claude Haiku 4.5。所有当前模型（Claude Opus 5.5、Claude Sonnet 5.5、Claude Fable 5.1 和 Claude Haiku 5.5）在请求以 assistant 消息结尾时都会返回 400 错误。当前模型也支持更大的 `max_tokens` 值（最多可输出 128K 个令牌；参见 [models overview](https://platform.claude.com/docs/en/about-claude/models/overview)），因此通常一次请求就足够。如果当前模型的响应仍然被截断，请通过新的 user 回合继续，例如“从中断处准确接着写”，而不要使用 assistant prefill。

本 notebook 演示如何通过使用包含上一条消息内容的 prefill，让 Claude 给出长于单次请求 `max_tokens` 限制的响应。

```python
%%capture
%pip install anthropic
```



首先，我们将 `max_tokens=4096`，并提示 Claude 写一篇超过这一长度的内容。


```python
import anthropic

# Reads ANTHROPIC_API_KEY from the environment
client = anthropic.Anthropic()
# See the model note at the top: the prefill continuation below is only accepted on the
# legacy Claude Haiku 4.5; current models, including Claude Haiku 5.5, return a 400 for it.
MODEL_NAME = "claude-haiku-4-5"

message = client.messages.create(
    model=MODEL_NAME,
    max_tokens=4096,
    messages=[
        {
            "role": "user",
            "content": """
Please write five stories. Each should be at least 1000 words. Number the words to make sure you don't lose track. Make each story about a different animal.
Put them in <story_1>, <story_2>, ... tags
""",
        },
    ],
)
```




```python
print(message.stop_reason)
```



如上所示，Claude 因达到 max_tokens 而停止采样。下方可以看到，Claude 的消息在第五个故事的中间就中断了。


```python
print(message.content[0].text)
```



解决方法？我们把这段尚未完成、正写到精彩处就被截断的响应放入一条发给 Claude 的 Assistant 消息中，让它继续采样并完成故事。可以看到，Claude 流畅地从句子中途接着写了下去。


```python
message2 = client.messages.create(
    model=MODEL_NAME,
    max_tokens=4096,
    messages=[
        {
            "role": "user",
            "content": """
Please write five stories. Each should be at least 1000 words. Number the words to make sure you don't lose track. Make each story about a different animal.
Put them in <story_1>, <story_2>, ... tags
""",
        },
        {
            "role": "assistant",
            "content": message.content[0].text,  # The text of Claude's partially completed message.
        },
    ],
)
print(message2.content[0].text)
```



请注意，这种方法遗憾地会导致输入令牌被“重复计费”：你的提示中的输入令牌会被计费一次，而 Claude 生成的 4096 个令牌响应在作为输入令牌读取时也会被计费一次。不过，它们不会作为输出令牌被重复计费。
