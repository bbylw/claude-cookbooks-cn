---
title: '编排器模式：大模型负责规划，小模型负责执行'
description: '大多数智能体工作负载都包含两种截然不同的任务：少量规划和判断，以及大量机械式的阅读和操作。网络研究是其中最极端的例子，也是本笔记本采用的示例：要对照权威来源核实二十项事实，就意味着要让模型读取数十万 token 的网页内容；按前沿模型的费率计算，阅读成本占据了账单的大头。'
lastUpdated: 2026-07-02
sidebar:
  order: 9
---

## 简介 {#introduction}

大多数智能体工作负载都包含两种截然不同的任务：少量规划和判断，以及大量机械式的阅读和操作。网络研究是其中最极端的例子，也是本笔记本采用的示例：要对照权威来源核实二十项事实，就意味着要让模型读取数十万 token 的网页内容；按前沿模型的费率计算，阅读成本占据了账单的大头。

编排器模式将这两种工作负载拆分开来。前沿模型负责规划研究并综合答案，但它不会接触原始网页——低成本的工作器在各自并行的上下文窗口中完成所有阅读，然后汇报提炼后的发现。本笔记本会如实衡量这种拆分的效果：它针对同一个问题运行一种现实可行的替代方案——使用相同工具、遵循相同核验标准的单个前沿智能体，并比较真实账单和实际耗时。在作者的测试中（测试是在本笔记本迁移到 `multiagent_20261001` 类型之前进行的），两种方案读取的内容大致相同，团队的输入 token 中有 84%–98% 按工作器费率计费。

**完成本指南后，你将能够：**

- 使用 `multiagent` 块配置由两种模型组成的团队：一个前沿模型编排器和低成本搜索工作器
- 通过会话事件流跟踪一次实时委派（`thread_created`、`thread_message_sent`、`thread_message_received`）
- 运行一个核验标准相同的单前沿模型对照组，并比较真实账单
- 使用每个线程按类型提供的累计 `usage` 统计用量

任何适合由低成本模型承担 token 密集型环节的工作负载，都适用相同的经济规律：文档审查、日志分析、代码库巡查等。

![编排器模式架构图：用户的问题发送给一个不具备自身工具的前沿模型编排器；编排器为每个园区发送一份任务简报给并行的小模型搜索工作器，并接收提炼后的发现；只有工作器会通过网页搜索和页面抓取访问开放网络；编排器综合生成最终答案。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/plan_big_execute_small/architecture_diagram.png)

## 前置条件 {#prerequisites}

开始本指南之前，请确保你具备以下条件：

**必备知识：**

- Python 基础
- 熟悉 Managed Agents 基础知识——智能体、环境、会话和流式事件循环（[`CMA_iterate_fix_failing_tests.ipynb`](/docs/claude-managed-agents/managed-agents-cma-iterate-fix-failing-tests/) 会介绍这些内容）

**必备工具：**

