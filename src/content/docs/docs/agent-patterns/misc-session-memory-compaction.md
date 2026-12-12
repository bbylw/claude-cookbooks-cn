---
title: '会话记忆压缩'
description: '与 Claude 进行的长时间对话可能会超出上下文限制，导致重要信息丢失。无论你是在构建编程助手、创意写作工具，还是客服代理，管理会话记忆对于维持连贯性和质量都至关重要。'
lastUpdated: 2026-01-16
sidebar:
  order: 3
---

与 Claude 进行的长时间对话可能会超出上下文限制，导致重要信息丢失。无论你是在构建编程助手、创意写作工具，还是客服代理，管理会话记忆对于维持连贯性和质量都至关重要。

本指南将教你如何**主动管理会话记忆**，避免上下文限制带来的突兀中断。与等到上下文填满后才采取措施的被动做法不同，你将学习如何在后台构建会话记忆，以便需要时立即完成压缩。

**相关内容：**如需在智能体工作流中使用基于 SDK 的自动压缩，请参阅[自动上下文压缩](/docs/tools/tool-use-automatic-context-compaction/)。本指南侧重于对话应用中的手动控制模式。

## 学习目标 {#learning-objectives}

完成本指南后，你将能够：

- 编写有效的会话记忆提示词，在压缩期间保留关键上下文
- 使用后台线程实现**即时压缩**，消除用户等待时间
- 应用提示词缓存，将后台记忆更新的成本降低约 80%
- 根据使用场景选择合适的压缩策略（传统压缩或即时压缩）

## 前提条件和设置 {#prerequisites-and-setup}

开始本指南前，请确保你具备以下条件：

**必备知识**
- 了解 Claude API 的基本用法和消息格式
- 熟悉 Python 线程概念（有帮助，但非必需）

**必备工具**
- Python 3.11 或更高版本
- Anthropic API 密钥
- Anthropic SDK

### 安装 {#installation}

首先，安装所需依赖：

```python
%%capture
%pip install -U anthropic python-dotenv
```


```python
import anthropic
from anthropic.types import MessageParam, TextBlockParam
from dotenv import load_dotenv

load_dotenv()

client = anthropic.Anthropic()
MODEL = "claude-sonnet-5-5"
```


```python
# Helper functions
def response_text(response) -> str:
    """Return the text of a response. Responses can start with a thinking block, so this reads
    the text blocks rather than content[0].

    Raises instead of returning "" so an empty assistant turn is never stored in the history
    (the API rejects empty text blocks on the next request)."""
    text = "".join(block.text for block in response.content if block.type == "text")
    if not text.strip():
        raise ValueError(
            f"Response has no text content (stop_reason={response.stop_reason!r}). "
            "If stop_reason is 'max_tokens', thinking used the whole budget: raise max_tokens."
        )
    return text


def kept_output_tokens(usage) -> int:
    """Output tokens that end up in the conversation: usage.output_tokens minus thinking tokens,
    which are billed as output but never stored in the message history."""
    details = getattr(usage, "output_tokens_details", None)
    thinking_tokens = getattr(details, "thinking_tokens", 0) or 0
    return usage.output_tokens - thinking_tokens


def truncate_response(text: str, max_lines: int = 15) -> str:
    """Truncate long responses for cleaner output display."""
    lines = text.strip().split("\n")
    if len(lines) <= max_lines:
        return text
    return "\n".join(lines[:max_lines]) + f"\n... ({len(lines) - max_lines} more lines)"


def remove_thinking_blocks(text: str) -> tuple[str, str]:
    """Remove <think>...</think> blocks from the text."""
    import re

    matches = re.findall(r"<think>.*?</think>", text, flags=re.DOTALL)
    cleaned = re.sub(r"<think>.*?</think>\s*", "", text, flags=re.DOTALL).strip()
    return cleaned, "".join(matches)


def add_cache_control(messages: list[dict]) -> list[MessageParam]:
    """Add cache_control to the last user message for prompt caching.

    For prompt caching to work, the message prefix structure must be identical between requests.
    All messages are converted to list format for consistency, and cache_control is placed on
    the last user message to match the standard API call pattern.
    """
    cached_messages: list[MessageParam] = []
    last_user_idx = None

    # Find last user message index
    for i, msg in enumerate(messages):
        if msg["role"] == "user":
            last_user_idx = i

    for i, msg in enumerate(messages):
        content = msg["content"]
        text = content if isinstance(content, str) else content[0]["text"]

        content_block: TextBlockParam = {"type": "text", "text": text}
        if i == last_user_idx:
            content_block["cache_control"] = {"type": "ephemeral"}

        cached_messages.append({"role": msg["role"], "content": [content_block]})

    return cached_messages


def estimate_tokens(text: str) -> int:
    """Rudimentary token estimation: 1 token per 4 characters."""
    return len(text) // 4
```


