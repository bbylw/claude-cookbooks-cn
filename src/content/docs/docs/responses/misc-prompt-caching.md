---
title: '使用 Claude API 进行提示缓存'
description: '提示缓存可让你存储并重复使用提示中的上下文，从而将延迟降低 2 倍以上，并将重复任务的成本最多降低 90%。'
lastUpdated: 2024-08-14
sidebar:
  order: 6
---

提示缓存可让你存储并重复使用提示中的上下文，从而将延迟降低 2 倍以上，并将重复任务的成本最多降低 90%。

启用提示缓存有两种方式：

- **自动缓存**（推荐）：在请求顶层添加一个 `cache_control` 字段。系统会自动为你管理缓存断点。
- **显式缓存断点**：将 `cache_control` 放在单个内容块上，精细控制具体缓存哪些内容。

本教程将演示这两种方式，并从更简单的自动缓存方法开始。

## 设置 {#setup}

```bash
%pip install --upgrade 'anthropic>=0.83.0' bs4 requests python-dotenv --quiet
```


```python
import time

import anthropic
import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv

load_dotenv()
client = anthropic.Anthropic()
MODEL_NAME = "claude-sonnet-5-5"

# Unique prefix to ensure we don't hit a stale cache from a previous run
TIMESTAMP = int(time.time())
```


接下来获取《傲慢与偏见》的完整文本（约 18.7 万个 token），用作较大的上下文。

```python
def fetch_article_content(url):
    response = requests.get(url, timeout=30)
    soup = BeautifulSoup(response.content, "html.parser")

    for script in soup(["script", "style"]):
        script.decompose()

    text = soup.get_text()
    lines = (line.strip() for line in text.splitlines())
    chunks = (phrase.strip() for line in lines for phrase in line.split("  "))
    text = "\n".join(chunk for chunk in chunks if chunk)

    return text


book_url = "https://www.gutenberg.org/cache/epub/1342/pg1342.txt"
book_content = fetch_article_content(book_url)

print(f"Fetched {len(book_content)} characters from the book.")
print("First 500 characters:")
print(book_content[:500])
```


我们还将定义一些小型辅助函数，用于提取响应文本并打印用量统计信息：

```python
def response_text(response):
    """Return the text of a response. Responses can start with a thinking block, so this reads
    the text blocks rather than content[0]."""
    return "".join(block.text for block in response.content if block.type == "text")


def print_usage(response, elapsed):
    """Print token usage and timing for an API response."""
    usage = response.usage
    cache_create = getattr(usage, "cache_creation_input_tokens", 0)
    cache_read = getattr(usage, "cache_read_input_tokens", 0)

    print(f"  Time:                {elapsed:.2f}s")
    print(f"  Input tokens:        {usage.input_tokens}")
    print(f"  Output tokens:       {usage.output_tokens}")
    if cache_create:
        print(f"  Cache write tokens:  {cache_create}")
    if cache_read:
        print(f"  Cache read tokens:   {cache_read}")
```


---
## 示例 1：自动缓存（单轮） {#example-1-automatic-caching-single-turn}

自动缓存是最简单的入门方式。在 `messages.create()` 调用的**顶层**添加 `cache_control={"type": "ephemeral"}`，系统就会处理其余工作——自动将缓存断点放在最后一个可缓存块上。

我们将比较三种情况：
1. **不使用缓存**——基准情况
2. **首次缓存调用**——创建缓存条目（耗时与基准情况相近）
3. **第二次缓存调用**——从缓存读取（速度显著提升）

### 基准情况：不使用缓存 {#baseline-no-caching}

```python
start = time.time()
baseline_response = client.messages.create(
    model=MODEL_NAME,
    max_tokens=1024,
    messages=[
        {
            "role": "user",
            "content": str(TIMESTAMP)
            + "<book>"
            + book_content
            + "</book>"
            + "\n\nWhat is the title of this book? Only output the title.",
        }
    ],
)
baseline_time = time.time() - start

print(f"Response: {response_text(baseline_response)}")
print_usage(baseline_response, baseline_time)
```


### 首次使用自动缓存调用（写入缓存） {#first-call-with-automatic-caching-cache-write}

唯一的改动是在顶层添加 `cache_control` 参数。首次调用会将内容写入缓存，因此耗时与基准情况相近。

```python
start = time.time()
write_response = client.messages.create(
    model=MODEL_NAME,
    max_tokens=1024,
    cache_control={"type": "ephemeral"},  # <-- one-line change
    messages=[
        {
            "role": "user",
            "content": str(TIMESTAMP)
            + "<book>"
            + book_content
            + "</book>"
            + "\n\nWhat is the title of this book? Only output the title.",
        }
    ],
)
write_time = time.time() - start

print(f"Response: {response_text(write_response)}")
print_usage(write_response, write_time)
```


### 第二次使用自动缓存调用（命中缓存） {#second-call-with-automatic-caching-cache-hit}

再次发送相同的请求。这次会复用缓存的前缀，因此你应该能看到明显的速度提升。

```python
start = time.time()
hit_response = client.messages.create(
    model=MODEL_NAME,
    max_tokens=1024,
    cache_control={"type": "ephemeral"},
    messages=[
        {
            "role": "user",
            "content": str(TIMESTAMP)
            + "<book>"
            + book_content
            + "</book>"
            + "\n\nWhat is the title of this book? Only output the title.",
        }
    ],
)
hit_time = time.time() - start

print(f"Response: {response_text(hit_response)}")
print_usage(hit_response, hit_time)

print("\n" + "=" * 50)
print("COMPARISON")
print("=" * 50)
print(f"No caching:     {baseline_time:.2f}s")
print(f"Cache write:    {write_time:.2f}s")
print(f"Cache hit:      {hit_time:.2f}s")
print(f"Speedup:        {baseline_time / hit_time:.1f}x")
```


