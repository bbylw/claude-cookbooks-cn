---
title: '使用 MongoDB Atlas 和 Claude Managed Agents 构建欺诈审核智能体'
description: '本教程展示如何将 MongoDB Atlas 用作运行在 Claude Managed Agents（CMA）上的智能体的检索引擎、图存储和事实来源系统——仅使用 CMA 的标准模式（自定义工具和 MCP 工具集），无需平台级 MongoDB 集成。可运行的辅助代码位于本 notebook 旁边的 mongodb_on…'
lastUpdated: 2026-06-22
sidebar:
  order: 16
---

本教程展示如何将 **MongoDB Atlas** 用作运行在 [Claude Managed Agents](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/README.md)（CMA）上的智能体的检索引擎、图存储和事实来源系统——仅使用 CMA 的标准模式（自定义工具和 MCP 工具集），**无需平台级 MongoDB 集成**。可运行的辅助代码位于本 notebook 旁边的 [`mongodb_on_cma/`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma) 目录中。每个章节都链接到完整文件，让叙述聚焦于 *MongoDB 如何接入*，以及 *智能体如何发挥价值*。

**MongoDB 如何接入：** 大多数智能体技术栈会把三四个系统拼在一起：用于语义搜索的向量数据库、独立的关键词搜索引擎、用于关系的图存储，以及用于保存记录本身的操作型数据库。每个衔接点都意味着另一次集成、另一份凭据，也多了一个智能体对世界的认知可能发生偏差的地方。MongoDB 将这些整合到一个引擎中：同一批文档可以通过 **向量**（`$vectorSearch`）搜索、通过 **全文**（`$search`）搜索、通过倒数排名融合（reciprocal rank fusion，简称 RRF）合并两者进行 **混合** 搜索（`$rankFusion`），还可以作为 **图** 遍历（`$graphLookup`）；而且，智能体读取、写入并持久化其决策的也是这同一批文档。一种查询语言、一个集群、一个连接（`pymongo`）。

**智能体如何发挥价值：** CMA 在 Anthropic 侧运行智能体循环和沙箱。你的应用负责通往 MongoDB 的 **数据路径**。智能体根据 MongoDB 检索到的内容进行推理；遇到有风险的调用时，通过 CMA 原生的 `requires_action` 闸门暂停等待人工处理；然后将判定写回——整个过程中，数据库凭据都不会进入智能体上下文或其沙箱。

> 这里的 MongoDB 是你的**操作型数据存储和检索引擎**——由你的应用控制的事实来源系统。这与 CMA 在平台上原生管理的记忆功能不同。两者可以互为补充。

**完成后，你将能够：**

- 通过三种方式，将凭据安全的 MongoDB Atlas 数据路径接入 Claude Managed Agent。
- 将向量、全文、混合和图检索封装成智能体的自定义工具。
- 利用 CMA 原生的人在回路暂停机制，为有风险的智能体决策设置闸门。
- 让一个 MongoDB Atlas 集群成为智能体的事实来源系统和审计主干。

本教程的示例是一个**带有人在回路的欺诈审核智能体**，但这些模式并不局限于特定行业：替换集合和工具，同样的结构也适用于支持、研究或运营智能体。

## 本指南涵盖内容 {#what-this-guide-covers}

