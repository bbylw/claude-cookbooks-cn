---
title: '构建能够记住用户的智能体'
description: '大多数智能体每次对话都是从零开始。客户告诉购物助手自己的尺码、预算，以及会避开哪些材质；等下次回来时，智能体却什么都不记得了。客户不得不重复说明，体验也因此显得千篇一律，而非贴心个性化。'
lastUpdated: 2026-04-24
sidebar:
  order: 7
---

大多数智能体每次对话都是从零开始。客户告诉购物助手自己的尺码、预算，以及会避开哪些材质；等下次回来时，智能体却什么都不记得了。客户不得不重复说明，体验也因此显得千篇一律，而非贴心个性化。

我们刚刚在 Claude Managed Agents 中推出了 Memory 功能来解决这个问题。你可以把它想象成智能体为每位客户准备的一本共享笔记本：Claude 会在会话过程中记下相关信息，下次同一位客户回来时，这些笔记仍然存在。只需调用一次 API 即可完成设置。

在本指南中，你将为一个零售品牌构建一个购物助手示例。智能体会在客户首次访问时了解其偏好，将这些信息保存到用户专属的记忆存储中，并在客户下次访问时自动回想起来，无需客户再次说明。

## 你将构建什么 {#what-you-will-build}

- 一个保存某位客户购物偏好的**记忆存储**
- 一个配置为检查并更新该存储的**购物智能体**
- **两个独立会话**，演示记忆如何跨访问保留
- 一种从自己的应用**检查和预填充**记忆的模式

## 记忆的工作方式 {#how-memory-works}

当你将记忆存储附加到会话时，它会作为目录出现在智能体环境中的 `/mnt/memory/{store-name}` 路径下，Claude 会使用标准文件工具在其中读取和写入文件。你的应用可以通过 REST API 完整读写同一批文件，因此你可以用已知事实预先填充存储、审查智能体写入的内容，或将所有内容导出到自己的系统中。

> **Beta 功能。** Memory 存储属于 Claude Managed Agents 公共测试版的一部分。正式推出前，API 可能会发生变化。Python SDK 会自动为 `client.beta` 下的每个方法添加所需的 `anthropic-beta` 标头。

## 前提条件 {#prerequisites}

- 拥有可访问 Claude Managed Agents Beta 的 Anthropic API 密钥。将其设置为 `ANTHROPIC_API_KEY` 环境变量。
- Python 3.11 或更高版本。
- Anthropic Python SDK。Memory 存储方法需要较新的版本：

```bash
uv add anthropic
# or: pip install -U anthropic
```

## 设置客户端 {#set-up-the-client}

```python
%%capture
%pip install -q "anthropic>=2.0.0"
```


```python
import os

from anthropic import Anthropic
from utilities import wait_for_idle_status

MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")

client = Anthropic()
```


### 对话轮次的辅助函数 {#a-helper-for-conversational-turns}

Managed agent 会话由事件驱动：你发送一条用户消息，然后持续接收事件，直到会话进入空闲状态。为了让本指南其余部分更易读，可以将这个循环封装到一个辅助函数中，用来打印智能体的回复以及它在 `/mnt/memory/` 下操作的文件。

```python
def run_turn(session_id: str, user_text: str) -> str:
    """Send one user message and stream the agent's response until it goes idle.

    Returns the agent's full text reply for callers who want it programmatically.
    """
    print(f"\n[user]  {user_text}")
    reply_parts: list[str] = []

    with client.beta.sessions.events.stream(session_id) as stream:
        client.beta.sessions.events.send(
            session_id,
            events=[
                {
                    "type": "user.message",
                    "content": [{"type": "text", "text": user_text}],
                }
            ],
        )
        for event in stream:
            if event.type == "agent.message":
                for block in event.content:
                    if block.type == "text":
                        reply_parts.append(block.text)
                        print(f"[agent] {block.text}")

            elif event.type == "agent.tool_use":
                # Surface reads and writes to the memory mount so you can see
                # the agent checking and updating its memory.
                inp = event.input or {}
                target = inp.get("file_path") or inp.get("command", "")
                if "/mnt/memory/" in str(target):
                    print(f"  [memory] {event.name}: {target}")

            elif event.type == "session.status_idle":
                # Break on any idle reason so an unexpected stop_reason
                # (such as requires_action) cannot hang the loop.
                break

            elif event.type == "session.status_terminated":
                break

    wait_for_idle_status(client, session_id)
    return "".join(reply_parts)
```


## 步骤 1：创建记忆存储 {#step-1-create-a-memory-store}

