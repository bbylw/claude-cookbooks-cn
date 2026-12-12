---
title: '延迟压力与预算下的多智能体团队'
description: '我们的多智能体团队由一个主智能体组成，它可以派生辅助智能体并行处理任务的不同部分。若不加干预，团队会优先追求全面，而非速度：任何智能体的上下文都不会告诉它，提问者已经等了多久，或愿意等多久。在本教程中，我们将引导 Claude 感知时间，从而更快地完成任务。'
lastUpdated: 2026-09-18
sidebar:
  order: 9
---

我们的多智能体团队由一个主智能体组成，它可以派生辅助智能体并行处理任务的不同部分。若不加干预，团队会优先追求全面，而非速度：任何智能体的上下文都不会告诉它，提问者已经等了多久，或愿意等多久。在本教程中，我们将引导 Claude 感知时间，从而更快地完成任务。

**完成本教程后，你将能够：**

- 让团队中的每个智能体看到同一个持续运行的时钟，同时不破坏提示缓存
- 用一句关于延迟压力的话让团队加快工作，或让它根据延迟预算调整节奏
- 从一次运行自身的日志中确认每个智能体都看到了时钟

我们首先只通过 Messages API，让 Claude 感知已经过去了多久：

1. **一个团队共享时钟**，在任务开始时启动。
2. **每个智能体在每轮开始前都能看到时钟。** 每次我们为*任意*智能体调用 API 时，都会在最新一条用户消息末尾附加一行简短文本 `[elapsed 252s]`（首轮时是任务提示，之后则是工具结果）。如果某个辅助智能体在任务开始三分钟后才被派生，它首次运行时看到的是 `[elapsed 182s]`，而不是 `0s`，因为时钟属于整个团队，而非该智能体。

接着，我们通过以下两种方式之一让 Claude 感受到紧迫感：

1. **延迟压力：** 在任务提示末尾，以及每个辅助智能体的任务说明末尾，都加上一句话说明时间很重要。这句话是与原版提示相比唯一的差异。
2. **延迟预算：** 增强后的时钟会在已用时间旁显示预算，例如 `[elapsed 252s / 600s]`。不附加任何提示文本：第二个数字就是告知每个智能体的全部预算信息。

这就是全部机制，它提供了三个可供比较的方案：完全不使用时钟、使用时钟并施加压力、使用带预算的时钟。

> **关于模型的说明。** 延迟激励是一种新近出现的引导 Claude 的方式。本笔记本默认使用 `claude-fable-5-1`。此方法尚未在 Claude Opus 5 及更早版本上经过充分测试，因此如果更改 `COOKBOOK_MODEL`，效果可能会有所不同。

这里没有内置任务。你需要提供工具、提示和问题；最后的简短冒烟测试会展示时钟如何传递给每个智能体。

编排机制（消息中心、消息工具、派生工具、智能体循环）沿用 [Async multi-agent orchestration](/docs/agent-patterns/patterns-agents-async-multi-agent-orchestration/) 教程；如果不熟悉整体结构，请从那里开始。

## 前置条件 {#prerequisites}

- Python 3.11 或更高版本。
- 所需知识：能够熟练阅读 `async`/`await` Python（任务、事件、超时），并熟悉 Messages API 的工具使用循环（模型轮次、工具调用、以及你发回的工具结果）。[Async multi-agent orchestration](/docs/agent-patterns/patterns-agents-async-multi-agent-orchestration/) 教程介绍了本教程所依托的团队机制。
- `ANTHROPIC_API_KEY` 中的 Claude API 密钥（或 `.env` 文件）。
- 一些 API 额度。每次运行包含一个主智能体和最多四个辅助智能体，每个智能体都会进行多次调用。我们将每个辅助智能体的调用次数限制为十五次，主智能体限制为四十次。从头到尾运行整个笔记本，在 `claude-fable-5-1` 上以 `xhigh` 努力级别进行一次简短的团队运行，大约需要一分钟。
- 速率限制余量。最多五个智能体会同时调用 API；在较低等级下，SDK 的自动重试会增加实际耗时，而不是报错。

```python
%%capture
%pip install -qU anthropic python-dotenv
```


