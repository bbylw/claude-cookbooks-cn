---
title: '多智能体：协调专家团队'
description: '我们将使用 Claude Managed Agents 和多智能体协调器模式，为一家虚构公司 Northstar 自动撰写销售提案。Northstar 向中型市场的运营团队销售工作流自动化平台。'
lastUpdated: 2026-05-03
sidebar:
  order: 8
---

我们将使用 Claude Managed Agents 和多智能体协调器模式，为一家虚构公司 Northstar 自动撰写销售提案。Northstar 向中型市场的运营团队销售工作流自动化平台。

目前，他们的销售代表会为每位潜在客户量身定制提案：调研该客户所属细分市场的公司通常优先考虑什么，从一个包含数百个案例的资料库中挑选两个相关案例，根据内部规则表建模定价，并将内容汇编成一份两页文档。每个步骤都依赖不同的信息来源，也需要不同类型的判断。

我们会让一个协调器智能体调度三位专家完成这项工作。研究员使用网络搜索，了解该潜在客户所属细分市场的常见情况。资料管理员阅读案例资料库，选出最匹配的两个案例。定价建模师只能查看规则文件和席位数量。协调器负责安排执行顺序并撰写提案。

## 1. 设置客户端 {#1-set-up-the-client}

首先，安装 SDK 并设置 Anthropic 客户端。多智能体配置和事件类型属于 Managed Agents 测试版的一部分。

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
MODEL = os.environ.get("COOKBOOK_MODEL", "claude-opus-5-5")
ADVISOR_MODEL = os.environ.get("COOKBOOK_ADVISOR_MODEL", "claude-opus-5-5")
client = anthropic.Anthropic()
```


## 2. 定义三位专家子智能体 {#2-define-three-specialist-subagents}

接下来，我们来创建三位团队成员。每位成员都有自己的系统提示词、输出格式，以及完成工作所需的工具。研究员可以使用网络搜索，案例挑选员只能读取本地资料库，而定价建模师只能查看 `pricing_rules.md` 和席位数量。按角色限制工具范围，可以防止定价人员从网上获取竞争对手的报价，也能避免协调器的上下文中塞满整个案例资料库。

```python
def make_agent(name, description, system, tools):
    a = client.beta.agents.create(
        name=name,
        description=description,
        # Tells Anthropic which cookbook this agent came from. Safe to remove.
        metadata={"anthropic_cookbook": "claude-cookbooks/cma-coordinate-specialist-team"},
        model=MODEL,
        system=system,
        tools=tools,
        betas=BETAS,
    )
    print(f"{name}: {a.id}")
    return a.id


prospect_researcher = make_agent(
    "prospect_researcher",
    "Researches what companies in a given industry segment and size tier typically prioritize.",
    """Given a prospect's industry and size, use web search to find:
- What companies in that segment typically list as strategic priorities
- Recent trends or pressures in that industry
- Common operational pain points at that scale
Return via send_to_parent: {"priorities": [...], "recent_moves": [...], "pain_points": [...], "sources": [...]}""",
    [
        {
            "type": "agent_toolset_20260401",
            "configs": [{"name": "web_search"}, {"name": "web_fetch"}],
        }
    ],
)

case_study_picker = make_agent(
    "case_study_picker",
    "Selects the two most relevant case studies from the library for a given prospect profile.",
    """The case study library is in /mnt/user-data/case_studies/. Each file is one customer story.
You will be given a prospect's industry, size, and top priorities. Read the library, score each study on relevance, and pick the two best matches.
Return via send_to_parent: {"picks": [{"file": ..., "customer": ..., "why_relevant": ...}, ...]}""",
    [{"type": "agent_toolset_20260401"}],
)

