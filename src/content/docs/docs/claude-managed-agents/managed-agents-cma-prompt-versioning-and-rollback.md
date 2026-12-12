---
title: '提示词版本管理与回滚'
description: '想象你是一名产品经理，你的产品支持系统使用 LLM 将收到的工单路由给合适的团队。你想调整路由提示词，让更多与 API 相关的工单转给平台团队。以前，提示词保存在代码库中。修改它需要提交 PR、运行 CI 并部署。回滚也需要执行同样的流程。Managed Agents 则将提示词保存在服务端。每次调用 agents.u…'
lastUpdated: 2026-04-07
sidebar:
  order: 6
---

想象你是一名产品经理，你的产品支持系统使用 LLM 将收到的工单路由给合适的团队。你想调整路由提示词，让更多与 API 相关的工单转给平台团队。以前，提示词保存在代码库中。修改它需要提交 PR、运行 CI 并部署。回滚也需要执行同样的流程。Managed Agents 则将提示词保存在服务端。每次调用 `agents.update` 都会生成一个新的不可变版本，会话通过 ID 选择要使用的版本。你仍然会审核并批准提示词变更，但你批准的是配置中的版本号，而不是代码差异；运行中的服务无需重新构建就能获取变更。如果出了问题，只需让调用方改回旧版本即可完成回滚。

在本教程中，我们将创建一个支持工单分类智能体，更新系统提示词，并在性能下降时将其回滚。

完成后，你将：
- 创建一个智能体，并看到它返回 `version: 1`
- 使用带标签的测试集评估指定版本
- 发布提示词 v2，并观察版本号变化
- 无需部署，就将退化的智能体回滚到 v1

## 先决条件 {#prerequisites}

**必需：**
- Python 3.11+
- `anthropic>=2.0.0`
- Anthropic API 密钥
- 本目录中的 `example_data/prompt_versioning_and_rollback/support_tickets.jsonl` 测试数据

## 设置 {#setup}

```python
%%capture
%pip install -q "anthropic>=2.0.0" python-dotenv
```


```python
import json
import os
import time
from collections import defaultdict
from pathlib import Path

from anthropic import Anthropic
from dotenv import load_dotenv

load_dotenv()
if not os.getenv("ANTHROPIC_API_KEY"):
    raise RuntimeError("Set ANTHROPIC_API_KEY in your environment or .env file")

MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
client = Anthropic()
```


## 创建智能体（版本 1） {#create-the-agent-version-1}

首先，我们将创建一个 Environment（智能体运行所用的容器模板），然后创建智能体本身。系统提示词很简短：将每张工单分类到相应的团队和优先级，并且只返回 JSON。

```python
env = client.beta.environments.create(name="ticket-triage-env")
ENV_ID = env.id

V1_SYSTEM = """You are a support-ticket triage agent for a usage-billed API product.
Read the ticket and respond with ONLY a single line of raw JSON (no code fences, no prose):
{"team": "<billing|auth|api-platform|dashboard>", "priority": "<P1|P2|P3>"}
Route based on the customer's actual problem, not surface keywords."""

agent = client.beta.agents.create(
    name="ticket-triage",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-prompt-versioning-and-rollback"},
    model=MODEL,
    system=V1_SYSTEM,
)
AGENT_ID = agent.id
print(f"env={ENV_ID}  agent={AGENT_ID} v{agent.version}")
```


`agents.create` 在我们没有明确要求的情况下，便返回了 `version: 1`。之后每次更新都会生成一个具有相同 `id` 的新版本；我们将使用版本号来固定会话所用的版本，并在需要时回滚。

## 加载带标签的测试集 {#load-the-labelled-test-set}

下面有二十张工单，每个团队五张，并且已经标注了正确的路由结果。这些是我们用于评估的真实标准答案。

```python
fixture = Path("example_data/prompt_versioning_and_rollback/support_tickets.jsonl")
tickets = [json.loads(line) for line in fixture.read_text().splitlines()]
teams = sorted({t["team"] for t in tickets})
print(f"{len(tickets)} tickets across {len(teams)} teams: {teams}")
```


## 评估版本 1 {#score-version-1}

我们来用 v1 处理所有工单，看看效果如何。下面的 `triage` 辅助函数会创建一个固定到指定版本的会话，发送一张工单，轮询 `events.list` 直到会话进入空闲状态，然后从 `agent.message` 事件中解析 JSON 判定结果。

本教程中最重要的是 `sessions.create` 上的 `agent=` 参数。传入普通字符串（`agent=AGENT_ID`）会使用最新版本。传入 `{"type": "agent", "id": ..., "version": ...}` 则会固定到确切的版本，这正是我们进行受控比较所需要的。

