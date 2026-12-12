---
title: '使用 Claude Managed Agents 打通代码审查瓶颈'
description: ''
lastUpdated: 2026-12-07
sidebar:
  order: 19
---

![一个漏洞搜寻代理、一个验证代理和一个修复代理，正围绕演示拉取请求差异中新增的一行代码展开调查，这一行代码隐藏了一个漏洞。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/banner.png)

如今，大多数代码从头到尾都是由代理编写的，这使瓶颈转移到了审查环节。包括我们在内的许多团队，现在都有比审查人员更多的代码需要审查。代码终于能快速且高质量地产出，但如果审查仍完全依赖人工，我们就会把最稀缺的资源——注意力——花在代理最能帮上忙的环节。人的注意力一直是编码过程中的瓶颈，我们不该在审查环节重蹈覆辙。

本笔记本基于 Claude Managed Agents 构建这套审查流程。一个漏洞搜寻代理负责在拉取请求中寻找漏洞，一个验证代理通过测试证明每个漏洞，还有一个修复代理负责修复漏洞。每个代理都在 Anthropic 的云端沙盒中工作，而哪些结果算作证明、哪些修改算作修复，则由你的代码决定。[使用 Claude Agent SDK 打通代码审查瓶颈](/docs/claude-agent-sdk/claude-agent-sdk-pr-review-crew-pr-review-crew/)会在你自己的进程中构建相同的三个步骤，而[完整应用](https://github.com/anthropics/claude-quickstarts/tree/main/pr-review-crew)则包含其余代理及 CI。

**完成后，你将能够：**

- 设置一个云端环境，通过 Files API 挂载代码，并只向每个代理提供其所需的工具
- 跟踪会话的事件流、响应自定义工具调用，并根据预算或时间限制停止会话
- 在自己的代码中决定什么算作证明，例如运行由测试作者无法触碰的测试

## **设置** {#setup}

**你需要** Python 3.11 或更高版本、git，以及存放在 `.env` 中的 Anthropic API 密钥，或者通过 `ant` CLI 使用 [`ant auth login`](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/authentication) 登录。模型编写的内容不会在你的机器上运行，因此你不需要沙盒或 Agent SDK，而且这个笔记本可在 Mac 上运行。**最好熟悉** Python、pytest 和 git 差异。

克隆仓库，在其中创建一个 pip 虚拟环境（`python -m venv .venv`，或 `uv venv --seed`），然后在 `managed_agents` 文件夹中运行笔记本。演示商店、其拉取请求和提示词都位于 `example_data/pr_review` 中：

```bash
git clone https://github.com/anthropics/claude-cookbooks.git
cd claude-cookbooks/managed_agents
```

你将跟随一个拉取请求走完每个步骤。演示用的是一家虚构的网上商店；该拉取请求为订单页面添加了一个按钮，用于显示运费（商店称之为邮费）。这项更改有一个漏洞，而它自带的测试都没有发现。

下面的第二个单元格会打印拉取请求的标题和描述。

```python
%%capture
%pip install -q "anthropic>=2.0.0" python-dotenv
```


```python
import importlib.util
import itertools
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from fnmatch import fnmatch
from io import BytesIO
from pathlib import Path

import anthropic
import httpx2
from dotenv import load_dotenv

load_dotenv()
client = anthropic.Anthropic()

SONNET, HAIKU = "claude-sonnet-5-5", "claude-haiku-5-5"
DATA = Path("example_data/pr_review")
PROMPTS = {p.stem: p.read_text() for p in (DATA / "prompts").glob("*.md")}
TEST = "python -P -m pytest -q -p no:cacheprovider"  # -P: no pytest.py of the pull request's
# tests, fixtures, CI files and settings: no fix may edit these
PROTECTED = ["tests/*", "*conftest.py", ".github/*", "pyproject.toml", "pytest.ini", "setup.cfg"]
PROTECTED += ["tox.ini", ".pytest.ini", "pytest.toml", "pytest.py"]
MOST_PROOFS, MOST_FIXES = 3, 2  # findings proved and bugs fixed, to keep a run short
made = {"sessions": [], "files": [], "agents": [], "environments": []}  # what clean-up removes
spent = {}  # cents of list cost, by step
findings, proofs, fixes = [], {}, {}

patch_file = DATA / "patches" / "postage_quote.patch"
header, _, rest = patch_file.read_text().partition("\n---\n")
title = re.search(r"^Subject: \[PATCH\] (.+)$", header, re.M).group(1)
PR_TEXT = title + "\n\n" + header.split(title, 1)[1].strip()
DIFF = rest[rest.index("diff --git") :]


def packed(with_patch):
    """The shop as a gzipped tar, before the pull request or after it."""
    with tempfile.TemporaryDirectory() as tmp:
        shop = Path(tmp) / "shop"
        shutil.copytree(DATA / "tinyshop", shop, ignore=shutil.ignore_patterns("__pycache__"))
        if with_patch:
            apply = ["git", "apply", str(patch_file.resolve())]  # our own demo patch
            subprocess.run(apply, cwd=shop, check=True)  # noqa: S603, S607
        data = BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as tar:
            tar.add(shop, arcname=".")
        return data.getvalue()


for paragraph in PR_TEXT.split("\n\n"):
    print(textwrap.fill(paragraph, 96), end="\n\n")
```


## **为每个会话使用同一个云端环境** {#one-cloud-environment-for-every-session}

![你的笔记本会在 Anthropic 云端创建代理会话，每个会话都在独立的沙盒中；每项证明则由一个单独的全新运行器会话执行。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/where.png)

环境是每个会话沙盒的模板。这里使用的是 `cloud` 环境，网络设为 `limited`，不允许访问任何主机，也不提供包管理器，因此沙盒中的代码无法连接外部主机。沙盒中有 Python、git 和 Playwright（含 Chromium），商店的页面测试会用到它们，但没有 pytest。因此，笔记本会在这里下载 pytest 的 wheel，然后通过 Files API 一次性上传这些 wheel、拉取请求中的代码、更改前的代码以及差异文件。每个会话只读挂载所需文件，挂载路径为 `/mnt/session/uploads/`。

环境的 `packages` 字段也可以安装 pytest。不过，这需要允许使用包管理器，从而使沙盒中的代码能够访问软件包注册表，所以我们会禁用包管理器。

```python
env = client.beta.environments.create(
    name="pr-review",
    config={
        "type": "cloud",
        "networking": {"type": "limited", "allowed_hosts": [], "allow_package_managers": False},
    },
)
made["environments"].append(env.id)


def upload(name, data):
    sent = client.beta.files.upload(file=(name, data, "application/octet-stream"))
    made["files"].append(sent.id)
    return {"type": "file", "file_id": sent.id, "mount_path": name}


def pytest_wheels():
    """pytest and what it needs, as pure-Python wheels for the sandbox's Python 3.11."""
    pip = [sys.executable, "-m", "pip"] if importlib.util.find_spec("pip") else ["uvx", "pip"]
    with tempfile.TemporaryDirectory() as tmp:
        wheels = ["pytest==9.2.0", "--only-binary=:all:", "--python-version", "3.11", "--dest", tmp]
        subprocess.run([*pip, "download", "-q", *wheels], check=True)  # noqa: S603
        data = BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as tar:
            tar.add(tmp, arcname=".")
        return data.getvalue()


CODE = {
    "wheels": upload("wheels.tar.gz", pytest_wheels()),
    "pr": upload("pr.tar.gz", packed(with_patch=True)),
    "base": upload("base.tar.gz", packed(with_patch=False)),
    "diff": upload("pr.diff", DIFF.encode()),
}
PYTEST = (
    "mkdir -p /tmp/wheels && tar -xzf /mnt/session/uploads/wheels.tar.gz -C /tmp/wheels"
    " && python -m pip install -q --no-index --find-links /tmp/wheels pytest"
)
UNPACK = (
    f"{PYTEST} && mkdir -p /tmp/pr /tmp/base && tar -xzf /mnt/session/uploads/pr.tar.gz -C /tmp/pr"
    " --no-same-owner && tar -xzf /mnt/session/uploads/base.tar.gz -C /tmp/base --no-same-owner"
)
print(f"One environment and {len(CODE)} files: {', '.join(CODE)}")
```


## **每个步骤使用一个代理** {#one-agent-for-each-step}

每个步骤都有自己的代理，因为会话启动后无法更改其代理的模型或计算力度。代理只拥有该步骤所需的内置工具：工具集初始时会关闭所有工具，服务器则根据 `auto` 权限策略判断每次调用。安全的调用会执行，有风险的调用会被拒绝，其余调用则需要征求许可。没有人会在旁边监看这次运行，所以我们的循环会拒绝所有需要征求许可的调用，除了由我们的代码编写的那条命令。

漏洞搜寻代理、验证代理和修复代理都通过自定义工具返回结果。会话会在工具调用处暂停，直到你的代码发送结果，因此你的代码会读取代理的答复，也会决定哪些结果算作证明或修复。两个小型辅助函数用于构建工具列表，`agent()` 则用于创建每个代理：

```python
def toolset(*names):
    """The built-in tools, all off but names, with each call judged by the server."""
    return {
        "type": "agent_toolset_20260401",
        "default_config": {"enabled": False, "permission_policy": {"type": "auto"}},
        "configs": [{"name": name, "enabled": True} for name in names],
    }


def custom(name, description, **fields):
    """A tool that your code answers. Every field is required."""
    schema = {"type": "object", "properties": fields, "required": list(fields)}
    return {"type": "custom", "name": name, "description": description, "input_schema": schema}


def agent(name, model, effort, system, tools):
    made_agent = client.beta.agents.create(
        name=name,
        model={"id": model, "effort": effort},
        system=system,
        tools=tools,
        # Tells Anthropic which cookbook this agent came from. Safe to remove.
        metadata={"anthropic_cookbook": "claude-cookbooks/cma-review-pull-requests"},
    )
    made["agents"].append(made_agent.id)
    return made_agent


TEXT = {"type": "string"}
FINDING = {
    "type": "object",
    "properties": {
        "headline": TEXT,
        "file": TEXT,
        "line": {"type": "integer"},
        "evidence": TEXT,
        "stance": {"enum": ["found", "unsure"]},
    },
    "required": ["headline", "file", "line", "evidence", "stance"],
}
```


漏洞搜寻代理和验证代理会读取并运行代码，并分别通过各自的自定义工具返回结果。修复代理还可以编辑代码。运行器是第四个代理：它只运行一份由我们的代码编写的脚本，不做其他事情。挂载文件的会话需要 `read` 工具，所以运行器也拥有该工具。

```python
finder = agent(
    "bug-hunting-agent",
    SONNET,
    "high",
    PROMPTS["find"],
    [
        toolset("read", "grep", "glob", "bash", "write"),
        custom(
            "report_findings",
            "Hand your findings to our code.",
            items={"type": "array", "items": FINDING},
        ),
    ],
)
verifier = agent(
    "verifier",
    SONNET,
    "medium",
    PROMPTS["prove"],
    [
        toolset("read", "grep", "glob", "bash", "write"),
        custom(
            "run_proof",
            "Our code runs this test twice on each version and says if it proves the finding.",
            ref=TEXT,
            kind={"enum": ["regression", "new_code", "promise"]},
            test={"type": "string", "description": "The whole pytest file."},
            promise={"type": "string", "description": "The promise, word for word, or empty."},
        ),
    ],
)
patcher = agent(
    "patcher",
    SONNET,
    "high",
    PROMPTS["patch"],
    [
        toolset("read", "grep", "glob", "bash", "write", "edit"),
        custom(
            "check_fix",
            "Our code applies your patch file in a fresh sandbox and checks it.",
            verdict={"enum": ["fixed", "not_a_bug", "stuck"]},
            summary=TEXT,
            what_changed=TEXT,
            not_checked=TEXT,
            patch_file={"type": "string", "description": "Its name in /mnt/session/outputs/."},
        ),
    ],
)
runner = agent(
    "runner",
    HAIKU,
    "low",
    "You run one shell command for a test harness. Run the command in the message exactly as"
    " given, once, with your bash tool, then stop. Run nothing else, and fix or explain nothing.",
    [toolset("bash", "read")],
)
```


## **跟踪会话** {#follow-a-session}

![笔记本的循环会读取会话事件、响应使会话暂停的自定义工具调用，在预算或时间用尽时停止会话，并始终进行清理。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/stream.png)

每个会话都有预算，预算用完时会以 `budget_reached` 状态停止。`start()` 会创建一个挂载了我们文件的会话；`finish()` 会删除会话，如果会话仍在运行则先中断它，然后统计已消耗的资源。

```python
class Stopped(Exception):
    """A session stopped before its turn ended: its budget, the clock, an error or the stream."""


def start(step, who, dollars, files=("wheels", "pr", "base", "diff"), extra=()):
    session = client.beta.sessions.create(
        agent={"type": "agent", "id": who.id, "version": who.version},
        environment_id=env.id,
        resources=[CODE[name] for name in files] + list(extra),
        budget={
            "type": "limit",
            "max_list_cost": {"currency": "USD", "amount": str(round(dollars * 100))},
        },
        title=f"pr-review {step}",
    )
    made["sessions"].append(session.id)
    return session.id


def finish(step, session_id):
    """Deletes a session, after an interrupt if it still runs, and counts what it spent."""
    for attempt in range(10):
        try:
            session = client.beta.sessions.retrieve(session_id)
            client.beta.sessions.delete(session_id)
        except anthropic.NotFoundError:  # already gone
            made["sessions"].remove(session_id)
            return
        except anthropic.APIStatusError:  # a running session can't be deleted
            if attempt == 0:
                try:
                    client.beta.sessions.events.send(
                        session_id, events=[{"type": "user.interrupt"}]
                    )
                except anthropic.APIError:
                    pass
            time.sleep(3)
            continue
        cost = session.usage.list_cost if session.usage else None
        spent.setdefault(step, []).append(int(cost.amount) if cost else 0)
        made["sessions"].remove(session_id)
        return
    print(f"A {step} session still runs; the clean-up cell tries it again.")
```


有两种调用会等待你的代码响应：自定义工具调用，以及服务器暂停等待人工处理的调用。`reply()` 会响应这两种调用。它只允许执行由我们的代码编写的那条命令；其他暂停等待处理的调用一律拒绝。如果工具执行失败或收到错误输入，就会返回错误信息，因此一次错误调用不会终止整个运行。

```python
def reply(session_id, event, tools, late, allow=None):
    """Answers a custom tool call, or a call the server holds for a person: it allows only the
    call our code wrote (allow), and denies any other."""
    if event.type == "agent.tool_use" and (event.name, event.input) == allow:
        answer = {"type": "user.tool_confirmation", "tool_use_id": event.id, "result": "allow"}
    elif event.type == "agent.tool_use":
        answer = {"type": "user.tool_confirmation", "tool_use_id": event.id, "result": "deny"}
        answer["deny_message"] = (
            "Nobody is watching this run, so a call that needs a person is denied."
        )
    else:
        try:
            said, failed = tools[event.name](**event.input), False
        except (KeyError, TypeError, ValueError, anthropic.APIError) as problem:
            said, failed = f"Our code could not take this call: {problem!r}", True
        answer = {
            "type": "user.custom_tool_result",
            "custom_tool_use_id": event.id,
            "is_error": failed,
        }
        answer["content"] = [{"type": "text", "text": said}]
    if late.is_set():  # time is up: an answer now would wake the session again
        raise Stopped("its time ran out")
    try:
        client.beta.sessions.events.send(session_id, events=[answer])
    except anthropic.APIStatusError as problem:
        raise Stopped(f"our answer was refused: {problem.message}") from problem
```


`drive()` 会发送一条消息，并持续跟踪会话，直到该轮结束。步骤时间到时，计时器会发送 `user.interrupt`，循环随后会抛出 `Stopped`。时间到后不会再发送任何答复，因为答复会再次唤醒会话。如果中断丢失，会话预算仍会让它停止。如果事件流断开，循环会按照文档所示最多重新连接三次：读取会话历史，处理错过的事件，然后通过新的事件流继续运行。如果服务报告 `session.error`，`Stopped` 会携带其消息。

```python
def drive(session_id, text, tools, minutes, allow=None):
    """Sends one message, then follows the session until its turn ends."""
    late, seen, held, errors = threading.Event(), set(), {}, []

    def stopped(why):  # carries the service's newest error, if it sent one
        return Stopped(f"{why}: {errors[-1]}" if errors else why)

    def time_up():
        late.set()
        client.beta.sessions.events.send(session_id, events=[{"type": "user.interrupt"}])

    clock = threading.Timer(minutes * 60, time_up)
    clock.start()
    try:
        for attempt in range(4):  # the first stream, then up to three reconnects
            try:
                with client.beta.sessions.events.stream(
                    session_id, timeout=minutes * 60 + 60
                ) as stream:
                    history = list(client.beta.sessions.events.list(session_id))
                    asked = [n for n, e in enumerate(history) if e.type == "user.message"]
                    if not asked:  # the first time: send the message
                        seen |= {e.id for e in history}
                        message = {
                            "type": "user.message",
                            "content": [{"type": "text", "text": text}],
                        }
                        client.beta.sessions.events.send(session_id, events=[message])
                    for event in itertools.chain(history[asked[-1] + 1 :] if asked else [], stream):
                        if event.id in seen:
                            continue
                        if event.type == "agent.custom_tool_use":
                            reply(session_id, event, tools, late)
                        elif event.type == "agent.tool_use" and event.evaluated_permission == "ask":
                            held[event.id] = event  # denied once the session waits on it
                        elif event.type == "session.error":
                            errors.append(event.error.message if event.error else "unknown error")
                        elif event.type == "session.status_terminated":
                            raise stopped(
                                "its time ran out" if late.is_set() else "the session ended"
                            )
                        elif event.type == "session.status_idle":
                            why = event.stop_reason.type
                            if why == "requires_action":
                                for waiting in event.stop_reason.event_ids:
                                    if waiting in held:
                                        reply(session_id, held.pop(waiting), tools, late, allow)
                            elif late.is_set():
                                raise stopped("its time ran out")
                            elif why == "end_turn":
                                return
                            else:
                                raise stopped(why)
                        seen.add(event.id)  # only once acted on, so a failed answer is retried
            except (anthropic.APIError, httpx2.TransportError) as problem:
                if late.is_set() or attempt == 3:
                    raise stopped(
                        f"its time ran out or the stream failed: {problem!r}"
                    ) from problem
        raise stopped("its time ran out" if late.is_set() else "the stream kept ending")
    finally:
        clock.cancel()
```


## **查找漏洞** {#finding-the-bugs}

![笔记本会在 Anthropic 云端启动一个会话，漏洞搜寻代理在沙盒中工作，并通过自定义工具报告发现。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/find.png)

**原因。** 漏洞经常漏网，是因为漏洞搜寻代理根本没有报告出来。为了发现更多漏洞，它会同时运行旧代码和新代码，并报告任何看起来不对劲的情况。下一步会通过失败测试来证明哪些漏洞确实存在。

本笔记本会在 Sonnet 上运行一个漏洞搜寻代理。完整应用可以把大型改动交给多个代理，每个代理从不同位置开始检查。

**提示词。** 漏洞搜寻代理的提示词：

```python
print(PROMPTS["find"])
```


**代码。** 代理会收到拉取请求的文本和差异，并获得一个包含两个版本代码的副本及其 shell。它通过 `report_findings` 返回发现，我们的代码会将这些发现编号为 F1、F2 等。如果会话在报告任何发现之前停止，单元格就会根据服务消息抛出错误，避免让失败的运行看起来像是一个干净的拉取请求：

```python
def find():
    found = []

    def report_findings(items):
        found[:] = [item | {"ref": f"F{n}"} for n, item in enumerate(items, 1)]
        return "Received as " + ", ".join(f["ref"] for f in found) + ". Your review is done."

    session_id = start("find", finder, dollars=1.00)
    try:
        drive(
            session_id,
            f"{PR_TEXT}\n\nThe diff is /mnt/session/uploads/pr.diff. First run: {UNPACK}\n"
            "The pull request's code is then in /tmp/pr and the code from before it in /tmp/base."
            " Your own folder is /tmp/notes. Report with report_findings.",
            {"report_findings": report_findings},
            minutes=10,
        )
    except Stopped as stop:
        problem = stop
    else:
        problem = None
    finally:
        finish("find", session_id)
    if problem and not found:
        raise Stopped(
            f"The bug hunting agent stopped with no findings ({problem})."
            " Run the clean-up cell at the end, then try again."
        ) from problem
    if problem:
        print("finding stopped:", problem)
    return found


findings = find()
for f in findings:
    print(textwrap.fill(f"{f['ref']} ({f['stance']}) {f['file']}:{f['line']} {f['headline']}", 96))
```


在我们的运行中，漏洞搜寻代理报告了三个发现。F1 是我们埋下的漏洞：页面会把勾选的处理选项框作为一个字符串发送，因此只要勾选了任意选项，报价就会失败。你的运行结果可能不同。

## **证明每个漏洞** {#prove-each-bug}

![证明的类型，以及各类测试运行必须失败或通过的情况。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/kinds.png)

**原因。** 在有东西证明之前，发现只是一种说法。验证代理会编写一个测试：由于漏洞存在，该测试在拉取请求的代码上失败，在更改前的代码上通过。不过，代理不能给自己的工作打分。我们的代码会在两个版本上运行测试，并依据代码中的规则判断漏洞是否得到证明。

有时，漏洞出现在全新的代码中，因此没有旧版本可供比较。这种情况下，验证代理会添加一个对照测试，使用普通输入，并且必须在拉取请求的代码上通过。这样可以证明代码在正常情况下有效，只在存在漏洞的情况下出错。对照测试必须检查实际内容，而且必须在旧代码上失败，这表明它确实触及了新代码。

有时，拉取请求承诺的行为在旧代码中本来就有问题，因此测试在两个版本上都会失败。这种情况下，验证代理必须逐字引用该承诺，并添加一个能够通过的对照测试。

我们会在两个版本上分别运行每项证明两次；如果结果不一致，就不能认为该发现已得到证明。即便如此，证明也只能表明代码的行为符合该发现的描述。在完整应用中，接下来会由另一个代理——质疑者——判断这是否是值得修复的漏洞。

为缩短运行时间，本笔记本最多证明三个发现，并最多修复两个。

**规则。** 以下是证明规则、代码读取 pytest 最后一行输出的方式，以及打印每次运行结果的脚本行：

```python
def count(output, code=None):
    """pytest's closing line, such as "1 failed, 1 passed in 0.4s", as counts. code: pytest's exit
    code, which must agree with the line, since the code under test can print a line of its own."""
    tally = {"failed": 0, "passed": 0, "errors": 0, "skipped": 0}
    lines = [ln for ln in output.strip().splitlines() if re.search(r" in [\d.]+s", ln)]
    for n, word in re.findall(r"(\d+) (failed|passed|errors?|skipped)", lines[-1] if lines else ""):
        tally["errors" if word.startswith("error") else word] += int(n)
    if not lines:
        tally["errors"] = 1  # no closing line: pytest did not run to the end
    elif code is not None and (code == 0) != (tally["failed"] + tally["errors"] == 0):
        tally["errors"] += 1  # the exit code and the line disagree
    return tally


def proof_rule(head_runs, base_runs, kind, promise="", pr_text=""):
    """Our code decides a proof from two runs of the test file on each version."""
    for side, runs in (("the pull request", head_runs), ("the old code", base_runs)):
        if runs[0] != runs[1]:
            return False, f"its two runs on {side} differ"
    head, base = head_runs[0], base_runs[0]
    if head["errors"] or head["skipped"] or not head["failed"]:
        return False, "it does not fail cleanly on the pull request"
    if kind == "regression":
        if base["failed"] or base["errors"] or base["skipped"] or not base["passed"]:
            return False, "it does not pass on the old code"
        return True, "fails on the pull request and passes on the old code"
    if not head["passed"]:
        return False, "its control does not pass on the pull request"
    if kind == "new_code":
        if base["passed"] or base["skipped"] or not (base["failed"] or base["errors"]):
            return False, "its control passes on the old code, so it never reaches the new code"
        return True, "fails on the new code, and its control passes"
    if kind == "promise":
        if len(promise) < 20 or promise not in pr_text:
            return False, "its promise is not quoted word for word from the pull request"
        if not base["failed"]:
            return False, "it passes on the old code, so it is a regression, not a broken promise"
        return True, "fails on both versions against a quoted promise, and its control passes"
    return False, f"unknown kind {kind!r}"


def pytest_run(name, args):
    """Script lines that print "=== name", pytest's last lines, then its exit code."""
    return (
        f"echo '=== {name}'\n{TEST} {args} > /tmp/out.txt 2>&1; code=$?\n"
        'tail -n 15 /tmp/out.txt\necho "exit=$code"\n'
    )


def tally(text):
    """pytest's counts from one run, held against the exit code our script printed last."""
    codes = re.findall(r"^exit=(\d+)$", text, re.M)
    return count(text, int(codes[-1]) if codes else None)


def unpacked(version):
    unpack = f"tar -xzf /mnt/session/uploads/{version}.tar.gz --no-same-owner"
    return f"set -u\n{PYTEST}\nmkdir -p /tmp/code && cd /tmp/code && {unpack}\n"
```


![验证代理将测试交给笔记本，笔记本在全新的运行器会话中执行测试、应用证明规则并返回判定结果。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/proof.png)

验证代理会将每个测试交给 `run_proof` 这个自定义工具。编写测试的代理不能同时运行测试，否则它可以随意报告结果。因此，`run_once` 会为每个版本分别在运行器代理上启动一个全新会话，并排运行；每个会话只挂载一个版本、测试和我们的脚本，且均为只读。运行器会收到一条消息，其中展示我们的脚本并说明脚本由我们编写。只有当会话的首次调用是由我们的代码编写、获准执行且返回了结果的那条命令时，这次运行才计入结果。如果首次调用是其他命令，或没有返回结果，就会启动一个全新会话再试一次。如果服务器拒绝了我们的命令，步骤就会停止并说明原因。我们的脚本会打印每次运行的末尾几行以及 pytest 的退出代码，而 `tally()` 会对照这两项结果。

```python
def run_once(step, script, files):
    """Runs our script in a fresh sandbox and returns what it printed. The run counts when the
    session's first call is our command, allowed, and returns a result."""
    command = "bash /mnt/session/uploads/run.sh"
    text = (
        "This is our test harness's own script. It runs the tests on a throwaway copy of the code"
        f" in this sandbox:\n\n{script}\n\nRun this exact command once with your bash tool:"
        f"\n\n{command}"
    )
    try:
        mounts = files + [upload("run.sh", script.encode())]
        for _ in range(2):  # one more fresh session if the first call is not ours or gets no result
            session_id = start(step, runner, dollars=0.10, files=(), extra=mounts)
            try:
                drive(session_id, text, {}, 8, allow=("bash", {"command": command}))
                events = list(client.beta.sessions.events.list(session_id))
            finally:
                finish(step, session_id)
            calls = [e for e in events if e.type.endswith("tool_use")]
            if not calls or (calls[0].name, calls[0].input) != ("bash", {"command": command}):
                continue
            first = calls[0]
            if first.evaluated_permission == "deny":
                judged = getattr(first.evaluation, "evaluated_permission", None)
                why = getattr(judged, "reason_code", "no reason given")
                raise Stopped(f"the server denied our command: {why}")
            out = [e for e in events if e.type == "agent.tool_result" and e.tool_use_id == first.id]
            if not out:
                continue
            said = "".join(b.text for b in (out[0].content or []) if b.type == "text")
            if not (out[0].is_error and said.startswith("Permission to use")):
                return said  # a later call can't change a result already returned
    except anthropic.APIError as problem:
        raise Stopped(f"the runner's session failed: {problem!r}") from problem
    raise Stopped("the runner did not run our one command, twice")


def sections(output):
    """What our script printed under each "=== name" line, by name."""
    parts = re.split(r"^=== (\w+)$", output, flags=re.M)
    found = {}
    for name, text in zip(parts[1::2], parts[2::2], strict=True):
        found.setdefault(name, []).append(text)
    return found


def both_versions(test_file):
    script = {
        v: unpacked(v)
        + "cp /mnt/session/uploads/proof.py tests/test_proof.py\n"
        + pytest_run("run", "tests/test_proof.py") * 2
        for v in ("pr", "base")
    }
    with ThreadPoolExecutor(2) as pool:  # one sandbox for each version, side by side
        runs = {
            v: pool.submit(run_once, "prove", s, [CODE["wheels"], CODE[v], test_file])
            for v, s in script.items()
        }
        return {
            v: [tally(text) for text in sections(r.result()).get("run", [])]
            for v, r in runs.items()
        }
```


**提示词。** 验证代理的提示词：

```python
print(PROMPTS["prove"])
```


**代码。** `run_proof` 会同时在两个版本上运行测试，并由证明规则作出判断。验证代理可以针对每个发现提交两次测试。

```python
def prove(findings):
    proofs, tries = {}, {}
    if not findings:
        return proofs

    def run_proof(ref, kind, test, promise):
        if ref not in {f["ref"] for f in findings}:
            return f"There is no finding {ref}."
        if ref not in tries and len(tries) >= MOST_PROOFS:
            return f"{MOST_PROOFS} findings are already being proved."
        tries[ref] = tries.get(ref, 0) + 1
        if tries[ref] > 2:
            return f"{ref}: no more tries."
        try:
            runs = both_versions(upload("proof.py", test.encode()))
            if len(runs["pr"]) != 2 or len(runs["base"]) != 2:
                raise Stopped("not every run finished")
            ok, why = proof_rule(runs["pr"], runs["base"], kind, promise, PR_TEXT + "\n" + DIFF)
        except Stopped as problem:
            ok, why = False, f"our run did not count ({problem})"
        proofs[ref] = {"proven": ok, "why": why, "kind": kind, "test": test}
        return f"{ref}: {'proven' if ok else 'not proven'}, because {why}."

    session_id = start("prove", verifier, dollars=1.50)
    try:
        drive(
            session_id,
            f"{PR_TEXT}\n\nThe diff is /mnt/session/uploads/pr.diff. First run: {UNPACK}\n"
            "The pull request's code is then in /tmp/pr and the code from before in /tmp/base."
            " Your own folder is /tmp/proofs.\n"
            f"Run a test from a checkout's root with: {TEST} PATH\n"
            f"Prove the {MOST_PROOFS} findings that would harm users most, one run_proof call"
            " each, or say why fewer.\n\n"
            "The findings:\n" + json.dumps(findings, indent=1),
            {"run_proof": run_proof},
            minutes=12,
        )
    except Stopped as stop:
        print("proving stopped:", stop)
    finally:
        finish("prove", session_id)
    return proofs


proofs = prove(findings)
for ref, p in proofs.items():
    print(textwrap.fill(f"{ref} {'proven' if p['proven'] else 'not proven'}: {p['why']}", 96))
print("\nThe first proof that held, as the verifier wrote it:\n")
print(next((p["test"] for p in proofs.values() if p["proven"]), "None."))
```


在我们的运行中，F1 得到了证明。F2 没有得到证明，因为服务器将运行器的命令以高风险为由拒绝了，所以这次运行不计入结果。F3 没有进行测试。

## **修复代码** {#fixing-the-code}

![修复代理将补丁交给笔记本，笔记本在全新的运行器会话中检查补丁、应用修复规则并返回判定结果。](https://github.com/anthropics/claude-cookbooks/raw/main/managed_agents/example_data/pr_review/images/fix.png)

**原因。** 每个已证明的漏洞都会分配一个独立的修复代理，并在各自的代码副本中工作。通过失败测试最简单的办法就是改测试，因此我们不允许这样做。修复规则会拒绝对测试、fixture 或 CI 文件的任何编辑，这意味着修复代理必须修改实际代码。在完整应用中，还有一个 hook 会阻止这些编辑。

修复规则不会只听修复代理的一面之词。它是一个简单的逻辑门，会检查变更内容并自行重新运行测试。只有通过以下四项检查，修复才算成功：

- 证明漏洞的测试现在通过了
- 修复没有导致其他测试失败
- 没有改动任何受保护文件
- 补丁确实做出了修改

接下来，你的团队只需审查并接受修复。在完整应用中，差异范围内的小型修复会显示为建议提交。如果某项修复超出了这个范围，它们就会一起放入一个堆叠式拉取请求中。

**规则和检查。** 修复代理会将每次尝试的补丁写入 `/mnt/session/outputs/` 中的新文件，我们的代码再通过 Files API 下载该文件。一个全新的运行器会话会使用 `git apply --index` 应用补丁，在运行任何测试之前列出受影响的文件，然后运行测试。脚本打印的输出中，这些环节都必须恰好出现一次，否则该次运行不计入结果。

```python
def fix_rule(proof_run, suite_run, suite_before, changed_files, protected):
    """A fix stands only if it passes all four checks, run by our code."""
    if (
        proof_run["failed"]
        or proof_run["errors"]
        or proof_run["skipped"]
        or not proof_run["passed"]
    ):
        return False, "the test that proved the bug still fails"
    broke = (
        suite_run["failed"] + suite_run["errors"] > suite_before["failed"] + suite_before["errors"]
    )
    if broke or not suite_run["passed"] or suite_run["passed"] < suite_before["passed"]:
        return False, "it breaks other tests"
    if touched := [f for f in changed_files if any(fnmatch(f, p) for p in protected)]:
        return False, f"it edits protected files: {', '.join(touched)}"
    if not changed_files:
        return False, "the patch changes nothing"
    return True, "passes all four checks"


def patch_from(session_id, name):
    """The file the patcher wrote to /mnt/session/outputs/, once it is listed, or None."""
    for _ in range(10):  # an output is listed a few seconds after it is written
        for f in client.beta.files.list(scope_id=session_id, betas=["managed-agents-2026-04-01"]):
            if Path(f.filename).name == Path(name).name:
                return client.beta.files.download(f.id).read()
        time.sleep(3)
    return None


def check(patch, test_file, before):
    """Runs the fix rule on one patch, from one runner session."""
    script = (
        unpacked("pr") + "git init -q && git add -A && git -c user.name=crew"
        " -c user.email=crew@example.com commit -qm pr\n"
        "echo '=== applied'\ngit apply --index /mnt/session/uploads/fix.patch && echo yes\n"
        "echo '=== changed'\ngit diff --cached --name-only --no-renames\n"
        "cp /mnt/session/uploads/proof.py tests/test_proof.py\n"
        + pytest_run("proof", "tests/test_proof.py")
        + pytest_run("suite", "--ignore=tests/test_proof.py")
    )
    files = [CODE["wheels"], CODE["pr"], test_file, upload("fix.patch", patch)]
    got = sections(run_once("fix", script, files))
    if any(len(got.get(part, [])) != 1 for part in ("applied", "changed", "proof", "suite")):
        raise Stopped("the script's output was not what it prints")
    if got["applied"][0].strip() != "yes":
        raise Stopped("the patch does not apply")
    changed = got["changed"][0].strip().splitlines()
    return fix_rule(tally(got["proof"][0]), tally(got["suite"][0]), before, changed, PROTECTED)
```


**提示词。** 修复代理的提示词：

```python
print(PROMPTS["patch"])
```


**代码。** 每个已证明的漏洞都会运行一个修复代理会话。每个修复代理可以要求进行两次检查。修复代理工作期间，商店自身的测试会在拉取请求的代码上运行一次，以便规则识别哪些是新出现的失败，哪些是原有失败。

```python
def fix_one(ref, proof, before, fixes):
    """One patcher session for one proven bug."""
    test_file = upload("proof.py", proof["test"].encode())
    session_id = start("fix", patcher, dollars=1.00, extra=[test_file])
    tries = []

    def check_fix(verdict, summary, what_changed, not_checked, patch_file):
        if verdict != "fixed":
            fixes[ref] = {"stands": False, "why": f"the patcher answered {verdict}: {summary}"}
            return "Noted."
        if len(tries) == 2:
            return "No more checks."
        patch = patch_from(session_id, patch_file)
        if not patch:
            return f"No {patch_file} in /mnt/session/outputs/ yet. Write it, then call again."
        tries.append(patch_file)  # only a check that runs counts
        try:
            ok, why = check(patch, test_file, tally(sections(before.result())["suite"][0]))
        except (Stopped, KeyError) as problem:
            ok, why = False, f"our run did not count ({problem})"
        fixes[ref] = {
            "stands": ok,
            "why": why,
            "patch": patch.decode(),
            "what_changed": what_changed,
        }
        return f"{'The fix stands' if ok else 'The fix does not stand'}: {why}."

    try:
        drive(
            session_id,
            f"{PR_TEXT}\n\nFirst run: {UNPACK} && cd /tmp/pr && git init -q && git add -A"
            " && git -c user.name=crew -c user.email=crew@example.com commit -qm pr\n"
            "Your copy is /tmp/pr and the code from before is /tmp/base. The failing test is"
            " /mnt/session/uploads/proof.py; copy it into tests/ to run it, and remove it before"
            f" you hand over. Run tests with: {TEST} PATH\nWhen you are done, run git diff >"
            " /mnt/session/outputs/fix-1.patch in /tmp/pr and call check_fix with that name. If"
            " the fix does not stand, you may try once more, as fix-2.patch.\n\nThe bug report:\n"
            + json.dumps(next(f for f in findings if f["ref"] == ref), indent=1)
            + f"\n\nIts test:\n{proof['test']}",
            {"check_fix": check_fix},
            minutes=10,
        )
    except Stopped as stop:
        fixes.setdefault(ref, {"stands": False, "why": f"fixing stopped: {stop}"})
    finally:
        finish("fix", session_id)
        fixes.setdefault(ref, {"stands": False, "why": "the patcher handed over no patch"})


proven = [(r, p) for r, p in proofs.items() if p["proven"]][:MOST_FIXES]
with ThreadPoolExecutor(1) as pool:
    suite = unpacked("pr") + pytest_run("suite", "--ignore=tests/test_proof.py")
    before = pool.submit(run_once, "fix", suite, [CODE["wheels"], CODE["pr"]]) if proven else None
    for ref, proof in proven:
        fix_one(ref, proof, before, fixes)
for ref, f in fixes.items():
    print(textwrap.fill(f"{ref}: {'stands' if f['stands'] else 'does not stand'}, {f['why']}", 96))
    print(f.get("patch", ""))
```


F1 的修复通过了全部四项检查。它的补丁只修改了页面，现在会把勾选的选项框作为列表发送。

## **清理并报告** {#clean-up-and-report}

每个步骤结束时都会删除会话，即使发生错误也不例外。下一个单元格会删除上传的文件，并停用代理和环境。如果某个单元格运行到一半失败了，也可以直接运行它：`made` 会列出笔记本创建的内容，每个项目删除后都会从列表中移除。随后，它会报告本次运行发现、证明和修复的内容，以及各步骤的列表成本。

```python
for session_id in list(made["sessions"]):
    finish("clean up", session_id)
for kind, remove in (
    ("files", client.beta.files.delete),
    ("agents", client.beta.agents.archive),
    ("environments", client.beta.environments.archive),
):
    for item in list(made[kind]):
        remove(item)
        made[kind].remove(item)
print("Left:", {kind: len(items) for kind, items in made.items() if items} or "nothing", "\n")

for f in findings:  # past MOST_PROOFS or MOST_FIXES, a finding is not tried
    proof, mend = proofs.get(f["ref"]), fixes.get(f["ref"])
    proved = "not tried" if proof is None else "proven" if proof["proven"] else "not proven"
    fixed = (
        ""
        if not (proof and proof["proven"])
        else "not tried"
        if mend is None
        else ("fixed" if mend["stands"] else "not fixed")
    )
    print(
        textwrap.fill(
            f"{f['ref']:4}{proved:12}{fixed:11}{f['headline']}", 96, subsequent_indent=" " * 27
        )
    )
print("List cost:", {step: f"${sum(c) / 100:.2f}" for step, c in spent.items()})
print(f"Total ${sum(map(sum, spent.values())) / 100:.2f}")
```


本次运行的列表成本为 $0.26。

## **回顾** {#recap}

- 所有会话都使用一个云端环境，代码通过 Files API 挂载，每个代理只拥有其步骤所需的工具。
- 我们的循环跟踪每个会话的事件、响应自定义工具调用，并在会话预算用完或时间到时停止会话。
- 是否构成证明或修复由我们的代码而非代理决定；依据是测试在全新沙盒中的运行结果，而测试作者无法触碰这些沙盒。

## **完整应用还增加了什么** {#what-the-full-app-adds}

本笔记本负责发现、证明和修复漏洞。[完整应用](https://github.com/anthropics/claude-quickstarts/tree/main/pr-review-crew)还增加了一个为每个已证明漏洞评分的质疑者、一个尝试推翻每项修复的审查者、用于设置审批人数的分诊流程、一条拉取请求评论，以及一个 GitHub Actions 工作流。它可以在 Agent SDK 或 Managed Agents 上运行。

## **限制** {#limits}

拉取请求中的代码只会在云端沙盒中运行，网络受到限制且不允许访问任何主机；哪些问题得到证明、哪些修改算作修复，由我们的规则而非代理决定。每项测试和修复都在全新的沙盒中运行，其作者无法触碰该沙盒。不过，测试仍在 pytest 中运行，因此可能篡改 pytest 报告的内容，所以需要有人阅读每项测试和修复。在 `auto` 策略下，服务器可能会以高风险为由拒绝运行器的命令。这次运行不计入结果；相关发现会显示为未得到证明，尽管它实际上从未经过测试；验证代理或修复代理仍可再尝试一次。

每项修复都以一项能够展现问题的测试为起点，因此团队永远不必只听代理的一面之词。测试无法展现的漏洞不会得到修复，而且任何一次运行都无法发现所有漏洞。有人需要阅读每项修复，并最终判断该漏洞是否真实存在。

## **后续步骤** {#next-steps}

在你自己的仓库中试用。用拉取请求的 head 和 base 提交构建 `pr.tar.gz` 和 `base.tar.gz`，替代 `packed()`，并根据该拉取请求设置 `PR_TEXT` 和 `DIFF`。将 `TEST` 设置为你的 pytest 命令，并列出受保护路径。沙盒无法下载软件包，因此请将项目的测试依赖项作为 Linux wheel 添加到 `pytest_wheels()` 中；对于任何编译型软件包也请使用 wheel；或者允许使用包管理器，并使用环境的 `packages` 字段。

会话还可以通过 `github_repository` 资源直接从 GitHub 挂载仓库。该资源需要提供仓库 URL、挂载路径、令牌，以及要检出的分支或提交。这样代理就能读取该路径下的代码，而运行器脚本则会复制代码，而不是解包 tar 文件。

[使用 Claude Agent SDK 打通代码审查瓶颈](/docs/claude-agent-sdk/claude-agent-sdk-pr-review-crew-pr-review-crew/)会在你自己的进程中运行相同步骤。若要深入了解，请参阅 Managed Agents 关于[工具](https://platform.claude.com/docs/en/managed-agents/tools)、[权限策略](https://platform.claude.com/docs/en/managed-agents/permission-policies)、[预算](https://platform.claude.com/docs/en/managed-agents/budgets)以及[事件和流式传输](https://platform.claude.com/docs/en/managed-agents/events-and-streaming)的指南。
