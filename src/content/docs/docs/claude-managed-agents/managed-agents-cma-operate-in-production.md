---
title: '操作：在生产环境中运行 Managed Agents'
description: '其他大多数 Managed Agents cookbook 都聚焦于 agent 循环本身，让 agent 针对一个 fixture 完成一些有用的工作。本篇则讲述围绕这一循环的配套机制：在将 Managed Agents 应用交给真实用户使用之前，你需要准备好这些部分：'
lastUpdated: 2026-04-08
sidebar:
  order: 4
---

其他大多数 Managed Agents cookbook 都聚焦于 agent 循环本身，让 agent 针对一个 fixture 完成一些有用的工作。本篇则讲述围绕这一循环的配套机制：在将 Managed Agents 应用交给真实用户使用之前，你需要准备好这些部分：

1. **MCP 工具集**，而不是自定义工具：当 agent 需要调用 SaaS API，且你不希望每次调用都经过自己的应用时，可以使用它。
2. **Vault**，用于保存每位终端用户的凭据，让每位用户的 GitHub / Linear / Slack token 与其他用户的彼此隔离，并保持清晰的审计记录。
3. **Webhook**，用于驱动有人参与的工作流，而不必始终保持一个长期打开的 HTTP 连接。
4. **资源生命周期**操作（list、retrieve、update、archive、delete），用于管理工作区随时间积累的资源。
5. **推理地理位置固定**（`inference_geo`）：当合规要求模型请求必须在特定区域运行时使用。

我们将构建一个贯穿端到端的流程，涉及前四项，最后再介绍地理位置固定：为一个虚构的终端用户创建 vault，将 GitHub MCP 凭据关联到该 vault，运行一个在服务端使用此凭据的 agent 会话，展示你可以注册的 webhook 处理程序，以便通过真实的生产服务器驱动同一会话，最后介绍之后用于清理资源的管理操作。

本 notebook 需要在环境中设置 `GITHUB_TOKEN`。

```python
import os

from anthropic import Anthropic
from utilities import stream_until_end_turn, wait_for_idle_status

MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
client = Anthropic()

GH_TOKEN = os.environ.get("GITHUB_TOKEN")
if not GH_TOKEN:
    raise SystemExit("Set GITHUB_TOKEN to run this notebook.")
```


## 概念：MCP 工具集和 vault {#concepts-mcp-toolsets-and-vaults}