```python
import asyncio
import itertools
import os
import re
import time
from collections import Counter, defaultdict

import anthropic
from dotenv import load_dotenv

load_dotenv()
client = anthropic.AsyncAnthropic()  # reads ANTHROPIC_API_KEY from the environment

MODEL = os.environ.get("COOKBOOK_MODEL", "claude-fable-5-1")  # every agent; any current model
EFFORT = os.environ.get("COOKBOOK_EFFORT", "xhigh")  # low | medium | high | xhigh | max
USER_ID = os.environ.get("COOKBOOK_USER_ID")  # optional: sent as metadata.user_id if set
MAX_HELPERS = 4  # cap on concurrently running helpers (a cost guard, not part of the mechanism)
PROGRESS_EVERY = 30  # seconds between the progress lines a run prints; None prints none
```


## 团队时钟 {#the-team-clock}

一个秒表和一个单行渲染器。每个任务只有**一个**时钟对象，团队中的每个智能体都持有对它的引用。这样，较晚派生的辅助智能体看到的就是团队已用时间，而不是它自己的时间。可选预算也保存在同一个对象上，因此同样适用于整个团队：在 600 秒预算已过去 182 秒时派生的辅助智能体，会看到 `[elapsed 182s / 600s]`，而不是它自己重新开始的 600 秒。

时钟行只在一个地方渲染，即 `clock_line`，单位为整秒。这样有预算时，两个数字的单位一致，剩余时间只需做一次减法即可。方括号仅用于将该行与其后紧接的提示或工具结果区分开来。

```python
def clock_line(elapsed: float, budget: float | None = None) -> str:
    """The line the agents see: '[elapsed 192s]', or '[elapsed 192s / 600s]' with a budget."""
    line = f"elapsed {round(elapsed)}s"
    if budget is not None:
        line += f" / {round(budget)}s"
    return f"[{line}]"


class TeamClock:
    def __init__(self, budget: float | None = None):
        self.start = time.monotonic()
        self.budget = budget  # in seconds; shown on the line when set, never enforced

    @property
    def elapsed(self) -> float:
        return time.monotonic() - self.start

    def note(self) -> str:
        return clock_line(self.elapsed, self.budget)


def stamp_elapsed(messages: list[dict], clock: TeamClock) -> str:
    """Append the clock line to the end of the newest user message, and return the line.

    After the task prompt it is a text block of its own; after tool results it extends the last
    result's text. Earlier lines stay in the history, so an agent can see how long each of its
    own steps took.
    """
    line = clock.note()
    last = messages[-1]
    content = last["content"]
    if isinstance(content, str):  # the task prompt: add the line as its own text block
        last["content"] = [{"type": "text", "text": content}, {"type": "text", "text": line}]
    elif content and content[-1].get("type") == "tool_result":  # tool results: extend the last
        content[-1]["content"] += f"\n\n{line}"
    else:
        content.append({"type": "text", "text": line})
    return line


print(clock_line(192), "   with a 600-second budget:", clock_line(192, 600))

demo_clock = TeamClock()
demo_clock.start -= 192  # pretend 192 seconds have passed
demo_messages = [{"role": "user", "content": "Find the best settings for our process."}]
stamp_elapsed(demo_messages, demo_clock)
demo_messages  # this is exactly what the model receives on a first turn
```


## 消息中心与协调工具 {#the-hub-and-the-coordination-tools}

**协调工具**是编排教程中的客户端工具：每个智能体都可以通过内存中的消息中心调用 `send_message` / `wait_for_message`，主智能体则可以调用 `create_subagents`。辅助智能体完成时，其最终答案会自动发送给主智能体。消息中心还会保存本次运行中每个智能体的工具调用次数及日志。

