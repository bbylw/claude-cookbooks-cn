---
title: '预算：限制单个会话的支出'
description: '无人值守的代理在成本方面没有自然的停止点。一项使用网络搜索的研究任务可能会不断延伸，再多抓取上百个页面。编码循环可能会为了通过一个不稳定的测试而一直重试到天亮。没有上限，你只能等账单来了才知道花了多少。'
lastUpdated: 2026-07-23
sidebar:
  order: 13
---

无人值守的代理在成本方面没有自然的停止点。一项使用网络搜索的研究任务可能会不断延伸，再多抓取上百个页面。编码循环可能会为了通过一个不稳定的测试而一直重试到天亮。没有上限，你只能等账单来了才知道花了多少。

会话预算是针对单个会话强制执行的支出上限。创建会话时，你可以设置最高列表价格成本。平台会按照公开列表价格，跟踪该会话中每个线程的 token 成本；当累计总额达到上限时，会话便会进入空闲状态，停止原因是 `budget_reached`。会话的文件、工具状态和对话都会保留。提高上限后，工作会从停止处继续。

本笔记将介绍：

- 如何在 `sessions.create` 中设置 `budget`
- 如何读取 `usage.list_cost`，以及流在轮次结束时传递的 `session.usage` 快照
- `budget_reached` 停止状态，以及暂停的会话会保留哪些内容
- 如何使用 `sessions.update` 提高、降低或移除上限

## 1. 设置客户端 {#1-set-up-the-client}

预算使用标准的 `managed-agents-2026-04-01` beta 请求头。`budget` 参数和 `session.usage` 中的成本字段需要 `anthropic>=0.121.0`。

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


## 2. 构建一个可能超支的代理 {#2-build-an-agent-with-room-to-overspend}

本示例中的代理会撰写一份竞争格局简报。它可以使用网络搜索和网页抓取，而且提示词没有限制它读取的来源数量。预算正是为这种没有明确边界的任务准备的。

```python
env = client.beta.environments.create(
    name="budget-demo",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
    betas=BETAS,
)

analyst = client.beta.agents.create(
    name="market_analyst",
    description="Writes sourced competitive landscape briefs.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-cap-session-spend"},
    model={"id": MODEL},
    system="""You write competitive landscape briefs for product teams.
Given a market, use web search and web fetch to find the notable vendors, their
positioning, and recent moves. Read primary sources rather than aggregators.
Write the brief to /mnt/session/outputs/brief.md with a Sources section listing every
URL you relied on. Keep researching until you are confident the brief is complete.""",
    tools=[
        {
            "type": "agent_toolset_20260401",
            "configs": [{"name": "web_search"}, {"name": "web_fetch"}],
        }
    ],
    betas=BETAS,
)
print(f"{analyst.name}: {analyst.id} v{analyst.version}")
```


## 3. 创建带预算的会话 {#3-create-the-session-with-a-budget}

`sessions.create` 中的 `budget` 字段用于设置上限：

```json
{"type": "limit", "max_list_cost": {"currency": "USD", "amount": "10"}}
```

设置金额前，有几点值得了解：

- `amount` 是以货币最小单位表示的整数字符串：`"50"` 表示五十美分，`"2500"` 表示 25.00 美元。它始终是字符串；不接受不足一美分的金额，因此不会发生浮点数舍入。`USD` 是唯一接受的货币，而且 API 返回的所有成本金额（包括 `usage.list_cost`）都采用相同的编码方式。
- 上限按公开列表价格计算模型 token 成本，并汇总会话中的所有线程，包括子代理线程。无论是否享有协商折扣，都适用列表价格，因此上限触发时的成本会等于或高于你的实际费用。你可以根据 `session.usage` 和公开费率表复算这个数值。
- 会话可能运行的每个模型都必须有公开列表价格。如果某个模型没有，创建会话时会失败，并返回 `model_not_budgetable`。
- 省略 `budget` 时，会话不设上限。预算只能在创建时设置：创建时未设置预算的会话之后无法再添加预算，因此请提前决定。

这里将上限设为十美分，刻意设得很低，这样几分钟内就能看到停止效果。下面所有输出都会使用 `usd` helper 将最小货币单位转换为美元显示。

```python
from decimal import Decimal


def usd(money) -> str:
    """Render an integer minor-unit amount ("50" = fifty cents) as dollars."""
    return f"${Decimal(money.amount) / 100:.2f}"


session = client.beta.sessions.create(
    agent=analyst.id,
    environment_id=env.id,
    title="Landscape brief: observability platforms",
    budget={
        "type": "limit",
        "max_list_cost": {"currency": "USD", "amount": "10"},
    },
    initial_events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": "Write a competitive landscape brief on the observability "
                    "platform market: the main vendors, how each positions itself, "
                    "and any notable moves in the last year.",
                }
            ],
        }
    ],
    betas=BETAS,
)
print(session.id, session.status)
print("budget:", usd(session.budget.max_list_cost))
```


## 4. 观察支出累积 {#4-watch-spend-accumulate}

除常见的 `agent.message` 和 `agent.tool_use` 事件外，每当会话稳定进入 `idle` 状态时，流还会传递一份 `session.usage` 快照。快照包含累计 token 数量、已跟踪的 `list_cost` 和已配置的 `budget`，因此轮次一结束，你就能知道成本，无须再单独调用 `sessions.retrieve`。

循环会在 `session.status_idle` 时退出。启用预算后，有两种停止原因会结束当前轮次：代理完成时为 `end_turn`，上限先触发时为 `budget_reached`。