记忆存储是一个有名称的文本文件容器，作用范围限定在你的工作区内。在生产环境部署中，通常会为每位最终用户创建一个存储，并在自己的数据库中维护用户 ID 到存储 ID 的映射。

你在这里设置的 `description` 会在存储附加到智能体时显示在系统提示词中，因此请用它告诉 Claude 该存储的用途。

```python
store = client.beta.memory_stores.create(
    name="Shopper Preferences",
    description=(
        "Personal shopping preferences for a single customer: "
        "sizes, style, budget, favorite brands, and materials to avoid."
    ),
)

print(store.id)  # memstore_01...
```


## 步骤 2：定义购物智能体 {#step-2-define-the-shopping-agent}

每个 managed agent 会话都需要一个**智能体**（模型、系统提示词和工具）以及一个**环境**（智能体运行所在的容器）。你可以各创建一次，然后在许多客户和会话中重复使用。

为智能体提供内置的 `agent_toolset`，其中包含用于读取和写入记忆的文件工具。`agent_toolset_20260401` 类型字符串是工具集的 API 标识符，而不是模型别名，因此发布更新的模型时无需更新它。

```python
environment = client.beta.environments.create(
    name="shopping-demo",
    config={"type": "cloud", "networking": {"type": "limited"}},
)

agent = client.beta.agents.create(
    name="Personal Shopper",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-remember-user-preferences"},
    model=MODEL,
    system=(
        "You are a personal shopping assistant for a retail brand. "
        "Help the customer find products that match their taste and budget, "
        "and remember what you learn about them for future visits."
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

print(agent.id)  # agent_01...
```


## 步骤 3：首次访问，智能体了解客户偏好 {#step-3-first-visit-where-the-agent-learns-preferences}

现在启动一个会话，并通过 `resources` 数组附加记忆存储。`instructions` 字段提供针对本次附加的指导，告诉 Claude 在本次会话中如何使用这个特定存储。

由于这是客户首次访问，存储中没有内容。留意输出中的 `[memory]` 行：智能体会检查存储，发现其中还没有内容，然后写入一个新文件，记录它了解到的信息。

```python
memory_resource = {
    "type": "memory_store",
    "memory_store_id": store.id,
    "access": "read_write",
    "instructions": (
        "This customer's personal preferences: sizes, style, budget, and "
        "materials to avoid. Check it at the start of every conversation "
        "and update it whenever you learn something new."
    ),
}

session_one = client.beta.sessions.create(
    agent={"type": "agent", "id": agent.id, "version": agent.version},
    environment_id=environment.id,
    resources=[memory_resource],
)

# The response tells you where the store is mounted inside the agent's environment.
for resource in session_one.resources:
    if resource.type == "memory_store":
        print(f"Mounted at {resource.mount_path}")
```


```python
run_turn(
    session_one.id,
    "Hi! I'm looking for a new jacket. A few things about me: I wear a size "
    "medium, I only buy vegan leather (no animal leather please), my budget "
    "is usually under $200, and I love earth tones. What would you suggest?",
)
```


## 步骤 4：检查智能体保存的内容 {#step-4-inspect-what-the-agent-saved}

智能体写入挂载目录的所有内容都是普通的记忆文档，你的应用可以通过 API 读取、编辑或删除这些文档。使用 `view="full"` 列出存储内容，可在响应中包含文件内容。

你可以借此在产品中构建“我们对你的了解”页面，将记忆同步到自己的数据库，或让人工审核者纠正智能体弄错的信息。

```python
page = client.beta.memory_stores.memories.list(
    store.id,
    view="full",
)

for memory in page.data:
    if memory.type == "memory":
        print(f"=== {memory.path} ===")
        print(memory.content)
        print()
```


你应该会看到一个文件（通常类似 `/preferences.md`），其中按主题整理了客户提到的尺码、预算、材质和颜色偏好。文件名和结构都是 Claude 自行决定的。

## 步骤 5：再次访问，智能体自行回想 {#step-5-return-visit-where-the-agent-recalls-on-its-own}

这才是关键所在。创建一个**全新会话**，并附加**同一个记忆存储**。客户不会重复任何偏好，但智能体会从记忆中读取这些信息，并据此调整推荐内容。

```python
session_two = client.beta.sessions.create(
    agent={"type": "agent", "id": agent.id, "version": agent.version},
    environment_id=environment.id,
    resources=[memory_resource],  # same store, new session
)

run_turn(
    session_two.id,
    "Hey, I'm back! I need a bag for work. Any recommendations?",
)
```


在输出中，注意智能体会先读取 `/mnt/memory/shopper-preferences/`，然后再作答；接着推荐素食皮革、土色系且价格低于 200 美元的包，尽管客户在这条消息中完全没有提到这些条件。这些偏好从第一个会话延续到了当前会话。