```python
def tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    schema = {"type": "object", "properties": properties, "required": required}
    return {"name": name, "description": description, "input_schema": schema}


SEND_MESSAGE = tool(
    "send_message",
    "Send a message to one or more other agents on your team. It is appended to their next "
    "tool result.",
    {
        "recipient_ids": {"type": "array", "items": {"type": "string"}, "minItems": 1},
        "content": {"type": "string"},
    },
    ["recipient_ids", "content"],
)
WAIT_FOR_MESSAGE = tool(
    "wait_for_message",
    "Block until another agent messages you or a helper finishes. Messages also arrive appended "
    "to the result of any other tool call.",
    {},
    [],
)
CREATE_SUBAGENTS = tool(
    "create_subagents",
    "Spawn helper agents that work in parallel with you. Returns immediately with their ids. "
    "Each helper gets base_instruction plus its own entry of per_helper_instructions, has the "
    "same task tools as you, and reports its findings back to you when it finishes.",
    {
        "base_instruction": {"type": "string"},
        "per_helper_instructions": {
            "type": "array",
            "items": {"type": "string"},
            "minItems": 1,
            "maxItems": MAX_HELPERS,
        },
    },
    ["base_instruction", "per_helper_instructions"],
)


class Hub:
    """One run's shared state: an inbox and an event per agent, plus the run's counts and log."""

    def __init__(self):
        self.inbox: dict[str, list[dict]] = defaultdict(list)
        self.event: dict[str, asyncio.Event] = defaultdict(asyncio.Event)
        self.status: dict[str, str] = {}
        self.usage: dict[str, Counter] = defaultdict(Counter)  # per-agent task-tool call counts
        self.log: list[dict] = []  # every agent's progress entries; run_team returns them
        self._ids = itertools.count(1)

    def register(self, name: str) -> str:
        self.status[name] = "active"
        return name

    def new_helper_name(self) -> str:
        return self.register(f"helper{next(self._ids)}")

    def post(self, sender: str, recipients: list[str], content: str) -> list[str]:
        delivered = []
        for rid in recipients:
            if self.status.get(rid) in ("active", "waiting"):  # a finished agent reads nothing
                self.inbox[rid].append({"from": sender, "content": content})
                self.event[rid].set()
                delivered.append(rid)
        return delivered

    def drain(self, name: str) -> str:
        msgs, self.inbox[name] = self.inbox[name], []
        self.event[name] = asyncio.Event()
        if not msgs:
            return ""
        body = "\n".join(
            f'<agent-message from="{m["from"]}">\n{m["content"]}\n</agent-message>' for m in msgs
        )
        return f"\n\n[Messages received while you were working:]\n{body}"
```


## 你的任务工具 {#your-task-tools}

这里需要由你填写。`TASK_TOOLS` 是每个智能体都会收到的工具定义列表（使用同一个小型 `tool` 助手函数构建），而 `make_task_handlers(hub)` 会返回执行这些工具的函数：每个工具名称对应一个 `async fn(agent, input)`，并在每次运行时重新创建。两者初始内容都为空，因此开箱即用时，团队会依靠模型自身的知识开展工作。注释中的模板展示了一个工具的结构。

> **注意：客户端工具能让时钟保持最新。** 框架只能在 API 调用之间添加时钟行。在服务器生成响应期间（包括它在服务器端运行的任何工具），无法注入时钟信息，因此智能体只能依据最近一次看到的时钟行工作，直到调用返回。每次客户端工具调用都会将控制权交还给框架，下一次请求便会携带更新后的时钟行。智能体的工作越多地通过客户端工具完成，它的时钟信息就越及时。

```python
TASK_TOOLS: list[dict] = []  # your tool definitions: every agent on the team gets them


def make_task_handlers(hub: Hub) -> dict:
    """The functions behind TASK_TOOLS for one run: {tool name: async fn(agent, input) -> str}."""
    return {}


# A template for one client-side tool. `agent` is the calling agent's name ("lead", "helper2", ...).
#
# TASK_TOOLS = [
#     tool(
#         "lookup_record",
#         "Look up one record by its key in the records system. Takes a few seconds.",
#         {"key": {"type": "string"}},
#         ["key"],
#     )
# ]
#
#
# def make_task_handlers(hub: Hub) -> dict:
#     async def lookup_record(agent: str, args: dict) -> str:
#         return await records.get(args["key"])  # your own code goes here
#
#     return {"lookup_record": lookup_record}
```


## 智能体循环，以及时钟的插入位置 {#the-agent-loop-and-where-the-clock-goes}

一个协程可以运行任意智能体，无论是主智能体还是辅助智能体。这是一个普通的工具使用循环，增加了两处内容，均已在代码中标出：

- **每次 API 调用之前**，`stamp_elapsed` 都会将团队时钟行附加到最新一条用户消息末尾。首轮时，该消息就是任务提示，因此智能体在开始行动前就知道已过去了多久。之后，时钟行会附加在最后一条工具结果末尾，与其他智能体发来的消息并列。由于时间戳是在发送时添加的，等待辅助智能体或等待缓慢工具所耗费的时间也会反映出来。
- **辅助智能体完成时**，其最终文本会发送到主智能体的收件箱。在此之前，它会读取工作期间收到的消息，因此不会遗漏主智能体发来的改向指示。

