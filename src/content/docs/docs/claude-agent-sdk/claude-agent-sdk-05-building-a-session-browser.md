---
title: '构建会话浏览器'
description: '当你将智能体作为产品交付（例如桌面应用、IDE 扩展或内部聊天机器人）时，用户最先提出的需求往往是侧边栏。他们想查看上周二的对话，跳回其中继续交流，也可能想另辟新方向，同时保留原始对话。智能体循环只是产品的一半，另一半则是会话管理。'
lastUpdated: 2026-03-30
sidebar:
  order: 6
---

当你将智能体作为产品交付（例如桌面应用、IDE 扩展或内部聊天机器人）时，用户最先提出的需求往往是侧边栏。他们想查看上周二的对话，跳回其中继续交流，也可能想另辟新方向，同时保留原始对话。智能体循环只是产品的一半，另一半则是会话管理。

Claude Agent SDK 会将每段对话写入磁盘上的 JSONL 记录文件。它还提供了一组函数，用于读取并整理这些记录，因此你无需编写文件解析器，也不用手动遍历 `~/.claude/projects/`，就能构建侧边栏。

**完成本指南后，你将能够：**

- 列出并呈现某个项目的历史会话，支持分页，并展示分支、标题和最后修改时间等元数据
- 将已存储会话中的消息读回 UI，而无需启动智能体
- 为会话重命名、添加标签和筛选，帮助用户整理历史记录
- 在任意位置派生会话，并通过实时 `query()` 调用继续该分支

Claude Code Desktop 和 VS Code 扩展中的会话侧边栏就采用了这种模式。你也可以使用同样的基础功能，为 Agent SDK 构建任何想要的 UI。

## 先决条件 {#prerequisites}

开始本指南前，请确保你具备：

**必备知识**

- Python 基础知识，包括 `async`/`await`
- 对 Agent SDK 的 `query()` 函数有基本了解（入门介绍见 [Notebook 00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/)）

**必备工具**