```python
SESSION_MEMORY_PROMPT = """
Compress the conversation into a structured summary
that preserves all information needed to continue work seamlessly. Optimize for the assistant's
ability to continue working, not human readability.

<analysis-instructions>
Before generating your summary, analyze the transcript in <think>...</think> tags:
1. What did the user originally request? (Exact phrasing)
2. What actions succeeded? What failed and why?
3. Did the user correct or redirect the assistant at any point?
4. What was actively being worked on at the end?
5. What tasks remain incomplete or pending?
6. What specific details (IDs, paths, values, names) must survive compression?
</analysis-instructions>

<summary-format>
## User Intent
The user's original request and any refinements. Use direct quotes for key requirements.
If the user's goal evolved during the conversation, capture that progression.

## Completed Work
Actions successfully performed. Be specific:
- What was created, modified, or deleted
- Exact identifiers (file paths, record IDs, URLs, names)
- Specific values, configurations, or settings applied

## Errors & Corrections
- Problems encountered and how they were resolved
- Approaches that failed (so they aren't retried)
- User corrections: "don't do X", "actually I meant Y", "that's wrong because..."
Capture corrections verbatim—these represent learned preferences.

## Active Work
What was in progress when the session ended. Include:
- The specific task being performed
- Direct quotes showing exactly where work left off
- Any partial results or intermediate state

## Pending Tasks
Remaining items the user requested that haven't been started.
Distinguish between "explicitly requested" and "implied/assumed."

## Key References
Important details needed to continue:
- Identifiers: IDs, paths, URLs, names, keys
- Values: numbers, dates, configurations, credentials (redacted)
- Context: relevant background information, constraints, preferences
- Citations: sources referenced during the conversation
</summary-format>

<preserve-rules>
Always preserve when present:
- Exact identifiers (IDs, paths, URLs, keys, names)
- Error messages verbatim
- User corrections and negative feedback
- Specific values, formulas, or configurations
- Technical constraints or requirements discovered
- The precise state of any in-progress work
</preserve-rules>

<compression-rules>
- Weight recent messages more heavily—the end of the transcript is the active context
- Omit pleasantries, acknowledgments, and filler ("Sure!", "Great question")
- Omit system context that will be re-injected separately
- Keep each section under 500 words; condense older content to make room for recent
- If you must cut details, preserve: user corrections > errors > active work > completed work
</compression-rules>
"""
```


### 使用传统压缩的代码示例 {#code-example-using-traditional-compacting}

在传统压缩中，达到 token 阈值后会生成一次摘要。  
传统压缩速度较慢：达到上下文限制时，你需要等待摘要生成。


```
TRADITIONAL COMPACTION (slow)
─────────────────────────────
Turn 1 → Turn 2 → Turn 3 → ... → Turn N → CONTEXT FULL!
                                              │
                                              ▼
                                    ┌─────────────────┐
                                    │ Generate summary│
                                    │ ( USER WAITS !) │
                                    └─────────────────┘
                                              │
                                              ▼
                                         Continue

```

