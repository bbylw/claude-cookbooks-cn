---
title: '托管你的智能体'
description: '你已经在 notebook 00 中构建了一个研究智能体。它运行在你的笔记本电脑上。现在，其他人也需要使用它：队友、定时任务、Web 应用或客户。这意味着它必须在你的终端之外的某个地方运行，持续保持运行，在重启后继续对话，并且不能泄露你的 API 密钥。'
lastUpdated: 2026-05-22
sidebar:
  order: 7
---

你已经在 [notebook 00](/docs/claude-agent-sdk/claude-agent-sdk-00-the-one-liner-research-agent/) 中构建了一个研究智能体。它运行在你的笔记本电脑上。现在，其他人也需要使用它：队友、定时任务、Web 应用或客户。这意味着它必须在你的终端之外的某个地方运行，持续保持运行，在重启后继续对话，并且不能泄露你的 API 密钥。

本 notebook 使用完全相同的智能体，通过三个层级进行部署：

| 层级 | 运行位置 | 适用场景 |
|---|---|---|
| **1. Docker** | 你的机器 / 单台 VM | 开发迭代、内部工具、单租户 |
| **2. Modal** | 托管式无服务器平台 | 你需要一个 URL 和缩容至零的能力，又不想管理基础设施 |
| **3. Kubernetes** | 你自己的集群 | 多租户、受监管环境、需要完全掌控 |

这三个层级中的智能体代码、容器镜像和 HTTP 接口都**完全相同**。只有容器周围的运维机制有所不同。一旦智能体被容器化，并拥有稳定的接口，选择托管平台就成了部署决策，而不需要重写代码。

> **从头到尾运行本 notebook 的成本：** Anthropic API 调用大约 **$1–2**，Modal 计算费用**几美分**。每个层级都有拆除步骤。

所有部署代码都放在本 notebook 同目录下的 [`hosting/`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/hosting) 中。

## 开始之前：你应该使用 Agent SDK 吗？ {#before-you-start-should-you-be-using-the-agent-sdk}

如果你正在构建**面向客户的聊天产品**，请先了解 [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview)。它开箱即提供托管、会话和 UI，你可以跳过本 notebook 的大部分内容。

如果你需要**以编程方式控制**智能体，那么 Agent SDK 是合适的选择：批处理型和作业型智能体、内部工具、嵌入自有后端的智能体，或必须由你掌控基础设施的受监管环境。如果这正是你的需求，请继续阅读。

## 心智模型 {#the-mental-model}

请记住以下三个概念：

- **进程**是一个加载了 SDK、正在运行的 Python 解释器。它会与 Anthropic API 通信。
- **会话**是一段对话：SDK 写入磁盘的提示历史、工具调用和结果，之后可以通过 `resume=` 恢复。
- **容器**是打包后的进程及其文件系统：你的智能体代码、SDK（其中包含它所驱动的 Claude Code CLI），以及用于存放会话的位置。

与进程内 SDK（OpenAI Agents SDK、Google ADK）不同，后者的“智能体”是你在 Web 服务器内部实例化的对象，而 Claude Agent SDK 智能体**本身就是一个进程**。这让隔离变得简单（一个容器 = 一个影响范围），但也意味着托管是一个分布式系统问题，而不是一个 `pip install` 问题。

无论采用哪个层级，每种部署都必须完成同样的四项工作：

```
┌────────────────────────────────────────────────────────────────────┐
│  caller ──► gateway ──► [ spawn | route ] ──► agent container ──► API
│                 │                                     │
│                 └── auth (not the agent's job)        └── /data  (persist)
│                                                                      │
│  orchestrator ──────────────── lifecycle ────────────────────────────┘
└────────────────────────────────────────────────────────────────────┘
```

1. 工作到来时**启动**一个容器
2. 将每个请求**路由**到拥有该会话的容器
3. 管理**生命周期**：终止空闲容器，重启崩溃的容器
4. **持久化**会话记录，确保重启后对话不会丢失

层级 1 手动完成全部四项工作。层级 2 将启动和生命周期管理交给 Modal。层级 3 将全部四项工作交给 Kubernetes 和一个小型网关。智能体容器始终不变。

