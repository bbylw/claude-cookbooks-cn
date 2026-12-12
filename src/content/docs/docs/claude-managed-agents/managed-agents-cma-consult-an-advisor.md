---
title: '顾问：让工作代理在执行过程中咨询更强大的模型'
description: '每一轮都使用能力最强的模型，是稳妥但昂贵的选择。使用中档模型成本较低，直到代理遇到任务中唯一一个需要更多判断力的决策，而那时它可能已经做出了决定。通常的解决办法是自行构建升级机制：检测棘手情况、打包上下文、调用更大的模型，再把答案拼接回来。'
lastUpdated: 2026-07-23
sidebar:
  order: 12
---

每一轮都使用能力最强的模型，是稳妥但昂贵的选择。使用中档模型成本较低，直到代理遇到任务中唯一一个需要更多判断力的决策，而那时它可能已经做出了决定。通常的解决办法是自行构建升级机制：检测棘手情况、打包上下文、调用更大的模型，再把答案拼接回来。

顾问功能可以在会话内部完成这件事。你可以在代理的 `multiagent` 名单中，将第二个能力更强的模型声明为 `{"type": "advisor", "model": ...}` 条目。这样，主线程就有了一个可在执行过程中调用的 `advisor` 工具：平台会将截至目前的对话交给顾问模型，将它的建议返回给工作模型，然后继续生成。每次咨询都会作为一个有独立 token 用量的短暂平台线程运行，因此你可以查看咨询发生的时间，并准确计算其成本。

本笔记将介绍：

- 如何为代理添加顾问条目
- 如何告知工作模型何时进行咨询
- 如何从事件流中读取咨询记录，并从线程中读取费用
- 顾问输出被脱敏时会发生什么变化

## 1. 设置客户端 {#1-set-up-the-client}

顾问条目位于 `multiagent` 块中，需使用标准的 `managed-agents-2026-04-01` beta 标头。类型化名单结构需要 `anthropic>=0.121.0`。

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
WORKER_MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
ADVISOR_MODEL = os.environ.get("COOKBOOK_ADVISOR_MODEL", "claude-opus-5-5")
client = anthropic.Anthropic()
```


## 2. 为 Sonnet 代理配备 Opus 顾问 {#2-give-a-sonnet-agent-an-opus-advisor}

你需要在名单中声明顾问，而不是将它定义为工具，也不是单独创建一个代理。该条目位于 `multiagent.agents` 中，与任何专用代理并列；名单中只有顾问条目也是有效的：代理会进行咨询，但不会生成子代理。服务器在保存时会强制执行以下规则：

- 每个名单最多只能有一个顾问条目。
- `model` 必须是允许用作顾问的模型，而且代理自身模型与顾问模型的组合必须是平台允许的组合。不符合资格的组合会在调用 `agents.create` 时返回 400 错误，而不是等到运行时才出问题。
- 该条目在名单中占用 `anthropic.advisor` 这个名称，因此专用代理不能使用该名称。

在运行时，平台会将此条目作为 `advisor` 工具提供给工作模型。该工具不接受输入，因为顾问读取的是截至调用时的完整对话，而不是工作模型编写的查询。因此，咨询策略应设置在系统提示词中：它决定模型何时调用该工具。

```python
SYSTEM = """You are a backend engineer designing HTTP APIs.
You have an advisor: a more capable model that can review your conversation so far and
send back guidance. Consult it with the advisor tool before you commit to any decision
that would be expensive to reverse once clients depend on it: identifier and idempotency
schemes, pagination contracts, error semantics, versioning. Do routine drafting yourself.
When you consult, act on the guidance you get back and say what you changed.
Write your final design to /mnt/session/outputs/design.md."""