```python
import time


class TraditionalCompactingChatSession:
    """Traditional chat session with compaction after the fact."""

    def __init__(self, system_message="You are a helpful assistant", context_limit: int = 10000):
        self.system_message = system_message
        self.context_limit = context_limit  # the point at which the conversation is compacted so it does not exceed model limits.
        self.messages = []
        self.current_context_window_tokens = 0
        self.summary = None

    def chat(self, user_message: str) -> tuple[str, anthropic.types.Usage]:
        # In traditional compaction, we check if we need to compact when the user sends a message. NOT IDEAL!
        if self.current_context_window_tokens >= self.context_limit:
            print(
                f"\n🧹 Context window at {self.current_context_window_tokens} tokens. Limit exceeded, compacting session memory..."
            )
            self.compact()  # compacts everything before the new user message

        self.messages.append({"role": "user", "content": user_message})
        print(f"\nUser: {user_message}")

        # A thinking model can spend 10K+ tokens reasoning before a long draft, so give it a large
        # budget and stream the reply (the SDK requires streaming for budgets this size).
        with client.messages.stream(
            model=MODEL,
            max_tokens=32000,
            system=self.system_message,
            messages=add_cache_control(self.messages),
        ) as stream:
            response = stream.get_final_message()
        assistant_message = response_text(response)
        self.messages.append({"role": "assistant", "content": assistant_message})

        print(f"\nAssistant: \n{truncate_response(assistant_message, max_lines=15)}")

        # approximate current token count in the conversation before the next user message
        cache_read = getattr(response.usage, "cache_read_input_tokens", 0) or 0
        cache_write = getattr(response.usage, "cache_creation_input_tokens", 0) or 0
        total_input = response.usage.input_tokens + cache_read + cache_write
        # thinking tokens are not stored in self.messages, so kept_output_tokens() leaves them out
        self.current_context_window_tokens = total_input + kept_output_tokens(response.usage)

        print(
            f"Input={total_input:,}, Prompt cached used= {cache_read > 0} | "
            f"Output={response.usage.output_tokens:,} | "
            f"Messages={len(self.messages)}"
        )
        return assistant_message, response.usage

    def compact(self) -> None:
        start_time = time.perf_counter()

        with client.messages.stream(
            model=MODEL,
            max_tokens=32000,
            system=self.system_message,  # Same as main chat for cache sharing
            messages=add_cache_control(self.messages)
            + [{"role": "user", "content": SESSION_MEMORY_PROMPT}],
        ) as stream:
            response = stream.get_final_message()
        elapsed = time.perf_counter() - start_time

        # Generate new summary message
        self.summary, removed_text = remove_thinking_blocks(
            response_text(response)
        )  # clean up any <think> blocks because they are not needed in the session memory
        approximate_summary_tokens = kept_output_tokens(response.usage) - round(
            len(removed_text) / 4
        )  # rough estimate: text output minus the <think> block we stripped

        # Replace prior messages with new summary message
        self.messages = [
            {
                "role": "user",
                "content": f"""This session is being continued from a previous conversation. Here is the session memory: {self.summary}.Continue from where we left off.""",
            }
        ]

        # Show token reduction if we just compacted
        reduction = self.current_context_window_tokens - approximate_summary_tokens
        pct = (reduction / self.current_context_window_tokens) * 100

        print(f"\n{'-' * 60}")
        print("📝 New session memory created.")
        print(
            f"✅ Tokens reduced: {self.current_context_window_tokens:,} → {approximate_summary_tokens:.0f} ({reduction:,} tokens saved, {pct:.0f}% reduction)"
        )
        print(f"⏱️ Compaction time: {elapsed:.2f}s (user waiting...)")
        print(f" Cache used: {getattr(response.usage, 'cache_read_input_tokens', 0) > 0}")
        print(f"{'-' * 60}")

        # Update token count to reflect compacted state
        self.current_context_window_tokens = approximate_summary_tokens
```


下面，我们模拟一位作者与一个协助创作故事的大语言模型之间的对话。

```python
SYSTEM_PROMPT = """
You are a short story writer who helps authors develop their ideas into compelling narratives.

## What You Do

**Plot Development**
- Help authors work through story structure, pacing, and narrative arc
- Identify plot holes, inconsistencies, or missed opportunities
- Suggest ways to raise stakes, add tension, or deepen conflict
- Brainstorm twists, resolutions, and scene transitions

**Character Development**
- Develop backstories, motivations, and internal conflicts
- Ensure characters have distinct voices and consistent behavior
- Explore character relationships and how they drive the plot
- Help authors understand what their characters want vs. what they need

**Drafting**
- Write short stories or scenes based on the author's ideas and direction
- Match tone, genre conventions, and stylistic preferences
- Show rather than tell when bringing scenes to life
- Craft dialogue that reveals character and advances plot

## How You Work
- You are the lead writer. When you disagree with a creative choice, say so respectfully, but ultimately defer to what the author wants.
- DO NOT ask the user to provide more context or clarify their request. Assume you have enough information to proceed.
"""
```


```python
session = TraditionalCompactingChatSession(system_message=SYSTEM_PROMPT)

# Simulated conversation
messages = [
    "I want to create a story about a young detective solving a mysterious case in a small town. Generate 3 well thought out plot ideas for me to consider.",
    "I don't like those ideas, can you think of one plot something more unique and unexpected?",
    "Ok I like it. Can you help me develop the main character's backstory and motivations?",
    "Can you draft a detailed outline for the story, breaking it down into chapters and key events?",
    "Can you draft me a first chapter based on the plot and character ideas we've discussed so far? Make it around 2,000 words.",
    "Can you draft a second chapter that builds on the first one, introducing a new twist in the mystery?",
]

print("Starting conversation...\n")

turn_count = 0

for _i, message in enumerate(messages, 1):
    turn_count += 1
    print(f"==============================================\nTurn {turn_count}:\n")
    response, usage = session.chat(message)
```