## 深入了解：生产环境中的模式 {#going-further-patterns-for-production}

### 从现有数据预填充存储 {#seed-a-store-from-your-existing-data}

如果你已经从客户的账户资料或购买历史中了解了一些信息，可以在首次会话之前将这些信息写入存储，让智能体一开始就掌握相关情况。在实际应用中，你会在创建任何会话之前执行这一步；这里把它放在演示之后，只是为了让上面的“先了解、再回想”主流程更清晰。

> **注意：** 请在笔记本末尾的清理单元格运行之前执行此单元格，因为 `store` 会在那里被删除。

```python
# Optional: run before the cleanup cell.
seeded = client.beta.memory_stores.memories.create(
    store.id,
    path="/purchase-history.md",
    content=(
        "## Recent purchases\n"
        "- Canvas tote, olive, $89 (Jan 2026)\n"
        "- Wool beanie, rust, $34 (Dec 2025)\n"
    ),
)
print(f"Seeded {seeded.path}")
```


### 组合使用客户专属存储和共享存储 {#combine-per-customer-and-shared-stores}

一个会话最多可以附加八个记忆存储，每个存储都可以设置自己的访问级别。一种常见模式是为每位客户配置一个可读写存储，再配置一个只读的品牌级知识存储，供所有会话共享。

```python
catalog = client.beta.memory_stores.create(
    name="Product Catalog Notes",
    description="Current promotions, sizing guidance, and stock notes.",
)

session = client.beta.sessions.create(
    agent={"type": "agent", "id": agent.id, "version": agent.version},
    environment_id=environment.id,
    resources=[
        {
            "type": "memory_store",
            "memory_store_id": store.id,
            "access": "read_write",
            "instructions": "This customer's personal preferences.",
        },
        {
            "type": "memory_store",
            "memory_store_id": catalog.id,
            "access": "read_only",
            "instructions": "Brand-wide product guidance. Consult before recommending items.",
        },
    ],
)

# Remember to clean up the catalog store when you are done:
# client.beta.memory_stores.delete(catalog.id)
```

### 审查和纠正 {#audit-and-correct}

记忆存储中的每次写入都会记录为不可变版本，并注明执行写入的会话。使用 `client.beta.memory_stores.memory_versions.list(...)` 查看历史记录，使用 `client.beta.memory_stores.memories.update(...)` 更正智能体弄错的文件。完整功能请参阅 [Memory API 参考](https://docs.anthropic.com/en/docs/managed-agents/memory)。

## 清理 {#clean-up}

删除你按照本指南创建的资源。

```python
wait_for_idle_status(client, session_one.id)
wait_for_idle_status(client, session_two.id)

client.beta.sessions.archive(session_one.id)
client.beta.sessions.archive(session_two.id)
client.beta.memory_stores.delete(store.id)
client.beta.agents.archive(agent.id)
client.beta.environments.archive(environment.id)
```


## 总结 {#summary}

你构建了一个能够跨访问记住客户信息的购物智能体，具体做法如下：

1. 为客户创建记忆存储
2. 通过 `resources` 将其附加到每个会话
3. 在 Claude 了解新偏好的过程中，让它读取和写入 `/mnt/memory/` 下的文件
4. 通过 Memory API 在自己的应用中检查这些文件

接下来，你可以将自己的用户 ID 映射到记忆存储 ID，根据现有客户数据预先填充存储，并叠加共享的只读存储来提供品牌级知识。

### 本系列中的其他笔记本 {#other-notebooks-in-this-series}

- [`CMA_iterate_fix_failing_tests.ipynb`](/docs/claude-managed-agents/managed-agents-cma-iterate-fix-failing-tests/) — 入门笔记本。通过对失败测试套件进行“操作—观察—修复”循环，介绍智能体、环境、会话、文件挂载和流式事件循环。
- [`CMA_operate_in_production.ipynb`](/docs/claude-managed-agents/managed-agents-cma-operate-in-production/) — 生产环境设置指南：由 vault 提供支持的 MCP 凭据、用于在无需长连接的情况下实现 HITL 的 `session.status_idled` webhook，以及资源生命周期的 CRUD 操作。

### 了解更多 {#learn-more}

- [Claude Managed Agents 概览](https://docs.anthropic.com/en/docs/managed-agents/overview)
- [Memory 存储 API 参考](https://docs.anthropic.com/en/docs/managed-agents/memory)
- [会话资源](https://docs.anthropic.com/en/docs/managed-agents/memory#attach-a-memory-store-to-a-session)