- Python 3.11 或更高版本
- 可访问 Managed Agents beta 的 Anthropic API 密钥（[在此获取](https://console.anthropic.com)）

如果你还没接触过 `multiagent` 块，[multiagent 编排文档](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration)会对此进行介绍。本笔记本使用了最简单的团队配置——只有一种工作器类型——因为这里关注的是成本结构，而不是团队设计。

## 设置 {#setup}

```python
%%capture
%pip install -qU "anthropic>=2.0.0" python-dotenv
```


```python
import os
import time

import anthropic
from dotenv import load_dotenv

load_dotenv()

BETAS = ["managed-agents-2026-04-01"]

# The frontier model plans and synthesizes; the cheap model reads the web.
# COOKBOOK_COORDINATOR_MODEL is the older name for the same setting, kept for setups that use it.
ORCHESTRATOR_MODEL = os.environ.get("COOKBOOK_ORCHESTRATOR_MODEL") or os.environ.get(
    "COOKBOOK_COORDINATOR_MODEL", "claude-fable-5-1"
)
WORKER_MODEL = os.environ.get("COOKBOOK_WORKER_MODEL", "claude-sonnet-5-5")

client = anthropic.Anthropic()
```


## 1. 团队：低成本的阅读者，昂贵的思考者 {#1-the-team-cheap-readers-expensive-thinker}

两个智能体定义就能组成整个团队。

**工作器**是一个普通智能体：由一个模型、一套范围限定为 `web_search` + `web_fetch` 的工具集，以及一个系统提示组成。文档将其称为子智能体；由于你在 `subagents.predefined_agents` 中列出了它，编排器便可以委派任务给它。每个工作器实例都会在自己的会话线程中研究一个聚焦的子问题，因此它读取的海量网页不会进入其他任何智能体的上下文。

**编排器**没有自己的工具——只有一个列出工作器的 `multiagent` 块。正是这个块让它能够委派任务：服务器会自动为它提供 `create_agent`、`send_to_agent` 和 `list_agents`，并以同样的方式为工作器提供 `send_to_parent`。这些工具都无需你自行定义。

这个块还会关闭 `multiagent_20261001` 类型默认启用的两项功能：内联智能体（由编排器自行定义）和工作流运行（服务器执行编排器编写的程序，以运行多个智能体并整合它们返回的内容）。如果保留其中任何一项，编排器就可能把工作委派给你所列工作器以外的智能体，这样的配置便无法保证本笔记本所衡量的任务拆分。将 `subagents.inline_agents` 和 `workflows` 设置为 `{"type": "disabled"}`，即可确保每项委派任务都交给你所列出的工作器。

关于编排器与所列工作器的关系，有两点需要了解。第一，`predefined_agents` 列表会在创建或更新编排器时生成快照——如果更改了工作器定义，就要更新或重新创建编排器。第二，这一点不太明显：**编排器看不到工作器的系统提示**。它的 `create_agent` 工具接收智能体名称和任务字符串。编排器对工作器行为的所有认知都来自它自己的系统提示，因此要确保其中对工作器的描述与工作器的实际提示一致——服务器不会对此进行强制校验。（如果有多种工作器类型，请在编排器的提示中明确写出它们的名称。）

```python
worker = client.beta.agents.create(
    name="search-worker",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-plan-big-execute-small"},
    model=WORKER_MODEL,
    # Everything off except the two web tools: the worker's job is
    # reading, and scoping keeps the cheap model from wandering into
    # bash or the filesystem. It's also the security boundary: workers
    # read arbitrary (untrusted) web pages, so a worker that can only
    # search, fetch, and report back is the blast radius you want for
    # that input, and the orchestrator reading the reports is given
    # no tools of its own.
    tools=[
        {
            "type": "agent_toolset_20260401",
            "default_config": {"enabled": False},
            "configs": [
                {"name": "web_search", "enabled": True},
                {"name": "web_fetch", "enabled": True},
            ],
        }
    ],
    system=(
        "You are a search worker researching one focused sub-question for "
        "an orchestrator. Use web_search and web_fetch to find the answer. "
        "Be thorough: try multiple query phrasings, follow promising "
        "links, and cross-check facts across sources. Report back with "
        "the specific answer you found and the evidence (URLs, quotes) "
        "that supports it. If you could not find a definitive answer, say "
        "exactly what you did find and what remains uncertain. Always "
        "finish by calling send_to_parent with your report."
    ),
    betas=BETAS,
)

orchestrator = client.beta.agents.create(
    name="search-orchestrator",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-plan-big-execute-small"},
    model=ORCHESTRATOR_MODEL,
    multiagent={
        "type": "multiagent_20261001",
        "subagents": {
            "type": "enabled",
            # Delegate only to the worker listed here. Inline agents,
            # which the orchestrator would define itself, are on by
            # default and would run on the orchestrator's model.
            "inline_agents": {"type": "disabled"},
            "predefined_agents": [{"type": "agent", "id": worker.id}],
        },
        # Workflow runs are also on by default with multiagent_20261001.
        # Off here, so every delegated task goes to the worker.
        "workflows": {"type": "disabled"},
    },
    system=(
        "You are coordinating a team of search workers to answer a hard "
        "web-research question. Your workers have web_search and "
        "web_fetch; you do not. Break the question into focused "
        "sub-questions and delegate each to a worker via create_agent. "
        "Run several workers in parallel on independent sub-questions, "
        "and do not draw any conclusion until every worker has "
        "reported. When a worker reports, decide whether its "
        "findings answer the sub-question or whether to send a follow-up "
        "with send_to_agent. If a worker returns an infrastructure error "
        "(rate limit, timeout) instead of findings, re-assign the same "
        "sub-question to a fresh worker. Once every worker has reported "
        "and you have enough evidence, synthesize the workers' findings "
        "into a single final answer to the original question."
    ),
    betas=BETAS,
)

print(f"worker       {worker.id}")
print(f"orchestrator {orchestrator.id}")
```


## 2. 运行一个研究问题 {#2-run-a-research-question}

为编排器创建一个环境和会话，将问题作为 `user.message` 发送，然后开始流式处理。会话级事件流是编排器主线程的精简视图，呈现了整个运行过程。工作器线程会以委派活动的形式显示在其中：工作器启动时会出现 `session.thread_created`，编排器交付子问题时会出现 `agent.thread_message_sent`，研究结果返回时则会出现 `agent.thread_message_received`。

这个问题属于覆盖核验任务——二十项事实（10 个园区 × 2 项属性），每一项都必须对照特定的权威来源进行核实。覆盖核验问题最能体现这种模式的优势，因为阅读工作不可避免：没人能凭记忆作答，因此唯一需要考虑的是阅读按什么费率计费，以及阅读是否并行进行。（发现型问题——从庞大的搜索空间中找到一个答案，例如 [BrowseComp](https://arxiv.org/abs/2504.12516) 等基准测试采用的题型——更能发挥前沿模型的搜索直觉优势，因此成本差距会缩小。）

扇出数量取决于数据：编排器自行决定启动多少个工作器，因此提示中没有预设上限。下面的会话带有一个 `budget`，用于强制限制整个团队在所有线程中的总列表价格。10 美元的上限足够宽松，正常运行不会触及；但如果糟糕的问题导致编排器不停地启动工作器，会话就会在达到上限时暂停，而不是让账单不断上涨。关于暂停机制以及之后如何提高上限，请参阅 [`CMA_cap_session_spend.ipynb`](/docs/claude-managed-agents/managed-agents-cma-cap-session-spend/)。

```python
env = client.beta.environments.create(
    name="research-fanout",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
)

session = client.beta.sessions.create(
    agent=orchestrator.id,
    environment_id=env.id,
    # guardrail on data-dependent fan-out: cap the whole team's list cost
    budget={"type": "limit", "max_list_cost": {"currency": "USD", "amount": "1000"}},
    betas=BETAS,
)

QUESTION = (
    "For each of the ten largest national parks in the contiguous United "
    "States by area, find: the current standard private-vehicle entrance "
    "fee, and whether the park currently requires a timed-entry or "
    "day-use reservation for peak season. Each fact must be verified "
    "against that park's official nps.gov pages (fees page and alerts/"
    "reservations page) - not from third-party summaries. Give park, fee, "
    "reservation requirement, and the nps.gov URLs you used."
)

t_start = time.monotonic()

client.beta.sessions.events.send(
    session.id,
    betas=BETAS,
    events=[{"type": "user.message", "content": [{"type": "text", "text": QUESTION}]}],
)


def text_of(content):
    return "".join(b.text for b in content or [] if b.type == "text")


def clip(s, n=160):
    return s[:n] + ("..." if len(s) > n else "")


final_answer = ""
with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        match ev.type:
            case "agent.message":
                if text := text_of(ev.content).strip():
                    final_answer = text
                    print(f"[orchestrator] {clip(text, 200)}")
            case "session.thread_created":
                print(f"[spawn] {ev.agent_name} ({ev.session_thread_id})")
            case "agent.thread_message_sent":
                print(f"[delegate -> {ev.to_agent_name}] {clip(text_of(ev.content))}")
            case "agent.thread_message_received":
                print(f"[report <- {ev.from_agent_name}] {clip(text_of(ev.content))}")
            case "session.status_idle":
                break

print(f"\n[team finished in {time.monotonic() - t_start:.0f}s]")
print("=" * 70)
print(final_answer)
```


值得注意的是运行过程中的模式：每一行 `[delegate ->]` 都是一条简短消息，每一行 `[report <-]` 都是一份提炼后的摘要。生成这些报告的海量搜索结果和抓取页面，从未进入编排器的上下文。这种隔离正是成本优势的全部所在。为了公平估算成本，下一节将运行现实可行的替代方案，然后对两种方案进行用量统计。

## 3. 运行对照组：一个前沿模型智能体，采用相同核验标准 {#3-run-the-control-one-frontier-agent-same-verification-standard}

不使用这种模式，成本会是多少？现实可行的替代方案是使用一个配备相同两种网络工具的前沿模型智能体。有一个细节决定了这项比较是否公平、是否有意义：**单个智能体必须遵循相同的核验标准。**如果任由前沿模型自行判断，它会很节省——每项事实只读一个来源，因此成本较低；但这提供的是严谨程度较低的产品，并非价格不同但工作相同的方案。因此，下面的单智能体提示要求它完成团队已在执行的工作：每项事实都要通过两次独立抓取进行核实，冲突要重新检查并标记。

相同的问题，不输出过程的事件流。

```python
solo = client.beta.agents.create(
    name="solo-researcher",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-plan-big-execute-small"},
    model=ORCHESTRATOR_MODEL,
    tools=[
        {
            "type": "agent_toolset_20260401",
            "default_config": {"enabled": False},
            "configs": [
                {"name": "web_search", "enabled": True},
                {"name": "web_fetch", "enabled": True},
            ],
        }
    ],
    system=(
        "You research hard web questions with audit-grade rigor. Use "
        "web_search and web_fetch. For EVERY fact you report, verify it "
        "from at least two independent fetches (the authoritative page "
        "plus one corroborating source), and re-fetch when two sources "
        "disagree. Never carry a fact forward on one source or from "
        "memory. In your answer, give each fact with both source URLs, "
        "and explicitly flag any fact where sources conflicted. Before "
        "finishing, audit your own answer: list each claim and check it "
        "has two cited sources."
    ),
    betas=BETAS,
)

t_solo = time.monotonic()
solo_session = client.beta.sessions.create(agent=solo.id, environment_id=env.id, betas=BETAS)
client.beta.sessions.events.send(
    solo_session.id,
    betas=BETAS,
    events=[{"type": "user.message", "content": [{"type": "text", "text": QUESTION}]}],
)

solo_answer = ""
with client.beta.sessions.events.stream(solo_session.id, betas=BETAS) as stream:
    for ev in stream:
        match ev.type:
            case "agent.message":
                if text := text_of(ev.content).strip():
                    solo_answer = text
            case "session.status_idle":
                break

print(f"[solo finished in {time.monotonic() - t_solo:.0f}s]")
print(clip(solo_answer, 300))
```


## 4. 统计用量并比较两种运行的价格 {#4-meter-and-price-both-runs}

API 内置了成本归属统计功能。每个会话线程都带有累计 `usage`，会话和各个线程都会报告 `usage.list_cost`：这是服务器端根据公开列表费率计算出的 token 成本。列出各个线程，将主线程（`parent_thread_id is None`）视为编排器，子线程则是工作器——单智能体会话根本没有子线程。会话自身的 `list_cost` 就是总成本，因此核心数据无需另行维护费率表。

（如果需要每个请求的详细信息，可以在各线程自己的事件流中查看——会话级事件流只包含主线程的 `span.model_request_end` 事件。）

API 无法直接提供的一项数据是反事实估算：如果这个团队的工作负载全部按前沿模型费率计费，成本会是多少。计算这个数值需要将费率表应用到 token 数量上，因此代码会针对这一假设场景，从[定价页面](https://platform.claude.com/docs/en/about-claude/pricing)中获取输入、输出和缓存读取费率——5 分钟缓存写入按输入费率的 1.25 倍计费，1 小时缓存写入按 2 倍计费，缓存读取则按各模型的缓存读取费率计费；所有实际费用均使用 `list_cost`。

```python
# $ / MTok input, output, and cache-read rates from the pricing page,
# used only for the all-frontier counterfactual below; the real bills
# come from the API's server-side list_cost.
PRICES = {
    "claude-fable-5-1": {"input": 10.0, "output": 50.0, "cache_read": 0.25},
    "claude-sonnet-5-5": {"input": 2.0, "output": 10.0, "cache_read": 0.20},
}


def total_input(u):
    cache = u.cache_creation  # None on threads with no cache activity
    return (
        u.input_tokens
        + u.cache_read_input_tokens
        + (cache.ephemeral_5m_input_tokens if cache else 0)
        + (cache.ephemeral_1h_input_tokens if cache else 0)
    )


def counterfactual_cost(u, model):
    """Re-price a thread's tokens at another model's rates (the what-if)."""
    p = PRICES[model]
    cache = u.cache_creation
    return (
        u.input_tokens * p["input"]
        + (cache.ephemeral_5m_input_tokens if cache else 0) * p["input"] * 1.25
        + (cache.ephemeral_1h_input_tokens if cache else 0) * p["input"] * 2.0
        + u.cache_read_input_tokens * p["cache_read"]
        + u.output_tokens * p["output"]
    ) / 1e6


def dollars(list_cost):
    return float(list_cost.amount) / 100  # amount is an integer string in cents


def report(session_id):
    session_usage = client.beta.sessions.retrieve(session_id, betas=BETAS).usage
    threads = list(client.beta.sessions.threads.list(session_id, betas=BETAS))
    primary = next(t for t in threads if t.parent_thread_id is None)
    workers = [t for t in threads if t.parent_thread_id is not None]
    workers_in = sum(total_input(t.usage) for t in workers)
    print(
        f"  primary thread ({primary.agent.model.id}): "
        f"{total_input(primary.usage):>9,} in / {primary.usage.output_tokens:>6,} out"
        f"  -> ${dollars(primary.usage.list_cost):.2f}"
    )
    if workers:
        print(
            f"  {len(workers)} worker(s): {workers_in:>9,} in / "
            f"{sum(t.usage.output_tokens for t in workers):>6,} out"
            f"  -> ${sum(dollars(t.usage.list_cost) for t in workers):.2f}"
        )
        print(
            f"  workers' share of input: {workers_in / (workers_in + total_input(primary.usage)):.0%}"
        )
    total = dollars(session_usage.list_cost)
    print(f"  total cost (session usage.list_cost): ${total:.2f}")
    return total, threads


print("split team (fable orchestrator + sonnet workers):")
split_cost, split_threads = report(session.id)

print("\nsolo frontier agent:")
solo_cost, _ = report(solo_session.id)

# The counterfactual that isolates the rate split: this run's team
# workload with every token billed at the frontier rate.
frontier_team_cost = sum(counterfactual_cost(t.usage, ORCHESTRATOR_MODEL) for t in split_threads)

print(f"\nsolo / split cost ratio on this pair of runs: {solo_cost / split_cost:.1f}x")
print(f"the split team's workload at all-frontier rates: ${frontier_team_cost:.2f}")
```


以下结果来自作者的测试，测试是在本笔记本迁移到 `multiagent_20261001` 类型之前进行的。两种方案的阅读量几乎相同——这正是核验标准保持一致的意义所在。差别在于阅读所适用的费率和工作的执行方式：团队将二十项查询分配给并行运行、按低成本费率计费的工作器线程；单个智能体则在一个按前沿模型费率计费的上下文中串行完成全部查询。在作者的测试中，团队的输入 token 有 84%–98% 按工作器费率计费。每次运行的 token 数量会有所不同，因此任何单次打印出的比率都只是一个样本；稳定不变的是整个结构。

构建本笔记本时，我们观察到四点值得如实说明的注意事项：

* **比较时要保持严谨程度一致。**如果任由单个前沿模型智能体自行判断，它读取的内容会少得多（每项事实只查一个来源），成本也低于团队——但那是严谨程度较低的另一种产品。只有在核验标准固定不变时，才应比较两种方案。
* **委派有最低成本。**每个工作器线程都会产生固定的启动开销。将相同工作拆分成更多、更窄的任务简报，反而增加了账单，而不是降低成本——任务简报的颗粒度存在一个最佳值。
* **核验标准只能覆盖你纳入其中的内容。**在作者的一次测试中，两种方案都对照 nps.gov 核实了全部二十项事实——但两者都根据模型记忆列出了国家公园名单，并把 Kings Canyon 放在第 10 位，而那个位置实际上属于 Great Smoky Mountains（Kings Canyon 按面积排第 12）。事实经过了审计，问题拆解却没有。如果前提很重要，就再委派一项任务，让工作器核实前提。
* **编排器只知道你告诉它的内容。**服务器不会向它展示工作器的提示（见第 1 节），因此经济效益也取决于你是否在编排器的提示中准确描述了工作器的行为。

什么时候这种拆分*不值得*？问题范围很窄、需要阅读的内容太少，就没有足够的套利空间。如果编排器直接根据自身知识作答（没有委派任务），你就白白支付了一次前沿模型往返调用的费用——留意没有 `[spawn]` 行的运行。如果任务需要前沿模型直接判断原始材料本身（例如细致的文档分析，而非事实查找），低成本阅读者可能会在摘要中丢掉恰恰最重要的信息。

## 总结 {#recap}

本指南介绍了多智能体团队中最精简实用的配置，并衡量了它带来的收益：

* **配置由两种模型组成的团队**——一个不具备自身工具、只通过 `multiagent` 块列出工作器的前沿模型编排器，以及一个工具范围限定为网络工具的低成本工作器
* **实时跟踪委派过程**——通过会话事件流中的 `thread_created` / `thread_message_sent` / `thread_message_received` 事件进行跟踪
* **运行核验标准相同的单前沿模型对照组**，并比较真实账单和实际耗时，而非估算值
* **统计各线程用量**——使用每个会话线程都带有的按类型提供的累计 `usage`（`session.usage` 是整个团队的总用量）

要进一步探索：

1. 添加工具集范围受限的专业工作器类型——[`CMA_coordinate_specialist_team.ipynb`](/docs/claude-managed-agents/managed-agents-cma-coordinate-specialist-team/) 展示了一个三角色团队，并说明了为什么按角色限制工具范围很重要
2. 将每个线程的用量统计纳入生产遥测：线程级用量可用于按委派任务归属支出，而不只是按会话统计
3. 尝试在自己的 token 密集型工作负载上采用相同的拆分方式——文档审查和日志分流与网络研究一样，都具有阅读密集、覆盖范围广的特征

参考：[multiagent 编排文档](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration)。