- Python 3.11 或更高版本
- Claude Code CLI（`npm install -g @anthropic-ai/claude-code`）
- Anthropic API 密钥（[在此获取](https://console.anthropic.com)）

## 设置 {#setup}

安装所需依赖。会话管理函数从 `claude-agent-sdk` v0.1.51 开始提供。

```python
%%capture
%pip install -U "claude-agent-sdk>=0.1.51" python-dotenv pandas
```


从 `.env` 加载 API 密钥并配置模型。这里使用 Haiku，因为演示会话都很短，我们希望成本低、速度快；在实际产品中，你可以根据智能体的需求选择合适的模型。

```python
import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

MODEL = "claude-haiku-5-5"

# All demo sessions live under this project directory. Using a dedicated
# cwd keeps the demo isolated from your real Claude Code sessions.
# Note: this path resolves relative to the kernel's working directory
# (claude_agent_sdk/ when launched per the README).
DEMO_DIR = str(Path("session_browser_demo").resolve())
os.makedirs(DEMO_DIR, exist_ok=True)
print(f"Demo project dir: {DEMO_DIR}")
```


## 第 1 部分：创建一些要管理的会话 {#part-1-create-some-sessions-to-manage}

会话管理函数读取的是 `query()`（或 Claude Code CLI）已经写入的记录。为了有内容可供浏览，我们先运行三段简短对话，并记录它们的会话 ID。

`cwd` 选项用于告知 SDK 这段对话所属的项目目录。记录文件会保存在 `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` 下，因此所有使用相同 `cwd` 的调用都会进入同一个目录。稍后，`list_sessions(directory=...)` 会读取这个目录。

我们禁用工具，并将每次运行限制为一轮，以尽量减少 token 用量。

```python
from claude_agent_sdk import ClaudeAgentOptions, ResultMessage, query


async def run_one_turn(prompt: str) -> str:
    """Run a single-turn conversation and return its session_id."""
    opts = ClaudeAgentOptions(
        model=MODEL,
        cwd=DEMO_DIR,
        max_turns=1,
        allowed_tools=[],  # text-only, no tool loop
        setting_sources=[],  # self-contained: don't load user/project settings
        permission_mode="default",
    )
    session_id = None
    async for msg in query(prompt=prompt, options=opts):
        if isinstance(msg, ResultMessage):
            session_id = msg.session_id
            preview = (msg.result or "")[:80]
            print(f"[{session_id[:8]}] {preview}...")
    if session_id is None:
        raise RuntimeError("No ResultMessage received; check API key and SDK version.")
    return session_id
```


三个提示，三个会话。在实际产品中，这些提示会是用户向智能体提出的各种请求。

```python
prompts = [
    "Give me three name ideas for a CLI tool that manages git worktrees.",
    "Explain the difference between a mutex and a semaphore in one paragraph.",
    "Write a haiku about merge conflicts.",
]

demo_session_ids = []
for p in prompts:
    sid = await run_one_turn(p)
    demo_session_ids.append(sid)

print(f"\nCreated {len(demo_session_ids)} sessions.")
```


## 第 2 部分：列出并检查会话 {#part-2-list-and-inspect-sessions}

## 构建会话列表 {#build-the-session-list}

`list_sessions()` 会扫描项目的记录目录，并按最新优先的顺序返回每个会话的元数据。它会读取文件属性以及每份记录的开头和结尾，因此即使目录中有数百个文件，速度也依然很快。它不会启动子进程，也不会发起 API 调用。

每个 `SDKSessionInfo` 都包含渲染会话选择器条目所需的信息：显示摘要、最后修改时间戳、Git 分支、工作目录，以及你设置的任何自定义标题或标签。

```python
from datetime import datetime

import pandas as pd

from claude_agent_sdk import SDKSessionInfo, list_sessions

sessions = list_sessions(directory=DEMO_DIR)

# Render as a table. In a real UI this would be your sidebar component.
rows = []
for s in sessions:
    rows.append(
        {
            "id": s.session_id[:8],
            "summary": (s.summary[:50] + "...") if len(s.summary) > 50 else s.summary,
            "modified": datetime.fromtimestamp(s.last_modified / 1000).strftime("%H:%M:%S"),
            "branch": s.git_branch or "-",
            "tag": s.tag or "-",
        }
    )

pd.DataFrame(rows)
```


对于较长的历史记录，可以使用 `limit` 和 `offset` 分页。会话选择器通常会先加载第一页，然后在用户滚动时继续获取更多内容：

```python
page_2 = list_sessions(directory=DEMO_DIR, limit=20, offset=20)
```

如果应用已经存储了会话 ID（例如将它与用户记录一起保存在自己的数据库中），而你只需要获取这一条记录，那么使用 `get_session_info()` 会比列出所有会话更省资源。

```python
from claude_agent_sdk import get_session_info

info = get_session_info(demo_session_ids[0], directory=DEMO_DIR)

print(f"Session:      {info.session_id}")
print(f"Summary:      {info.summary}")
print(f"First prompt: {info.first_prompt}")
print(f"Created:      {datetime.fromtimestamp(info.created_at / 1000)}")
print(f"Size:         {info.file_size:,} bytes")
```


## 读取会话消息 {#read-a-sessions-messages}

用户点击侧边栏中的会话后，你需要将其中的对话加载到主视图。`get_session_messages()` 会根据记录重建消息链，并按顺序返回用户和助手的轮次。与列表函数一样，它只读取文件：无需运行智能体。

每个 `SessionMessage` 都包含一个 `type`（`"user"` 或 `"assistant"`）、一个 `uuid`，以及一个 `message` 字典，其结构与 Anthropic Messages API 相同（`role`、`content`）。

```python
from claude_agent_sdk import get_session_messages

messages = get_session_messages(demo_session_ids[0], directory=DEMO_DIR)

for m in messages:
    role = m.type
    # content is a list of blocks; pull out the text ones
    text_parts = [
        b.get("text", "")
        for b in m.message.get("content", [])
        if isinstance(b, dict) and b.get("type") == "text"
    ]
    text = " ".join(text_parts).strip()
    print(f"[{role:>9}] {text[:100]}")
```


对于较长的会话，`limit` 和 `offset` 可以让你一次加载一段消息。聊天视图可以在打开时先加载最近 50 条消息，然后在用户向上滚动时继续获取更早的页面。偏移量按时间顺序（从最早到最新）应用，因此第 0 页就是对话的开头。

## 第 3 部分：使用标题和标签整理会话 {#part-3-organize-with-titles-and-tags}

## 重命名会话 {#rename-a-session}

自动生成的摘要便于快速浏览，但用户往往希望为会话起一个更合适的名字。`rename_session()` 会在记录中追加一条标题信息；下次读取时，`list_sessions()` 会将其作为 `custom_title` 获取。

追加操作开销很低，而且具有幂等性：即使调用两次重命名，也只是以较新的标题为准。文件不会被重写。

```python
from claude_agent_sdk import rename_session

rename_session(demo_session_ids[0], "Worktree CLI naming brainstorm", directory=DEMO_DIR)
rename_session(demo_session_ids[2], "Haiku corner", directory=DEMO_DIR)

# Verify the titles stuck
for s in list_sessions(directory=DEMO_DIR):
    label = s.custom_title or "(auto)"
    print(f"{s.session_id[:8]}  custom_title={label!r}  summary={s.summary[:40]!r}")
```


## 添加标签和筛选 {#tag-and-filter}

标签是附加到会话上的单个字符串。你可以根据产品需求用它进行分类，例如 `"archived"`、`"needs-review"`、`"favorite"`。传入 `None` 即可清除标签。

一种常见做法是软删除：不删除记录文件，而是将其标记为 `"__hidden"`，并在列表视图中过滤掉。这样数据仍然可以恢复。

```python
from claude_agent_sdk import tag_session

# Mark two sessions as favorites, hide the other
tag_session(demo_session_ids[0], "favorite", directory=DEMO_DIR)
tag_session(demo_session_ids[2], "favorite", directory=DEMO_DIR)
tag_session(demo_session_ids[1], "__hidden", directory=DEMO_DIR)


def visible_sessions(directory: str, tag_filter: str | None = None) -> list[SDKSessionInfo]:
    """List sessions, hiding soft-deletes and optionally filtering by tag."""
    results = []
    for s in list_sessions(directory=directory):
        if s.tag == "__hidden":
            continue
        if tag_filter is not None and s.tag != tag_filter:
            continue
        results.append(s)
    return results


favorites = visible_sessions(DEMO_DIR, tag_filter="favorite")
print(f"Visible favorites: {len(favorites)}")
for s in favorites:
    print(f"  {s.session_id[:8]}  [{s.tag}]  {s.custom_title or s.summary}")
```


标签是单个值，而不是列表。如果你需要多个分类维度（例如状态和类别），可以将它们编码到一个字符串中，例如 `"review:urgent"`，并在读取时解析；或者在自己的数据库中以 `session_id` 为键存储更丰富的状态。

## 第 4 部分：派生并继续会话 {#part-4-fork-and-resume}

## 从现有对话分支 {#branch-from-an-existing-conversation}

派生操作会将会话记录复制到一个新文件，并重新映射消息 ID。原始记录不会受到影响。这是“尝试另一种方法”功能的基础：用户可以保留原始对话线程，同时创建一个新线程进行尝试。

`fork_session()` 会写入新文件并返回其 ID。它不会运行智能体，因此派生出的会话会留在磁盘上，直到你使用 `query()` 恢复它。

```python
from claude_agent_sdk import fork_session

source = demo_session_ids[0]

fork = fork_session(
    source,
    directory=DEMO_DIR,
    title="Worktree CLI names (round 2)",
)

print(f"Source: {source}")
print(f"Fork:   {fork.session_id}")

# The fork starts with the same message history as the source
source_msgs = get_session_messages(source, directory=DEMO_DIR)
fork_msgs = get_session_messages(fork.session_id, directory=DEMO_DIR)
print(f"Source has {len(source_msgs)} messages, fork has {len(fork_msgs)}")
```


若要从某个特定位置而非完整历史记录派生，请传入 `up_to_message_id`。派生记录会包含源记录中截至该消息（包括该消息）的所有内容。你可以从 `get_session_messages()[i].uuid` 获取消息 UUID。

## 将派生会话恢复为实时查询 {#resume-the-fork-into-a-live-query}

派生出的会话只是一个记录文件。要将其恢复为正在运行的对话，请将其 ID 传给 `ClaudeAgentOptions.resume`。智能体会加载派生会话的历史记录，并从那里继续。

```python
resume_opts = ClaudeAgentOptions(
    model=MODEL,
    cwd=DEMO_DIR,
    max_turns=1,
    allowed_tools=[],
    setting_sources=[],
    permission_mode="default",
    resume=fork.session_id,
)

async for msg in query(
    prompt="Those were okay. Give me three more names, but punnier.",
    options=resume_opts,
):
    if isinstance(msg, ResultMessage):
        print(f"[fork {fork.session_id[:8]} resumed]")
        print(msg.result)
```


原始会话仍然保持不变。再次列出会话时，你会看到源会话和派生会话作为两条独立记录，各自拥有独立的历史记录。

```python
for s in list_sessions(directory=DEMO_DIR):
    marker = "(fork)" if s.session_id == fork.session_id else "      "
    print(f"{marker} {s.session_id[:8]}  {s.custom_title or s.summary[:50]}")
```


## 清理 {#cleanup}

`delete_session()` 会删除记录文件。这是彻底删除，因此在面向用户的 UI 中，第 3 部分介绍的软删除标签通常是更安全的默认做法。

这里使用它来清理演示所创建的所有内容。

```python
from claude_agent_sdk import delete_session

# Clean up every session in the demo dir, including the fork
for s in list_sessions(directory=DEMO_DIR):
    delete_session(s.session_id, directory=DEMO_DIR)
    print(f"Deleted {s.session_id[:8]}")

remaining = list_sessions(directory=DEMO_DIR)
print(f"\n{len(remaining)} session(s) remaining.")
```


## 总结 {#recap}

我们基于 Agent SDK 的本地记录存储构建了会话浏览器的核心功能：

- **列出会话：**`list_sessions()` 提供了渲染侧边栏所需的全部信息。它读取文件属性以及开头和结尾的片段，而不是解析完整记录，因此具有良好的扩展性。
- **读取会话：**`get_session_messages()` 可以将对话加载回来以供显示，无需启动智能体。
- **整理会话：**`rename_session()` 和 `tag_session()` 会追加元数据，因此开销很低，并且以最近一次调用的结果为准。
- **派生会话：**`fork_session()` 配合 `options.resume`，让用户可以从对话分支并继续交流，同时不影响原始会话。

这些操作都是针对 `~/.claude/projects/` 的纯文件操作。无论智能体子进程是否正在运行，它们都能正常工作，并且可以读取 Claude Code CLI 写入的相同记录。

## 接下来可以做什么 {#where-to-go-next}

- **接入 UI。**这些函数与 UI 无关；将它们封装在 FastAPI 路由或 Electron IPC 处理程序后面，就能构建会话侧边栏的后端。
- **跨主机共享会话。**记录存储在本地磁盘上。若要在多台机器间共享会话，可以同步文件，或将会话 ID 和消息索引到自己的存储中。有关相关模式，请参阅[在磁盘上管理会话](https://docs.claude.com/en/agent-sdk/local-session-management)。
- **TypeScript。**`@anthropic-ai/claude-agent-sdk` 中也提供相同的 API，函数名采用 camelCase（`listSessions`、`forkSession` 等）。请参阅 [TypeScript SDK 参考](https://docs.claude.com/en/agent-sdk/typescript)。
- **了解更大的背景。**Notebook [00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/) 到 [03](/docs/claude-agent-sdk/claude-agent-sdk-03-the-site-reliability-agent/) 介绍如何构建智能体本身。本 Notebook 则介绍如何管理智能体留下的内容。
