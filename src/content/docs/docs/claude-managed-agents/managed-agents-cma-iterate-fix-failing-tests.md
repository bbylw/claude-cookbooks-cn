---
title: '迭代：执行 → 观察 → 修复'
description: '这是入门笔记本。你将通过完成智能体最普遍的工作，了解 Managed Agents API 的接口：尝试操作、查看结果、再试一次。我们会上传一个包含两个预设 bug 的小型包，让智能体通过测试，然后观察它反复执行这一流程、运行测试、读取 traceback、编辑代码、重新运行，直到所有测试通过。'
lastUpdated: 2026-04-08
sidebar:
  order: 3
---

这是入门笔记本。你将通过完成智能体最普遍的工作，了解 Managed Agents API 的接口：尝试操作、查看结果、再试一次。我们会上传一个包含两个预设 bug 的小型包，让智能体通过测试，然后观察它反复执行这一流程、运行测试、读取 traceback、编辑代码、重新运行，直到所有测试通过。

一路上，你会看到本指南其余部分所依赖的所有 API 形式：agent / environment / session、文件挂载、事件流和归档调用。完成本笔记本后，你就掌握了端到端驱动智能体所需的一切。

## 概念 {#concepts}

需要了解的三种资源：

- **Agent**，可复用的配置（模型、系统提示词、工具）
- **Environment**，容器模板（软件包、网络）
- **Session**，将 agent 与 environment 绑定，挂载 agent 所需的文件，并生成事件流

你只需创建一次 agent 和 environment，就可以在多个 session 中重复使用。每个 session 都是一次独立完整的运行。

```python
import os
from pathlib import Path

from anthropic import Anthropic

MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")

client = Anthropic()
FIXTURE = Path("example_data") / "iterate"
```


## 1. 创建 agent {#1-create-the-agent}

系统提示词有意保持简洁。我们希望 agent 自行摸索迭代流程，而不是照着逐步脚本执行；测试输出已经足够清楚地说明了任务，无需更多引导。

`agent_toolset_20260401` 是内置工具集，包含 bash、read、write、edit、glob、grep、web_fetch 和 web_search。将 `permission_policy` 设为 `always_allow` 后，agent 就可以直接运行这些工具，无需来回请求确认。

```python
agent = client.beta.agents.create(
    name="cookbook-iterate",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-iterate-fix-failing-tests"},
    model=MODEL,
    system=(
        "You are a debugging agent. Your job is to make failing tests pass. "
        "Run the tests, read the failures, fix the code, repeat until green. "
        "Stop when every assertion passes."
    ),
    tools=[
        {
            "type": "agent_toolset_20260401",
            "default_config": {
                "enabled": True,
                "permission_policy": {"type": "always_allow"},
            },
        }
    ],
)
```


## 2. 创建 environment {#2-create-the-environment}

Environment 是容器模板。`type: cloud` 会在 Anthropic 托管的沙盒中运行。`networking: limited` 会阻止任意出站流量；本笔记本完全不需要网络访问，因此我们将网络限制起来。

```python
env = client.beta.environments.create(
    name="cookbook-iterate-env",
    config={"type": "cloud", "networking": {"type": "limited"}},
)
```


## 3. 上传未通过的测试 {#3-upload-the-failing-tests}

通过 Files API 上传文件以获取 ID。我们会在第 4 步将它们挂载到 session 上。

`calc.py` 中有两个预设 bug，`test_calc.py` 中有三个能捕捉这些 bug 的断言。其中一个失败用例（`test_mean`）是另外两个问题引发的后续结果，这也让 agent 悄悄学到了不要过度修复：`mean()` 内部会调用 `add` 和 `divide`，所以修复这两个函数后，`test_mean` 就会自动通过，无需直接编辑 `mean()`。

```python
calc_file = client.beta.files.upload(
    file=("calc.py", (FIXTURE / "calc.py").read_bytes(), "text/x-python")
)
test_file = client.beta.files.upload(
    file=("test_calc.py", (FIXTURE / "test_calc.py").read_bytes(), "text/x-python")
)
print(f"uploaded: {calc_file.id}, {test_file.id}")
```


## 4. 创建 session {#4-create-the-session}