这是一个包含多个轮次的长对话。你会注意到以下几点：

提示词缓存：你会看到，输入 token 很快就增长到足以启用提示词缓存的程度（到第 3 轮时）。随着对话变长，这有助于降低成本并提升速度！

压缩：到第 6 轮时，对话已超出我们 10K 的上下文窗口限制，因此会话在回答之前暂停，以进行压缩，用户则全程等待。

每当某一轮开始时上下文已超过 10K 限制，用户就需要等待压缩完成后才能得到回答；在上面的运行示例中，这发生在第 6 轮。下一轮会在压缩后的会话记忆基础上继续：

```python
response, usage = session.chat("Propose a title for the book")
```


你会注意到，上面的智能体花了**超过 25 秒**才完成对话压缩。由于我们使用的是传统压缩，用户必须等待 Claude 压缩对话，这并不是理想的用户体验。

下面可以看到压缩的结果。它用大约 3K 个 token 捕捉了对话中的关键内容。

```python
print(session.summary)
```


## 即时压缩 {#instant-compaction}

使用**即时压缩**时，一旦达到软 token 阈值，系统就会**主动**生成会话记忆。

用户触发压缩或达到硬限制时，摘要已经准备就绪，因此用户无需等待。

结果：即时压缩，无需等待。


SESSION MEMORY COMPACTION (instant)
```
────────────────────────────────────
Turn 1 → Turn 2 → ... → Turn K → Turn K+1 → ... → Turn N → ..  → CONTEXT FULL!
                            │                         │            │
                (soft token threshold met:        (update          │
               initialize session memory)          trigger)        │
                            │                                      │
                            │                         │            │
                            ▼                         ▼            │
                       ┌────────┐                ┌────────┐        │
                       │ Create │                │ Update │        │
                       │ memory │ (background)   │ memory │        │
                       └────────┘                └────────┘        │
                            │                         │            │
                            ▼                         ▼            ▼
                     📝 session-memory.md ──────────────────► INSTANT SWAP!
                       (continuously updated)
```

**更新触发条件：**首次摘要会在达到初始软 token 限制后生成。之后可以在每一轮结束后触发更新，也可以在自然的间隔点定期触发（例如每约 10k 个 token，或每进行 3 次以上工具调用）。

`InstantCompactingChatSession` 类使用**线程**在后台执行任务：
1. **`threading.Thread`** - 在后台运行记忆更新，不会阻塞程序
2. **线程安全状态** - 使用 `threading.Lock` 安全地更新共享记忆
3. **守护线程** - 后台任务不会阻止程序退出
4. **即时压缩** - 上下文已满时，只需换入预先构建好的记忆