designer = client.beta.agents.create(
    name="api_designer",
    description="Designs HTTP APIs, escalating irreversible decisions to an advisor.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-consult-an-advisor"},
    model={"id": WORKER_MODEL},
    system=SYSTEM,
    tools=[{"type": "agent_toolset_20260401"}],
    multiagent={
        "type": "coordinator",
        "agents": [
            {"type": "advisor", "model": ADVISOR_MODEL},
        ],
    },
    betas=BETAS,
)
print(f"{designer.name}: {designer.id} v{designer.version}")
print("roster:", [entry.to_dict() for entry in designer.multiagent.agents])
```


## 3. 给它一个包含棘手决策的任务 {#3-hand-it-a-task-with-a-hard-call-inside}

资金流转端点的幂等方案，正是提示词要求代理升级咨询的那类决策：编写起来简单，但客户端开始依赖后，修改成本很高。设计的其余部分都很常规，因此，校准良好的代理会就这个问题进行咨询，并自行起草其余内容。

咨询费用只受发起咨询的轮次限制；顾问的 token 费用会叠加在工作模型的费用之上，而且每次咨询没有单独的费用上限。会话带有 `budget`，因此，当升级咨询过于频繁时，会在已知的上限处暂停，而不会让账单不断增加（具体机制见 [`CMA_cap_session_spend.ipynb`](/docs/claude-managed-agents/managed-agents-cma-cap-session-spend/)）。

```python
env = client.beta.environments.create(
    name="advisor-demo",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
    betas=BETAS,
)

session = client.beta.sessions.create(
    agent=designer.id,
    environment_id=env.id,
    title="Design: refunds API",
    budget={"type": "limit", "max_list_cost": {"currency": "USD", "amount": "500"}},
    initial_events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": "Design the REST surface for a refunds resource on a payments "
                    "API: create, retrieve, list. Refund creation is retried by mobile "
                    "clients on flaky networks, and a double refund costs real money. "
                    "Cover the request/response shapes, idempotency, pagination on list, "
                    "and error codes.",
                }
            ],
        }
    ],
    betas=BETAS,
)
print(session.id, session.status)
```


## 4. 在主事件流中观察咨询过程 {#4-watch-a-consultation-on-the-primary-stream}

咨询不会作为 `agent.tool_use` 事件出现，而是在主事件流中表现为线程生命周期，且 `agent_name` 设置为 `anthropic.advisor`：

```
session.thread_created            agent_name: anthropic.advisor
session.thread_status_running     agent_name: anthropic.advisor
agent.thread_message_received     from_agent_name: anthropic.advisor, content: [{type: "text", ...}]
session.thread_status_idle        agent_name: anthropic.advisor
session.thread_status_terminated  agent_name: anthropic.advisor
```

咨询线程在整个过程中始终处于 `running` 状态。建议会在调用时交付，随后继续生成。因此，从外部看，主线程会暂停，顾问线程出现后又消失，主线程再带着整合后的建议恢复运行。每次咨询都会创建一个新线程，并在交付建议后自行终止。

```python
def advice_text(content):
    """Render an advisor delivery: joined text, or a marker for the redacted arm."""
    if any(block.type == "redacted" for block in content):
        return "[redacted advice: content withheld by the advisor model's policy]"
    return "".join(block.text for block in content if block.type == "text")


consultations = 0

with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "session.thread_created" and ev.agent_name == "anthropic.advisor":
            consultations += 1
            print(f"\n--- consulting advisor #{consultations} ({ev.session_thread_id}) ---")
        elif (
            ev.type == "agent.thread_message_received" and ev.from_agent_name == "anthropic.advisor"
        ):
            print(advice_text(ev.content)[:800])
            print("--- advice received, primary thread resumes ---\n")
        elif ev.type == "agent.message":
            print("".join(b.text for b in ev.content if b.type == "text"), end="")
        elif ev.type == "session.status_idle":
            print(f"\n[idle] stop_reason={ev.stop_reason.type}")
            break

print(f"\nconsultations this turn: {consultations}")
```


## 5. 计算咨询费用 {#5-price-the-consultations}

每次咨询都是真实的会话线程，因此费用会记录在线程上，而不会被隐含地合并到主线程的数字中。通过 `session.thread_created` 事件中的 ID 获取每个顾问线程，并读取其 `usage`。其中包含 token 数量以及 `usage.list_cost`：该线程的 token 按顾问模型公开标价计算，费用以 USD 次级单位的整数字符串表示（`"131"` 即 $1.31），因此费用直接来自 API，而不需要你自行维护价格表。这些 token 的费用会叠加在主线程费用之上，并且已经计入会话级别的 `usage` 汇总；该汇总本身也包含 `list_cost`。

已完成的咨询对应一个 `terminated` 线程。该线程仍可检索，但它的 `agent` 并不是通常的快照代理：平台顾问没有对应的 Agent 资源，因此线程会直接携带名单条目 `{"type": "advisor", "model": ...}`。`agent.type` 为 `"advisor"` 是区分平台顾问线程与普通子线程的可靠方式，比名称更可靠。

```python
from decimal import Decimal