```python
def triage(version: int, ticket: dict) -> dict:
    """Run one ticket through a pinned agent version and return its verdict."""
    session = client.beta.sessions.create(
        agent={"type": "agent", "id": AGENT_ID, "version": version},
        environment_id=ENV_ID,
    )
    try:
        prompt = "Subject: " + ticket["subject"] + "\n\n" + ticket["body"]
        client.beta.sessions.events.send(
            session.id,
            events=[{"type": "user.message", "content": [{"type": "text", "text": prompt}]}],
        )
        deadline = time.time() + 60
        while time.time() < deadline:
            events = client.beta.sessions.events.list(session.id).data
            if events and events[-1].type == "session.status_idle":
                break
            time.sleep(1)
        else:
            raise TimeoutError(f"session {session.id} did not idle within 60s")
        agent_events = [e for e in events if e.type == "agent.message"]
        reply = "".join(b.text for e in agent_events for b in e.content)
        return json.loads(reply)
    finally:
        try:
            client.beta.sessions.archive(session.id)
        except Exception:  # noqa: S110
            pass


def score(version: int) -> dict:
    """Evaluate all tickets against the given version and return per-team accuracy."""
    hits = defaultdict(lambda: [0, 0])
    for t in tickets:
        pred = triage(version, t)
        hits[t["team"]][1] += 1
        if pred.get("team") == t["team"]:
            hits[t["team"]][0] += 1
    return dict(hits)


v1_scores = score(version=1)
print("v1 results:")
for team, (correct, total) in sorted(v1_scores.items()):
    print(f"  {team:14s} {correct}/{total}")
```


模型表现不错，几乎所有工单都路由正确。

## 发布版本 2 {#ship-version-2}

现在，产品经理发布了她的变更：添加一条路由规则，告诉智能体，任何涉及 API 用法或速率限制的事项都属于平台团队。`agents.update` 会将智能体更新为新的系统提示词。

```python
V2_SYSTEM = V1_SYSTEM + (
    "\n\nROUTING RULE: If the ticket text mentions API usage, rate limits, quotas, "
    "or request volume, route to api-platform. Apply this rule before any other "
    "consideration; do not second-guess it based on the rest of the ticket."
)
agent = client.beta.agents.update(AGENT_ID, version=agent.version, system=V2_SYSTEM)
print(f"agent {AGENT_ID} now at v{agent.version}")
```


### 代码审查去哪儿了？ {#where-did-code-review-go}

我们刚刚通过一次 API 调用就更改了智能体。在这个笔记本中，这个过程完全没有经过审查；演示时这样做没问题，但生产环境不应该这么做。

`agents.update` 没有内置的审批流程。工作区中的任何密钥都可以调用它。如果调用方传入的是未固定版本的智能体 ID，那么从下一个会话开始，他们就会使用新的提示词。这就是无需部署所要付出的代价，和使用功能开关或通过 API（而不是代码）管理其他配置时的取舍相同。

要恢复审查步骤，可以采用这样的模式：生产调用方始终固定到明确的版本，而*这个固定的版本号*就是变更控制的对象。任何人都可以创建 v2、v3、v10；这些版本会留在服务器上，不会接收任何流量。晋升版本意味着更新配置，告知生产调用方应传入哪个版本；这项更新会经过你们的常规审查流程。这种流程让创建版本变得简单，同时保留完整的 SDLC。它仍然有优势，因为你不必更新生产代码，只需更新配置值，所有运行器便都能获取变更。

## 评估版本 2 {#score-version-2}

采用相同的评估方式，但固定到 v2。新规则的适用范围很广；对于按使用量计费的 API 产品，账单相关工单也会谈到 API 用量。

```python
v2_scores = score(version=agent.version)

for team in sorted(v1_scores):
    c1, n1 = v1_scores[team]
    c2, n2 = v2_scores[team]
    flag = "  <-- regressed" if c2 < c1 else ""
    print(team)
    print(f"  v1: {c1}/{n1}")
    print(f"  v2: {c2}/{n2}{flag}")
```


## 回滚 {#roll-back}

账单相关工单的路由效果变差了。版本 1 仍保存在服务器上。回滚不需要部署；调用方只需改回传入 `version: 1`。

```python
billing = [t for t in tickets if t["team"] == "billing"]
rerun = [triage(version=1, ticket=t).get("team") for t in billing]
print(f"billing tickets via version=1: {rerun.count('billing')}/{len(billing)} correct")
```


由于版本保存在服务端，如果产品经理想继续改进 v2，同时让生产环境保持使用 v1，或者将一小部分流量路由到 v2 作为金丝雀测试，都可以继续使用 v2。修复准备就绪后，她可以创建 v3，并按照相同的流程将其晋升。

## 清理 {#clean-up}

```python
client.beta.agents.archive(AGENT_ID)
client.beta.environments.archive(ENV_ID)
print("archived")
```


## 总结 {#recap}

这里涉及的操作很简单（创建、更新、固定版本、重新固定版本），但将提示词变成服务端的版本化资源后，你就能独立于应用代码来评估和晋升提示词，可以像上文那样通过运行 `update` 来实现，也可以通过更改配置中的版本来实现。

以下几点值得纳入你的工作流程：

- 让生产调用方固定到明确的版本，而不是只传入智能体 ID。新版本在晋升之前不会生效。
- 将固定的版本号视为提示词变更的审批关卡。创建版本属于探索性操作；更新生产环境所固定的版本才需要经过审查。
- 对于影响较大的智能体，可以先将一部分流量路由到新版本并进行比较（如本笔记本所示），再全面晋升。你可以把这种版本管理机制当作功能开关来使用。

### 后续步骤 {#next-steps}

- `client.beta.agents.versions.list(AGENT_ID)` 会返回某个智能体的所有版本。
- `managed_agents/` 中的其他笔记本介绍了会话、自定义工具和端到端模式。
