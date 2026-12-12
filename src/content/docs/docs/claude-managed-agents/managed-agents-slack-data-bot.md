---
title: '使用 Claude Managed Agents 构建 Slack 数据分析机器人'
description: '你将使用 Bolt for Python（Slack 官方应用构建框架），把 data_analyst_agent.ipynb 中的智能体封装成 Slack 机器人。提及机器人并附上问题和 CSV 文件，即可获得发布在对话串中的叙述式报告。后续消息会在同一会话中继续处理。'
lastUpdated: 2026-04-08
sidebar:
  order: 2
---

## 简介 {#introduction}

你将使用 [Bolt for Python](https://docs.slack.dev/tools/bolt-python/)（Slack 官方应用构建框架），把 [`data_analyst_agent.ipynb`](/docs/claude-managed-agents/managed-agents-data-analyst-agent/) 中的智能体封装成 Slack 机器人。提及机器人并附上问题和 CSV 文件，即可获得发布在对话串中的叙述式报告。后续消息会在同一会话中继续处理。

```text
用户：@databot 第一季度收入由什么因素驱动？  [sales.csv]
    │
    ▼
机器人上传 CSV 并启动智能体会话
    │
    ▼
机器人将智能体的进度持续更新到对话串
    │
    ▼
机器人将完成的报告发布到对话串
```

### 你将学到 {#what-youll-learn}

- 如何通过 Slack 提及启动智能体运行
- 如何通过对话串更新展示智能体进度
- 如何将完成的报告发布回对话串
- 如何通过后续回复延续对话

### 前置条件 {#prerequisites}

1. 运行下面的安装单元格。

2. 创建一个 [Slack 应用](https://api.slack.com/apps)：选择 **Create New App → From a manifest**，粘贴 [`slack_app_manifest.yaml`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/example_data/slack_data_bot/slack_app_manifest.yaml)，然后将应用安装到你的工作区。该清单会启用 Socket Mode（Slack 通过 WebSocket 传送事件，因此不需要公开 URL）和所需权限范围。然后获取两个令牌：

   - **OAuth & Permissions** → 复制 Bot User OAuth Token（`xoxb-...`）
   - **Basic Information → App-Level Tokens** → 创建一个权限范围为 `connections:write` 的令牌（`xapp-...`）

   在你希望机器人加入的频道中，运行 `/invite @databot`。

3. 运行 [`data_analyst_agent.ipynb`](/docs/claude-managed-agents/managed-agents-data-analyst-agent/)，它会将 `ANALYST_ENV_ID`、`ANALYST_AGENT_ID` 和 `ANALYST_AGENT_VERSION` 保存到 `.env`。

下面的设置单元格会提示你输入 Slack 令牌，并将其保存到 `.env`，这样重启时就不必重新输入（也可以事先将令牌添加到 `.env`，跳过提示）。`.env` 已列入 `.gitignore`——切勿将其提交到版本控制。如果你暂时没有可用的 Slack 工作区，仍然可以阅读代码——每个部分都会说明其作用——但要运行机器人则需要工作区。

```python
%%capture
%pip install -q "anthropic>=2.0.0" python-dotenv slack_bolt requests markdown-to-mrkdwn
```


```python
import io
import os
import threading
from getpass import getpass

import requests
from anthropic import Anthropic
from dotenv import load_dotenv, set_key
from markdown_to_mrkdwn import SlackMarkdownConverter
from slack_bolt import App
from slack_bolt.adapter.socket_mode import SocketModeHandler

load_dotenv(override=True)

# Prompt for Slack tokens on first run and save them to .env.
for key in ("SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"):
    if not os.environ.get(key):
        os.environ[key] = getpass(f"{key}: ")
        set_key(".env", key, os.environ[key])

client = Anthropic()
app = App(token=os.environ["SLACK_BOT_TOKEN"])

for key in ("ANALYST_ENV_ID", "ANALYST_AGENT_ID", "ANALYST_AGENT_VERSION"):
    if not os.environ.get(key):
        raise RuntimeError(f"{key} not set. Run data_analyst_agent.ipynb first.")

# Set these from the IDs saved by the data analyst notebook. Reusing
# the agent and environment avoids re-provisioning on every bot restart.
ANALYST_AGENT = {
    "id": os.environ["ANALYST_AGENT_ID"],
    "version": int(os.environ["ANALYST_AGENT_VERSION"]),
}
ANALYST_ENV_ID = os.environ["ANALYST_ENV_ID"]

# thread_ts -> session_id, so follow-ups land in the same session.
# Sessions stay open for replies. In production, persist this and
# archive sessions when threads go stale.
thread_sessions: dict[str, str] = {}

mrkdwn = SlackMarkdownConverter()
```


## 1. 在提及机器人时启动会话 {#1-start-a-session-when-the-bot-is-mentioned}

Bolt 会向每个处理函数传入一个 `ack` 回调；调用它即可告知 Slack 已收到事件。Slack 会重试任何未在[三秒内](https://docs.slack.dev/apis/events-api/#responding)确认的事件，因此 `on_mention` 会立即调用 `ack()`，并将耗时操作（上传文件、创建会话、流式处理）交给后台线程中的 `start_analysis` 执行。

每次提及都会创建一个会话，你可以在 [Console](https://platform.claude.com/) 的 **Sessions** 下打开该会话，查看完整追踪记录。

```python
@app.event("app_mention")
def on_mention(event, say, ack):
    ack()
    channel = event["channel"]
    thread_ts = event.get("thread_ts") or event["ts"]
    # Mention text arrives as "<@BOTID> question"; drop the mention prefix.
    question = event["text"].split(">", 1)[-1].strip()
    slack_file = (event.get("files") or [None])[0]

    say(text="On it. Analyzing now.", thread_ts=thread_ts)
    # Run the slow work in a background thread so this handler
    # returns within Slack's 3s limit.
    threading.Thread(target=start_analysis, args=(channel, thread_ts, question, slack_file)).start()


def start_analysis(channel: str, thread_ts: str, question: str, slack_file: dict | None) -> None:
    try:
        # If the mention had a file attached, pull it from Slack and
        # re-upload to the Anthropic Files API so the session can mount it.
        resources = []
        if slack_file:
            resp = requests.get(
                slack_file["url_private"],
                headers={"Authorization": f"Bearer {app.client.token}"},
                timeout=30,
            )
            resp.raise_for_status()
            mime = slack_file.get("mimetype", "text/csv")
            uploaded = client.beta.files.upload(
                file=(slack_file["name"], io.BytesIO(resp.content), mime)
            )
            mount = "/mnt/session/uploads/data.csv"
            resources.append({"type": "file", "file_id": uploaded.id, "mount_path": mount})
            question += f"\n\nThe data is mounted at {mount}."

        # One session per Slack thread. Store the thread coordinates in
        # metadata so anyone reading the event stream knows where to reply.
        session = client.beta.sessions.create(
            environment_id=ANALYST_ENV_ID,
            agent={"type": "agent", **ANALYST_AGENT},
            resources=resources,
            # Titles are capped at 80 chars and can't contain Unicode
            # control/format characters (Slack sometimes inserts them).
            title="".join(c for c in question if c.isprintable())[:80],
            metadata={"slack_channel": channel, "slack_thread_ts": thread_ts},
        )
        thread_sessions[thread_ts] = session.id

        # Send the question as a user.message event. The agent starts
        # working immediately; relay_stream posts its progress to the thread.
        client.beta.sessions.events.send(
            session.id,
            events=[{"type": "user.message", "content": [{"type": "text", "text": question}]}],
        )
        relay_stream(session.id, channel, thread_ts)
    except Exception as e:
        app.client.chat_postMessage(
            channel=channel, thread_ts=thread_ts, text=f"Analysis failed: {type(e).__name__}: {e}"
        )
```


## 2. 将进度和结果转发到对话串 {#2-relay-progress-and-results-to-the-thread}

下面定义的 `relay_stream` 函数连接了两个 API：它从 Anthropic 会话事件流读取内容，并将其发布到 Slack。函数会持续循环，直到智能体进入空闲状态，然后发布最终摘要，并上传智能体生成的文件。

`files.list(scope_id=...)` 会返回会话中的所有文件——包括我们上传的 CSV 和智能体生成的文件。我们会筛选出 `downloadable == True` 的文件，这样只有智能体生成的输出（报告、图表）会被发回 Slack，而不会把用户自己的输入文件也发回去。

```python
def relay_stream(session_id: str, channel: str, thread_ts: str) -> None:
    summary = ""
    posted_progress = False
    for ev in client.beta.sessions.events.stream(session_id):
        t = ev.type
        if t == "agent.message":
            # Keep the latest text block; it becomes the final summary.
            for b in ev.content:
                if b.type == "text" and b.text.strip():
                    summary = b.text
        elif t == "agent.tool_use" and not posted_progress:
            # Post a one-time progress update when the agent starts
            # running commands.
            app.client.chat_postMessage(
                channel=channel, thread_ts=thread_ts, text="Running analysis..."
            )
            posted_progress = True
        elif t == "session.status_idle":
            break
        elif t == "session.status_terminated":
            trace = f"https://platform.claude.com/sessions/{session_id}"
            app.client.chat_postMessage(
                channel=channel,
                thread_ts=thread_ts,
                text=f"Session terminated unexpectedly. Trace: {trace}",
            )
            return

    # Turn is done. Post the summary, then upload any generated files.
    if summary:
        text = mrkdwn.convert(summary)
        if len(text) > 3900:  # Slack text limit ~4000 chars
            text = text[:3900] + "\n_(truncated)_"
        app.client.chat_postMessage(channel=channel, thread_ts=thread_ts, text=text)
    outputs = client.beta.files.list(scope_id=session_id, betas=["managed-agents-2026-04-01"])
    for f in outputs.data:
        if not f.downloadable:
            continue
        content = client.beta.files.download(f.id).read()
        app.client.files_upload_v2(
            channel=channel, thread_ts=thread_ts, filename=f.filename, content=content
        )
```


## 3. 在同一会话中处理后续问题 {#3-handle-follow-ups-in-the-same-session}

在对话串中的回复会成为现有会话中的下一轮对话——无需再次 `@mention` 机器人。容器文件系统和对话历史会在不同轮次之间保留。

```python
def continue_session(session_id: str, channel: str, thread_ts: str, text: str) -> None:
    try:
        client.beta.sessions.events.send(
            session_id,
            events=[{"type": "user.message", "content": [{"type": "text", "text": text}]}],
        )
        relay_stream(session_id, channel, thread_ts)
    except Exception as e:
        app.client.chat_postMessage(
            channel=channel, thread_ts=thread_ts, text=f"Analysis failed: {type(e).__name__}: {e}"
        )


@app.event("message")
def on_thread_reply(event, ack):
    ack()
    thread_ts = event.get("thread_ts")
    # Only handle human replies in a thread where we already started
    # a session. Skip edits/deletes and other message subtypes.
    if event.get("subtype"):
        return
    if not thread_ts or event.get("bot_id") or thread_ts not in thread_sessions:
        return
    threading.Thread(
        target=continue_session,
        args=(thread_sessions[thread_ts], event["channel"], thread_ts, event["text"]),
    ).start()
```


## 4. 运行机器人 {#4-run-the-bot}

下面的单元格会连接 Slack 并开始监听。机器人运行期间，该单元格会一直阻塞——完成后，点击 ■ 中断按钮将其停止。

在机器人已加入的任意频道中，提及机器人并附上 CSV 文件。机器人会先发布进度，然后在对话串中发布摘要和 `report.html`：

<img src="https://raw.githubusercontent.com/anthropics/claude-cookbooks/main/managed_agents/example_data/slack_data_bot/slack_thread.png" alt="Slack thread showing the bot's analysis" width="600" />

在对话串中回复，即可针对同一份数据继续深入分析。

```python
SocketModeHandler(app, os.environ["SLACK_APP_TOKEN"]).start()
```


## 后续步骤 {#next-steps}

你已经将分析智能体封装成 Slack 机器人：提及机器人会启动会话，事件流会将进度转发到对话串，输出文件会上传，回复则会延续同一段对话。

- 替换 [`data_analyst_agent.ipynb`](/docs/claude-managed-agents/managed-agents-data-analyst-agent/) 中智能体的系统提示词，以调整其分析风格。重新运行该笔记本会创建一个新智能体，并将其 ID 保存到 `.env`，供机器人读取。
- 将 `thread_sessions` 持久化到数据库，让对话在机器人重启后仍然保留。
- 将机器人从此笔记本中移出：把代码复制到 `.py` 文件，并部署到任何能够维持长期 WebSocket 连接的环境中。