pricing_modeler = make_agent(
    "pricing_modeler",
    "Builds two or three pricing options for a prospect based on seat count and expected usage.",
    """Pricing rules are in /mnt/user-data/pricing_rules.md. Given a prospect's estimated seat count and usage tier, build:
- a conservative option (annual commit, lower per-seat)
- a flexible option (monthly, higher per-seat)
- if seat count > 500, an enterprise option with a platform fee
Show the first-year total for each. Return via send_to_parent: {"options": [{"name": ..., "structure": ..., "year_one_total": ...}, ...]}""",
    [{"type": "agent_toolset_20260401"}],
)
```


## 3. 为团队准备工作材料 {#3-give-the-team-something-to-work-with}

资料管理员需要一个可供挑选的资料库。我们会提供七个简短案例，涵盖医疗保健、制造业、物流、零售、金融科技和公共部门，让你看看它如何实际挑选出最适合我们潜在客户的两个案例。

```python
CASE_STUDIES = [
    {
        "slug": "stclair_health",
        "title": "St. Clair Health",
        "industry": "regional hospital network",
        "employees": 6200,
        "summary": """Challenge: credentialing and prior-auth workflows spread across 11 systems.
Result with Northstar: consolidated to 3 automated workflows; prior-auth turnaround down 58%; $1.9M annual labor savings.""",
    },
    {
        "slug": "blueridge_health_plan",
        "title": "BlueRidge Health Plan",
        "industry": "regional payer",
        "employees": 2800,
        "summary": """Challenge: claims-adjudication exceptions queued in email; 19% required manual rework.
Result with Northstar: exception routing automated end-to-end; rework rate down to 6%; 11-day faster average claim resolution.""",
    },
    {
        "slug": "calder_mfg",
        "title": "Calder Manufacturing",
        "industry": "industrial",
        "employees": 3100,
        "summary": """Challenge: purchase-order approvals averaging 9 days.
Result with Northstar: PO cycle time cut to 2.1 days; 14% reduction in maverick spend.""",
    },
    {
        "slug": "northwind",
        "title": "Northwind Logistics",
        "industry": "3PL",
        "employees": 4400,
        "summary": """Challenge: carrier-onboarding paperwork took 3 weeks per carrier.
Result with Northstar: onboarding down to 4 days; 22% more carriers activated in Q1.""",
    },
    {
        "slug": "harborview_retail",
        "title": "Harborview Retail Group",
        "industry": "specialty retail",
        "employees": 5600,
        "summary": """Challenge: store-level inventory exceptions handled by regional managers over Slack and spreadsheets.
Result with Northstar: exception triage automated across 140 stores; stockout incidents down 31%.""",
    },
    {
        "slug": "aperture_fintech",
        "title": "Aperture Payments",
        "industry": "fintech",
        "employees": 1900,
        "summary": """Challenge: KYC and merchant-onboarding reviews averaging 6 business days.
Result with Northstar: review SLA cut to 36 hours; onboarding throughput up 2.4x with the same team.""",
    },
    {
        "slug": "summit_county",
        "title": "Summit County Government",
        "industry": "public sector",
        "employees": 3700,
        "summary": """Challenge: building-permit applications routed through five departments by paper packet.
Result with Northstar: single digital intake with parallel department review; median permit time 41 to 17 days.""",
    },
]
```


### 产品和定价资料 {#product-and-pricing-collateral}

我们还会提供一页产品简介，供协调器撰写“我们如何提供帮助”部分时参考；另有定价规则文件，供建模师制定方案。

```python
PRODUCT = """# Northstar Platform — One-Pager
Northstar is a workflow automation platform for mid-market operations teams.
Core capabilities: visual process builder, 200+ SaaS connectors, role-based approvals, SOC 2 Type II.
Typical results: 40-60% reduction in manual ticket handling, 3-week time-to-first-workflow."""

PRICING = """# Pricing Rules (internal)
- Per-seat list: $65/mo (monthly) or $52/mo (annual commit).
- Usage tiers: light = 1.0x, standard = 1.15x, heavy = 1.30x multiplier on per-seat.
- Enterprise (>500 seats): add $48,000/yr platform fee, per-seat drops to $44/mo annual.
- All options include onboarding; enterprise includes a named CSM."""
```


### 配置协调器并启动会话 {#wire-up-the-coordinator-and-start-a-session}

现在，我们来创建一个环境、上传九个文件，并创建一个协调器，为其配置包含三位专家的 `multiagent` 名单。名单中的每个条目都是一个完整的智能体，拥有自己的模型、提示词和工具集，因此你可以为不同角色搭配不同级别的模型。

名单中还有一个并非智能体的条目：`{"type": "advisor", "model": ...}` 用于指定一个更强大的模型，供协调器在执行过程中咨询。它没有工具，也不能被启动或接收消息。协调器会调用它的 `advisor` 工具，平台会向该模型展示截至当前的对话内容，然后将建议返回到当前执行过程中。这里，协调器会在撰写提案前请它检查案例挑选和定价表述是否合理。完整模式见 [`CMA_consult_an_advisor.ipynb`](/docs/claude-managed-agents/managed-agents-cma-consult-an-advisor/)。

```python
env = client.beta.environments.create(
    name="proposal-meridian",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
)

resources = []


def mount(path, content):
    f = client.beta.files.upload(file=(os.path.basename(path), content.encode(), "text/plain"))
    resources.append({"type": "file", "file_id": f.id, "mount_path": path})


for cs in CASE_STUDIES:
    body = f"# {cs['title']} ({cs['industry']}, {cs['employees']:,} employees)\n{cs['summary']}"
    mount(f"/mnt/user-data/case_studies/{cs['slug']}.md", body)
mount("/mnt/user-data/product_one_pager.md", PRODUCT)
mount("/mnt/user-data/pricing_rules.md", PRICING)

