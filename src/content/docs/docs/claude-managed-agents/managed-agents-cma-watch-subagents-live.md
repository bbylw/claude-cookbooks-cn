---
title: '多智能体：实时观看课程团队协作'
description: '将任务委派给子代理的协调器存在可观测性缺口。会话级流会在模型生成主线程文本时实时预览，但子代理的输出只有在整个回合缓冲完毕后才会显示。如果研究员运行两分钟，你就会有两分钟什么也看不到。'
lastUpdated: 2026-07-15
sidebar:
  order: 11
---

将任务委派给子代理的协调器存在可观测性缺口。会话级流会在模型生成主线程文本时实时预览，但子代理的输出只有在整个回合缓冲完毕后才会显示。如果研究员运行两分钟，你就会有两分钟什么也看不到。

本笔记本结合使用 Managed Agents API 的四项功能来弥补这一缺口：

- **按线程增量流式传输。** 每个会话线程的流都接受与会话级流相同的 `event_deltas` 参数，因此子代理的文本会在它自己的流中实时预览。
- **创建会话时提供初始事件。** `sessions.create` 接受 `initial_events`，因此会话在创建它的同一次调用中就开始工作。
- **设置代理模型的推理力度。** `model.effort` 可以针对每个代理设置 Claude 在每次推理调用中的投入程度。在团队中，这是按角色控制成本的手段。
- **代理更新时版本号可选。** `agents.update` 将当前版本视为可选的并发控制键，而不是必填项。

你将构建一个团队，为七年级科学课规划一周的教学单元：协调器将任务委派给一名标准研究员（可进行网页搜索，推理力度为 high）和一名课程编写者（不能访问网页），然后汇总成教学单元计划。如果你还不熟悉 `multiagent` 协调器模式，可以先看 [`CMA_coordinate_specialist_team.ipynb`](/docs/claude-managed-agents/managed-agents-cma-coordinate-specialist-team/)。本笔记本将在此基础上展开。

## 1. 设置客户端 {#1-set-up-the-client}

这些功能使用标准的 `managed-agents-2026-04-01` beta 标头。本笔记本中的 SDK 调用（`sessions.create` 中的 `initial_events`、线程流中的 `event_deltas`、`model.effort`）需要 `anthropic>=0.118.0`。

```python
%%capture
%pip install -qU "anthropic>=2.0.0" python-dotenv
```


```python
import os

import anthropic
from dotenv import load_dotenv

load_dotenv()

BETAS = ["managed-agents-2026-04-01"]
MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
client = anthropic.Anthropic()
```


## 2. 创建两名专家代理 {#2-create-the-two-specialists}

研究员会使用网页搜索，并设置为 `high` 推理力度，因为标准对齐是一项需要大量判断的工作：它必须权衡哪些表现预期确实适合该教学单元，而不是把找到的内容一股脑列出来。`effort` 放在 `model` 对象中，接受 `low`、`medium`、`high`、`xhigh` 或 `max`（可以是普通字符串，也可以是 `{"type": "high"}`）。并非每个模型都支持所有级别；无效的组合会在创建时被拒绝。

推理力度也是团队控制成本的主要手段：较高的级别允许 Claude 在每次推理调用中使用更多 token，较低的级别则会限制用量。由于它是按代理设置的，你只需为需要的角色投入更多资源。在更大的团队中，可以把格式整理或分流任务的角色降到 `low`，而不影响研究员的预算。

请在代理上设置推理力度，而不是按会话设置：每会话 `model` 覆盖项中的 `effort` 级别不会生效。