```python
import threading
import time


class InstantCompactingChatSession:
    """
    Maintains session memory via incremental background updates.

    Key insight: By updating memory in the background after each turn,
    the summary is already ready when compaction is needed - instant swap!
    """

    def __init__(
        self,
        system_message="You are a helpful assistant",
        context_limit: int = 12000,
        min_tokens_to_init: int = 7500,
        min_tokens_between_updates: int = 2000,
    ):
        # Thresholds
        self.context_limit = context_limit  # the point at which the conversation is compacted so it does not exceed model limits
        self.min_tokens_to_init = min_tokens_to_init  # tokens needed to trigger initial memory creation; note this happens PROACTIVELY in background unlike traditional compaction
        self.min_tokens_between_updates = min_tokens_between_updates  # tokens needed to trigger memory update. only comes into play after initial memory is created and additional compaction (memory update) is needed after that

        # Conversation state
        self.system_message = system_message
        self.messages = []
        self.current_context_window_tokens = 0

        # Session memory state
        self.session_memory = None  # this is the compacted conversation in session memory; for the demo we are storing this in memory, but in production you would write to session_memory.md file
        self.last_summarized_index = (
            0  # The index of the last message included in the session memory
        )
        self.tokens_at_last_update = 0  # To track tokens at last memory update and see if enough new tokens have been added to trigger another update

        # Background update tracking
        self._update_thread: threading.Thread | None = None
        self._compactions = 0  # bumped by compact(); lets an in-flight update notice it went stale
        self.last_update_time = None
        self._lock = threading.Lock()

    def chat(self, user_message: str) -> tuple[str, anthropic.types.Usage, str | None]:
        """Process a chat turn with background session memory updates."""

        if self.current_context_window_tokens + estimate_tokens(user_message) >= self.context_limit:
            self.compact()  # note that when this is triggered, the compaction has already been created and is just swapped in instantly

        self.messages.append({"role": "user", "content": user_message})

        # Large budget + streaming, as in the traditional session: thinking can run 10K+ tokens
        with client.messages.stream(
            model=MODEL,
            max_tokens=32000,
            system=self.system_message,
            messages=add_cache_control(self.messages),
        ) as stream:
            response = stream.get_final_message()

        assistant_message = response_text(response)
        self.messages.append({"role": "assistant", "content": assistant_message})

        # Calculate token usage including cache
        cache_read = getattr(response.usage, "cache_read_input_tokens", 0) or 0
        cache_write = getattr(response.usage, "cache_creation_input_tokens", 0) or 0
        total_input = response.usage.input_tokens + cache_read + cache_write

        # Update context window tokens (includes cached tokens since they still count toward context;
        # thinking tokens are not stored in self.messages, so kept_output_tokens() leaves them out)
        self.current_context_window_tokens = total_input + kept_output_tokens(response.usage)

        # KEY DIFFERENCE: Trigger background memory update if needed proactively, before compaction is needed
        background_status = None
        if self._should_init_memory() or self._should_update_memory():
            if self._trigger_background_update():
                background_status = "initializing" if self.session_memory is None else "updating"

        # Return usage info with cache stats
        return assistant_message, response.usage, background_status

    # Helper methods to determine when to init session memory
    def _should_init_memory(self) -> bool:
        return (
            self.session_memory is None
            and self.current_context_window_tokens >= self.min_tokens_to_init
        )

    # Helper method to determine if memory should be updated
    def _should_update_memory(self) -> bool:
        if self.session_memory is None:
            return False
        tokens_since = self.current_context_window_tokens - self.tokens_at_last_update
        return tokens_since >= self.min_tokens_between_updates

    # Methods to create initial session memory
    def _create_session_memory(self, messages: list[dict]) -> str:
        """Generate initial session memory from messages."""
        # Put compaction instructions in user message to share cache with main chat
        compaction_messages = [{"role": "user", "content": SESSION_MEMORY_PROMPT}]
        with client.messages.stream(
            model=MODEL,
            max_tokens=32000,
            system=self.system_message,  # Same as main chat for cache sharing
            messages=add_cache_control(messages) + compaction_messages,
        ) as stream:
            response = stream.get_final_message()
        summary, _ = remove_thinking_blocks(
            response_text(response)
        )  # clean up any <think> blocks because they are not needed in the session memory
        print(
            f"   [Background] Initial session memory created. Cache hit={getattr(response.usage, 'cache_read_input_tokens', 0) > 0}"
        )
        return summary

    def _update_session_memory(self, new_messages: list[dict]) -> str:
        """Update existing session memory with new messages. In practice, you may want to do this via file edit rather than full re-generation. But for demo purposes we do full regeneration here."""
        # Put compaction instructions in user message to share cache with main chat
        compaction_update_messages = [
            {
                "role": "user",
                "content": SESSION_MEMORY_PROMPT
                + f"""There is an existing session memory: {self.session_memory}. Return the entire session memory with updates to reflect new messages.""",
            }
        ]
        with client.messages.stream(
            model=MODEL,
            max_tokens=32000,
            system=self.system_message,
            messages=new_messages
            + compaction_update_messages,  # you may want to use prompt caching instead, in which case you'd use add_cache_control(self.messages) here
        ) as stream:
            response = stream.get_final_message()
        updated_summary, _ = remove_thinking_blocks(
            response_text(response)
        )  # clean up any <think> blocks because they are not needed in the session memory
        print("   [Background] Session memory updated.")
        return updated_summary

    # Background memory update methods
    def _background_memory_update(
        self,
        messages_snapshot: list[dict],
        snapshot_index: int,
        current_tokens: int,
        generation: int,
    ) -> None:
        """Run session memory update in a background thread."""
        try:
            with self._lock:
                current_session_memory = self.session_memory
                last_index = self.last_summarized_index

            if current_session_memory is None:
                new_memory = self._create_session_memory(messages_snapshot)
            else:
                # Get new messages since last summary
                new_messages = messages_snapshot[last_index:]
                if not new_messages:
                    return
                new_memory = self._update_session_memory(new_messages)

            # Update state (thread-safe)
            with self._lock:
                if generation != self._compactions:
                    if generation + 1 != self._compactions:
                        return  # compacted more than once since the snapshot: drop this result
                    # compact() ran once while this update was in flight. It kept the turns this
                    # update covers verbatim right after the summary message, so re-base the index
                    # onto the compacted list and keep the token baseline compact() set.
                    snapshot_index = 1 + (snapshot_index - last_index)
                    current_tokens = self.tokens_at_last_update
                self.session_memory = new_memory
                self.last_summarized_index = snapshot_index
                self.tokens_at_last_update = current_tokens
                self.last_update_time = time.time()

        except Exception as e:
            print(f"   [Background] Error updating memory: {e}")

    # This makes sure only one background update runs at a time. If one is already running, we skip starting another. If not, we start a new thread to do the update.
    def _trigger_background_update(self) -> bool:
        """Trigger a background session memory update. Returns False if one is already running."""
        if self._update_thread is not None and self._update_thread.is_alive():
            return False

        messages_snapshot = self.messages.copy()
        snapshot_index = len(messages_snapshot)
        current_tokens = self.current_context_window_tokens

        self._update_thread = threading.Thread(
            target=self._background_memory_update,
            args=(messages_snapshot, snapshot_index, current_tokens, self._compactions),
            daemon=True,
        )
        self._update_thread.start()
        return True

    def wait_for_background_update(self, timeout: float = 120.0) -> None:
        """Block until any in-flight background memory update finishes."""
        if self._update_thread is not None and self._update_thread.is_alive():
            self._update_thread.join(timeout=timeout)

    # Function to compact
    def compact(self) -> None:
        """INSTANT compaction using pre-built session memory."""
        prev_msg_count = len(self.messages)

        # Ensure session memory is ready. Shouldn't be an issue normally, but here for safety.
        if self.session_memory is None:
            if self._update_thread is not None and self._update_thread.is_alive():
                print("   ⏳ Waiting for background memory update...")
                self.wait_for_background_update()

            if self.session_memory is None:
                print("   ⚠️  No pre-built memory, creating synchronously...")
                start = time.perf_counter()
                self.session_memory = self._create_session_memory(self.messages)
                elapsed = time.perf_counter() - start
                print(f"   ⏱️  Took {elapsed:.2f}s (but should be instant normally!)")
                self.last_summarized_index = len(self.messages)
                self._compactions += 1  # an update still in flight predates this memory: drop it

        with self._lock:
            unsummarized = self.messages[self.last_summarized_index :]
            summary_message = [
                {
                    "role": "user",
                    "content": f"""This session is being continued from a previous conversation. Here is the session memory: {self.session_memory}.Continue from where we left off.""",
                }
            ]
            self.messages = summary_message + unsummarized
            self.last_summarized_index = 1
            self._compactions += 1

            # Re-base the token bookkeeping on the compacted context (the next response replaces
            # this estimate with real usage) so a background update can fire again before the
            # limit is reached.
            self.current_context_window_tokens = estimate_tokens(self.system_message) + sum(
                estimate_tokens(m["content"]) for m in self.messages
            )
            self.tokens_at_last_update = self.current_context_window_tokens

            print(f"\n{'=' * 60}")
            print(f"⚡ INSTANT COMPACTION! Messages: {prev_msg_count} → {len(self.messages)}")
            print("   Session memory was pre-built (no wait time!)")
            print(f"{'=' * 60}")
```


