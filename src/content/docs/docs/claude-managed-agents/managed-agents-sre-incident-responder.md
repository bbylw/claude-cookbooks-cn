---
title: '使用 Claude Managed Agents 构建 SRE 事件响应智能体'
description: '凌晨 3 点生产环境告警响起时，总得有人调取日志、找到正确的运行手册、追查配置错误、创建 PR，并让它获得批准。智能体可以替你完成第一轮排查，在你坐到键盘前就准备好一个待审核的修复方案——前提是它掌握了恰当的上下文，而且最终决定由人来做。'
lastUpdated: 2026-04-10
sidebar:
  order: 5
---

## 简介 {#introduction}

凌晨 3 点生产环境告警响起时，总得有人调取日志、找到正确的运行手册、追查配置错误、创建 PR，并让它获得批准。智能体可以替你完成第一轮排查，在你坐到键盘前就准备好一个待审核的修复方案——前提是它掌握了恰当的上下文，而且最终决定由人来做。

[Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) 提供可扩展的基础设施、沙箱和安全组件，让你轻松构建这样的系统。本教程会把这些组件组合起来：

- 模拟的 **PagerDuty webhook** 通过一次 API 调用触发你的 Claude Managed Agent。
- 一个 **Skill** 向智能体传授团队的运行手册规范，让它知道该去哪里查找信息。
- 内置的 `bash`/`read`/`edit` 工具让它在沙箱中调查日志和基础设施代码。
- **自定义工具**让它创建拉取请求，并在合并前请求人工批准——这些调用由你的代码处理，因此“创建 PR”具体会做什么，由你决定。
- **Anthropic Console** 自动记录每一步，为你提供完整的可观测性。

以下所有内容只需 `ANTHROPIC_API_KEY` 即可运行。PagerDuty、GitHub 和 Datadog 都用本地测试数据模拟，让你专注于 Managed Agents 的部分；最后一节会介绍如何将每个模拟服务替换为真实服务。

### 你将学到 {#what-youll-learn}

- 上传 Skill 并将其附加到 Claude Managed Agent
- 将内置工具集与由应用程序处理的自定义工具结合使用
- 根据 webhook 负载启动会话
- 通过人工批准来控制破坏性操作
- 在 Console 中查看完整的会话跟踪记录

### 先决条件 {#prerequisites}

在环境中设置 `ANTHROPIC_API_KEY`，然后安装依赖项：

```bash
%pip install -q "anthropic>=2.0.0" python-dotenv
```


```python
import json
import os
import time
from pathlib import Path

from anthropic import Anthropic
from dotenv import load_dotenv
from utilities import wait_for_idle_status

load_dotenv()
client = Anthropic()
MODEL = os.getenv("COOKBOOK_MODEL", "claude-opus-5-5")
FIXTURE = Path("example_data/sre")
```


## 1. 上传运行手册 Skill {#1-upload-a-runbook-skill}

