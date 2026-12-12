---
title: '数据驻留：固定智能体的推理地理位置'
description: '处理受监管数据的智能体在发布前必须回答一个问题：它的模型请求会在哪里运行？如果在代理或运行手册中回答，保证就脱离了实际执行该约束的系统。'
lastUpdated: 2026-07-23
sidebar:
  order: 15
---

处理受监管数据的智能体在发布前必须回答一个问题：它的模型请求会在哪里运行？如果在代理或运行手册中回答，保证就脱离了实际执行该约束的系统。

`model.inference_geo` 将答案设定在智能体定义中。它固定为智能体的模型请求提供服务的地理位置，根据工作区的驻留策略进行验证，并在每一轮中强制执行。因此，该约束会随智能体一起生效，即使智能体发布后策略发生变化，也依然有效。

本笔记本将介绍：

- 将智能体固定为在 `us` 地理位置进行推理，并在会话中确认此设置
- 如何根据工作区的 `allowed_inference_geos` 和 `default_inference_geo` 确定固定的地理位置
- 清除固定设置的更新语义
- 使用 `agent_with_overrides` 覆盖单个会话的地理位置

## 1. 设置客户端 {#1-set-up-the-client}

`inference_geo` 使用标准的 `managed-agents-2026-04-01` beta 标头；要使用带类型的字段，需要 `anthropic>=0.121.0`。

```python
%%capture
%pip install -qU "anthropic>=0.121.0" python-dotenv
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


## 2. 将智能体固定为在美国进行推理 {#2-pin-the-agent-to-us-inference}

`inference_geo` 位于 `model` 配置中，与 `effort` 和 `speed` 并列。可接受的值为 `"global"` 和 `"us"`。如果省略该字段，每个模型请求都会在实际处理时解析为工作区的 `default_inference_geo`。这意味着，之后对工作区默认值的更改会影响已经运行的会话。设置此字段后，地理位置就会固定在智能体上。

此设置会在三个时点进行验证：保存智能体时、从智能体创建会话时，以及该会话处理每一轮请求时。系统会严格执行，而不会为既有设置提供豁免。如果工作区管理员事后缩小 `allowed_inference_geos` 的范围，那么从当前已不允许的智能体创建新会话会被拒绝，已经运行的会话也会拒绝处理下一轮请求。严格执行正是关键所在：工作区依赖此机制确保数据驻留，因此即使会话进行期间策略发生变化，固定设置依然有效。

```python
researcher = client.beta.agents.create(
    name="us_records_analyst",
    description="Answers questions about internal records, pinned to US inference.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-pin-inference-geo"},
    model={"id": MODEL, "inference_geo": "us"},
    system="You answer questions about the records you are given, concisely.",
    tools=[{"type": "agent_toolset_20260401"}],
    betas=BETAS,
)
print(f"{researcher.name}: {researcher.id} v{researcher.version}")
print("inference_geo:", researcher.model.inference_geo)
```


## 3. 在会话中确认固定设置 {#3-confirm-the-pin-on-a-session}

会话会在创建时保存智能体配置的快照，因此可以通过 `session.agent.model` 查看固定设置。读取该字段即可确认此会话的各轮请求都绑定到 `us`，不受工作区当前默认值的影响。

```python
env = client.beta.environments.create(
    name="residency-demo",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
    betas=BETAS,
)

session = client.beta.sessions.create(
    agent=researcher.id,
    environment_id=env.id,
    title="Records question, US-pinned",
    initial_events=[
        {
            "type": "user.message",
            "content": [
                {"type": "text", "text": "In one sentence: what is a data residency policy?"}
            ],
        }
    ],
    betas=BETAS,
)
print("session pin:", session.agent.model.inference_geo)

with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "agent.message":
            print("".join(b.text for b in ev.content if b.type == "text"), end="")
        elif ev.type == "session.status_idle":
            print(f"\n[idle] stop_reason={ev.stop_reason.type}")
            break
```


## 4. 工作区决定固定设置可指向哪些地理位置 {#4-the-workspace-decides-what-the-pin-can-point-at}

工作区的数据驻留策略位于 Admin API 的工作区 `data_residency` 块中，其中包含 `allowed_inference_geos`（地理位置列表，或字面值 `"unrestricted"`）和 `default_inference_geo`。除非 `allowed_inference_geos` 字段为 `"unrestricted"`，否则智能体的 `inference_geo` 必须是该字段中的一个值。任何其他值都会在保存时导致 400 错误。在多智能体名单中，所有智能体的固定设置必须一致：协调器和名单中的每个成员要么全部设为相同的地理位置，要么全部不设置。

有一点更新细节值得明确：调用 `agents.update` 时，`model` 会整体替换，而不是合并。因此，如果发送的 `model` 中不包含 `inference_geo`，固定设置就会被清除。若要更改模型 ID 并保留地理位置，必须重新指定该字段。

```python
cleared = client.beta.agents.update(researcher.id, model={"id": MODEL}, betas=BETAS)
print("after model update without geo:", cleared.model.inference_geo)

researcher = client.beta.agents.update(
    researcher.id,
    model={"id": MODEL, "inference_geo": "us"},  # restate the pin
    betas=BETAS,
)
print("restated:", researcher.model.inference_geo)
```


## 5. 覆盖单个会话的地理位置 {#5-override-the-geography-for-one-session}

智能体的固定设置是从该智能体创建的所有会话的默认值。若要在不修改共享智能体的情况下，让某个会话在不同的地理位置运行，可向 `sessions.create` 传入 `agent_with_overrides` 对象并覆盖 `model`。该覆盖只会替换此会话的模型配置，不会修改智能体资源。这里同样适用成员资格规则：覆盖设置的地理位置必须在工作区允许的范围内，名单中的各成员仍必须保持一致。

```python
override = client.beta.sessions.create(
    agent={
        "type": "agent_with_overrides",
        "id": researcher.id,
        "model": {"id": MODEL, "inference_geo": "global"},  # this session only
    },
    environment_id=env.id,
    title="One-off, global geography",
    betas=BETAS,
)
print("override session pin:", override.agent.model.inference_geo)
print(
    "agent still pinned to:",
    client.beta.agents.retrieve(researcher.id, betas=BETAS).model.inference_geo,
)
```


## 6. 清理 {#6-clean-up}

```python
from utilities import wait_for_idle_status

wait_for_idle_status(client, session.id)
for s in (session, override):
    client.beta.sessions.archive(s.id, betas=BETAS)
client.beta.agents.archive(researcher.id, betas=BETAS)
client.beta.environments.archive(env.id, betas=BETAS)
print("archived")
```


## 固定设置的作用 {#where-the-pin-fits}

`inference_geo` 是一项数据驻留与合规控制。它不决定智能体可以读取哪些内容，也不决定数据存储在哪里，只规定令牌会在哪里处理。存储地理位置是另一项独立且不可变的工作区设置（`workspace_geo`）；两者结合起来，才能回答合规审查中的相关问题。

由于固定设置会在每一轮中强制执行，而不仅仅是在创建时执行，因此当保证必须经受智能体发布后的变更时，它就是合适的控制手段。对于智能体集群，可设置工作区的 `default_inference_geo`，使未固定地理位置的智能体继承正确的设置；对于数据驻留绝不能依赖该默认值的智能体，则应使用单独的智能体固定设置。