---
## 示例 2：在多轮对话中使用自动缓存 {#example-2-automatic-caching-in-a-multi-turn-conversation}

自动缓存在多轮对话中尤其有效。随着对话不断扩展，缓存断点会**自动向前移动**——你无需自行管理任何标记。

| 请求 | 缓存行为 |
|---------|----------------|
| 请求 1 | System + User:A 已缓存（写入） |
| 请求 2 | 从缓存读取 System + User:A；Asst:B + User:C 写入缓存 |
| 请求 3 | 从缓存读取 System 到 User:C；Asst:D + User:E 写入缓存 |

```python
system_message = f"{TIMESTAMP} <file_contents> {book_content} </file_contents>"

questions = [
    "What is the title of this novel?",
    "Who are Mr. and Mrs. Bennet?",
    "What is Netherfield Park?",
    "What is the main theme of this novel?",
]

conversation = []

for i, question in enumerate(questions, 1):
    print(f"\n{'=' * 50}")
    print(f"Turn {i}: {question}")
    print("=" * 50)

    conversation.append({"role": "user", "content": question})

    start = time.time()
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        cache_control={"type": "ephemeral"},  # automatic caching
        system=system_message,
        messages=conversation,
    )
    elapsed = time.time() - start

    assistant_reply = response_text(response)
    conversation.append({"role": "assistant", "content": assistant_reply})

    print(f"\nAssistant: {assistant_reply[:200]}{'...' if len(assistant_reply) > 200 else ''}")
    print()
    print_usage(response, elapsed)
```


首轮对话之后，后续每轮中几乎 100% 的输入 token 都会从缓存读取。对话代码只是一个普通的消息列表——无需在单个内容块上设置特殊的 `cache_control` 标记。

---
## 示例 3：显式缓存断点 {#example-3-explicit-cache-breakpoints}

如需更多控制，可以直接在单个内容块上放置 `cache_control`。适用于以下情况：

- 你希望为不同部分设置不同的 TTL
- 你需要将系统提示独立于消息内容进行缓存
- 你希望精细控制缓存内容

你也可以结合使用这两种方式：对系统提示使用显式断点，同时由自动缓存处理对话。

下面，我们将 `cache_control` 直接放在书籍内容块上，并在每轮对话中手动向前移动断点。

```python
class ConversationWithExplicitCaching:
    """Multi-turn conversation that manually places cache_control on the last user message."""

    def __init__(self):
        self.turns = []

    def add_user(self, content):
        self.turns.append({"role": "user", "content": [{"type": "text", "text": content}]})

    def add_assistant(self, content):
        self.turns.append({"role": "assistant", "content": [{"type": "text", "text": content}]})

    def get_messages(self):
        """Return messages with cache_control on the last user message."""
        result = []
        last_user_idx = max(i for i, t in enumerate(self.turns) if t["role"] == "user")

        for i, turn in enumerate(self.turns):
            if i == last_user_idx:
                result.append(
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "text",
                                "text": turn["content"][0]["text"],
                                "cache_control": {"type": "ephemeral"},
                            }
                        ],
                    }
                )
            else:
                result.append(turn)

        return result


conv = ConversationWithExplicitCaching()

for i, question in enumerate(questions, 1):
    print(f"\n{'=' * 50}")
    print(f"Turn {i}: {question}")
    print("=" * 50)

    conv.add_user(question)

    start = time.time()
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        system=[
            {
                "type": "text",
                "text": system_message,
                "cache_control": {"type": "ephemeral"},  # explicit breakpoint on system
            },
        ],
        messages=conv.get_messages(),
    )
    elapsed = time.time() - start

    assistant_reply = response_text(response)
    conv.add_assistant(assistant_reply)

    print(f"\nAssistant: {assistant_reply[:200]}{'...' if len(assistant_reply) > 200 else ''}")
    print()
    print_usage(response, elapsed)
```


---
## 选择合适的方式 {#choosing-an-approach}

| | 自动缓存 | 显式断点 |
|---|---|---|
| **易用性** | 只需一行改动 | 必须放置并移动 `cache_control` 标记 |
| **多轮对话** | 断点自动向前移动 | 由你管理断点位置 |
| **精细控制** | 不支持 | 最多 4 个独立断点 |
| **混合 TTL** | 自动断点使用单一 TTL | 每个断点可使用不同 TTL |
| **可组合使用** | 可以——自动缓存与显式缓存可同时使用 | 可以 |

**建议从自动缓存开始。** 它只需极少的工作，就能满足大多数使用场景。只有在需要精细控制时，才切换到显式断点。

### 重要信息 {#key-details}

- **可缓存内容的最小长度：** 因模型而异（例如，Claude Opus 5.5 为 512 个 token）；请参阅下方链接的提示缓存文档。较短的前缀会照常处理，但不会缓存。
- **缓存 TTL：** 默认 5 分钟（每次命中时刷新）。也可使用 1 小时 TTL，基础输入价格为 2 倍。
- **定价：** 缓存写入费用为基础输入价格的 1.25 倍。缓存读取费用为基础输入价格的 0.1 倍或更低，具体取决于模型。
- **断点数量上限：** 每个请求最多可设置 4 个显式断点。自动缓存占用一个断点名额。

详情请参阅[提示缓存文档](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)。