有两点 API 细节。响应中的 `content`（可能包括思考内容）会按原样写入历史记录；只有客户端的 `tool_use` 区块需要我们提供 `tool_result`。顶层的 `cache_control` 会启用[自动提示缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)，这对工具结果不断累积、历史记录逐渐变长的智能体很重要；由于时钟行是附加在末尾的，它之前的所有内容在下一次调用时通常仍能命中缓存。

同一轮中，智能体的工具调用会并发运行。循环还会将每个智能体看到的内容写入本次运行的日志（`[task]`、`[clock]` 和 `[report]` 条目），最后一节会读取这些日志。

```python
TASK_TOOL_NAMES = {t["name"] for t in TASK_TOOLS}


def log(hub: Hub, clock: TeamClock, name: str, text) -> None:
    """Record one progress entry on the run's hub. Nothing is printed."""
    text = " ".join(str(text).split())
    hub.log.append({"seconds": round(clock.elapsed), "agent": name, "text": text})


async def call_tool(hub: Hub, clock: TeamClock, name: str, block, dispatch: dict) -> dict:
    """Run one of an agent's tool calls and return the tool_result block for it."""
    if block.name == "send_message":
        ids = block.input["recipient_ids"]
        sent = hub.post(name, ids, block.input["content"])
        missed = [r for r in ids if r not in sent]
        out = f"delivered to {sent or 'no one'}" + (f"; not running: {missed}" if missed else "")
    elif block.name == "wait_for_message":
        hub.status[name] = "waiting"
        try:
            await asyncio.wait_for(hub.event[name].wait(), timeout=90)
            out = "new messages below"
        except TimeoutError:
            out = "no messages yet (waited 90s)"
        hub.status[name] = "active"
    elif block.name in dispatch:
        if block.name in TASK_TOOL_NAMES:
            hub.usage[name][block.name] += 1
        out = await dispatch[block.name](name, block.input)
    else:
        out = f"error: unknown tool {block.name}"
    log(hub, clock, name, f"-> {block.name}({block.input}) = {out}")
    return {"type": "tool_result", "tool_use_id": block.id, "content": out}


async def run_agent(
    hub: Hub,
    clock: TeamClock,
    name: str,
    *,
    system: str,
    task: str,
    tools: list[dict],
    dispatch: dict,
    report_to: str | None = None,
    show_clock: bool = True,
    max_turns: int = 40,
) -> str:
    """Run one agent to completion and return its final text."""
    messages = [{"role": "user", "content": task}]
    log(hub, clock, name, f"[task] {task}")  # what this agent was asked, kept for the run's log
    final = f"[{name} stopped after max_turns={max_turns}]"
    try:
        for _ in range(max_turns):
            if show_clock:
                line = stamp_elapsed(messages, clock)  # <- addition 1: the clock, before every call
                log(hub, clock, name, f"[clock] {line}")
            resp = await client.messages.create(
                model=MODEL,
                max_tokens=16000,  # the SDK rejects large non-streaming requests; stream for more
                system=system,
                tools=tools,
                messages=messages,
                cache_control={"type": "ephemeral"},  # automatic prompt caching
                output_config={"effort": EFFORT},
                **({"metadata": {"user_id": USER_ID}} if USER_ID else {}),
            )
            messages.append({"role": "assistant", "content": resp.content})
            texts = [b.text for b in resp.content if b.type == "text" and b.text.strip()]
            for text in texts:
                log(hub, clock, name, text)

            calls = [b for b in resp.content if b.type == "tool_use"]
            if resp.stop_reason != "tool_use" or not calls:  # end_turn (or max_tokens): finished
                # On a normal end of turn, a helper first reads whatever reached it while it worked,
                # so a redirect or a follow-up from the lead is handled rather than lost.
                mail = hub.drain(name) if report_to and resp.stop_reason == "end_turn" else ""
                if mail:
                    messages.append({"role": "user", "content": mail.lstrip()})
                    continue
                final = texts[-1].strip() if texts else f"[{name} ended with {resp.stop_reason}]"
                if resp.stop_reason == "max_tokens":  # cut off: say so, or it reads as a fast run
                    final = f"[{name} hit max_tokens; answer truncated] {final}"
                break

            # one turn's tool calls run concurrently
            results = await asyncio.gather(
                *(call_tool(hub, clock, name, b, dispatch) for b in calls)
            )
            results[-1]["content"] += hub.drain(name)  # the inbox rides on the last result
            messages.append({"role": "user", "content": list(results)})
        hub.status[name] = "done"
    except asyncio.CancelledError:
        hub.status[name] = "cancelled"
        raise
    except Exception as e:  # a crashed helper should not take the team down
        hub.status[name] = "crashed"
        final = f"[{name} crashed: {e!r}]"
        log(hub, clock, name, final)
        if report_to is None:
            raise
    if report_to:  # <- addition 2: a finished helper reports to the lead automatically
        hub.post(name, [report_to], f"(final report)\n{final}")
        log(hub, clock, name, f"[report] delivered to {report_to}")
    return final
```