1. [将 MongoDB 连接到托管智能体](#1-connect-mongodb-to-a-managed-agent)
2. [检索：四种模式，一个引擎](#2-retrieve-four-patterns-one-engine)
3. [端到端智能体：人在回路的欺诈审核](#3-the-end-to-end-agent-human-in-the-loop-fraud-review)
4. [将 MongoDB Atlas 用作事实来源系统和审计主干](#4-mongodb-atlas-as-the-system-of-record-and-audit-backbone)
5. [回顾](#5-recap)

```python
%%capture
# Third-party dependencies: the Anthropic SDK (drives Claude Managed Agents via client.beta.*),
# pymongo (the host-side data path), python-dotenv, and cryptography + pyjwt (sign/verify the
# AP2 mandates). This installs the PyPI packages only — the notebook also imports the adjacent
# `mongodb_on_cma/` package and `utilities.py`, so run it from a clone of this repo (see Setup).
%pip install -q "anthropic>=2.0.0" pymongo python-dotenv cryptography pyjwt
```


## 前置条件 {#prerequisites}

**必备知识：** Python 和 `pymongo` 基础知识，以及对 Claude API 的基本了解。刚接触 MongoDB + Claude？[library-RAG notebook](/docs/integrations/third-party-mongodb-rag-using-mongodb/) 会先介绍 `$vectorSearch`。刚接触自定义工具闸门？[`CMA_gate_human_in_the_loop.ipynb`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_gate_human_in_the_loop.ipynb) 会讲解往返流程。

**必备工具：** Python 3.11+、[Anthropic API key](https://console.anthropic.com) 和 MongoDB Atlas 集群。

## 设置 {#setup}

**必需：** `MONGO_URI`（Atlas SRV 连接字符串）以及 Anthropic API 访问权限。**免费的 M0 集群即可运行本教程中的所有内容**——向量、全文、混合 `$rankFusion` 和图遍历，因此无需付费层级。混合搜索使用原生 `$rankFusion` 阶段，需要 MongoDB 8.0+；所有当前的 Atlas 集群（包括 M0）都运行在 8.0 或更高版本上，因此默认满足要求。

```bash
uv sync --all-extras   # from the repo root
cp .env.example .env    # then add MONGO_URI (and Anthropic auth, if not already configured)
```

**可选的 embedding/rerank 提供方：** 种子数据预置了 embeddings，因此无需提供方也能运行本教程。若要启用实时 embedding 和 reranker 路径，请设置以下变量之一：`MDB_ATLAS_API_KEY`（MongoDB Atlas AI endpoint，同时提供 `/v1/embeddings` 和 `/v1/rerank` 服务）或 `VOYAGE_API_KEY`（`voyageai` SDK）。设置 `ENABLE_RERANK=1` 可添加 reranker 第二阶段。设置 `AUTO_APPROVE=1` 可在 CI 中确定性地处理人工闸门。`COOKBOOK_MODEL` 可覆盖智能体模型（默认为 `claude-haiku-5-5`）。

**还没有 Atlas 集群？** 合作方 notebook [`rag_using_mongodb.ipynb`](/docs/integrations/third-party-mongodb-rag-using-mongodb/) 会介绍如何创建免费集群并获取 `MONGO_URI`；[Atlas Search 索引文档](https://www.mongodb.com/docs/atlas/atlas-search/create-index/)介绍了索引设置。

教学代码**内嵌在本 notebook 中**：四个检索管道构建器（第 2 节），以及自定义工具处理程序和 `requires_action` 闸门循环（第 3 节）。notebook 旁边的 [`mongodb_on_cma/`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma) 包只包含需要导入而非阅读的设置样板代码：[`config.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/config.py)（索引名称 + 可调参数）、[`embeddings.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/embeddings.py)（Atlas/Voyage 客户端）、[`tools.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/tools.py)（Atlas 种子数据/索引设置 + 共用的决策/审计文档构造器）、[`ap2_mandates.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/ap2_mandates.py)（AP2 签名/验证——通过 `verify_mandates` 调用的加密黑盒），以及 [`seed.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/seed.py)（示例数据加载器）。导入它们、连接客户端，然后解析运行配置。

```python
import hashlib
import json
import logging
import os
from datetime import UTC, datetime
from typing import Any

import dotenv
from anthropic import Anthropic
from mongodb_on_cma import (
    EMBED_DIM,
    build_audit_event,
    build_decision_doc,
    ensure_indexes,
    has_anthropic_auth,
    load_seed,
    make_embedding_client,
    missing_required_env,
    preflight,
    prepare_seed,
    rerank,
    resolve_model,
    seed_collection,
    server_version,
    supports_rank_fusion,
)
from mongodb_on_cma.ap2_mandates import (
    attach_mandates,
    store_mandate_receipt,
    tool_verify_mandates,
)
from pymongo import MongoClient
from utilities import wait_for_idle_status

dotenv.load_dotenv()

missing = missing_required_env()
assert not missing, f"Set these in your environment / .env: {missing}"
# Anthropic auth is a soft check: an API key, an auth token, or a profile (e.g. the `ant`
# CLI's workload-identity federation) all work, so warn rather than block if none is set.
if not has_anthropic_auth():
    print(
        "warning: no ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_PROFILE found; "
        "relying on the SDK / `ant` CLI to resolve credentials."
    )

MODEL = resolve_model()
ENABLE_RERANK = os.getenv("ENABLE_RERANK", "").lower() in ("1", "true")
AUTO_APPROVE = os.getenv("AUTO_APPROVE", "").lower() in ("1", "true")

# Quiet the SDK's one-shot notice that ANTHROPIC_API_KEY shadows profile/federation
# auto-discovery — expected when an API key is set; harmless under `ant` / WIF auth.
logging.getLogger("anthropic.lib.credentials._auth").setLevel(logging.ERROR)
client = Anthropic()
mongo = MongoClient(os.environ["MONGO_URI"])
db = mongo["fraud_review_demo"]
coll = db["transactions"]
ai_client = make_embedding_client()  # Atlas / Voyage / None (seed ships precomputed vectors)

print(
    f"model={MODEL}  rerank={'on' if ENABLE_RERANK else 'off'}  provider={'yes' if ai_client else 'none'}"
)
```


## 1. 将 MongoDB 连接到托管智能体 {#1-connect-mongodb-to-a-managed-agent}

智能体循环和沙箱由 **Anthropic 托管**——这就是“托管”的含义。你唯一需要托管的是通往 MongoDB 的**数据路径**。无论采用哪条路径，MongoDB 凭据都保留在边界的*你这一侧*：它绝不会进入智能体上下文、云沙箱环境，或智能体可读取的文件。

> **为什么本教程通过 `client.beta.*` 而非 Claude Agent SDK 与 CMA 通信。** Managed Agents（CMA）是一个[托管式 REST API](https://platform.claude.com/docs/en/managed-agents/overview)：Anthropic 运行智能体循环和沙箱，你则通过标准 Anthropic SDK 的 beta 接口（`client.beta.agents`、`client.beta.sessions`、`client.beta.sessions.events`）创建智能体和会话，并流式接收事件。没有单独的“CMA SDK”——这*就是*使用 CMA 的方式。[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)（`claude-agent-sdk`，在仓库的 [`claude_agent_sdk/`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk) 教程中展示）是另一款产品：它是一个在**你自己的进程中**、基于你自己的基础设施运行智能体循环的库。两者可以互为补充——你可以先用 Agent SDK 在本地构建原型，再在生产环境中通过 CMA 运行——但像本教程这样的 CMA 集成是基于 beta sessions/events API 构建的。这个选择也让下文的凭据边界得以成立：因为每次自定义工具调用都由*你的*进程处理，MongoDB 密钥会留在主机侧（参见路径 A）。

数据路径有三种接入方式。**本教程全程采用路径 A**——这是推荐使用的轻量模式，也能让凭据完全留在主机侧。为完整起见，后面会简要介绍路径 B 和 C。

### 路径 A：主机侧自定义工具（推荐） {#path-a-host-side-custom-tool-recommended}

你的应用定义一个 `custom` 工具。智能体调用它时，会话通过 `requires_action` 暂停，**你的**进程使用 `pymongo` 执行查询，然后回传 `user.custom_tool_result`。密钥不会进入沙箱，MongoDB 可以部署在私有 VPC 中，而且智能体只能使用一组固定、经过审计的查询。这是最轻量的路径——无需常驻服务器——也是 Anthropic 针对任何需要使用密钥的数据源所推荐的模式。

下面通过一个针对临时 `notes` 集合的简单 `find_notes` 工具，完整展示整个往返流程，让接线方式一目了然。**这是核心集成：几行 `pymongo` 代码，在主机侧运行，并由自定义工具触发。**第 3 节会将同样的结构扩展为五个工具，并用于真实工作负载。

```python
notes = mongo["cookbook_mongodb_on_cma"]["notes"]
notes.delete_many({})
notes.insert_many(
    [
        {"note_id": "n1", "tag": "todo", "text": "Renew the SSL certificate before it expires."},
        {"note_id": "n2", "tag": "idea", "text": "Add a dark-mode toggle to the dashboard."},
        {"note_id": "n3", "tag": "todo", "text": "Email the quarterly report to the finance team."},
    ]
)

notes_agent = client.beta.agents.create(
    name="cookbook-mongodb-notes",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-with-mongodb-atlas"},
    model=MODEL,
    system=(
        "You answer questions about the user's notes. Use the find_notes tool to fetch notes "
        "(optionally filtered by `tag`) before answering, then give a concise final answer."
    ),
    tools=[
        {
            "type": "agent_toolset_20260401",
            "default_config": {"enabled": True, "permission_policy": {"type": "always_allow"}},
        },
        {
            "type": "custom",
            "name": "find_notes",
            "description": "Return stored notes, optionally filtered by tag (e.g. 'todo', 'idea').",
            "input_schema": {
                "type": "object",
                "properties": {"tag": {"type": "string", "description": "optional tag filter"}},
                "required": [],
            },
        },
    ],
)
notes_env = client.beta.environments.create(
    name="cookbook-mongodb-notes-env", config={"type": "cloud", "networking": {"type": "limited"}}
)
notes_session = client.beta.sessions.create(
    environment_id=notes_env.id,
    agent={"type": "agent", "id": notes_agent.id, "version": notes_agent.version},
    title="MongoDB notes (host-side custom tool)",
)
print(f"seeded {notes.count_documents({})} notes; session: {notes_session.id}")
```


打开事件流，提出问题，并驱动往返流程：每当收到 `agent.custom_tool_use`，就在**主机侧**使用 `pymongo` 执行查询，并回传 `user.custom_tool_result`。结果使用 `{"_id": 0}` 进行投影，因为原始 MongoDB `ObjectId` 无法序列化为 JSON。

```python
def run_find_notes(args: dict) -> dict:
    """Host-side handler: pymongo runs here; _id (ObjectId) is projected out so the result is JSON-able."""
    flt = {"tag": args["tag"]} if args.get("tag") else {}
    return {"notes": list(notes.find(flt, {"_id": 0}))}


tool_use_events, responded, round_trips = {}, set(), []
question = "Using find_notes, list every note tagged 'todo', then tell me how many there are."

with client.beta.sessions.events.stream(notes_session.id) as stream:
    client.beta.sessions.events.send(
        session_id=notes_session.id,
        events=[{"type": "user.message", "content": [{"type": "text", "text": question}]}],
    )
    for ev in stream:
        if ev.type == "agent.custom_tool_use":
            tool_use_events[ev.id] = ev
        elif ev.type == "session.status_idle" and ev.stop_reason:
            if ev.stop_reason.type == "requires_action":
                for event_id in ev.stop_reason.event_ids:
                    if event_id in responded:
                        continue
                    tev = tool_use_events[event_id]
                    result = (
                        run_find_notes(tev.input)
                        if tev.name == "find_notes"
                        else {"error": "unknown"}
                    )
                    if tev.name == "find_notes":
                        round_trips.append(
                            {"tool_input": tev.input, "returned": len(result["notes"])}
                        )
                    client.beta.sessions.events.send(
                        session_id=notes_session.id,
                        events=[
                            {
                                "type": "user.custom_tool_result",
                                "custom_tool_use_id": event_id,
                                "content": [{"type": "text", "text": json.dumps(result)}],
                            }
                        ],
                    )
                    responded.add(event_id)
            elif ev.stop_reason.type == "end_turn":
                break
        elif ev.type == "session.status_terminated":
            break

wait_for_idle_status(client, notes_session.id)
print("host-side find_notes round-trips:")
for rt in round_trips:
    print(f"  find_notes({rt['tool_input']}) -> {rt['returned']} notes")

client.beta.sessions.archive(notes_session.id)
client.beta.environments.archive(notes_env.id)
client.beta.agents.archive(notes_agent.id)
notes.drop()
print("archived the demo agent / environment / session; dropped the notes collection")
```


### 其他选项（简述） {#other-options-brief}

路径 A 是默认方案，本教程的其余部分也会使用它。对于不适用路径 A 的情况，还有两个替代方案——跟随本教程不需要用到它们：

- **路径 B——在沙箱内使用 `pymongo`（自托管沙箱）。** 如果你在自己的基础设施上运行沙箱，MongoDB 客户端可以放在沙箱*内部*，智能体通过 `bash` 工具直接查询 MongoDB，并将 `MONGO_URI` 作为普通容器环境变量。仅在自托管沙箱中选择此方案（在云沙箱中，连接字符串会进入会话历史记录）。可运行镜像：[`mongodb_on_cma/self_hosted_sandbox/`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/self_hosted_sandbox)。
- **路径 C——自托管 MongoDB MCP 服务器。** 通过 HTTPS 托管官方 MongoDB MCP 服务器，并将其注册为 `mcp_toolset`，这样智能体就能查询完整功能范围（`find`、`aggregate`、`$vectorSearch`），而不是受限于固定查询集。这是标准的 CMA MCP + vault 接线方式。

一句话概括权衡：**路径 A** 将查询集限制为固定范围，并让密钥留在你的后端（最安全的默认选择）；**路径 B** 让沙箱直接访问；**路径 C** 为智能体提供最广泛的查询能力，但需要运行服务器。拿不准时，选择路径 A。

## 2. 检索：四种模式，一个引擎 {#2-retrieve-four-patterns-one-engine}

智能体的依据是否充分，取决于检索的质量。这里将四种 MongoDB 检索模式**单独展示**——构建器是什么、返回什么——方便你将任一模式直接用于自己的智能体工具。每种模式都是普通的聚合管道构建器；第 3 节中的智能体会通过工具调用这些相同的函数。

| 模式 | 构建器 | MongoDB 阶段 |
| --- | --- | --- |
| 向量搜索 | `build_vector_pipeline` | `$vectorSearch` |
| 全文搜索 | `build_lexical_pipeline` | `$search` |
| 混合搜索（倒数排名融合） | `build_rank_fusion_pipeline` | `$rankFusion`（8.0+） |
| 图遍历 | `build_graph_pipeline` | `$graphLookup` |

下一个单元格中内嵌定义了这些构建器——每个构建器都会返回一个聚合阶段列表，可直接用于你自己的集合。索引名称和投影字段来自 [`config.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/config.py)；`EMBED_DIM` 和索引常量已在上方的设置单元格中导入。

首先，从 [`example_data/mongodb_on_cma/`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/example_data/mongodb_on_cma/seed_transactions.jsonl) 加载种子数据，并创建索引。种子数据预置了 embeddings，因此无需提供方密钥即可运行。

```python
# The four retrieval builders — each returns a plain aggregation pipeline you can lift into your
# own collection. These are the functions Section 3's agent calls through its custom tools.
from mongodb_on_cma.config import (
    DECIDED_STATUSES,
    LEXICAL_PATHS,
    PROJECT_FIELDS,
    SEARCH_INDEX_NAME,
    VECTOR_INDEX_NAME,
)


def _project_stage(with_score: bool = False) -> dict:
    proj: dict[str, Any] = {f: 1 for f in PROJECT_FIELDS}
    proj["_id"] = 0
    if with_score:
        proj["score"] = {"$meta": "score"}
    return {"$project": proj}


def build_vector_pipeline(
    qvec, *, limit, candidates=None, vector_index=VECTOR_INDEX_NAME, status_in=DECIDED_STATUSES
) -> list[dict]:
    return [
        {
            "$vectorSearch": {
                "index": vector_index,
                "path": "embedding",
                "queryVector": qvec,
                "numCandidates": candidates or max(50, limit * 10),
                "limit": limit,
                "filter": {"status": {"$in": list(status_in)}},
            }
        },
        _project_stage(),
    ]


def build_lexical_pipeline(query, *, limit, search_index=SEARCH_INDEX_NAME) -> list[dict]:
    return [
        {"$search": {"index": search_index, "text": {"query": query, "path": LEXICAL_PATHS}}},
        {"$limit": limit},
        _project_stage(),
    ]


def build_rank_fusion_pipeline(
    qvec,
    query,
    *,
    k,
    vector_index=VECTOR_INDEX_NAME,
    search_index=SEARCH_INDEX_NAME,
    status_in=DECIDED_STATUSES,
) -> list[dict]:
    # $rankFusion (MongoDB 8.0+) runs both input pipelines and fuses them by reciprocal rank —
    # one aggregation, server-side. Each input pipeline gets weight 1 (uniform). To bias toward
    # semantic vs. lexical, add "combination": {"weights": {"vector": w, "lexical": w}}.
    candidates = max(50, k * 10)
    per_branch = max(k * 4, 20)
    return [
        {
            "$rankFusion": {
                "input": {
                    "pipelines": {
                        "vector": [
                            {
                                "$vectorSearch": {
                                    "index": vector_index,
                                    "path": "embedding",
                                    "queryVector": qvec,
                                    "numCandidates": candidates,
                                    "limit": per_branch,
                                    "filter": {"status": {"$in": list(status_in)}},
                                }
                            }
                        ],
                        "lexical": [
                            {
                                "$search": {
                                    "index": search_index,
                                    "text": {"query": query, "path": LEXICAL_PATHS},
                                }
                            },
                            {"$limit": per_branch},
                        ],
                    }
                },
            }
        },
        {"$limit": k},
        _project_stage(with_score=True),
    ]


def build_graph_pipeline(
    account_id: str, *, max_depth: int = 4, collection: str = "transactions"
) -> list[dict]:
    return [
        {"$match": {"sender.account_number": account_id}},
        {
            "$graphLookup": {
                "from": collection,
                "startWith": "$recipient.account_number",
                "connectFromField": "recipient.account_number",
                "connectToField": "sender.account_number",
                "as": "chain",
                "maxDepth": max_depth,
                "depthField": "depth",
            }
        },
    ]


def summarize_ring(graph_doc: dict, *, seed_account: str) -> dict:
    # Turn a $graphLookup chain into fraud-ring signals: circular flow back to the seed account,
    # layering (many small transfers), and overall network size.
    chain: list[dict] = list(graph_doc.get("chain", []))
    accounts: set[str] = set()
    small_transfers = 0
    circular_flow = False
    for edge in chain:
        sender = (edge.get("sender") or {}).get("account_number")
        recipient = (edge.get("recipient") or {}).get("account_number")
        accounts.update(a for a in (sender, recipient) if a)
        if recipient == seed_account:
            circular_flow = True
        if float(edge.get("amount", 0) or 0) < 1000:
            small_transfers += 1
    network_size = len(chain)
    layering = small_transfers >= 5
    return {
        "network_size": network_size,
        "unique_accounts": len(accounts),
        "circular_flow": circular_flow,
        "layering": layering,
        "suspicious_patterns": circular_flow or layering or network_size >= 3,
    }
```


```python
docs = prepare_seed(load_seed(), now=datetime.now(UTC))
count = seed_collection(coll, docs)
print(f"seeded {count} transactions")

# Create the vector + Atlas Search indexes if absent, then block until both are queryable AND
# actually reflect the freshly-seeded docs (Atlas Search is eventually consistent).
ensure_indexes(coll, dim=EMBED_DIM)

check = preflight(coll)
for issue in check["issues"]:
    print("PREFLIGHT:", issue)
assert check["ok"], "Fix the preflight issues above before continuing."

# This cookbook uses the native `$rankFusion` stage for hybrid search, which needs MongoDB 8.0+.
# Every current Atlas cluster — including the free M0 tier — runs 8.0 or later, so this holds by
# default; the check just fails loudly if you point MONGO_URI at an older self-hosted server.
version = server_version(coll)
assert supports_rank_fusion(version), (
    f"MongoDB {version} predates $rankFusion (needs 8.0+). Use an Atlas cluster (any tier) or a "
    f"self-hosted MongoDB 8.0+."
)
print(f"server={version}  hybrid search=$rankFusion (native)")
```


### 模式 1：向量搜索（`$vectorSearch`） {#pattern-1-vector-search-vectorsearch}

语义召回：查找 `embedding` 与查询向量距离最近的文档。此示例复用已有文档的 embedding 作为查询（以待处理案件检索已裁决先例），因此无需调用 embedding API。构建器通过 `status` 字段筛选已裁决案件。

```python
query_doc = coll.find_one({"transaction_id": "txn-review-struct"})  # a pending case
hits = list(coll.aggregate(build_vector_pipeline(query_doc["embedding"], limit=3)))
print("nearest decided precedents:")
for h in hits:
    print(f"  {h['transaction_id']}: {h['text'][:72]}")
```


### 模式 2：全文搜索（`$search`、BM25） {#pattern-2-full-text-search-search-bm25}

在文本字段上匹配关键词和短语——这能捕获 embeddings 容易模糊处理的精确名称、ID 和代码。

```python
hits = list(
    coll.aggregate(
        build_lexical_pipeline("cash deposit just under the reporting threshold", limit=3)
    )
)
print("full-text matches:")
for h in hits:
    print(f"  {h['transaction_id']}: {h['text'][:72]}")
```


### 模式 3：混合搜索（倒数排名融合） {#pattern-3-hybrid-reciprocal-rank-fusion}

将向量排名和全文排名融合为一个结果集。`$rankFusion`（MongoDB 8.0+）在服务器端运行两个输入管道，并通过倒数排名合并结果——无需客户端合并，也无需第二次往返。

```python
qvec, query = query_doc["embedding"], "structuring: cash deposit just under the threshold"
hits = list(coll.aggregate(build_rank_fusion_pipeline(qvec, query, k=3)))
print("hybrid via $rankFusion (server-side):")
for h in hits:
    print(f"  {h['transaction_id']}: {h['text'][:72]}")
```


### 模式 4：图遍历（`$graphLookup`） {#pattern-4-graph-traversal-graphlookup}

沿着 `sender.account_number -> recipient.account_number` 关系追踪链接，以展示一个网络（此处为资金循环流动链）。这是一个*关系*信号，与上文的相似度排名刻意区分开来。

```python
graph_doc = next(
    iter(coll.aggregate(build_graph_pipeline("ACC-RING-A", collection=coll.name))), {"chain": []}
)
ring = summarize_ring(graph_doc, seed_account="ACC-RING-A")
print(
    f"graph traversal from ACC-RING-A: network_size={ring['network_size']} "
    f"circular_flow={ring['circular_flow']} suspicious={ring['suspicious_patterns']}"
)
```


**根据你的领域调整这些模式。** 每个构建器都是通用结构：使用任意模型为文本生成 embedding，并将 `build_vector_pipeline` 指向相应字段；设置全文搜索的可搜索路径；调整 `$rankFusion` 输入权重，以侧重语义或词法搜索；将图的 `connectFromField`/`connectToField` 改成你的关系字段（引文、组织架构、供应链）。四个构建器都在上方单元格中定义，可直接提取到自己的项目中。

## 3. 端到端智能体：人在回路的欺诈审核 {#3-the-end-to-end-agent-human-in-the-loop-fraud-review}

现在将所有部分组合起来。一个 Managed Agent 审核被标记的交易，基于第 2 节中的 MongoDB 信号（通过路径 A 往返流程封装成**自定义工具**）为每条建议提供依据，并在有风险的案件上暂停等待人工处理。决策和只追加的审计记录会写回同一个集群。

<p align="center">
  <img src="../images/cma_with_mongodb_atlas.jpg" width="70%" alt="智能体循环运行在 Anthropic 上；数据路径运行在你的 notebook 中。MongoDB Atlas 提供检索信号，并存储决策和审计记录。" />
</p>

**智能体循环运行在 Anthropic 上**；**数据路径运行在你的 notebook 中**。因此，`MONGO_URI` 和 embedding 密钥都不会进入智能体或其沙箱。人工等待是持久的——会话会通过 `requires_action` 在服务器端保持空闲，直到你作出响应——而下方的简单流式循环用于开发（在生产环境中，应通过 webhook 模式从持久化后端驱动它）。

### AP2 mandates：先验证，再推理 {#ap2-mandates-verify-then-reason}

这个智能体审核的是*由智能体发起*的付款，因此在进行任何行为分析之前，它会验证 **AP2（Agent Payments Protocol）** mandate——一种经过加密签名的凭证，用于证明用户已授权该付款。AP2 是一种用于智能体驱动商务的[开放协议](https://github.com/google-agentic-commerce/AP2)。它的 mandate（**Checkout Mandate** 和 **Payment Mandate**）是具备防篡改能力的签名数字对象，共同构成可审计的链路。跟随本教程不需要学习该协议：**调用 `verify_mandates` 工具，并根据其判定采取行动**（有效、满足约束条件，以及检测双重支付）。签名与验证的细节——ES256 JWT——封装在 [`ap2_mandates.py`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma/ap2_mandates.py) 中，签名后的 mandate 和收据会与交易一起存储在 MongoDB 中。

下方单元格模拟“可信表面”（生成密钥对，并将签名后的 mandate 附加到待处理案件）。私钥只保留在本地 Python 状态中——绝不会进入智能体、工具结果或数据库。

```python
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

ts_private_key = ec.generate_private_key(ec.SECP256R1())  # Trusted Surface key, fresh each run
AGENT_PK = (
    ts_private_key.public_key()
    .public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    .hex()
)
ts_public_key = ts_private_key.public_key()

PENDING = [
    "txn-review-clean",
    "txn-review-fraud",
    "txn-review-struct",  # seeded human-override case under AUTO_APPROVE
    "txn-review-high",
    "txn-review-ring",
]
mandates = attach_mandates(coll, PENDING, agent_pk=AGENT_PK, ts_private_key=ts_private_key)
print(f"attached AP2 mandates to {len(mandates)} transactions  agent_pk={AGENT_PK[:16]}…")
```


### 自定义工具和主机侧处理程序 {#the-custom-tools-and-host-side-handlers}

每个工具都是一个 `type: "custom"` 工具。智能体调用其中一个工具时，会话会暂停，**这个 notebook** 使用 `pymongo` 运行处理程序并回传 JSON 结果——智能体绝不会接触数据库或连接字符串。处理程序实现在下一个单元格中：它们封装了第 2 节的构建器和 AP2 验证（`verify_mandates`）。`HANDLERS` 仅映射五个数据工具；刻意不包含 `escalate`，因为闸门循环会将它路由到人工处理流程，而不是处理程序（见下一节）。

```python
# The host-side tool implementations — the pymongo work behind each custom tool. These run in
# THIS process (never the sandbox), reusing the Section 2 builders. The dispatch wiring + the
# AP2/record-decision wrappers are in the next cell; build_decision_doc / build_audit_event
# (imported above) shape the persisted documents and are shared with the AP2 module.


def _jsonable(value):
    """Recursively coerce Mongo/BSON values (ObjectId, datetime, ...) into JSON-safe types."""
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def _pick_fields(candidate):
    keep = ("transaction_id", "text", "amount", "sender", "recipient", "decision", "score")
    return _jsonable({k: candidate[k] for k in keep if k in candidate})


def rerank_pool_size(k: int, fanout: int, *, enable_rerank: bool) -> int:
    return k * fanout if enable_rerank else k


def merge_rerank(candidates, rerank_results, *, top_k) -> list[dict]:
    def _score(r):
        s = getattr(r, "relevance_score", None)
        return (
            (s if s is not None else r.get("relevance_score", float("-inf")))
            if isinstance(r, dict)
            else (s if s is not None else float("-inf"))
        )

    seen: set[str] = set()
    out: list[dict] = []
    for result in sorted(rerank_results, key=_score, reverse=True):
        index = getattr(result, "index", None)
        if index is None and isinstance(result, dict):
            index = result.get("index")
        score = getattr(result, "relevance_score", None)
        if score is None and isinstance(result, dict):
            score = result.get("relevance_score")
        if index is None or index < 0 or index >= len(candidates):
            continue
        candidate = candidates[index]
        cid = str(candidate.get("transaction_id", index))
        if cid in seen:
            continue
        seen.add(cid)
        out.append({**candidate, "score": score})
        if len(out) >= top_k:
            break
    return out


def tool_get_transaction(coll, transaction_id) -> dict:
    doc = coll.find_one({"transaction_id": transaction_id})
    if not doc:
        return {"error": "not_found", "transaction_id": transaction_id}
    return _jsonable({k: v for k, v in doc.items() if k not in ("embedding", "_id")})


def tool_hybrid_search_similar_frauds(
    coll,
    transaction_id,
    k,
    *,
    enable_rerank=False,
    fanout=5,
    reranker=None,
    vector_index=VECTOR_INDEX_NAME,
    search_index=SEARCH_INDEX_NAME,
    status_in=DECIDED_STATUSES,
) -> dict:
    txn = coll.find_one({"transaction_id": transaction_id})
    if not txn:
        return {"error": "not_found", "transaction_id": transaction_id, "similar": []}
    qvec = txn["embedding"]
    query = txn.get("text", "")
    pool_k = rerank_pool_size(k, fanout, enable_rerank=enable_rerank)
    candidates = list(
        coll.aggregate(
            build_rank_fusion_pipeline(
                qvec,
                query,
                k=pool_k,
                vector_index=vector_index,
                search_index=search_index,
                status_in=status_in,
            )
        )
    )
    candidates = [c for c in candidates if str(c.get("transaction_id")) != str(transaction_id)]
    if enable_rerank and reranker is not None and candidates:
        results = reranker(query, [c.get("text", "") for c in candidates], top_k=k)
        candidates = merge_rerank(candidates, results, top_k=k)
    else:
        candidates = candidates[:k]
    return {"similar": [_pick_fields(c) for c in candidates]}


def tool_detect_fraud_ring(coll, account_id, *, max_depth=4) -> dict:
    pipeline = build_graph_pipeline(account_id, max_depth=max_depth, collection=coll.name)
    docs = list(coll.aggregate(pipeline))
    return _jsonable(summarize_ring(docs[0] if docs else {"chain": []}, seed_account=account_id))


def tool_record_decision(
    db,
    transaction_id,
    decision,
    *,
    confidence,
    risk_factors,
    reasoning,
    reviewed_by,
    escalated=False,
    recommended_decision=None,
) -> dict:
    decision_doc = build_decision_doc(
        transaction_id,
        decision,
        confidence=confidence,
        risk_factors=risk_factors,
        reasoning=reasoning,
        reviewed_by=reviewed_by,
    )
    db["transaction_decisions"].insert_one(decision_doc)
    if escalated:
        audit = build_audit_event(
            "escalated_to_human",
            transaction_id,
            decision_id=decision_doc["decision_id"],
            severity="warning",
            event_data={"human_decision": decision, "recommended_decision": recommended_decision},
        )
    else:
        audit = build_audit_event(
            "decision_stored", transaction_id, decision_id=decision_doc["decision_id"]
        )
    db["audit_events"].insert_one(audit)
    # Advance the lifecycle status to past tense (approve -> approved) so a decided case matches
    # the seed's vocabulary and DECIDED_STATUSES, making it eligible as precedent in later reviews.
    status = {"approve": "approved", "reject": "rejected"}.get(decision, decision)
    db["transactions"].update_one({"transaction_id": transaction_id}, {"$set": {"status": status}})
    return {"recorded": True, "decision_id": decision_doc["decision_id"]}
```


```python
TOOLS = [
    {
        "type": "custom",
        "name": "verify_mandates",
        "description": "Validate the AP2 Checkout and Payment Mandate JWTs (signature, constraints, "
        "double-spend). Run this FIRST. If valid=false, constraints_satisfied=false, or "
        "double_spend_detected=true, reject immediately.",
        "input_schema": {
            "type": "object",
            "properties": {"transaction_id": {"type": "string"}},
            "required": ["transaction_id"],
        },
    },
    {
        "type": "custom",
        "name": "get_transaction",
        "description": "Fetch the full transaction record under review.",
        "input_schema": {
            "type": "object",
            "properties": {"transaction_id": {"type": "string"}},
            "required": ["transaction_id"],
        },
    },
    {
        "type": "custom",
        "name": "hybrid_search_similar_frauds",
        "description": "Retrieve the most similar prior (already-decided) cases as precedent, using "
        "hybrid vector + full-text search.",
        "input_schema": {
            "type": "object",
            "properties": {
                "transaction_id": {"type": "string"},
                "k": {"type": "integer", "description": "how many precedents (default 5)"},
            },
            "required": ["transaction_id"],
        },
    },
    {
        "type": "custom",
        "name": "detect_fraud_ring",
        "description": "Trace the account's sender->recipient chain for circular-flow / mule / layering patterns.",
        "input_schema": {
            "type": "object",
            "properties": {"account_id": {"type": "string"}},
            "required": ["account_id"],
        },
    },
    {
        "type": "custom",
        "name": "record_decision",
        "description": "Persist the final approve/reject decision with reasoning and an audit event.",
        "input_schema": {
            "type": "object",
            "properties": {
                "transaction_id": {"type": "string"},
                "decision": {"type": "string", "enum": ["approve", "reject"]},
                "confidence": {"type": "number"},
                "risk_factors": {"type": "array", "items": {"type": "string"}},
                "reasoning": {"type": "string"},
                "escalated": {"type": "boolean"},
                "recommended_decision": {"type": "string", "enum": ["approve", "reject"]},
            },
            "required": ["transaction_id", "decision", "reasoning"],
        },
    },
    {
        "type": "custom",
        "name": "escalate",
        "description": "Send a risky case to a human reviewer for the final decision. Use for "
        "medium-confidence, high-value, structuring, or fraud-ring cases.",
        "input_schema": {
            "type": "object",
            "properties": {
                "transaction_id": {"type": "string"},
                "recommended_decision": {"type": "string", "enum": ["approve", "reject"]},
                "confidence": {"type": "number"},
                "reason": {"type": "string"},
            },
            "required": ["transaction_id", "recommended_decision", "reason"],
        },
    },
]
```


```python
# Host-side handlers — map each data tool to its handler function.
reranker = (
    (lambda q, ds, top_k: rerank(q, ds, client=ai_client, top_k=top_k))
    if (ENABLE_RERANK and ai_client)
    else None
)


def _verify_mandates(inp):
    result = tool_verify_mandates(db, inp["transaction_id"], ts_public_key)
    ok = result["valid"] and result["constraints_satisfied"] and not result["double_spend_detected"]
    print(f"\n  [verify_mandates] {inp['transaction_id']}: {'pass' if ok else 'FAIL'}")
    return result


def _hybrid(inp):
    return tool_hybrid_search_similar_frauds(
        coll,
        inp["transaction_id"],
        inp.get("k", 5),
        enable_rerank=ENABLE_RERANK,
        reranker=reranker,
    )


def _record(inp):
    result = tool_record_decision(
        db,
        inp["transaction_id"],
        inp["decision"],
        confidence=inp.get("confidence", 0),
        risk_factors=inp.get("risk_factors", []),
        reasoning=inp.get("reasoning", ""),
        reviewed_by="human" if inp.get("escalated") else "agent",
        escalated=inp.get("escalated", False),
        recommended_decision=inp.get("recommended_decision"),
    )
    if (
        inp["decision"] == "approve"
    ):  # store the AP2 receipt that later powers double-spend detection
        txn_doc = coll.find_one(
            {"transaction_id": inp["transaction_id"]},
            {"checkout_mandate_jwt": 1, "mandate_id": 1, "agent_pk": 1},
        )
        if txn_doc and txn_doc.get("mandate_id"):
            checkout_hash = hashlib.sha256(txn_doc["checkout_mandate_jwt"].encode()).hexdigest()
            store_mandate_receipt(
                db, txn_doc["mandate_id"], txn_doc["agent_pk"], checkout_hash, "approve"
            )
    return result


HANDLERS = {
    "verify_mandates": _verify_mandates,
    "get_transaction": lambda inp: tool_get_transaction(coll, inp["transaction_id"]),
    "hybrid_search_similar_frauds": _hybrid,
    "detect_fraud_ring": lambda inp: tool_detect_fraud_ring(coll, inp["account_id"]),
    "record_decision": _record,
}
```


### 创建智能体、环境和会话 {#create-the-agent-environment-and-session}

`model`、`system` 和 `tools` 属于**智能体**。会话引用该智能体并配置沙箱。网络设置为 `limited`：智能体只能通过主机侧往返流程访问 MongoDB。

```python
SYSTEM = """You are a financial fraud reviewer. You will be given transaction IDs to review.

For EACH transaction, in order:
1. Call get_transaction to read it.
2. Call verify_mandates to validate the AP2 mandate chain (signature, constraints, double-spend).
   HARD GATE: if verify_mandates returns valid=false, constraints_satisfied=false, OR
   double_spend_detected=true, call record_decision immediately with decision="reject" and
   skip the remaining steps for that transaction.
3. Call hybrid_search_similar_frauds to retrieve similar decided precedents.
4. Call detect_fraud_ring on the sender's account_number to check for ring/mule patterns.
5. Weigh the precedents, the ring signal, the amount, and your confidence. Then make EXACTLY
   ONE terminal call for that transaction:
   - You MUST call escalate (do NOT call record_decision yourself) whenever ANY of these holds:
       * a structuring amount ($4,900-$4,999),
       * a high-value amount (>= $50,000) that you would otherwise approve,
       * detect_fraud_ring reports suspicious_patterns, or
       * your confidence is medium (~75-85).
     Give your recommended_decision and a short reason.
   - Otherwise (a clear-cut case matching none of the above), call record_decision (approve/reject).

When you escalate, you will receive the human's decision. Then call record_decision with that
decision, escalated=true, and recommended_decision set to what you had recommended.

Be concise. Move to the next transaction after recording a decision."""

agent = client.beta.agents.create(
    name="MongoDB Atlas fraud reviewer",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-with-mongodb-atlas"},
    model=MODEL,
    system=SYSTEM,
    tools=TOOLS,
)
environment = client.beta.environments.create(
    name="fraud-review-env", config={"type": "cloud", "networking": {"type": "limited"}}
)
session = client.beta.sessions.create(
    agent={"type": "agent", "id": agent.id, "version": agent.version},
    environment_id=environment.id,
    title="Fraud review",
)
print("session:", session.id)
print(f"Watch in Console: https://platform.claude.com/workspaces/default/sessions/{session.id}")
```


### 通过人工闸门运行审核 {#run-the-review-with-the-human-gate}

打开事件流，发送待处理交易队列，并通过 `run_gate_loop` 驱动闸门循环：数据工具调用会由 `HANDLERS` 自动处理，而 `escalate` 调用则会暂停并等待人工处理。设置 `AUTO_APPROVE` 后（例如在 CI 中），闸门会以确定性方式完成处理，并**在种子数据中的结构化交易案件上覆盖智能体的判定**，从而清晰展示与人工判定不同的情况。否则，系统会在单元格中提示你输入。

```python
OVERRIDE_IDS = {"txn-review-struct"}


def resolve_human_decision(recommendation, *, auto_approve, override_ids, txn_id) -> str:
    """Stand in for a human reviewer. In CI (auto_approve) it concurs with the agent, except on
    the seeded override_ids where it flips the verdict so a differing human decision is visible."""
    opposite = "reject" if recommendation == "approve" else "approve"
    if auto_approve and txn_id in set(override_ids):
        return opposite
    return recommendation


def resolver(tool_input):
    txn_id = tool_input.get("transaction_id", "")
    recommended = tool_input.get("recommended_decision", "reject")
    if AUTO_APPROVE:
        decision = resolve_human_decision(
            recommended, auto_approve=True, override_ids=OVERRIDE_IDS, txn_id=txn_id
        )
        flag = "  <-- HUMAN OVERRIDE" if decision != recommended else ""
        print(f"  [human/auto] {txn_id}: agent recommended {recommended} -> human {decision}{flag}")
        return decision
    print(
        f"\n  ESCALATED {txn_id} (agent recommends {recommended}): {tool_input.get('reason', '')}"
    )
    return (
        "approve"
        if input("  Your decision [approve/reject]: ").strip().lower().startswith("a")
        else "reject"
    )


def send_result(custom_tool_use_id, result):
    client.beta.sessions.events.send(
        session_id=session.id,
        events=[
            {
                "type": "user.custom_tool_result",
                "custom_tool_use_id": custom_tool_use_id,
                "content": [{"type": "text", "text": json.dumps(result)}],
            }
        ],
    )


def run_gate_loop(stream, send, *, handlers, resolver) -> dict:
    """Drive the session to completion, servicing custom-tool calls as they arrive.

    This is the whole Path A round-trip for a real workload. Each `agent.custom_tool_use`
    event names a tool and its input; the session then goes idle with
    `stop_reason == "requires_action"` until we answer. We look up the tool in `handlers`
    (which run `pymongo` host-side — the credential never leaves this process), and route the
    special `escalate` tool to the human `resolver` instead. We post each result back with
    `send`, and the session resumes. Break on a terminal idle (`end_turn`) or termination.
    """
    pending: dict[str, Any] = {}
    responded: set[str] = set()
    serviced: list[tuple[str, dict]] = []
    for ev in stream:
        if ev.type == "agent.custom_tool_use":
            pending[ev.id] = ev
        elif ev.type == "session.status_idle":
            stop = getattr(ev, "stop_reason", None)
            if stop is None:
                continue
            if stop.type != "requires_action":
                break  # end_turn / retries_exhausted — the run is done
            for event_id in stop.event_ids or []:
                if event_id in responded:
                    continue
                call = pending.get(event_id)
                if call is None:
                    continue
                if call.name == "escalate":
                    result = {"human_decision": resolver(call.input)}
                else:
                    handler = handlers.get(call.name)
                    result = (
                        handler(call.input) if handler else {"error": f"unknown tool {call.name}"}
                    )
                responded.add(event_id)
                send(event_id, result)
                serviced.append((call.name, result))
        elif ev.type == "session.status_terminated":
            break
    return {"serviced": serviced, "responded": sorted(responded)}


kickoff = {
    "type": "user.message",
    "content": [
        {"type": "text", "text": "Review these flagged transactions: " + ", ".join(PENDING)}
    ],
}
run_start = datetime.now(UTC)

with client.beta.sessions.events.stream(session_id=session.id) as stream:
    client.beta.sessions.events.send(session_id=session.id, events=[kickoff])
    gate_result = run_gate_loop(stream, send_result, handlers=HANDLERS, resolver=resolver)

wait_for_idle_status(client, session.id)
print(f"\nserviced {len(gate_result['serviced'])} tool calls")
```


### 查看决策和审计记录 {#review-the-decisions-and-audit-trail}

从 MongoDB 读取决策和审计记录。决策集合和审计集合都采用**只追加**方式，因此读取范围限定为本次运行。最后的断言会进行**自检**：如果重新运行后没有得到预期的案件分类组合，就会明确报错。

人工覆盖次数反映了闸门的处理方式：使用 `AUTO_APPROVE` 时为 1（会显示对种子数据中 `txn-review-struct` 的覆盖）；交互式运行时，如果你对每次升级处理都赞同智能体的建议，则为 0——这两种结果都符合预期。

```python
from collections import Counter

decisions = list(db["transaction_decisions"].find({"created_at": {"$gte": run_start}}, {"_id": 0}))
audits = list(db["audit_events"].find({"timestamp": {"$gte": run_start}}, {"_id": 0}))

print("Decisions by lane:")
lanes = Counter()
for d in decisions:
    txn = coll.find_one({"transaction_id": d["transaction_id"]})
    lanes[f"{(txn['lane'] if txn else '?')} -> {d['decision']}"] += 1
for k, v in sorted(lanes.items()):
    print(f"  {k}: {v}")

overrides = [
    a
    for a in audits
    if a["event_type"] == "escalated_to_human"
    and a["event_data"].get("human_decision") != a["event_data"].get("recommended_decision")
]
print(
    f"\nescalated_to_human events: {sum(1 for a in audits if a['event_type'] == 'escalated_to_human')}"
)
print(f"human overrides (verdict != agent recommendation): {len(overrides)}")
for a in overrides:
    ed = a["event_data"]
    print(
        f"  {a['transaction_id']}: agent {ed['recommended_decision']} -> human {ed['human_decision']}"
    )

# Self-check — fail loudly if this run didn't produce the expected result.
decided_lanes = {coll.find_one({"transaction_id": d["transaction_id"]})["lane"] for d in decisions}
assert decided_lanes == {"clean_approve", "clear_reject", "high_value", "ring", "structuring"}, (
    f"expected all 5 lanes decided, saw {sorted(decided_lanes)}"
)
assert len(decisions) == len(PENDING), f"expected {len(PENDING)} decisions, got {len(decisions)}"
assert sum(1 for a in audits if a["event_type"] == "escalated_to_human") >= 1, (
    "expected >=1 escalation"
)
if AUTO_APPROVE:
    assert overrides, "AUTO_APPROVE run should show the seeded override on txn-review-struct"
print("\nself-check OK")
```


## 4. 将 MongoDB Atlas 用作事实来源系统和审计主干 {#4-mongodb-atlas-as-the-system-of-record-and-audit-backbone}

退后一步，看看本次运行的状态存放在哪里：智能体执行的所有操作都会持久保存在它检索数据的同一个集群中。这就是单一引擎在写入侧带来的优势——`transactions` 是操作记录（每个案件都会从 `pending` 变为 `approved` 或 `rejected`），`transaction_decisions` 保存不可变的判定，`audit_events` 是只追加的记录，而 `mandate_receipts` 用于检测双重支付。下面以一个案件为例，展示端到端流程：

```python
case = "txn-review-struct"
txn = coll.find_one({"transaction_id": case}, {"_id": 0, "embedding": 0})
print(f"operational record: {case}  lane={txn['lane']}  status={txn['status']}")

decision = db["transaction_decisions"].find_one(
    {"transaction_id": case, "created_at": {"$gte": run_start}}, {"_id": 0}
)
print(
    f"decision record:    {decision['decision']}  reviewed_by={decision['reviewed_by']}  confidence={decision['confidence_score']}"
)

print("audit trail (append-only):")
for a in (
    db["audit_events"]
    .find({"transaction_id": case, "timestamp": {"$gte": run_start}}, {"_id": 0})
    .sort("timestamp", 1)
):
    extra = ""
    if a["event_type"] == "escalated_to_human":
        ed = a["event_data"]
        extra = f"  (agent recommended {ed['recommended_decision']}, human decided {ed['human_decision']})"
    print(f"  {a['timestamp']:%H:%M:%S}  {a['event_type']}  severity={a['severity']}{extra}")

txn_mandate = coll.find_one({"transaction_id": case}, {"mandate_id": 1, "agent_pk": 1})
if txn_mandate and txn_mandate.get("mandate_id"):
    receipt = db["mandate_receipts"].find_one({"mandate_id": txn_mandate["mandate_id"]}, {"_id": 0})
    if receipt:
        print(
            f"mandate receipt:    mandate_id={receipt['mandate_id'][:12]}…  decision={receipt['decision']}"
        )
```


**用于生产环境的 Webhook（仅供参考，本处不运行）：** 上方的流式循环适合开发，但无法在重启后继续运行。生产环境中，应为 `session.status_idled` 注册一个 webhook：处理程序将案件加入审核队列，之后再 POST `user.custom_tool_result`。**数据工具处理程序保持不变**；改变的只是触发方式。参见 [`CMA_operate_in_production.ipynb`](/docs/claude-managed-agents/managed-agents-cma-operate-in-production/)。

```python
client.beta.sessions.archive(session.id)
client.beta.environments.archive(environment.id)
# Agents are reusable across runs; archiving is optional and permanent.
mongo.close()
print("archived session + environment; closed MongoDB connection")
```


## 5. 回顾 {#5-recap}

你已将 MongoDB Atlas 连接到 Claude Managed Agent，并在同一个构建中让它从建立连接扩展到成为事实来源系统：

- **连接**——三种凭据安全的数据路径（主机侧自定义工具、自托管沙箱、自托管 MCP）；MongoDB 密钥始终留在边界的你这一侧。
- **检索**——向量、全文、混合 RRF 和图遍历；第 2 节中内嵌定义了可直接提取使用的管道构建器。
- **闸门**——利用 CMA 原生的 `requires_action` 人工暂停机制，为有风险的决策设置闸门。
- **持久化**——将决策、只追加的审计记录和 AP2 收据，写入智能体检索数据的同一个集群。

集成面很小：在自定义工具后面加上几行 `pymongo` 代码即可。替换集合和工具，同样的结构就能让任意智能体基于 MongoDB 中的数据进行推理。检索构建器、工具处理程序和闸门循环都在这个 notebook 中；[`mongodb_on_cma/`](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/mongodb_on_cma) 包只包含设置样板代码。