def usd(money) -> str:
    """Render an integer minor-unit amount ("131" = $1.31) as dollars."""
    return f"${Decimal(money.amount) / 100:.2f}"


advisor_thread_ids = [
    ev.session_thread_id
    for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS)
    if ev.type == "session.thread_created" and ev.agent_name == "anthropic.advisor"
]

advisor_in = advisor_out = 0
advisor_cents = Decimal("0")
for thread_id in advisor_thread_ids:
    thread = client.beta.sessions.threads.retrieve(thread_id, session_id=session.id, betas=BETAS)
    usage = thread.usage
    advisor_in += usage.input_tokens or 0
    advisor_out += usage.output_tokens or 0
    advisor_cents += Decimal(usage.list_cost.amount)
    print(
        f"{thread.id}  agent.type={thread.agent.type}  model={thread.agent.model}  "
        f"status={thread.status}  "
        f"in={usage.input_tokens} out={usage.output_tokens}  {usd(usage.list_cost)}"
    )

total = client.beta.sessions.retrieve(session.id, betas=BETAS).usage
print(f"\nadvisor tokens: in={advisor_in} out={advisor_out}  cost=${advisor_cents / 100:.2f}")
print(
    f"session total:  in={total.input_tokens} out={total.output_tokens}  "
    f"cost={usd(total.list_cost)}  (advisor included)"
)
```


## 6. 查看设计结果 {#6-read-the-design}

代理使用 `write` 工具撰写了最终文档。从事件日志中获取文档，并查看幂等性部分；咨询结果就体现在那里。

```python
design = ""
for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS):
    if (
        ev.type == "agent.tool_use"
        and ev.name == "write"
        and ev.input.get("file_path", "").endswith("design.md")
    ):
        design = ev.input["content"]  # keep the last write, in case of revisions

for line in design.splitlines():
    if line.startswith("#"):
        print(line)
print()
print(design[:1200])
```


## 7. 建议返回时被脱敏的情况 {#7-when-the-advice-comes-back-redacted}

能否读取咨询内容，取决于顾问模型；该策略由与 Messages API 顾问工具相同的 Anthropic 策略决定。对于输出会被策略隐藏的模型，交付事件中会出现 `[{"type": "redacted"}]` 占位块，而非文本；顾问线程自身的 `agent.message` 事件也只会包含占位内容。

脱敏改变的是你能观察到的内容，而不是代理实际使用的内容。无论哪种情况，工作模型都能完整读取建议，因此设计仍然会得到改进。所有结构性信息都会保持可见：线程、状态转换、时间信息以及 `usage`。因此，第 4 步中的 `advice_text` 辅助函数会渲染标记，而不是因此崩溃。无论采用哪种策略，顾问的推理过程都不会被交付，只会交付最终文本。

由于策略可能在 API 不变的情况下发生变化，处理这些事件时，应将 `text` 和 `redacted` 两种分支都视为正常情况。

## 8. 在专用代理团队中加入顾问 {#8-an-advisor-next-to-a-specialist-team}

顾问条目与普通名单成员共用 `agents` 数组，因此协调器可以在同一个会话中委派任务给专用代理，并咨询更强大的模型。只有主线程会进行咨询。它生成的专用代理不会拥有自己的顾问；而且顾问线程不受子线程并发上限约束，因此即使协调器的子线程已达到上限，仍然可以进行咨询。

```python
client.beta.agents.create(
    name="research_coordinator",
    model={"id": WORKER_MODEL},
    system="Delegate research to your specialists, then synthesize their reports.",
    tools=[{"type": "agent_toolset_20260401"}],
    multiagent={
        "type": "coordinator",
        "agents": [
            "agent_01Res...",                                # a specialist, by id
            {"type": "agent", "id": "agent_01Aud...", "version": 3},
            {"type": "advisor", "model": ADVISOR_MODEL},     # the advisor
        ],
    },
    betas=BETAS,
)
```

[`CMA_coordinate_specialist_team.ipynb`](/docs/claude-managed-agents/managed-agents-cma-coordinate-specialist-team/) 介绍了协调器模式、按角色限定工具以及委派事件类型。会话创建时，顾问即固定下来：修改代理上的顾问只会影响之后创建的会话，不会影响已在运行的会话。

## 9. 清理 {#9-clean-up}

```python
from utilities import wait_for_idle_status

wait_for_idle_status(client, session.id)
client.beta.sessions.archive(session.id, betas=BETAS)
client.beta.environments.archive(env.id, betas=BETAS)
print("archived")
```