## 我们要部署的智能体 {#the-agent-were-deploying}

我们会复用 notebook 00 中的 [`research_agent/agent.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/research_agent/agent.py)，也就是那个使用 `WebSearch` 和 `Read` 的单行研究智能体。如果你还没有完成 notebook 00，请先完成；本 notebook 假设智能体已经可以正常运行。

`hosting/` 唯一新增的内容是一个轻量级 HTTP 服务器和一个 Dockerfile。系统提示词直接来自 `research_agent.agent`；我们会导入它，而不是复制一份。一个有意为之的区别是：托管服务器将工具列表缩减为仅包含 `WebSearch`。服务器上没有上传途径，因此 `Read` 唯一可能读取到的文件是其他会话的记录和容器自身的环境变量；而遭到提示注入的网页结果可能诱导智能体泄露这些内容。`server.py` 中的注释解释了其中的原因。

```python
from research_agent.agent import DEFAULT_MODEL, RESEARCH_SYSTEM_PROMPT

print(f"model: {DEFAULT_MODEL}")
print(RESEARCH_SYSTEM_PROMPT)
```


### 设置 {#setup}

在 `hosting/.env` 中填写你的 API 密钥。该文件已加入 gitignore。

```python
%%bash
test -f hosting/.env || cp hosting/.env.example hosting/.env
echo 'Edit hosting/.env and set ANTHROPIC_API_KEY, then re-run this cell.'
grep -q '^ANTHROPIC_API_KEY=sk-ant-' hosting/.env \
  && ! grep -q 'your-key-here' hosting/.env \
  && echo '✅ key looks set'
```


---
## 层级 1a——临时模式：一个提示、一个容器、执行完毕 {#tier-1a-ephemeral-one-prompt-one-container-done}

这是最简单的部署方式：容器从环境变量中读取提示词，运行智能体**一次**，打印结果，然后退出。不需要服务器、会话或状态。


> **模型说明：** 托管层默认使用 `claude-sonnet-5-5`，这样你在完成本 notebook 时测试请求的成本较低。若要与 notebook 00 的配置完全一致，请在 `hosting/.env` 中设置 `MODEL=claude-opus-5-5`。

这足以应对许多实际工作：发票处理、每晚生成报告、批量翻译、一次性分析。如果你的智能体只需要“接收输入、生成输出、停止”，那么读到本节就够了。

[`Dockerfile`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/hosting/Dockerfile) 会打包智能体、SDK，以及 SDK 在底层驱动的 Claude Code CLI。构建上下文是 `claude_agent_sdk/`（此目录），而不是 `hosting/`，因为镜像还需要 `research_agent/` 和 `utils/`：

```python
%%bash
docker build -f hosting/Dockerfile -t research-agent . | tail -n 3
```


```python
%%bash
docker run --rm --env-file hosting/.env \
  -e PROMPT='What is the Claude Agent SDK, in one paragraph?' \
  research-agent
```


就这样。`entrypoint.sh` 没有收到 `serve` 参数，因此 [`run_once.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/hosting/run_once.py) 会使用 `$PROMPT` 调用 `research_agent.agent.send_query()`，然后以 0 状态码退出。

**适用场景：** 每次调用都相互独立的作业型任务。你可以通过 cron、队列工作进程、CI 步骤或其他任何适合运行 CLI 的方式来运行它。

---
## 层级 1b——混合模式：添加服务器，让对话可以继续 {#tier-1b-hybrid-add-a-server-so-conversations-can-continue}

临时模式无法维持对话；每次 `docker run` 都会启动一个全新的会话。对于聊天型智能体，你需要一个长期运行的进程，能够接收后续消息，并在每次请求时恢复正确的会话。