```python
stop_reason = None

with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "agent.tool_use":
            print(f"[{ev.name}] {str(ev.input)[:80]}")
        elif ev.type == "session.usage":
            print(f"  usage: {usd(ev.usage.list_cost)} of {usd(ev.budget.max_list_cost)}")
        elif ev.type == "session.status_idle":
            stop_reason = ev.stop_reason.type
            print(f"[idle] stop_reason={stop_reason}")
            break

assert stop_reason == "budget_reached", (
    f"expected budget_reached, got {stop_reason}: lower the cap in step 3 "
    "or give the agent a bigger task"
)
```


## 5. 检查已暂停的会话 {#5-inspect-the-paused-session}

`budget_reached` 表示暂停，而非失败。会话会停留在 `idle` 状态，其 `usage` 反映截至目前的所有支出，容器仍会保留代理在达到上限前写入的内容。无需重新运行任何操作。

上限是在模型请求之间执行的，因此记录的 `list_cost` 可能略高于 `max_list_cost`：超出上限的那个请求会先完成，然后会话才暂停。设置上限时，请考虑这一个请求的余量。

```python
paused = client.beta.sessions.retrieve(session.id, betas=BETAS)

print("status:      ", paused.status)
print("list cost:   ", usd(paused.usage.list_cost))
print("cap:         ", usd(paused.budget.max_list_cost))
print("tokens:       in", paused.usage.input_tokens, "out", paused.usage.output_tokens)
print("active secs: ", round(paused.usage.active_seconds, 1))
```


事件日志会显示代理完成了多少工作：它调用了哪些工具，以及（如果已经开始生成叙述内容）它最后发送的消息。深入研究中的代理在触发上限时可能还没有写入任何内容，因此消息可能不存在。

```python
events = list(client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS))
tool_calls = [ev for ev in events if ev.type == "agent.tool_use"]
messages = [ev for ev in events if ev.type == "agent.message"]

print(f"tool calls before the cap: {len(tool_calls)}")
if messages:
    last = messages[-1]
    print("".join(b.text for b in last.content if b.type == "text")[:600])
else:
    print("(no agent.message yet: the agent was still gathering sources when the cap fired)")
```


## 6. 提高上限，让任务完成 {#6-raise-the-cap-and-let-it-finish}

`sessions.update` 接受相同格式的 `budget`。将 `max_list_cost` 提高到已消耗成本以上，就能解除暂停；会话会自行从停止时的状态恢复中断的轮次。

如果将上限降低到不高于会话已产生的支出，更新会被拒绝并返回 400：`max_list_cost` 必须高于已消耗的列表价格成本，因此更新不会让会话被自身的历史支出卡住。第一次调用会演示这种拒绝情况，第二次才会真正提高上限。提高上限后无需发送后续消息；会话会恢复为 `running` 状态，并继续执行中断的轮次。

```python
try:
    client.beta.sessions.update(
        session.id,
        budget={"type": "limit", "max_list_cost": {"currency": "USD", "amount": "1"}},
        betas=BETAS,
    )
except anthropic.BadRequestError as e:
    print("lower rejected:", e.message)

client.beta.sessions.update(
    session.id,
    budget={"type": "limit", "max_list_cost": {"currency": "USD", "amount": "500"}},
    betas=BETAS,
)
print("cap raised to $5.00")
```


```python
with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "session.status_running":
            print("[resumed]")
        elif ev.type == "agent.tool_use":
            print(f"[{ev.name}]")
        elif ev.type == "session.status_idle":
            print(f"[idle] stop_reason={ev.stop_reason.type}")
            break

done = client.beta.sessions.retrieve(session.id, betas=BETAS)
print("final list cost:", usd(done.usage.list_cost), "of cap", usd(done.budget.max_list_cost))
```


## 7. 查看简报 {#7-read-the-brief}

代理在保留上下文的情况下继续了任务，并完成了文件写入。从事件日志中提取它生成的文件。

```python
brief = ""
for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS):
    if (
        ev.type == "agent.tool_use"
        and ev.name == "write"
        and ev.input.get("file_path", "").endswith("brief.md")
    ):
        brief = ev.input["content"]  # keep the last write, in case of revisions

print(brief[:1500] + ("\n..." if len(brief) > 1500 else ""))
```


## 8. 移除预算 {#8-remove-the-budget}

在更新时传入 `budget=None` 会清除上限，从那之后会话将不再受预算限制。完全省略 `budget` 则会保留当前上限。这是两种不同的请求：`None` 表示明确移除，未提供则表示保留。

移除预算后无法再添加，原因与预算只能在创建时设置相同：会话一旦不再设有预算，就无法重新添加。你可以随意提高或降低上限，但请将移除预算视为单向操作。

```python
uncapped = client.beta.sessions.update(session.id, budget=None, betas=BETAS)
print("budget:", uncapped.budget)
```


## 9. 清理 {#9-clean-up}

```python
from utilities import wait_for_idle_status

wait_for_idle_status(client, session.id)
client.beta.sessions.archive(session.id, betas=BETAS)
client.beta.environments.archive(env.id, betas=BETAS)
print("archived")
```


## 预算适用场景 {#where-budgets-fit}

预算是针对单个会话的控制措施。它限制的是单次运行，而不是组织、工作区或一天内的流量，因此它可以与这些层级上已有的支出限制配合使用，而不是取而代之。凡是会话运行时没有人工监看，都可以考虑使用预算：例如由 cron 驱动的部署、由 webhook 触发的代理，以及协调器的扇出取决于数据的长时间多代理任务。

对于不通过流式方式监控的代理集群，请订阅 `session.budget_reached` webhook，而不是一直保持连接。会话达到上限时，它会触发一次；负载中会包含会话名称，以便监督进程决定是否提高上限，或让会话继续保持暂停。[`CMA_operate_in_production.ipynb`](/docs/claude-managed-agents/managed-agents-cma-operate-in-production/) 中介绍了 webhook 模式。