Session 会将 agent 与 environment 绑定，挂载 agent 所需的文件，并启动一个全新的容器。`resources=` 用于在 agent 启动前将数据放入容器；编排笔记本会展示如何使用同一个字段克隆 GitHub 仓库，而不是逐个挂载文件。

文件会挂载到 `/mnt/session/uploads/<mount_path>` 下，并且是只读的。agent 必须先将文件复制到 `/mnt/user` 或 `/tmp` 这类可写目录，才能编辑它们；你希望稍后取回的内容则应放在 `/mnt/session/outputs/` 中。

```python
session = client.beta.sessions.create(
    environment_id=env.id,
    agent={"type": "agent", "id": agent.id, "version": agent.version},
    resources=[
        {"type": "file", "file_id": calc_file.id, "mount_path": "calc.py"},
        {"type": "file", "file_id": test_file.id, "mount_path": "test_calc.py"},
    ],
    title="Get the tests green",
)
print(f"session: {session.id}")
```


## 5. 驱动 agent 并观察其工作 {#5-drive-the-agent-and-watch-it-work}

分两步：发送包含任务的 `user.message` 事件，然后读取事件流，直到 agent 到达 `end_turn`。

事件流是一个服务器发送事件连接。我们使用它而不是轮询（参见文末的侧栏），因为 agent 会花大约 30 秒进行迭代，我们希望实时看到每一轮的进展。

需要记住两种模式：

1. **先打开事件流，再发送消息。** `with` 代码块会打开 SSE 连接；在代码块内发送的任何内容都能确保被观察到。如果先发送再打开连接，处于竞争窗口期间触发的事件可能会丢失。
2. **当 `stop_reason.type == "end_turn"` 时，在 `session.status_idle` 处退出。** Session 在等待输入时会进入空闲状态，无论是轮次结束，还是需要响应自定义工具调用时都会如此。`stop_reason.type` 可以区分这两种情况；`end_turn` 是我们的退出信号。gate 笔记本会展示同一流程中 `requires_action` 的情况。

```python
with client.beta.sessions.events.stream(session.id) as stream:
    client.beta.sessions.events.send(
        session_id=session.id,
        events=[
            {
                "type": "user.message",
                "content": [
                    {
                        "type": "text",
                        "text": (
                            "The tests in /mnt/session/uploads/test_calc.py are "
                            "failing. Copy both files into /mnt/user, iterate "
                            "on calc.py until every test passes, then write the "
                            "final calc.py to /mnt/session/outputs/calc.py. "
                            "pytest isn't installed here, run the assertions "
                            "directly with `python3 -c ...` instead."
                        ),
                    }
                ],
            }
        ],
    )
    print("--- iterate loop ---")
    for ev in stream:
        match ev.type:
            case "agent.message":
                for b in ev.content:
                    if b.type == "text":
                        print(b.text, end="")
            case "agent.tool_use":
                print(f"\n[{ev.name}]")
            case "session.status_idle" if ev.stop_reason and ev.stop_reason.type == "end_turn":
                break
            case "session.status_terminated":
                break
```


这个 `match ev.type:` 代码块是标准的流式处理模式。本指南中的其他笔记本都会从 `utilities.py` 导入 `stream_until_end_turn` 来使用它，而不会重复编写这个循环。下面的验证步骤也会用到它。

`wait_for_idle_status` 是 `utilities.py` 中的第二个辅助函数。它用于处理第 7 步提示框中描述的竞态：即使事件流已经返回 `session.status_idle`，session 记录中的服务器端 `status` 字段仍可能短暂显示为 `running`，此时立即调用 `archive()` 会返回 400。该辅助函数会持续轮询 `sessions.retrieve`，直到字段状态稳定下来。在流式处理后紧接着归档的代码中需要用到它。

```python
from utilities import stream_until_end_turn, wait_for_idle_status
```


## 6. 验证 {#6-verify}

不要只听 agent 怎么说。独立地重新运行每一条断言，并打印最终的 `calc.py`。如果 agent 修复过度，或在最后一次循环测试与轮次结束之间引入了回归，这一步就能发现问题。