**MCP 工具集**是第三种扩展模式，前两种是自定义工具（gate notebook）和 `resources=` 挂载（orchestrate notebook）。MCP 工具集会将 agent 指向一个实现了 [Model Context Protocol](https://modelcontextprotocol.io/) 的外部服务器。agent 在沙箱内直接调用该服务器上的工具，无需经由你的应用往返传递调用；Anthropic 会代理这些调用，服务器响应后，agent 继续执行。绝大多数公开的 SaaS API（GitHub、Slack、Linear、Stripe、Notion、Salesforce、Asana 等）已经有 MCP 服务器，或可以在一个下午内封装出一个，因此它们都很适合作为 MCP 接入对象。

经验法则：如果服务可以通过公共互联网和 bearer token 访问，MCP 工具集就能使用。如果它只能从你自己的网络内部访问，则应改用自定义工具；gate notebook 介绍的就是这种方式。

**Vault**回答了“token 应该放在哪里？”这个问题。在创建会话时硬编码单个 token，适用于单租户设置，但只要有终端用户，就会很快行不通。每位用户都需要自己的 GitHub 凭据，而且你需要确保彼此隔离。Vault 是一个按用户划分的凭据容器，你只需注册一次，然后在为该用户创建的每个会话中通过 ID 引用它。你不必运行自己的密钥存储服务，不必在每个请求中传递 token，审计记录也会与 vault 关联，因此你始终知道 agent 是代表哪位终端用户执行操作。

## 1. 为终端用户创建 vault {#1-create-a-vault-for-an-end-user}

Vault 有一个会显示在 Console 中的 `display_name`，以及一个 `metadata` 字典，通常用于存储你内部的用户 ID，这样你就能将 vault 映射回自己数据库中的记录。

```python
vault = client.beta.vaults.create(
    display_name="Cookbook demo user",
    metadata={"internal_user_id": "u_demo_001", "team": "engineering"},
)
print(f"vault: {vault.id}")
```


## 2. 关联 MCP 凭据 {#2-attach-an-mcp-credential}

凭据保存在 vault 中。每项凭据都会将 MCP 服务器 URL 与 agent 调用该服务器时使用的 token 配对。对于 GitHub Copilot MCP 服务器，最简单的形式是静态 bearer token（你的 GitHub PAT）。API 也支持需要刷新令牌的服务所需的完整 OAuth 流程，两种形式都通过 `auth=` 处理。

```python
credential = client.beta.vaults.credentials.create(
    vault_id=vault.id,
    display_name="GitHub Copilot",
    auth={
        "type": "static_bearer",
        "mcp_server_url": "https://api.githubcopilot.com/mcp/",
        "token": GH_TOKEN,
    },
)
print(f"credential: {credential.id}")
```


## 3. 在会话中引用 vault {#3-reference-the-vault-on-a-session}

在 `sessions.create` 中传入 `vault_ids=[vault.id]`，API 就会在每次工具调用时查找匹配的 MCP 服务器 URL。agent 不会看到 token 本身，你也不必在请求中传入它。agent 定义照常列出 MCP 服务器，凭据关联则在创建会话时完成。

```python
agent = client.beta.agents.create(
    name="cookbook-operate",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-operate-in-production"},
    model=MODEL,
    system="You navigate GitHub repositories on behalf of the logged-in user.",
    mcp_servers=[
        {
            "type": "url",
            "name": "github",
            "url": "https://api.githubcopilot.com/mcp/",
        }
    ],
    tools=[
        {
            "type": "mcp_toolset",
            "mcp_server_name": "github",
            "default_config": {
                "enabled": True,
                "permission_policy": {"type": "always_allow"},
            },
        }
    ],
)

env = client.beta.environments.create(
    name="cookbook-operate-env",
    config={"type": "cloud", "networking": {"type": "unrestricted"}},
)

session = client.beta.sessions.create(
    environment_id=env.id,
    agent={"type": "agent", "id": agent.id, "version": agent.version},
    vault_ids=[vault.id],
    title="Operate demo",
)
print(f"session: {session.id}")
```


## 4. 以终端用户身份运行一个回合 {#4-run-a-turn-as-the-end-user}

现在，agent 对 GitHub 执行的所有操作都会通过 vault 中的凭据进行。你自己的系统也能轻松审计：由于 vault 通过第 1 步设置的 metadata 与用户关联，你可以准确知道是哪位终端用户在执行操作。

```python
client.beta.sessions.events.send(
    session_id=session.id,
    events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": "List the three most recently updated repos in the anthropics org.",
                }
            ],
        }
    ],
)
print("--- vault-backed MCP call ---")
stream_until_end_turn(client, session.id)
```


## 5. 用于生产环境 HITL 的 Webhook {#5-webhooks-for-production-hitl}

gate notebook 中的流式处理模式在开发期间很方便，因为所有操作都在同一个进程中完成，但它会在等待人工审核时保持 HTTP 连接打开。这种方式无法扩展，也无法经受进程重启。生产环境中应采用另一种模式：在 Console 中注册 webhook，让它在 `session.status_idled` 时触发；这表示 agent 要么已经完成，要么正在等待工具结果。

Webhook 触发后，你的服务器会检查事件，将待处理的升级请求提交给审核人员，并在人类完成审核时 POST 回 `user.custom_tool_result`。会话会一直处于空闲状态，直到你响应；你的服务端无需保持长期连接。

如果会话使用了 `budget`（参见 [`CMA_cap_session_spend.ipynb`](/docs/claude-managed-agents/managed-agents-cma-cap-session-spend/)），还应注册监听 `session.budget_reached` 的 webhook。当会话的列表费用达到上限时，它会触发一次；这就是监督进程所需的信号，用来逐个决定会话是提高上限，还是让工作继续暂停。事件中包含会话 ID，因此处理程序的结构与空闲事件相同：查找会话、作出决定并执行操作。

Webhook 只需在 Console 的 **Settings → Webhooks** 中注册一次。你会获得一个 `whsec_...` 签名密钥，它只会在创建时显示一次；请将其存储在密钥管理器中。

**下面的代码块是参考实现，不是 notebook 单元格。** 将它复制到自己的服务器中。它依赖 FastAPI，而本 cookbook 不会安装该依赖；它也不会作为本 notebook 流程的一部分运行。将它与 gate notebook 中的 agent 定义配合使用，就足以通过生产服务器端到端驱动 gate 工作流。

```python
import hmac
import hashlib
import json

from fastapi import FastAPI, Header, HTTPException, Request

app = FastAPI()
WEBHOOK_SECRET = "whsec_..."  # from Console, load from your secrets manager


def verify(body: bytes, sig: str) -> bool:
    expected = hmac.new(WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig)


@app.post("/webhooks/anthropic")
async def receive(req: Request, x_anthropic_signature: str = Header()):
    body = await req.body()
    if not verify(body, x_anthropic_signature):
        raise HTTPException(401)

    event = json.loads(body)
    session_id = event["resource_id"]

    if event["event_type"] == "session.status_idled":
        events = client.beta.sessions.events.list(session_id=session_id)
        pending = [
            e for e in events.data
            if e.type == "agent.custom_tool_use" and e.name == "escalate"
            and not has_result(events, e.id)
        ]
        if pending:
            for tu in pending:
                enqueue_for_review(session_id, tu.id, tu.input)
        else:
            finalize_run(session_id)

    elif event["event_type"] == "session.budget_reached":
        review_budget(session_id)

    return {"ok": True}


def submit_review(session_id: str, custom_tool_use_id: str, decision: str):
    client.beta.sessions.events.send(
        session_id=session_id,
        events=[{
            "type": "user.custom_tool_result",
            "custom_tool_use_id": custom_tool_use_id,
            "content": [{"type": "text", "text": json.dumps({"human_decision": decision})}],
        }],
    )
```

响应 agent 的代码与 gate notebook 中的 Part A 循环完全相同。唯一的变化是服务器获知有工作需要处理的方式：不再通过本地循环拉取事件，而是由 webhook 按你的安排推送通知。

## 6. 固定推理地理位置 {#6-pin-inference-geography}

当合规要求模型请求必须在特定地理区域内处理时，应在 agent 上固定该区域，而不要依赖工作区默认设置：

```python
agent = client.beta.agents.create(
    name="residency-pinned agent",
    model={"id": MODEL, "inference_geo": "us"},
    ...
)
```

可接受的值为 `"global"` 和 `"us"`，并受工作区的 `allowed_inference_geos` 限制。若未设置，每个请求都会在处理时解析为工作区的 `default_inference_geo`，因此之后对该默认值的更改也会影响已经运行的会话。若已设置，则会在保存 agent、创建会话和每个回合时进行验证：缩小工作区允许列表后，原先允许的 agent 若现在不再被允许，就无法创建新会话；正在运行的会话也会在下一个回合被拒绝，而不是获得既有会话豁免。正是这种严格性，让该固定设置能够用于数据驻留控制。`sessions.create` 中的 `agent_with_overrides` 可以将单个会话切换到另一个允许的地理区域，而无需编辑共享的 agent。完整操作流程，包括会清除固定设置的更新语义，见 [`CMA_pin_inference_geo.ipynb`](/docs/claude-managed-agents/managed-agents-cma-pin-inference-geo/)。

## 7. 资源生命周期：list、retrieve、update、archive {#7-resource-lifecycle-list-retrieve-update-archive}

API 中的每种资源——agents、environments、sessions、vaults、credentials——都提供相同的五种操作模式：`list`、`retrieve`、`update`、`archive`，以及部分资源支持的 `delete`。我们会先以 agents 演示完整操作集，然后列出其他每种资源支持的操作，作为快速参考。

**archive 与 delete 的区别：**`archive` 会保留记录以供审计和检索，但会拆除任何运行中的容器，并停止将该资源计入工作区配额。`delete` 则会彻底移除记录。对于大多数工作流，使用 `archive` 更合适；只有在确实需要移除记录时才使用 `delete`（例如清理测试数据）。

```python
listed = client.beta.agents.list(limit=5)
print(f"workspace has at least {len(listed.data)} agents")

retrieved = client.beta.agents.retrieve(agent.id)
print(f"retrieved agent: name={retrieved.name} version={retrieved.version}")

# Updating an agent produces a new version. Pass the current
# version to confirm you're updating from a known state, a
# concurrent update from another process will reject yours rather
# than silently overwriting.
updated = client.beta.agents.update(
    agent.id,
    version=agent.version,
    system="You navigate GitHub repositories. Be terse.",
)
print(f"updated to version {updated.version}")

# Every historical version is queryable.
versions = client.beta.agents.versions.list(agent_id=agent.id)
print(f"agent has {len(versions.data)} versions")
```


## 8. 清理 {#8-cleanup}

凭据和 vault 各自都有归档端点。归档 vault **不会**自动归档其中的凭据，因此如果想彻底清理，请先归档凭据。

```python
wait_for_idle_status(client, session.id)
client.beta.sessions.archive(session.id)
client.beta.environments.archive(env.id)
client.beta.agents.archive(agent.id)
client.beta.vaults.credentials.archive(credential.id, vault_id=vault.id)
client.beta.vaults.archive(vault.id)
print("archived")
```


## 其他 cookbook {#the-other-cookbooks}

本 notebook 是面向生产环境的收尾篇。如果你还没有运行过它所衔接的工作流 notebook，建议先运行：

- [`CMA_iterate_fix_failing_tests.ipynb`](/docs/claude-managed-agents/managed-agents-cma-iterate-fix-failing-tests/) — 入门 notebook。通过针对失败测试套件进行“执行—观察—修复”循环，介绍 agents、environments、sessions、文件挂载和流式事件循环。
- [`CMA_orchestrate_issue_to_pr.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_orchestrate_issue_to_pr.ipynb) — 多回合 agent 通过模拟的 gh CLI 将一个 issue 一路推进到 PR 合并，并演示如何从 CI 失败和审核评论中途恢复。
- [`CMA_explore_unfamiliar_codebase.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_explore_unfamiliar_codebase.ipynb) — 基于上下文的处理模式，并埋入了过时文档陷阱。还展示了如何使用 `sessions.resources.add` 将更多上下文加入正在运行的会话。
- [`CMA_gate_human_in_the_loop.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_gate_human_in_the_loop.ipynb) — 介绍用于有人参与的工作流的自定义工具 `decide()` 和 `escalate()` 往返流程，并与上面的 webhook 参考代码块配合使用。