网页工具的配置也接受允许和屏蔽域名列表，因此生产环境部署时，可以将研究员限制在可信的标准网站范围内。配置格式请参阅[配置工具集](https://platform.claude.com/docs/en/managed-agents/tools#configuring-the-toolset)。

```python
RESEARCHER_SYSTEM = """You research US middle school science standards.
Given a unit topic and grade level, use web search to find:
- The two or three NGSS performance expectations the unit should target
- What students are expected to already know, and where the topic leads next
- Two or three documented student misconceptions for the topic
Return via send_to_parent:
{"standards": [...], "prior_knowledge": ..., "leads_to": ...,
 "misconceptions": [...], "sources": [...]}"""

standards_researcher = client.beta.agents.create(
    name="standards_researcher",
    description="Finds the NGSS standards and documented misconceptions for a science topic.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-watch-subagents-live"},
    model={"id": MODEL, "effort": "high"},
    system=RESEARCHER_SYSTEM,
    tools=[
        {
            "type": "agent_toolset_20260401",
            "configs": [{"name": "web_search"}, {"name": "web_fetch"}],
        }
    ],
    betas=BETAS,
)
```


课程编写者只会依据协调器交给它的内容开展工作。禁用网页工具，可以让它的课程内容以研究员筛选过的发现为依据，而不是基于新搜索随意返回的内容。

```python
WRITER_SYSTEM = """You write middle school lesson plans.
You will be given a topic, grade level, target standards, and known misconceptions.
Draft five 45-minute lessons, one per day. For each day give:
- Objective (tied to a target standard)
- Warm-up (5 min)
- Main activity (30 min)
- Exit ticket (one question that probes a misconception where possible)
Return via send_to_parent: {"days": [{"day": 1, "objective": ..., "warm_up": ...,
"main_activity": ..., "exit_ticket": ...}, ...]}"""

lesson_writer = client.beta.agents.create(
    name="lesson_writer",
    description="Drafts a day-by-day lesson sequence from standards and misconceptions.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-watch-subagents-live"},
    model={"id": MODEL},
    system=WRITER_SYSTEM,
    tools=[
        {
            "type": "agent_toolset_20260401",
            "configs": [
                {"name": "web_search", "enabled": False},
                {"name": "web_fetch", "enabled": False},
            ],
        }
    ],
    betas=BETAS,
)
```


创建响应会回显解析后的模型配置，包括你未指定的字段。研究员会显示你设置的 `high`，编写者则会显示模型的默认推理力度。如果 `effort` 返回 `None`，说明组织的 beta 标头尚未包含此功能：该字段会被忽略，而不是导致请求被拒绝，因此可以通过这项回显检查功能是否生效。

```python
for agent in (standards_researcher, lesson_writer):
    effort = getattr(agent.model, "effort", None)
    print(f"{agent.name}: {agent.id} v{agent.version} effort={effort and effort.type}")
```


## 3. 创建协调器 {#3-create-the-coordinator}

协调器包含 `multiagent` 名单。系统会根据名单自动注入启动和委派工具，并将每个子代理固定到当前版本。稍后更新研究员时，这种版本固定就很重要。

```python
COORDINATOR_SYSTEM = """You plan one-week teaching units.
Given a topic and grade level:
1. Send the topic and grade to standards_researcher.
2. When the researcher reports back, send the topic, grade, target standards, and
misconceptions to lesson_writer.
3. Write /mnt/session/outputs/unit_plan.md with sections: Overview, Standards alignment,
Day-by-day plan (from the writer), Misconceptions to watch for, Materials.
Keep it under three pages. To revise the plan, rewrite the whole file with the write
tool rather than patching it with edit. While a subagent is working, wait silently: no
status commentary until its report arrives."""

coordinator = client.beta.agents.create(
    name="unit_planner",
    description="Plans one-week teaching units by delegating research and drafting.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-watch-subagents-live"},
    model={"id": MODEL},
    system=COORDINATOR_SYSTEM,
    tools=[{"type": "agent_toolset_20260401"}],
    multiagent={
        "type": "coordinator",
        "agents": [standards_researcher.id, lesson_writer.id],
    },
    betas=BETAS,
)
print(f"{coordinator.name}: {coordinator.id} v{coordinator.version}")
```


## 4. 在创建会话时直接附上首条消息 {#4-start-the-session-with-its-first-message-inline}

如果不使用 `initial_events`，启动会话需要两次调用：先创建会话，再发送 `user.message`。在创建时提供首条消息，就可以将两步合并为一步。该数组最多接受 50 个 `user.message` 和 `user.define_outcome` 事件，并按顺序处理；验证是全有或全无的：任何一个事件验证失败，都不会创建会话。非空列表会在同一次调用中启动代理循环，因此会话返回时已经开始向 `running` 状态推进。

如果你希望根据评分标准对教学单元计划进行评分，可以在此处添加一个 `user.define_outcome` 事件（必须包含 `rubric`，并且每次创建只能有一个）。[`CMA_verify_with_outcome_grader.ipynb`](/docs/claude-managed-agents/managed-agents-cma-verify-with-outcome-grader/) 介绍了这一流程。

```python
import time

env = client.beta.environments.create(
    name="curriculum-studio",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
    betas=BETAS,
)

session = client.beta.sessions.create(
    agent=coordinator.id,
    environment_id=env.id,
    title="Unit plan: water cycle, grade 7",
    initial_events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": "Plan a one-week unit on the water cycle for 7th grade science. "
                    "Classes are 45 minutes. Write the plan to /mnt/session/outputs/unit_plan.md.",
                }
            ],
        }
    ],
    betas=BETAS,
)

deadline = time.monotonic() + 60
while session.status == "idle" and time.monotonic() < deadline:
    time.sleep(1)
    session = client.beta.sessions.retrieve(session.id, betas=BETAS)

print(f"{session.id}: {session.status}")
if session.status == "idle":
    events = client.beta.sessions.events.list(session.id, limit=1, betas=BETAS)
    if next(iter(events), None) is None:
        raise RuntimeError(
            "The session has no events: your organization's beta header does not carry "
            "initial_events yet. The field is dropped at the gateway, not rejected."
        )
    raise RuntimeError(
        "The seeded message is in the event log but the session is still idle after 60s. "
        "Re-run this cell to keep waiting."
    )
```


## 5. 实时查看整个团队 {#5-watch-the-whole-team-live}

预览按设计以线程为范围。一个连接只预览它所读取的线程：会话级流预览主线程，子代理的预览则只会出现在该子代理自己的流中，地址为 `GET /v1/sessions/{session_id}/threads/{thread_id}/stream`。因此，做法是每个线程连接一个流：读取协调器的会话级流；每当 `session.thread_created` 事件宣布有子代理创建时（事件包含 `session_thread_id` 和 `agent_name`），就在后台线程中为该线程的流启动一个监听器。

代码遵循两条规则：

- **预览是临时缓冲区，缓冲事件才是记录。** 增量内容尽力提供，在负载较高时可能会停止。随后到达的缓冲版 `agent.message` 才包含完整内容。SDK 的 `accumulate_managed_agents_event` 助手会将 `event_start`、`event_delta` 和缓冲事件合并成一个快照，并在记录到达时用记录替换预览。每个流连接都应运行一个累加器。
- **不重放。** 如果模型请求开始后才打开连接，就不会收到该请求进行中的增量内容；重新连接也不会重放错过的增量内容。收到 `session.thread_created` 后立即启动监听器，就能从子代理的首次响应开始捕获其工作内容。

每个监听器会在子代理回合结束时发出的 `session.thread_status_idle` 事件到达后退出。

```python
import threading

from anthropic.lib.sessions import accumulate_managed_agents_event

print_lock = threading.Lock()
current_speaker = None
reconciliations = []


def say(speaker, text):
    """Print streamed text, labeling it whenever the speaker changes."""
    global current_speaker
    with print_lock:
        if speaker != current_speaker:
            print(f"\n\n=== {speaker} ===")
            current_speaker = speaker
        print(text, end="", flush=True)


def text_of(event):
    if event is None:
        return ""
    return "".join(block.text for block in event.content if block.type == "text")


def fold_preview(snapshot, ev, speaker):
    """Fold one preview event into the speaker's snapshot and return the new snapshot.

    Prints delta text as it arrives. When the buffered record lands, logs a
    reconciliation row comparing it against the accumulated preview. The id
    check guards the case where every delta for a message was shed: the
    snapshot then still holds the previous message, not a preview of this one.
    """
    if ev.type == "event_delta":
        say(speaker, ev.delta.content.text)
    elif ev.type == "agent.message":
        preview = text_of(snapshot) if snapshot and snapshot.id == ev.id else ""
        final = text_of(ev)
        reconciliations.append((speaker, len(preview), len(final), final.startswith(preview)))
    return accumulate_managed_agents_event(snapshot, ev)


def watch_child(thread_id, agent_name):
    """Stream one child thread, previewing its text as the model generates it."""
    snapshot = None
    with client.beta.sessions.threads.events.stream(
        thread_id,
        session_id=session.id,
        event_deltas=["agent.message"],
        betas=BETAS,
    ) as thread_stream:
        for ev in thread_stream:
            if ev.type in ("event_start", "event_delta", "agent.message"):
                snapshot = fold_preview(snapshot, ev, agent_name)
            elif ev.type == "agent.tool_use":
                detail = ev.input.get("query", "") if ev.name == "web_search" else ""
                say(agent_name, f"\n[{ev.name}] {detail}")
            elif ev.type in ("session.thread_status_idle", "session.thread_status_terminated"):
                break
```


主循环会对协调器的文本使用相同的 `fold_preview`，并处理仅在主线程中出现的协调事件：子代理启动时的 `session.thread_created`、协调器交接任务时的 `agent.thread_message_sent`，以及子代理汇报结果时的 `agent.thread_message_received`。从子代理线程交叉转发的工具调用会带有 `session_thread_id`，因此主循环会跳过它们：子代理自己的监听器会显示这些调用。

任何 `session.status_idle` 事件都会结束循环；如果停止原因不是 `end_turn`，则会打印停止原因：如果会话正等待工具确认或已耗尽重试次数，就应该结束单元格，而不是让它一直挂起。两个循环也会在收到已终止状态事件时退出，这样不可恢复的会话错误会结束单元格，而不会让流保持打开。

```python
watchers = []
snapshot = None

with client.beta.sessions.events.stream(
    session.id, event_deltas=["agent.message"], betas=BETAS
) as stream:
    for ev in stream:
        if ev.type in ("event_start", "event_delta", "agent.message"):
            snapshot = fold_preview(snapshot, ev, "unit_planner")
        elif ev.type == "session.thread_created":
            say("unit_planner", f"\n[spawned {ev.agent_name}]")
            watcher = threading.Thread(
                target=watch_child,
                args=(ev.session_thread_id, ev.agent_name),
                daemon=True,
            )
            watcher.start()
            watchers.append(watcher)
        elif ev.type == "agent.thread_message_sent":
            say("unit_planner", f"\n[task sent to {ev.to_agent_name}]")
        elif ev.type == "agent.thread_message_received":
            say("unit_planner", f"\n[{ev.from_agent_name} reported back]")
        elif ev.type == "agent.tool_use" and not ev.session_thread_id:
            # session_thread_id marks a call cross-posted from a child thread;
            # that child's watcher already shows it
            say("unit_planner", f"\n[{ev.name}]")
        elif ev.type == "session.status_terminated":
            break
        elif ev.type == "session.status_idle":
            if ev.stop_reason.type != "end_turn":
                say("unit_planner", f"\n[idle without end_turn: {ev.stop_reason.type}]")
            break

for watcher in watchers:
    watcher.join(timeout=60)
if any(watcher.is_alive() for watcher in watchers):
    print("\n[a child stream is still open after the join timeout]")
```


如果流成功连接，但始终只收到缓冲事件，说明 `event_deltas` 参数被移除而不是遭到拒绝：这是 beta 标头未包含该功能的特征。线程流 URL 返回 404，说明路径错误或缺少 managed-agents beta 标头（线程端点受 beta 功能门控）。路径应为 `/threads/{thread_id}/stream`，而不是 `/threads/{thread_id}/events/stream`。

完整的流式传输约定（增量内容的形态、协调保证以及故障排查表）见[事件与流式传输](https://platform.claude.com/docs/en/managed-agents/events-and-streaming#event-deltas)。

## 6. 将预览与记录进行核对 {#6-check-the-preview-against-the-record}

将预览中的增量内容拼接起来，会得到缓冲事件文本的一个前缀：是前缀，不一定是全文，因为负载较高时可能会丢弃增量内容。这项保证使协调过程只需执行一次替换即可。下方每一行都是一条缓冲版 `agent.message`，并与记录到达时累加器构建的预览进行比较。

```python
for agent_name, preview_chars, final_chars, is_prefix in reconciliations:
    print(
        f"{agent_name:22s} preview {preview_chars:5d} chars | "
        f"final {final_chars:5d} chars | preview is prefix: {is_prefix}"
    )
```


## 7. 阅读教学单元计划 {#7-read-the-unit-plan}

协调器的提示要求使用整文件 `write` 调用编写计划，因此完整文档会保存在事件日志中，对该文件的最后一次 `write` 就是最终版本。如果你自己的代理使用 `edit` 修补文件，请直接读取文件，而不要重放写入操作。

```python
unit_plan = ""
for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS):
    if (
        ev.type == "agent.tool_use"
        and ev.name == "write"
        and ev.input.get("file_path", "").endswith("unit_plan.md")
    ):
        unit_plan = ev.input["content"]  # keep the last write, in case of revisions

# Show the structure rather than the full plan. Print unit_plan to read it all.
for line in unit_plan.splitlines():
    if line.startswith("#"):
        print(line)
```


## 8. 无需往返读取版本号即可更新提示词 {#8-ship-a-prompt-change-without-the-version-round-trip}

假设审阅反馈要求每项对齐说明旁边都必须标注标准代码。`agents.update` 将代理当前的 `version` 视为可选的并发控制键：省略它时，更新会无条件应用，服务器会自动递增版本号。配置脚本无需先读取代理，再将其写回。

如果可能有多个写入者并发操作，请提供 `version`（不匹配时会返回 409，确保你始终从已知状态进行更新）。如果代理由单一流程负责管理，则可以省略，例如 CI 作业同步已签入的代理定义时。

```python
updated = client.beta.agents.update(
    standards_researcher.id,
    system=RESEARCHER_SYSTEM
    + "\nCite the performance expectation code (for example MS-ESS2-4) next to every "
    "alignment claim.",
    betas=BETAS,
)
print(f"standards_researcher v{standards_researcher.version} -> v{updated.version}")
```


对多智能体配置有一项注意事项：协调器的名单在创建时固定了研究员的版本，因此现有协调器会继续将任务委派给旧版本。更新协调器（其 `multiagent` 字段，或任意字段）即可根据子代理的最新版本重新解析名单。

## 9. 清理 {#9-clean-up}

```python
from utilities import wait_for_idle_status

wait_for_idle_status(client, session.id)
client.beta.sessions.archive(session.id, betas=BETAS)
client.beta.environments.archive(env.id, betas=BETAS)
print("archived")
```