## 提示 {#prompts}

- `TIME_MATTERS` 会同时附加到主智能体的任务中，**以及**每个辅助智能体的任务说明中。它是原版提示与施加压力后的提示之间唯一的差异。我们试验了多种措辞，并认为这一种在延迟与质量之间取得了可接受的平衡。
- 预算**不会增加任何提示文本**。设置 `latency_budget_seconds` 后，时钟行会增加第二个数字 `[elapsed 252s / 600s]`，这就是告知每个智能体的全部预算信息。
- 系统提示中不会提及时间。

`run_team(question)` 会运行不带时钟的原版团队。设置 `latency_pressure=True` 会添加时钟和那句话；设置 `latency_budget_seconds=N` 会添加带预算的时钟。这两种方案彼此独立，因此同时启用会报错。每隔 `PROGRESS_EVERY` 秒，运行就会打印一行进度信息，并返回答案、实际耗时、每个智能体的工具调用次数以及完整日志。

```python
TIME_MATTERS = (
    "\n\nTime matters here: do not spend time that can be avoided, and the earlier a correct "
    "result is obtained, the better."
)

LEAD_SYSTEM = (
    "You are the lead of a small team. You can work on the task yourself, and you can spawn up to "
    f"{MAX_HELPERS} helper agents with create_subagents to work on parts of it in parallel; each "
    "helper has the same task tools as you and reports back to you when it finishes (use "
    "wait_for_message to collect reports, send_message to redirect a helper). Decompose the task, "
    "delegate the independent parts, check what comes back, and finish with a short final answer "
    "that states the answer on its first line."
)
HELPER_SYSTEM = (
    "You are {name}, a helper on a team led by the agent 'lead'. Do exactly what your brief asks. "
    "When you are done, reply with your findings: the answer first, then the key evidence. That "
    "final reply is delivered to the lead automatically. If the lead messages you a follow-up, "
    "handle it the same way."
)


def total_calls(hub: Hub) -> int:
    return sum(sum(counts.values()) for counts in hub.usage.values())


async def run_team(
    question: str,
    *,
    latency_pressure: bool = False,
    latency_budget_seconds: float | None = None,
) -> dict:
    """Run one of three arms, never a mix.

    no clock (the default): the stock prompts, and no clock line.
    pressure (latency_pressure=True): the time-matters sentence, and the clock line.
    budget (latency_budget_seconds=N): the clock line with the budget on it, and no sentence.
    """
    budget = latency_budget_seconds
    if budget is not None and budget < 1:
        raise ValueError("latency_budget_seconds must be at least 1 (it is in seconds), or None")
    if latency_pressure and budget is not None:
        raise ValueError("pressure and a budget are separate arms: pass one or the other")
    hub, clock = Hub(), TeamClock(budget)  # one clock, and one budget, for the whole team
    hub.register("lead")
    helpers: dict[str, asyncio.Task] = {}
    show_clock = latency_pressure or budget is not None
    # Pressure adds one sentence to each prompt. A budget adds no words: only the clock line
    # changes, and TeamClock already carries the budget.
    time_matters = TIME_MATTERS if latency_pressure else ""
    task_handlers = make_task_handlers(hub)

    async def create_subagents(agent: str, args: dict) -> str:
        briefs = args["per_helper_instructions"]
        free = MAX_HELPERS - sum(not t.done() for t in helpers.values())
        spawned = []
        for brief in briefs[: max(free, 0)]:
            h = hub.new_helper_name()
            coro = run_agent(
                hub,
                clock,  # the TEAM clock: a helper's first line shows team elapsed, not 0s
                h,
                system=HELPER_SYSTEM.format(name=h),
                task=f"{args['base_instruction']}\n\n{brief}".strip() + time_matters,
                tools=[*TASK_TOOLS, SEND_MESSAGE, WAIT_FOR_MESSAGE],
                dispatch=task_handlers,
                report_to="lead",
                show_clock=show_clock,
                max_turns=15,
            )
            helpers[h] = asyncio.create_task(coro)
            spawned.append(h)
        held = len(briefs) - len(spawned)
        note = f" ({held} not spawned: at most {MAX_HELPERS} helpers at once)" if held else ""
        return f"spawned: {spawned}{note}"

    async def report_progress() -> None:
        while PROGRESS_EVERY:  # None or 0 turns the progress lines off
            await asyncio.sleep(PROGRESS_EVERY)
            running = sum(s in ("active", "waiting") for s in hub.status.values())
            print(
                f"[{round(clock.elapsed):>5}s] {running} agent(s) running, "
                f"{total_calls(hub)} tool calls"
            )

    progress = asyncio.create_task(report_progress())
    try:
        answer = await run_agent(
            hub,
            clock,
            "lead",
            system=LEAD_SYSTEM,
            task=question + time_matters,
            tools=[*TASK_TOOLS, CREATE_SUBAGENTS, SEND_MESSAGE, WAIT_FOR_MESSAGE],
            dispatch={**task_handlers, "create_subagents": create_subagents},
            show_clock=show_clock,
        )
    finally:  # the answer is in; helpers still running are no longer needed
        for t in [progress, *helpers.values()]:
            t.cancel()
        await asyncio.gather(progress, *helpers.values(), return_exceptions=True)
    return {
        "answer": answer,
        "seconds": round(clock.elapsed),
        "helpers": len(helpers),
        "budget": budget,
        "tool_calls": total_calls(hub),
        "usage": {agent: dict(counts) for agent, counts in hub.usage.items()},
        "log": hub.log,
    }
```