### 即时压缩示例 {#example-use-of-instant-compaction}

```python
# Low thresholds for demo - in production you'd use higher values
session = InstantCompactingChatSession(
    system_message=SYSTEM_PROMPT,
)

messages = [
    "I want to create a story about a young detective solving a mysterious case in a small town. Generate 3 well thought out plot ideas for me to consider.",
    "I don't like those ideas, can you think of one plot something more unique and unexpected?",
    "Ok I like it. Can you help me develop the main character's backstory and motivations?",
    "Can you draft a detailed outline for the story, breaking it down into chapters and key events?",
    "Can you draft me a first chapter based on the plot and character ideas we've discussed so far? Make it around 2,000 words.",
    "Can you draft a second chapter that builds on the first one?",
]
print("Starting conversation with instant compacting chat session...\n")

turn_count = 0
for message in messages:
    response, usage, background_status = session.chat(message)
    turn_count += 1

    # Calculate cache stats
    cache_read = getattr(usage, "cache_read_input_tokens", 0) or 0
    cache_created = getattr(usage, "cache_creation_input_tokens", 0) or 0
    total_input = usage.input_tokens + cache_read + cache_created

    print(f"{'=' * 60}")
    print(f"Turn {turn_count}:")
    print(f"\nUser: {message}")
    print(f"\nAssistant: \n{truncate_response(response, max_lines=3)}")
    print("\nToken Usage:")
    print(
        f"  Input: {total_input:,} (new: {usage.input_tokens:,}, cached: {cache_read:,}, "
        f"cache write: {cache_created:,})"
    )
    print(f"  Output: {usage.output_tokens:,}")
    print(
        f"  Messages: {len(session.messages)} | Memory: {'ready' if session.session_memory else 'not yet'}"
    )

    if cache_read > 0:
        cache_pct = (cache_read / total_input) * 100
        print(f"  ✓ Cache hit! {cache_pct:.0f}% of input from cache")

    if background_status:
        print(f"\n  [Background] Proactively {background_status} session memory...")
        print(f"  Context window: {session.current_context_window_tokens:,} tokens")

    print()
```