[`hosting/server.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/hosting/server.py) 是一个约 100 行的 FastAPI 应用，只完成这项工作，不做其他事情。以下接口是所有层级都遵循的契约：

```
GET  /health                            → 200 {"status": "ok"}
POST /sessions/{session_id}/messages    → 200 text/event-stream of SDK messages
```

`server.py` 中有两点值得注意：

- **服务器没有身份验证。** 文档字符串对此有明确说明。身份验证是网关的职责（层级 3 会展示它应该放在哪里）。服务器会验证 `session_id` 的格式，并信任调用方。
- **服务器会维护一个小型映射，将你的 `session_id` 对应到 SDK 内部的会话 ID。** SDK 会自行生成会话 ID，你无法指定。服务器会从第一轮的 `ResultMessage` 中获取 SDK 的 ID，并在后续消息中将其传给 `resume=`。该映射会与会话记录一起持久化在 `/data` 下。

使用 docker-compose 启动；它还会将 `./sessions` 挂载到 `/data`，确保会话记录在重启后仍然保留：

```python
%%bash
cd hosting/docker && docker compose up --build -d
sleep 3
curl -s http://localhost:8000/health
```


发送提示词并流式接收响应（`-N` 会关闭 curl 的缓冲，这样你就能在事件到达时立即看到它们）：

```python
%%bash
curl -N -s -X POST http://localhost:8000/sessions/demo-1/messages \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"What are the three most interesting AI agent trends right now?"}'
```


现在向**同一个** `session_id` 发送一条后续消息。由于服务器恢复了会话，智能体会记得第一轮对话：

```python
%%bash
curl -N -s -X POST http://localhost:8000/sessions/demo-1/messages \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Tell me more about the second one."}'
```


重启容器，然后再发送一条后续消息。卷挂载保留了 `/data`，因此对话得以延续：

```python
%%bash
cd hosting/docker && docker compose restart && sleep 3
curl -N -s -X POST http://localhost:8000/sessions/demo-1/messages \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Summarize what we have discussed so far."}'
```


```python
%%bash
# Teardown tier 1
cd hosting/docker && docker compose down
```


---
## 层级 2——Modal：同一镜像，现在通过 URL 访问 {#tier-2-modal-same-image-now-its-a-url}

层级 1 在你的机器上运行。层级 2 则通过 `modal.Sandbox` 在 [Modal](https://modal.com) 上运行**同一个 Dockerfile**，让你获得公开的 HTTPS URL、缩容至零的能力，而且无需管理服务器。

该 URL 是**公开的**：任何拥有它的人都可以消耗你的 API 预算。层级 1 和 3 都假设前面有一个进行身份验证的网关；层级 2 没有网关，因此 `modal_app.py` 会为每次部署生成一个 bearer token，并将其作为 `AGENT_AUTH_TOKEN` 传入。只有设置了该环境变量时，`server.py` 才会强制验证令牌，所以其他层级不受影响。

[`hosting/modal/modal_app.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/hosting/modal/modal_app.py) 很简短，因为智能体本身没有任何变化：

```python
app = modal.App.lookup("research-agent-hosting", create_if_missing=True)
image = modal.Image.from_dockerfile("hosting/Dockerfile", context_dir=".")
auth_token = secrets.token_urlsafe(32)
sandbox = modal.Sandbox.create(
    "serve",  # appended to the image's ENTRYPOINT, like compose's `command:`
    app=app,
    image=image,
    secrets=[
        modal.Secret.from_name("anthropic"),
        modal.Secret.from_dict({"AGENT_AUTH_TOKEN": auth_token}),
    ],
    volumes={"/data": sessions_volume},
    encrypted_ports=[8000],
)
print(sandbox.tunnels()[8000].url)
```