[**Skill**](https://platform.claude.com/docs/en/managed-agents/skills) 是一个小型文件系统资源包，平台会以渐进式披露的方式将其挂载到智能体的上下文中：智能体一开始会看到一行描述，只有在相关时才会读取正文。它很适合存放不该写进系统提示词的团队规范。

下面的示例 Skill 编入了一条规则——*操作基础设施前先查阅运行手册*——其形式与真实团队的操作手册类似。通过 Skills API 上传一次后，所有需要它的智能体都可以通过 ID 引用它。

```python
# A real skill is usually a folder on disk (SKILL.md plus any helper
# scripts or reference docs) that you zip and upload. For this tutorial
# the SKILL.md is small enough to keep inline.
RUNBOOK_SKILL = """\
---
name: incident-runbooks
description: How to triage production incidents using the team runbooks.
---

# Incident runbooks

When an alert references a service, locate that service's recent logs
and identify the failure signature (the repeating error class, exit
code, or status pattern).

Consult the team runbooks before proposing any fix. Runbooks are
organised by failure signature — for example `oom.md`, `5xx.md`,
`latency.md`. Each one lists the triage steps for that class of
failure and the configuration that usually needs to change.

Any fix to infrastructure code must be opened as a pull request that
cites the runbook you followed. Do not patch live resources directly.
"""

skill = client.beta.skills.create(
    display_name="incident-runbooks",
    files=[("incident-runbooks/SKILL.md", RUNBOOK_SKILL.encode(), "text/markdown")],
)
print(f"skill: {skill.id} (version {skill.latest_version_id})")
```


## 2. 创建智能体 {#2-create-the-agent}

智能体的 `tools` 列表组合了三种能力：

- [`agent_toolset_20260401`](https://platform.claude.com/docs/en/managed-agents/tools)——在沙箱*内部*运行的内置 `bash`、`read`、`grep`、`edit` 等工具。智能体会用这些工具进行调查。
- 第 1 步中的运行手册 **Skill**。
- 三个**自定义工具**——`open_pull_request`、`request_approval` 和 `merge_pull_request`。智能体可以调用它们，但由*你的应用程序*执行。智能体通过这些工具访问沙箱外部的系统，也借此让人工参与流程。

系统提示词只定义角色和工作流程。告警本身会作为第一个用户事件传入，因此同一个智能体可以处理任何事件。

```python
SRE_SYSTEM_PROMPT = """\
You are an on-call SRE agent. Each user message is a PagerDuty alert
payload. Triage it to root cause and ship the minimal safe fix.

The session workspace contains the recent logs, the infrastructure
repo, and the team runbooks for the alerting service. Explore it to
find what you need.

Workflow for every alert:
1. Read the logs and identify the failure signature.
2. Find the root cause in the infrastructure repo, save a copy of the
   original file, edit it in place, then produce a unified diff with
   `diff -u`.
3. open_pull_request(title, body, diff) with the fix.
4. request_approval(summary) and wait for the human's decision.
5. Only if the result is "approved", merge_pull_request(pr_number).
   Otherwise stop and report.

Never call merge_pull_request unless request_approval returned
"approved". Keep the fix minimal — do not refactor unrelated config.
"""

agent = client.beta.agents.create(
    name="cookbook-sre-responder",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/sre-incident-responder"},
    model=MODEL,
    system=SRE_SYSTEM_PROMPT,
    skills=[{"type": "custom", "skill_id": skill.id, "version": skill.latest_version_id}],
    tools=[
        {
            "type": "agent_toolset_20260401",
            "default_config": {
                "enabled": True,
                "permission_policy": {"type": "always_allow"},
            },
            "configs": [
                {"name": "web_search", "enabled": False},
                {"name": "web_fetch", "enabled": False},
            ],
        },
        {
            "type": "custom",
            "name": "open_pull_request",
            "description": "Open a pull request against the infra repo with the proposed fix.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "body": {"type": "string"},
                    "diff": {"type": "string", "description": "Unified diff of the change."},
                },
                "required": ["title", "body", "diff"],
            },
        },
        {
            "type": "custom",
            "name": "request_approval",
            "description": "Ask the on-call human to approve the proposed PR before merging.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "summary": {"type": "string"},
                },
                "required": ["summary"],
            },
        },
        {
            "type": "custom",
            "name": "merge_pull_request",
            "description": "Merge an approved pull request.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "pr_number": {"type": "integer"},
                },
                "required": ["pr_number"],
            },
        },
    ],
)
print(f"agent: {agent.id} v{agent.version}")
```


## 3. 创建环境并挂载数据 {#3-create-an-environment-and-mount-the-data}

智能体需要在工作区中准备三样东西来进行调查：近期服务日志、基础设施代码库和团队运行手册。通过 Files API 分别上传这些内容，并将它们列为 `resources`，这样每个会话都会将其挂载到系统提示词所需的路径下。由于智能体只需要访问自身文件系统，使用网络受限的云环境就足够了。

为了确保本笔记本只需 `ANTHROPIC_API_KEY` 就能运行，基础设施“代码库”只是一个清单文件，其中的 `memory: 128Mi` 限制过低。在生产环境中，你可以将这次上传替换为 `github_repository` 资源，让它直接把真实代码库克隆到沙箱中：

```python
{
    "type": "github_repository",
    "url": "https://github.com/your-org/infra",
    "authorization_token": os.environ["GITHUB_TOKEN"],
    "checkout": {"type": "branch", "name": "main"},
    "mount_path": "infra",
}
```

```python
env = client.beta.environments.create(
    name="cookbook-sre-env",
    config={"type": "cloud", "networking": {"type": "limited"}},
)


def upload(path: Path, mime: str) -> str:
    with path.open("rb") as f:
        return client.beta.files.upload(file=(path.name, f, mime)).id


log_id = upload(FIXTURE / "logs/checkout-svc.log", "text/plain")
manifest_id = upload(FIXTURE / "infra/k8s/checkout-deploy.yaml", "text/yaml")
runbook_id = upload(FIXTURE / "runbooks/oom.md", "text/markdown")

RESOURCES = [
    {"type": "file", "file_id": log_id, "mount_path": "logs/checkout-svc.log"},
    {"type": "file", "file_id": manifest_id, "mount_path": "infra/k8s/checkout-deploy.yaml"},
    {"type": "file", "file_id": runbook_id, "mount_path": "runbooks/oom.md"},
]
print(f"environment: {env.id}")
```


## 4. 处理事件告警 {#4-handle-the-incident-alert}

下面的处理函数就是你要部署的函数——例如一个 Flask 或 FastAPI 路由，事件发生时由告警系统调用。它会创建一个关联智能体和环境的会话，挂载数据，并将告警 JSON 作为第一个 `user.message` 事件发送。本示例使用 [PagerDuty V3 webhook](https://developer.pagerduty.com/docs/webhooks-overview) 负载，但任何能够 POST JSON 的告警系统都可以采用相同方式；这里直接使用测试数据调用处理函数。

```python
def handle_pagerduty_webhook(payload: dict) -> str:
    incident = payload["event"]["data"]
    session = client.beta.sessions.create(
        environment_id=env.id,
        agent={"type": "agent", "id": agent.id, "version": agent.version},
        resources=RESOURCES,
        title=f"[{incident['service']['summary']}] {incident['title']}",
    )
    client.beta.sessions.events.send(
        session.id,
        events=[
            {
                "type": "user.message",
                "content": [{"type": "text", "text": json.dumps(payload, indent=2)}],
            }
        ],
    )
    return session.id


with (FIXTURE / "alert.json").open() as f:
    alert = json.load(f)

session_id = handle_pagerduty_webhook(alert)
print(f"session: {session_id}")
```


## 5. 处理智能体的自定义工具调用 {#5-service-the-agents-custom-tool-calls}

内置工具和自定义工具会在这里协同工作。智能体对 `read`/`bash`/`edit` 的调用会在容器中运行，并以 `agent.tool_use` 的形式出现在事件日志中——这就是调查过程，你只需将其打印出来即可。但当智能体调用你的某个自定义工具时，会话会进入 `idle` 状态，且 `stop_reason.type == "requires_action"`，然后等待*你的应用程序*通过 `user.custom_tool_result` 响应。

下面的循环会轮询 `events.list`，并通过写入本地列表来直接处理 `open_pull_request` 和 `merge_pull_request`——这就是 GitHub 模拟服务；但当收到 `request_approval` 时，它会**返回**，因为这一步需要人工处理。

在生产环境中，“需要人工处理”通常意味着*发送到 Slack*：将智能体的摘要发到值班频道，附上 **Approve** 按钮，并在有人点击后发送结果。 [`slack_data_bot` cookbook](/docs/claude-managed-agents/managed-agents-slack-data-bot/) 展示了如何接入 Bolt；这里会在下一个代码单元中直接批准，以便笔记本能够独立运行。

```python
prs: list[dict] = []
pending_approvals: list[dict] = []
seen_events: set[str] = set()


def handle_custom_tool(name: str, args: dict) -> dict:
    if name == "open_pull_request":
        n = len(prs) + 1
        prs.append({"number": n, "merged": False, **args})
        print(f"\n── PR #{n}: {args['title']} ──")
        return {"pr_number": n, "url": f"mock://infra/pull/{n}"}
    if name == "merge_pull_request":
        prs[args["pr_number"] - 1]["merged"] = True
        return {"merged": True}
    raise ValueError(f"unhandled tool {name}")


def run_until_approval_or_end(session_id: str) -> str | None:
    """Poll the session's event log, servicing custom tools, until either
    a request_approval call arrives (return its event_id so the caller
    can respond) or the agent ends its turn (return None)."""
    custom_calls: dict[str, object] = {}
    responded: set[str] = set()
    while True:
        idle_stop = None
        for ev in client.beta.sessions.events.list(session_id):
            if ev.id in seen_events:
                continue
            seen_events.add(ev.id)
            if ev.type == "agent.message":
                for block in ev.content:
                    if block.type == "text":
                        print(block.text, end="")
            elif ev.type == "agent.tool_use":
                print(f"\n  [{ev.name}]")
            elif ev.type == "agent.custom_tool_use":
                custom_calls[ev.id] = ev
                print(f"\n→ {ev.name}")
            elif ev.type == "session.status_idle":
                idle_stop = ev.stop_reason
            elif ev.type == "session.status_terminated":
                return None
        if idle_stop is None:
            time.sleep(1.0)
            continue
        if idle_stop.type == "end_turn":
            return None
        if idle_stop.type == "requires_action":
            for event_id in idle_stop.event_ids:
                if event_id in responded:
                    continue
                call = custom_calls[event_id]
                if call.name == "request_approval":
                    pending_approvals.append({"event_id": event_id, **call.input})
                    return event_id
                result = handle_custom_tool(call.name, call.input)
                client.beta.sessions.events.send(
                    session_id,
                    events=[
                        {
                            "type": "user.custom_tool_result",
                            "custom_tool_use_id": event_id,
                            "content": [{"type": "text", "text": json.dumps(result)}],
                        }
                    ],
                )
                responded.add(event_id)
        time.sleep(1.0)


approval_event_id = run_until_approval_or_end(session_id)
```


智能体已经读取日志，通过 Skill 将 `OOMKilled` 特征与 `runbooks/oom.md` 对应起来，在 `infra/k8s/checkout-deploy.yaml` 中找到了 128Mi 的内存限制，修改了该限制，创建了 PR，现在正等待你的批准。下面这条消息会发送到 Slack 的 `#oncall` 频道：

```python
pr = prs[0]
print(pr["body"], "\n")
print(pr["diff"])
print("\n" + "─" * 60)
print("APPROVAL REQUESTED:", pending_approvals[0]["summary"])
```


## 6. 批准并让智能体合并 {#6-approve-and-let-the-agent-merge}

将 `"approved"` 作为 `request_approval` 的结果发送回去。智能体会恢复运行，调用 `merge_pull_request`，然后结束本轮。在 Slack 版本中，这条消息会由你的按钮点击处理程序发送——负载完全相同。

```python
client.beta.sessions.events.send(
    session_id,
    events=[
        {
            "type": "user.custom_tool_result",
            "custom_tool_use_id": approval_event_id,
            "content": [{"type": "text", "text": json.dumps({"decision": "approved"})}],
        }
    ],
)

run_until_approval_or_end(session_id)
print(f"\n\nPR #{pr['number']} merged: {prs[0]['merged']}")
```


## 7. 在 Console 中查看运行记录 {#7-review-the-run-in-the-console}

由于调查是在 Managed Agents 会话中运行的，上述每一步——文件读取、`bash` 差异、清单编辑、三个自定义工具调用，以及你发送的批准结果——都会作为事件保存在会话中。前往 [Console](https://platform.claude.com/) 中的 **Managed Agents → Sessions**，即可查看完整审计记录，无需额外埋点：

<img src="https://raw.githubusercontent.com/anthropics/claude-cookbooks/main/managed_agents/example_data/sre/console_session.png" alt="Console session view for the incident-response run" width="700" />

### 清理 {#cleanup}

归档会话和你创建的资源。

```python
wait_for_idle_status(client, session_id)
client.beta.sessions.archive(session_id)
client.beta.environments.archive(env.id)
client.beta.agents.archive(agent.id)
client.beta.skills.delete(skill.id)  # deleting a skill also deletes its versions
print("archived")
```


## 后续步骤：接入生产环境 {#next-steps-production-wiring}

只需替换三处内容，即可将此笔记本用于值班流程。

**在 Slack 中批准。** 收到 `request_approval` 时，使用 Block Kit 按钮将其发到值班频道，并在操作处理程序中发送 `user.custom_tool_result`。[`slack_data_bot` cookbook](/docs/claude-managed-agents/managed-agents-slack-data-bot/) 介绍了 Bolt 应用的设置；与审批有关的部分很简短：

```python
def post_for_approval(session_id, event_id, summary):
    slack.client.chat_postMessage(
        channel=ONCALL_CHANNEL,
        text=summary,
        blocks=[
            {"type": "section", "text": {"type": "mrkdwn", "text": summary}},
            {"type": "actions", "elements": [
                {"type": "button", "text": {"type": "plain_text", "text": "Approve"},
                 "action_id": "approve", "value": f"{session_id}:{event_id}"},
                {"type": "button", "text": {"type": "plain_text", "text": "Reject"},
                 "action_id": "reject", "value": f"{session_id}:{event_id}"},
            ]},
        ],
    )

@slack.action("approve")
def on_approve(ack, body):
    ack()
    session_id, event_id = body["actions"][0]["value"].split(":")
    client.beta.sessions.events.send(
        session_id,
        events=[{"type": "user.custom_tool_result",
                 "custom_tool_use_id": event_id,
                 "content": [{"type": "text",
                              "text": json.dumps({"decision": "approved"})}]}],
    )
```

如要彻底移除轮询循环，可在 `session.requires_action` 上注册 Console webhook——智能体暂停时，平台会立即调用你的端点，然后你可以从该端点向 Slack 发送消息。

**用 GitHub 替代模拟服务。** 移除 `open_pull_request` / `merge_pull_request` 自定义工具，改为向智能体提供 GitHub MCP server，并将令牌存储在 vault 中，避免它出现在代码里。[`CMA_operate_in_production.ipynb`](/docs/claude-managed-agents/managed-agents-cma-operate-in-production/) 介绍了如何使用按用户配置的凭据。

```python
agent = client.beta.agents.create(
    ...,
    mcp_servers=[{"type": "url", "name": "github",
                  "url": "https://api.githubcopilot.com/mcp/"}],
    tools=[{"type": "agent_toolset_20260401", ...},
           {"type": "mcp_toolset", "server_name": "github"},
           {"type": "custom", "name": "request_approval", ...}],
)
session = client.beta.sessions.create(..., vault_ids=[github_vault.id])
```

**用实时日志替代测试数据。** 通过环境配置传入 `DD_API_KEY` / `DD_APP_KEY`，让智能体通过 `bash` 使用 `curl` 调用 Datadog Logs API，而不是读取已挂载的文件。

> 另请参阅 [Agent SDK site-reliability agent](/docs/claude-agent-sdk/claude-agent-sdk-03-the-site-reliability-agent/)，了解如何使用本地 Agent SDK 而非托管的 Managed Agents 运行时来解决同一问题。

## 你学到了什么 {#what-you-learned}

- 从任意外部事件触发会话——一次来自 PagerDuty webhook 的 API 调用就启动了整个流程。
- 附加 **Skill**，向智能体传授团队规范。
- 使用 **resources** 挂载数据：代码使用 `github_repository`，日志和运行手册使用 `file`。
- 使用 **自定义工具**回调你的应用，并通过 `requires_action` 在人工批准后再执行操作。
- 在 **Console** 的会话视图中免费获取完整审计记录。

将模拟服务替换为 GitHub MCP、Slack 审批按钮和实时日志，就可以用于值班了。