```python
client.beta.sessions.events.send(
    session_id=session.id,
    events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": (
                        "Re-run every assertion from "
                        "/mnt/session/uploads/test_calc.py one more time "
                        "against your final calc.py with `python3 -c ...` "
                        "to confirm they all pass, then cat the final "
                        "/mnt/session/outputs/calc.py."
                    ),
                }
            ],
        }
    ],
)
stream_until_end_turn(client, session.id)
```


## 7. 清理 {#7-cleanup}

归档是将 session、environment 或 agent 标记为已完成的方式。它会拆除任何仍在运行的容器，停止将该资源计入工作区配额，并在默认列表视图中隐藏它；但会保留记录、配置和事件历史，供审计使用，也方便之后按 ID 获取该资源。如果要彻底删除记录，大多数资源还提供单独的 `delete` 端点（operate 笔记本会详细介绍资源生命周期），但在一次运行结束时，通常使用 `archive` 就可以了。

```python
wait_for_idle_status(client, session.id)
client.beta.sessions.archive(session.id)
client.beta.environments.archive(env.id)
client.beta.agents.archive(agent.id)
print("archived")
```


## 侧栏：使用轮询而不是流式处理 {#sidebar-polling-instead-of-streaming}

如果 agent 要花几秒以上的时间完成任务，并且你想实时查看进度，第 5 步的流式处理模式是合适的选择。对于较短的任务，或是不希望维持长时间 HTTP 连接的生产环境代码，也可以通过轮询 `events.list` 来完成相同的操作：

```python
client.beta.sessions.events.send(session_id=..., events=[...])
while True:
    time.sleep(2)
    events = client.beta.sessions.events.list(session.id).data
    last = events[-1] if events else None
    if last and last.type == "session.status_terminated":
        break
    if (
        last
        and last.type == "session.status_idle"
        and last.stop_reason
        and last.stop_reason.type == "end_turn"
    ):
        break
# walk events to print agent.message text
```

权衡如下：

想要观察 agent 的工作过程时，流式处理更有优势。每次工具调用、每条部分消息、每次状态转换，都会在服务器发出后立即到达；开发新工作流时，这正是你想要的体验。代价是需要维持长时间的 SSE 连接：你的进程必须在整个轮次期间保持运行，无法中断后再恢复；如果恰好在不合适的时候发生网络中断，流可能会在中途断开，而且没有简单可靠的方式恢复到断开前的位置。

在相反的情况下，轮询更有优势。它是无状态的，进程重启后也能继续运行，并且能与不希望保持连接的 webhook 处理器和队列工作进程轻松配合。代价是延迟和进度不可见：你要等到下一次轮询才会看到任何内容，因此反馈速度受轮询间隔限制；轮次耗时较长时，在任务完成前看起来就像毫无进展。

在生产环境中，如果 agent 可能运行数分钟，而处理程序又无法维持长时间连接，那么就应该使用轮询模式（或其生产环境对应方案，即 gate 笔记本中展示的 `session.status_idled` webhook）。

## 后续可以做什么 {#where-to-go-next}

迭代循环是最简单的 agent 循环形式。本目录中的四个配套笔记本会基于相同的 API 形式，展示其他可驱动的工作流：

- [`CMA_orchestrate_issue_to_pr.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_orchestrate_issue_to_pr.ipynb) — 多轮 agent 在更长的工具链中保留状态：读取 issue、编写修复、创建 PR、处理 CI 失败、回应审查意见并合并。
- [`CMA_explore_unfamiliar_codebase.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_explore_unfamiliar_codebase.ipynb) — 展示 agent 初次进入陌生仓库时的基础定位模式，并埋设了一个过时文档陷阱。还会展示如何使用 `sessions.resources.add` 向正在运行的 session 中添加更多上下文。
- [`CMA_gate_human_in_the_loop.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_gate_human_in_the_loop.ipynb) — 通过自定义工具 `decide()` 和 `escalate()` 实现人在回路中的工作流。涵盖 `requires_action` 导致的空闲状态往返，以及并行工具调用去重。
- [`CMA_operate_in_production.ipynb`](/docs/claude-managed-agents/managed-agents-cma-operate-in-production/) — 生产环境配置指南：由 vault 提供凭据的 MCP、用于在不维持长时间连接时实现 HITL 的 `session.status_idled` webhook，以及资源生命周期的 CRUD 操作。