持久化通过挂载到 `/data` 的 `modal.Volume` 实现，使用的也是层级 1 中相同的 `CLAUDE_CONFIG_DIR` 技巧。（如果你的工作负载有许多沙箱同时写入，并遇到 Volume 提交语义方面的问题，可以改用 [`SessionStore`](https://code.claude.com/docs/en/agent-sdk/session-storage)；层级 3 和生产部署也会用到它。）

一次性设置，**在你的终端中运行**（`modal setup` 会打开浏览器，因此不能在 notebook 单元格中运行）：

```bash
pip install modal
modal setup
```

然后创建一个 Modal secret，Modal 会将它作为 `ANTHROPIC_API_KEY` 注入：

```python
%%bash
modal secret create anthropic ANTHROPIC_API_KEY="$(grep ANTHROPIC_API_KEY hosting/.env | cut -d= -f2)"
```


```python
%%bash
python hosting/modal/modal_app.py | tee /tmp/modal_deploy.out
MODAL_URL=$(awk '/^url:/ {print $2}' /tmp/modal_deploy.out)
MODAL_TOKEN=$(awk '/^token:/ {print $2}' /tmp/modal_deploy.out)
{ echo "MODAL_URL=$MODAL_URL"; echo "MODAL_TOKEN=$MODAL_TOKEN"; } > /tmp/modal_url.env
```


```python
%%bash
source /tmp/modal_url.env
curl -N -s -X POST "$MODAL_URL/sessions/demo-1/messages" \
  -H "Authorization: Bearer $MODAL_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Give me a one-sentence summary of the Claude Agent SDK."}'
```


接口相同，镜像相同，托管平台不同。没有请求时，Modal 会将沙箱缩容至零，你无需支付费用。

拆除资源，避免为闲置资源付费：

```python
%%bash
python hosting/modal/teardown.py
```


---
## 层级 3——Kubernetes：需要自行掌控基础设施时 {#tier-3-kubernetes-when-you-need-to-own-the-infrastructure}

层级 3 适用于多租户生产环境、受监管环境，或任何需要完全掌控网络、隔离和成本的场景。智能体镜像和接口仍然完全相同；新增的是它周围的配套机制：

- 前置一个**网关**，对调用方进行身份验证，并且只转发调用方拥有的 `session_id`。`server.py` 未处理的身份验证，终于在这里实现。
- 采用**每个会话对应一个 Pod**的路由方式（网关 → Redis → Pod），让每段对话都有独立的影响范围。
- 设置**预备 Pod 池**，提前预热 Pod，让新会话无需承担冷启动延迟。
- **锁定出站流量**（NetworkPolicy + 允许列表代理），确保遭到提示注入的智能体只能访问 `api.anthropic.com`，而无法访问其他任何目标。

完整的清单、网关和分步骤的架构说明都在 [`hosting/kubernetes/`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/hosting/kubernetes) 中。你可以在本地 [kind](https://kind.sigs.k8s.io/) 集群上端到端运行它，无需云账户：

```bash
cd hosting/kubernetes
ANTHROPIC_API_KEY=sk-ant-... ./kind-quickstart.sh
```

快速入门脚本会打印两个演示租户（`alice` 和 `bob`）的 bearer token。网关会将每个会话限定在创建它的租户范围内：与层级 1 和 2 中相同的 `curl -N POST /sessions/{id}/messages` 请求，现在发送到 `:8080` 上的网关，并附上 `Authorization: Bearer <alice-token>` 请求头，alice 可以成功使用；而使用 bob 的令牌发送相同请求则会收到 403。README 中的*部署到你自己的集群*一节介绍了在真实集群中需要对镜像仓库和入口进行的调整。

*Kubernetes 层级基于 Joe Shamon 和 Ben Lehrburger 的内部工作成果。*

---
## 让部署达到生产就绪状态 {#making-it-production-ready}

有两项生产环境关注点，只需几行代码即可接入。下面的单元格展示了代码；完整的生产检查清单（身份验证、优雅关闭、空闲超时调整、自动扩缩容和成本控制）见 [hosting 文档](https://code.claude.com/docs/en/agent-sdk/hosting)。

### 可观测性 {#observability}

SDK 会为每一轮对话和每次工具调用生成 OpenTelemetry spans。只需设置两个环境变量，就能将数据发送到你的收集器，无需更改 `server.py` 代码（参见[文档](https://code.claude.com/docs/en/agent-sdk/observability)）：

```python
# In docker-compose.yml / modal_app.py / your k8s Deployment:
#   OTEL_EXPORTER_OTLP_ENDPOINT=http://your-collector:4317
#   OTEL_SERVICE_NAME=research-agent
```


### 存活状态 {#liveness}

`GET /health` 已经在 `server.py` 中实现。将编排器的存活探针指向它即可（compose 的 `healthcheck:`、Modal 健康检查、k8s 的 `livenessProbe`）。

### 超越卷挂载的持久化 {#persistence-beyond-a-volume}

`/data` 卷挂载适用于单主机和 Modal。对于多主机生产环境，请使用 [`SessionStore` 适配器](https://code.claude.com/docs/en/agent-sdk/session-storage)，将会话记录同步到共享存储（S3、Postgres、Redis）。请注意，SessionStore 是一种镜像机制：总是先写入本地磁盘；镜像失败时会发出 `mirror_error`，但不会中断智能体运行。

### 线格式 {#wire-format}

`server.py` 会流式传输原始 SDK 消息类型。对于教程示例来说这没有问题；但对于真实 API，你应定义稳定的线格式，以免 SDK 版本升级导致客户端无法使用。

---
## 选择适合你的层级 {#choosing-your-tier}

| 层级 | 提供的能力 | 适用场景 | 何时升级 |
|---|---|---|---|
| **1. Docker** | 在你掌控的机器上运行一个容器。Compose 会重启容器，绑定挂载会保留 `/data`。你负责运维一台 Docker 主机。 | 开发迭代、内部工具、单租户应用、cron/批处理作业。你可以手动重启容器，而且没有网络之外的人会调用它。 | 需要让这台机器之外的人通过 URL 访问，或“手动重启”不再可接受时。 |
| **2. Modal** | 同一镜像通过公开 HTTPS URL 提供服务，支持缩容至零和远程构建。你无需运维任何基础设施。 | 你今天就需要一个可调用的端点，流量突发或大部分时间为零，并且每次部署使用一个 bearer token 就足以满足身份验证需求。 | 你需要真正的多租户隔离、网络级出站流量控制，或平台团队要求工作负载运行在他们的集群上时。 |
| **3. Kubernetes** | 每个会话一个 Pod 的隔离方式、支持租户范围会话的身份验证网关、出站流量锁定，以及预热的待命 Pod 池。你负责运维集群、网关和 Redis。 | 多租户生产环境、受监管环境，或者你已经在使用 Kubernetes，并希望智能体沿用其他服务相同的运维模式。 | 这是本 notebook 部署阶梯的顶端；接下来应调整自动扩缩容、多区域路由和持久化会话存储，而不是迁移到其他层级。 |

[托管指南](https://code.claude.com/docs/en/agent-sdk/hosting)中的部署模式与这些层级一一对应。**临时会话**（模式 1：一个提示、一个进程、运行后退出）对应层级 1a：无需服务器，可在任何主机上通过 cron 或队列工作进程运行容器。**长期运行会话**和**混合会话**（模式 2 和 3，即进程在多轮对话间保存或重新加载对话状态）由 `server.py` 通过 `resume=` 和 `/data` 卷实现；层级 1b、2 和 3 都提供这种运行方式，区别仅在于由谁维持进程运行，以及调用方如何访问它。**单容器**（模式 4，即在一个容器中复用多个会话）正是层级 1b 和 2 的做法；当这种方式不再合适、每个会话都需要独立的影响范围时，就可以采用层级 3。

---
## 附录——迁移到其他提供商 {#appendix-porting-to-other-providers}

使用同一个 `hosting/Dockerfile`，只需更改部署命令。以下方案都会开放端口 8000 并提供 URL；要实现持久化，请在 `/data` 挂载存储。

**Fly Machines**
```bash
fly launch --dockerfile hosting/Dockerfile --no-deploy  # run from claude_agent_sdk/
fly volumes create data --size 1
fly deploy
```

**E2B**
```python
from e2b import Sandbox
sbx = Sandbox(template="research-agent")  # template built from hosting/Dockerfile
sbx.commands.run("./hosting/entrypoint.sh serve", background=True)
url = sbx.get_host(8000)
```

**Daytona**
```python
from daytona import Daytona, CreateSandboxFromImageParams
sbx = Daytona().create(CreateSandboxFromImageParams(image="research-agent"))
sbx.process.exec("./hosting/entrypoint.sh serve")
```

**Cloudflare Containers**
```ts
// wrangler.toml points at hosting/Dockerfile
export class Agent extends Container { defaultPort = 8000 }
```

**Vercel Sandbox**
```ts
import { Sandbox } from "@vercel/sandbox";
const sbx = await Sandbox.create({ image: "research-agent", ports: [8000] });
await sbx.runCommand({ cmd: "./hosting/entrypoint.sh", args: ["serve"], detached: true });
```