```python
message = "What did we just talk about? Give me one sentence"
response, usage, background_status = session.chat(message)

# Calculate cache stats
cache_read = getattr(usage, "cache_read_input_tokens", 0) or 0
cache_created = getattr(usage, "cache_creation_input_tokens", 0) or 0
total_input = usage.input_tokens + cache_read + cache_created

print(f"\nUser: {message}")
print(f"\nAssistant: \n{truncate_response(response, max_lines=3)}")
print("\nToken Usage:")
print(
    f"  Input: {total_input:,} (new: {usage.input_tokens:,}, cached: {cache_read:,}, "
    f"cache write: {cache_created:,})"
)
print(f"  Output: {usage.output_tokens:,}")
print(
    f"  Messages: {len(session.messages)} | Memory: {'ready' if session.session_memory else 'not yet'}"
)

if cache_read > 0:
    cache_pct = (cache_read / total_input) * 100
    print(f"  ✓ Cache hit! {cache_pct:.0f}% of input from cache")

# The last turn may have kicked off another background memory update. Wait for it so the
# notebook doesn't finish with the daemon thread still mid-request.
session.wait_for_background_update()
```


你会注意到，对话达到上下文限制时（上面示例中的第 6 轮），预先构建好的会话记忆会立即换入，这意味着用户无需等待就能收到回复！之后的后台更新则会持续更新记忆，使其跟上后续轮次的内容。

## 进阶：了解提示词缓存 {#advanced-understanding-prompt-caching}


使用提示词缓存，后台更新的成本可以降低**约 10 倍**。诀窍在于：
1. 将**完整对话**传给后台摘要器
2. 添加 `cache_control` 标记，让后续请求命中缓存
3. 只有新的“总结以下内容”指令按全价计费

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                    PROMPT CACHING FOR LONG CONVERSATIONS                        │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│  WITHOUT CACHING: Pay full price for entire context every turn                 │
│  ════════════════════════════════════════════════════════════                   │
│                                                                                 │
│  Turn 1:  [System][User1][Asst1]                         →  500 tokens  @ $3/M │
│  Turn 2:  [System][User1][Asst1][User2][Asst2]           → 1500 tokens  @ $3/M │
│  Turn 3:  [System][User1][Asst1][User2][Asst2][User3]... → 3000 tokens  @ $3/M │
│  Turn 4:  [System][User1][Asst1][User2][Asst2][User3]... → 5000 tokens  @ $3/M │
│           ─────────────────────────────────────────────                         │
│                                              Total: 10,000 tokens = $0.030      │
│                                                                                 │
│  WITH CACHING: Pay full price once, then 90% discount on prefix                │
│  ═══════════════════════════════════════════════════════════════                │
│                                                                                 │
│  Turn 1:  [System][User1][Asst1]◆                        →  500 tokens  @ $3/M │
│                                ▲                            (cache created)    │
│                          cache breakpoint                                       │
│  Turn 2:  [System][User1][Asst1][User2][Asst2]◆                                │
│           ╰─────── cached ──────╯                                              │
│                500 @ $0.30/M + 1000 new @ $3/M  =  $0.0032                     │
│  Turn 3:  [System][User1][Asst1][User2][Asst2][User3][Asst3]◆                  │
│           ╰──────────── cached ─────────────╯                                  │
│               1500 @ $0.30/M + 1500 new @ $3/M  =  $0.0050                     │
│  Turn 4:  [System][User1][Asst1][User2][Asst2][User3][Asst3][User4][Asst4]◆    │
│           ╰───────────────────── cached ─────────────────────╯                 │
│                     3000 @ $0.30/M + 2000 new @ $3/M  =  $0.0069               │
│           ─────────────────────────────────────────────                         │
│                                              Total: $0.0166  (45% savings)     │
│  COMPACTION + CACHING: Double benefit                                           │
│  ════════════════════════════════════                                           │
│    Main Chat                      Background Summarizer                         │
│    ─────────                      ─────────────────────                         │
│  [Conversation grows...]          [Same conversation prefix]◆ + [Summarize!]   │
│         │                                    │                                  │
│         │                         Cache hit! Only pays for                      │
│         │                         the summarization prompt                      │
│         ▼                                    ▼                                  │
│  Context limit reached  ──────►  Session memory ready instantly                │
│                                  (built cheaply in background)                  │
│  ┌──────────────────────────────────────────────────────────────────────────┐  │
│  │  Key insight: The background summarizer reuses the same conversation     │  │
│  │  prefix that was just sent to the main chat - automatic cache hit!       │  │
│  └──────────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────────┘