coordinator = client.beta.agents.create(
    name="Proposal Writer",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-coordinate-specialist-team"},
    model=MODEL,
    system="""You assemble tailored sales proposals.
Given a prospect name and basic profile:
1. Send the prospect's industry and size to prospect_researcher.
2. Send the prospect's industry, size, and (once the researcher reports back) their priorities to case_study_picker.
3. Send the seat count and usage tier to pricing_modeler.
4. Before writing, consult your advisor to check the case-study picks and the pricing framing against the prospect's priorities.
5. Read /mnt/user-data/product_one_pager.md, then write /mnt/session/outputs/proposal.md with sections:
   Executive summary (tied to their priorities), How we help (from the one-pager),
   Proof (the two case studies), Investment (the pricing options), Next steps.
Keep it to two pages.""",
    tools=[{"type": "agent_toolset_20260401"}],
    multiagent={
        "type": "coordinator",
        "agents": [
            prospect_researcher,
            case_study_picker,
            pricing_modeler,
            # a stronger model the coordinator can consult mid-turn
            {"type": "advisor", "model": ADVISOR_MODEL},
        ],
    },
    betas=BETAS,
)

session = client.beta.sessions.create(
    agent={"type": "agent", "id": coordinator.id, "version": coordinator.version},
    environment_id=env.id,
    resources=resources,
    title="Proposal: Meridian Health",
    betas=BETAS,
)
print(f"Session {session.id} ready with {len(resources)} files mounted")
```


## 4. 启动提案撰写 {#4-kick-off-the-proposal}

我们来发送潜在客户的资料，看看协调器如何工作。它会先并行启动研究员和定价建模师，然后等研究员返回结果后再启动案例挑选员，因为挑选员需要依据这些优先事项评估案例的相关性。撰写提案之前，协调器会咨询顾问；在事件流中，这会显示为一个短暂存在的 `anthropic.advisor` 线程。

```python
PROSPECT = {
    "name": "Meridian Health",
    "industry": "regional healthcare system",
    "employees": 8500,
    "estimated_seats": 600,
    "usage_tier": "heavy",
}

client.beta.sessions.events.send(
    session.id,
    betas=BETAS,
    events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": f"Build a proposal for {PROSPECT['name']}, a {PROSPECT['industry']} with "
                    f"~{PROSPECT['employees']} employees. Estimate {PROSPECT['estimated_seats']} seats "
                    f"at {PROSPECT['usage_tier']} usage. Write to /mnt/session/outputs/proposal.md.",
                }
            ],
        }
    ],
)

with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "session.thread_created":
            print(f"[spawn] {ev.agent_name}")
        elif ev.type == "agent.thread_message_received":
            if ev.from_agent_name == "anthropic.advisor":
                print("[advice] advisor guidance received")
            else:
                print(f"[report] {ev.from_agent_name} returned")
        elif ev.type == "session.status_idle":
            print("[done]")
            break
```


### 每位团队成员返回的内容 {#what-each-teammate-sent-back}

在查看汇总后的提案之前，我们先打印三份原始的 `send_to_parent` 负载和顾问的建议。每个子智能体都在独立的上下文中运行，只能使用自己的工具，因此三份报告的风格各不相同；顾问提供的内容则是协调器在撰写前要求的合理性检查。

```python
def text_of(content):
    return "".join(b.text for b in content if b.type == "text")


for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS):
    if ev.type == "agent.thread_message_received":
        body = text_of(ev.content) or "[redacted]"  # advisor content can be withheld
        label = (
            "advisor guidance"
            if ev.from_agent_name == "anthropic.advisor"
            else f"send_to_parent from {ev.from_agent_name}"
        )
        print(f"━━━ {label} ({len(body)} chars) ━━━")
        print(body[:1200] + (f"\n…[{len(body) - 1200} more chars]" if len(body) > 1200 else ""))
        print()
```


## 5. 查看提案 {#5-read-the-proposal}

最后，我们来获取汇总后的提案。协调器使用 `write` 工具将其写入 `proposal.md`，所以我们会在日志中找到该事件，并查看生成的各个部分。如果想阅读完整文档，可以打印 `proposal` 本身。

```python
proposal = ""
for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS):
    if (
        ev.type == "agent.tool_use"
        and ev.name == "write"
        and ev.input["file_path"].endswith("proposal.md")
    ):
        proposal = ev.input["content"]
        break

# Show the section structure rather than the full proposal.
for line in proposal.splitlines():
    if line.startswith("#"):
        print(line)
```


## 为什么使用三个子智能体，而不是一个 {#why-three-subagents-instead-of-one}

一个拥有全部三种工具的智能体也能撰写这份提案，那为什么要拆分呢？为每个角色限定工具，意味着定价建模师无法从网上获取竞争对手的标价，因为它只能访问规则文件。这里的案例挑选员只需读取七个文件，但在实际应用中可能要读取数百个；这些内容会留在子智能体的上下文中，而不会进入协调器的上下文。协调器则可以决定执行顺序和任务交接，而无需亲自完成任何专家工作。

有关多智能体协调的更多信息，请参阅 [Managed Agents 文档](https://platform.claude.com/docs/en/managed-agents/multi-agent)。