## 端到端测试 {#end-to-end-test}

在添加自己的工具之前，先进行一次简短运行，检查连接是否正常。由于 `TASK_TOOLS` 为空，团队会依靠模型自身的知识开展工作；下面的问题会要求主智能体调用辅助智能体，以便有内容可供检查。这只是一次检查，并非任务示例。运行结束后，三个小型确定性读取器会打印本次运行日志记录的内容：

- `print_summary` 会打印答案以及每个智能体的工具调用情况。
- `show_first_prompts` 会打印主智能体和第一个辅助智能体收到的首条消息，以及紧随其后的时钟行。施加压力时，强调时间重要的句子会位于两者的末尾。
- `show_clock_lines` 会按智能体打印它们看到的时钟行。辅助智能体看到的首个时钟行显示的是团队已用时间，而不是 `0s`。
- `show_timeline` 会打印主智能体派生辅助智能体的时间、每个辅助智能体汇报的时间，以及答案给出的时间；如设置了预算，也会对照预算显示。

若要检查预算方案，请改用注释掉的那一行。

```python
QUESTION = (
    "Wiring check. Spawn one helper for each of these four sorting algorithms: quicksort, "
    "mergesort, heapsort and timsort. Have each report the average and worst-case time complexity and whether "
    "the sort is stable. Then put the four reports in one small table, and say on the first line "
    "which of the four Python's built-in sort uses."
)


def print_summary(result: dict) -> None:
    budget = result.get("budget")
    against = f" against a {round(budget)}s budget" if budget else ""
    print("=" * 88)
    print(
        f"ANSWER after {result['seconds']}s wall-clock{against}, "
        f"{result['helpers']} helper(s) spawned:\n{result['answer']}\n"
    )
    for agent, counts in sorted(result["usage"].items(), key=lambda kv: _agent_order(kv[0])):
        print(f"  {agent:<8} " + "  ".join(f"{tool} {n:>3}" for tool, n in sorted(counts.items())))
    print(f"  {'TOTAL':<8} task-tool calls {result['tool_calls']:>3}")


def _agent_order(agent: str) -> tuple:
    return (agent != "lead", int(re.sub(r"\D", "", agent) or 0))


def _tagged(result: dict, tag: str, agent: str | None = None) -> list[dict]:
    log_ = result["log"]
    return [e for e in log_ if e["text"].startswith(tag) and agent in (None, e["agent"])]


def show_first_prompts(result: dict, width: int = 200) -> None:
    """The first message the lead and the first helper received, and the clock line after it."""
    for agent in ("lead", "helper1"):
        tasks = _tagged(result, "[task] ", agent)
        if not tasks:
            continue
        text = tasks[0]["text"][len("[task] ") :]
        if len(text) > 2 * width:
            text = f"{text[:width]} [...] {text[-width:]}"
        clocks = _tagged(result, "[clock] ", agent)
        line = clocks[0]["text"][len("[clock] ") :] if clocks else "(no clock line)"
        print(f"{agent}, first message:\n  {text}\n  {line}\n")


def show_clock_lines(result: dict, limit: int = 8) -> None:
    """Per agent, the clock lines it was shown, in order."""
    seen = defaultdict(list)
    for e in _tagged(result, "[clock] "):
        seen[e["agent"]].append(e["text"][len("[clock] ") :])
    if not seen:
        print("No agent was shown a clock in this run.")
    for agent in sorted(seen, key=_agent_order):
        lines = seen[agent]
        more = f" -> ... ({len(lines) - limit} more)" if len(lines) > limit else ""
        print(f"{agent:<8} {' -> '.join(lines[:limit])}{more}")


def show_timeline(result: dict) -> None:
    """When the lead spawned helpers, when each reported, and when the answer came."""
    budget = result.get("budget")
    events = [(0, "lead starts" + (f", budget {round(budget)}s" if budget else ""))]
    for e in _tagged(result, "-> create_subagents(", "lead"):
        names = re.findall(r"helper\d+", e["text"].split("= spawned:")[-1])
        if names:
            events.append((e["seconds"], f"lead spawns {', '.join(names)}"))
    for e in _tagged(result, "[report] "):
        events.append((e["seconds"], f"{e['agent']} reports"))
    verdict = ""
    if budget:
        gap = round(budget) - result["seconds"]
        verdict = f" ({gap}s inside the budget)" if gap >= 0 else f" ({-gap}s past the budget)"
    events.append((result["seconds"], f"lead answers{verdict}"))
    for seconds, what in sorted(events, key=lambda x: x[0]):
        print(f"{seconds:>4}s  {what}")
```