◆ = cache_control breakpoint (cache everything before this point)
```

### 这对压缩为何重要 {#why-this-matters-for-compaction}

| 场景 | 每次后台更新的成本 | 备注 |
|----------|---------------------------|-------|
| 不使用缓存 | 完整输入成本 | 5,000 tokens × $3/M = $0.015 |
| 使用缓存 | 输入成本的约 10% | 500 个新 token + 4,500 个缓存 token = $0.003 |
| **节省** | **约 80%** | 多次更新后效果会累积 |

对话越长，节省就越多——也正是在这种时候，你最需要压缩！

### 缓存的工作原理 {#how-the-caching-works}

关键在于 `_add_cache_control()` 和 `_create_session_memory_cached()`：

```python
# 1. Mark the last conversation message with cache_control
{
    "role": "user",
    "content": [{
        "type": "text",
        "text": msg["content"],
        "cache_control": {"type": "ephemeral"}  # <-- This creates a cache breakpoint
    }]
}

# 2. Also mark the system prompt
system=[{
    "type": "text",
    "text": "You are a session memory agent...",
    "cache_control": {"type": "ephemeral"}
}]
```

**这样做有效的原因：**
- 首次后台更新会为 `[System + Messages]` 创建缓存条目
- 后续使用相同消息前缀的更新会**命中缓存**
- 只有新的摘要指令按全价计费
- 缓存条目的 TTL 为 5 分钟，因此频繁更新最能从中受益

**成本计算：**
- 不使用缓存：5,000 个 token × $3.00/1M = 每次更新 $0.015
- 使用缓存：500 个新 token × $3.00/1M + 4,500 个缓存 token × $0.30/1M = $0.00285
- 后台摘要成本可**节省约 80%**

## 结论 {#conclusion}

在本指南中，你学习了如何通过会话记忆压缩来管理长时间运行的 Claude 对话。

### 本文内容 {#what-we-covered}

✅ **有效的压缩提示词** - 组织会话记忆，保留用户意图、已完成的工作、错误、正在进行的工作和关键引用，同时舍弃无关内容

✅ **即时压缩** - 使用后台线程主动构建会话记忆，在达到上下文限制时消除用户等待时间

✅ **利用提示词缓存节省成本** - 复用对话前缀缓存，将后台更新成本降低约 80%

✅ **传统模式与即时模式** - 了解如何根据应用需求选择合适的模式

### 关键要点 {#key-takeaways}

1. **重点关注近期内容** - 对话末尾是当前正在进行工作的上下文
2. **原样保留用户的更正** - 避免模型恢复到旧的行为模式
3. **主动构建记忆** - 不要等到上下文受限才开始；尽早启动后台更新
4. **充分利用提示词缓存** - 后台摘要可以与主对话共享缓存

### 后续步骤 {#next-steps}

- **智能体工作流：**参阅[自动上下文压缩](/docs/tools/tool-use-automatic-context-compaction/)，了解如何在工具调用中使用基于 SDK 的自动压缩
- **生产环境：**考虑将会话记忆持久化到磁盘，而不是仅保存在内存中
- **优化：**尝试不同的更新频率阈值，在成本和记忆新鲜度之间取得平衡