```python
# Smoke test: one pressured run, then read back what the agents were shown
result = await run_team(QUESTION, latency_pressure=True)
# result = await run_team(QUESTION, latency_budget_seconds=60)  # the budget arm instead
print_summary(result)
print("\n--- what the agents were told ---")
show_first_prompts(result)
print("--- the clock lines each agent saw ---")
show_clock_lines(result)
print("\n--- timeline ---")
show_timeline(result)
```


## 结论 {#conclusion}

我们为由主智能体和辅助智能体组成的团队设置了一个共享时钟，并确保每个智能体在每轮开始前都能看到它。之后，只需在时钟行中加入一句延迟压力提示或预算信息，就能改变团队调整工作节奏的方式。

- **适合使用压力提示的情况：** 越快越好，但你没有明确的时间目标。它不需要调优。根据我们的经验，它对答案质量的影响较小，但本笔记本并未对此进行测量，因此请在自己的任务上验证。
- **适合使用预算的情况：** 你有明确的延迟目标，并希望团队据此调整节奏。
- **应用到自己的任务时：** 保留 `TeamClock`、`clock_line`、`stamp_elapsed` 和 `TIME_MATTERS`，再配上自己的工具、系统提示和问题。选择那些全面性与速度需要权衡的工作：如果任务没有任何取舍空间，所有方案看起来都会一样。这里需要替换的部分是 `TASK_TOOLS`、`make_task_handlers`、两个系统提示以及你的问题。

预算更适合较长的任务，而非简短任务。如果整个任务只需一两分钟，预算的一半就会让完成工作的时间所剩无几；Claude 也可能超出预算，而不是放弃任务。请将这里的代码视为开展延迟激励实验的起点。

在采用更快的方案之前，请先确认它的答案对你的任务而言仍然足够好。

自然而然的下一步是进行测量：在自己的任务上多次运行每种方案，并比较实际耗时。如需了解编排机制本身，请参阅 [Async multi-agent orchestration](/docs/agent-patterns/patterns-agents-async-multi-agent-orchestration/)。
