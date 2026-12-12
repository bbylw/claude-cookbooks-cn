---
title: '使用 Claude Agent SDK 打通代码审查瓶颈'
description: ''
lastUpdated: 2026-11-21
sidebar:
  order: 11
---

![三个代理在演示拉取请求中锁定同一个缺陷。](https://github.com/anthropics/claude-cookbooks/raw/main/claude_agent_sdk/pr_review_crew/images/banner.png)

如今，代理从头到尾编写了我们的大部分代码，瓶颈也因此转移到了审查环节。包括我们在内的许多团队，现在需要审查的代码比审查人员能处理的更多。代码终于能够以高速度和高质量产出，但如果审查仍然完全依赖人工，我们就会把最稀缺的资源——注意力——花在代理最能帮上忙的环节。人的注意力从一开始就是编码中的瓶颈，我们不应该在审查环节重新制造这个瓶颈。

编码代理写代码的速度，比人阅读代码的速度快。截至 2026 年 5 月，[合并到 Anthropic 代码库中的代码，超过 80% 由 Claude 编写](https://www.anthropic.com/institute/recursive-self-improvement)。如果审查跟不上这个速度，“人工审查就会成为 AI 开发的瓶颈”。代理为软件开发生命周期（SDLC）带来了速度和产量，审查也需要代理助力。

## **为每个拉取请求配备一支审查团队** {#a-review-team-for-each-pull-request}

这个方案会为每个准备好审查的拉取请求安排一组 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) 代理。这支团队会查找缺陷、证明每个缺陷确实存在、编写正确的修复方案、尝试找出修复方案的问题，并为代码所有者留下一条评论。

本笔记本会在一个演示拉取请求上构建前三个阶段：查找、证明和修复，每个阶段各用一个代理。[claude-quickstarts 中的完整应用](https://github.com/anthropics/claude-quickstarts/tree/main/pr-review-crew)还增加了其余环节：质疑者、对每项修复的审查、再次尝试、风险评级和评论。

![一个拉取请求依次经过查找、证明、修复和批准。](https://github.com/anthropics/claude-cookbooks/raw/main/claude_agent_sdk/pr_review_crew/images/process.png)

## **如何打通代码审查瓶颈** {#how-this-unblocks-code-review}

如今，拉取请求要等待审查人员处理；审查人员随后查找缺陷、留下评论，再等待作者修复。有了这套方案，首轮审查只需几分钟。每个缺陷都会附带一个失败测试和一项修复，因此审查人员打开拉取请求之前，作者就可以先接受这些修复。

审查人员一开始就能看到风险评级和每项修复的证明，因此可以把更多时间用于设计和意图审查。

人们也可以把时间用在真正有风险的地方。关键领域需要更多批准者，普通改动需要更少批准者，低风险改动则可以不经批准直接合并。

以下是完整应用中各阶段的工作方式。

**查找。** 缺陷搜寻代理会阅读改动、分别运行新旧代码，并报告看起来有问题的地方。对于大型改动，可以安排多个代理并行搜寻。

**证明。** 每个发现都需要一个能显示该缺陷的测试，并由我们的代码运行该测试。随后，一个全新的质疑者会评估维护者是否会认为这是值得修复的缺陷。

**修复。** 对于评分足够高的缺陷，修复代理会逐一编写修复方案，我们的代码会重新运行项目测试。随后，审查代理会尝试找出每项修复的问题；未通过的修复还可以再试一次。

**批准。** 普通代码逻辑和一个小模型会评估改动的风险，并设定所需的批准人数。任何内容合并之前，都由人工阅读并接受每项修复。

## **适用场景** {#when-to-use-this}

如果你希望完全掌控代码审查流程，可以使用这个方案。你可以管理提示词、每个步骤和支出上限，并根据团队的代码审查方式调整任何步骤。它使用你的 API 密钥，可在笔记本或任何 Python 进程中运行。它适用于使用 pytest 测试的 Python 项目，以及你信任所有有权推送分支的人员的代码库。

代价是你需要自行运行和维护它，包括工作流、沙箱和 API 密钥。如果你不想承担这些工作，可以先试试 Anthropic 的其他现成产品：

- **[Claude Ship](https://code.claude.com/docs/en/claude-ship)**：如果你希望在团队范围内进行审查，又不想自己构建工具。托管代理会审查 GitHub 拉取请求、修复检查失败、合并冲突和审查评论，并在策略允许的情况下批准。
- **[`/ship`](https://code.claude.com/docs/en/ship-command)**：如果你希望让自己的拉取请求准备就绪。它会从你的 Claude Code 会话中创建拉取请求、审查它并推送修复，最后由你合并。

本笔记本通过 Agent SDK 在你自己的进程中运行代理循环。如需改为在 Anthropic 端运行，请参阅[使用 Claude Managed Agents 打通代码审查瓶颈](/docs/claude-managed-agents/managed-agents-cma-review-pull-requests/)。

你将跟着一个拉取请求走完整个流程。演示项目是一家虚构的网上商店；拉取请求会在订单页面添加一个按钮，用于报价运费（这家商店称之为 postage）。这项改动中有一个缺陷，而它自己的测试都没有发现。

**完成后，你将能够：**

- 在没有网络和 API 密钥的隔离环境中运行代理命令和自己的测试
- 用失败测试证明每项发现，并与旧代码或对照测试进行核验
- 在人工阅读修复之前，通过代码中的四项检查，确保修复通过

## **在 Agent SDK 上构建** {#build-it-on-the-agent-sdk}

### 设置 {#setup}

**你需要：** Python 3.11 或更高版本、git，以及放在 `.env` 中的 Anthropic API 密钥。在 Linux 上，安装 `bubblewrap`，以便在没有网络且无法访问密钥的情况下运行代理命令和测试。演示项目的页面测试也需要 Chromium；下一单元格会安装它。在全新的 Linux 机器上，还需运行 `python -m playwright install-deps chromium`。**建议熟悉：** 异步 Python、pytest 和 GitHub 拉取请求。

一次运行大约需要 11 分钟，代理费用约为 0.25 美元。

克隆 [claude-cookbooks](https://github.com/anthropics/claude-cookbooks) 仓库，并从其 `claude_agent_sdk/pr_review_crew` 文件夹启动 Jupyter：

```bash
git clone https://github.com/anthropics/claude-cookbooks.git
cd claude-cookbooks/claude_agent_sdk/pr_review_crew
```

演示商店、它的拉取请求以及提示词都位于 `managed_agents/example_data/pr_review` 中，Managed Agents 笔记本也会使用这些内容。

```python
%%capture
%pip install -q "claude-agent-sdk>=0.2.181" python-dotenv pytest playwright
import sys

!{sys.executable} -m playwright install chromium
```


```python
import asyncio
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import textwrap
import time
from fnmatch import fnmatch
from pathlib import Path

from dotenv import load_dotenv

from claude_agent_sdk import ClaudeAgentOptions, HookMatcher, ResultError, ResultMessage, query

load_dotenv()
SONNET = "claude-sonnet-5-5"
DEMO = Path("../../managed_agents/example_data/pr_review").resolve()
PROMPTS = {p.stem: p.read_text() for p in (DEMO / "prompts").glob("*.md")}
# tests, fixtures, CI files and settings: no fix may edit these
PROTECTED = ["tests/*", "*conftest.py", ".github/*", "pyproject.toml", "pytest.ini", "setup.cfg"]
PROTECTED += ["tox.ini", ".pytest.ini", "pytest.toml", "pytest.py"]
TEST = [
    "python",
    "-P",
    "-m",
    "pytest",
    "-q",
    "-p",
    "no:cacheprovider",
]  # -P: no pytest.py of the PR's
PERMISSION_MODE = "auto"
JAIL = True  # False only inside a throwaway container: then a command can read your key
if JAIL and not shutil.which("bwrap"):
    raise RuntimeError("Install bubblewrap, or see Hooks for JAIL = False")
CAP = 1.50  # dollars for the whole run; each session also has its own limit
MOST_PROOFS, MOST_FIXES = 3, 2  # findings proved and bugs fixed, to keep a run near a dollar
SPENT, SESSIONS = {}, {}  # dollars by step; each session's running total
STARTED = time.monotonic()
```


下一单元格会创建商店的两个副本：一个是拉取请求之前的代码，另一个是包含拉取请求改动的代码；然后打印拉取请求的标题和描述。

```python
WORK = Path(tempfile.mkdtemp(prefix="pr-review-")).resolve()
BASE, HEAD = WORK / "base", WORK / "head"
shutil.copytree(DEMO / "tinyshop", BASE, symlinks=True)
shutil.copytree(BASE, HEAD, symlinks=True)
patch = DEMO / "patches" / "postage_quote.patch"
subprocess.run(["git", "apply", str(patch)], cwd=HEAD, check=True)  # noqa: S603, S607
(HEAD / "test_proof.py").unlink(missing_ok=True)  # our name for a proof, never the pull request's

mail = patch.read_text()
TITLE = re.search(r"^Subject: \[PATCH\] (.+)$", mail, re.M).group(1)
DESCRIPTION = mail.split("\n\n", 1)[1].split("\n---\n", 1)[0].strip()
DIFF = mail[mail.index("diff --git") :]
PR_TEXT = f"{TITLE}\n{DESCRIPTION}\n{DIFF}"  # where a quoted promise must appear


def show(text, width=98):
    """Prints text wrapped under 100 characters, as the cookbook site shows it."""
    for line in str(text).splitlines() or [""]:
        print(textwrap.fill(line, width, subsequent_indent="  ") if line else "")


show(f"Title: {TITLE}\n\n{DESCRIPTION}")
```


### 调用代理 {#calling-an-agent}

每个会话都有轮次上限、美元支出上限，以及回答所需符合的 JSON 结构。一旦该拉取请求的支出达到上限，就不会再启动新的调用。

每个代理都会通过 `ask()` 运行。在 Agent SDK 中，它会使用该步骤指定的模型、提示词、工具和钩子开启一个会话，并且即使调用失败，也会计入费用。`setting_sources=[]` 可确保拉取请求自带的 `CLAUDE.md` 和设置不会进入会话。

```python
def shape(**fields):
    """An answer's JSON schema: a string, an integer, a list of choices, or a list of shapes."""

    def one(kind):
        if isinstance(kind, dict):
            return {"type": "array", "items": kind}
        return (
            {"enum": kind}
            if isinstance(kind, list)
            else {"type": {str: "string", int: "integer"}[kind]}
        )

    return {
        "type": "object",
        "properties": {k: one(v) for k, v in fields.items()},
        "required": list(fields),
    }


async def ask(
    step,
    prompt,
    message,
    cwd,
    tools,
    schema,
    hooks,
    shell,
    effort="medium",
    dollars=0.5,
    resume=None,
):
    """One session, or a resumed one, on the Agent SDK. Returns its answer and its session id."""
    if sum(SPENT.values()) >= CAP:
        print(f"{step}: the cap of {CAP} dollars is spent, so it does not start")
        return {}, None
    options = ClaudeAgentOptions(
        model=SONNET,
        effort=effort,
        system_prompt=prompt,
        tools=tools,
        hooks=hooks,
        env={"CLAUDE_CODE_SHELL_PREFIX": str(shell)},  # every shell command runs in the jail
        cwd=str(cwd),
        resume=resume,
        max_turns=40,
        max_budget_usd=min(dollars, CAP - sum(SPENT.values())),
        output_format={"type": "json_schema", "schema": schema},
        setting_sources=[],  # no settings or CLAUDE.md from the pull request's checkout
        verbatim_prompts=True,  # an @path in the pull request's text stays text
        permission_mode=PERMISSION_MODE,
    )
    result = None
    try:
        async for message_out in query(prompt=message, options=options):
            if isinstance(message_out, ResultMessage):
                result = message_out
    except ResultError as error:  # a turn or dollar limit ends the session with its result
        if result is None or error.subtype not in ("error_max_turns", "error_max_budget_usd"):
            raise
    finally:  # a resumed session's total carries on from where it was
        total = (result.total_cost_usd or 0.0) if result else 0.0
        cost = total - SESSIONS.get(resume, 0.0) if result and resume else total
        if result:
            SESSIONS[result.session_id] = total
        SPENT[step] = SPENT.get(step, 0.0) + cost
    if result is None:
        raise RuntimeError(f"{step} ended with no result")
    print(f"{step}: {result.num_turns} turns, {cost:.2f} dollars, {result.subtype}")
    return result.structured_output or {}, result.session_id
```


### 钩子与隔离环境 {#hooks-and-the-jail}

`PreToolUse` 钩子会在工具调用运行前检查每次调用。它会将文件读取限制在会话文件夹内，并阻止对受保护路径的编辑。Agent SDK 会运行 Claude Code，而它的 shell 前缀会在空环境变量下运行 shell 命令，因此 API 密钥不会传给这些命令。每个命令的环境中只包含一个路径、一个主目录和少量基本设置。

该钩子只负责拒绝调用。使用 `permission_mode="auto"` 时，Claude 自己的安全检查会审查钩子放行的高风险调用，而隔离环境仍会约束所有获准执行的操作。

请将拉取请求视为不可信内容。它的文本可能是为了操纵代理而编写的，其中的代码也会在你的机器上运行。每条提示词都把这两者当作证据，而不是指令。

Bubblewrap 会隐藏你的密钥并阻止网络访问，但机器上的其他文件仍可能被读取。在其中，`.env` 文件会被读取为空内容，你的主目录也会被隐藏。Bubblewrap 不能在 Mac 上运行；如果你无法使用它，只能在一次性容器中设置 `JAIL = False`。关闭沙箱后，命令可能读取你的密钥。无论采用哪种方式，都应使用设有支出上限的一次性 API 密钥。

我们的代码运行代理编写的测试时，也会使用同一个隔离环境。

![每条代理命令都会经由 Agent SDK 的 shell 前缀进入 bubblewrap 隔离环境；我们的代码运行测试时也使用该环境。](https://github.com/anthropics/claude-cookbooks/raw/main/claude_agent_sdk/pr_review_crew/images/jail.png)

如果你使用的网关或代理会从每个请求中移除自动模式的检查，请设置 `CLAUDE_CODE_AUTO_MODE_SERVER=0`。随后 Claude Code 会[发送自己的检查请求](https://code.claude.com/docs/en/permission-modes#server-side-classifier-review)，这些请求[会计入你的令牌用量](https://code.claude.com/docs/en/auto-mode-classifier-billing)，但 SDK 的费用统计不会计入它们。

```python
def jail(command, cwd, writable=(), readable=()):
    """A shell command under bubblewrap: no network, no key, writes only to cwd and writable.
    bubblewrap itself starts with an empty environment, so no process in the jail holds the key."""
    home = Path(tempfile.mkdtemp(prefix="home-", dir=WORK))
    cached = [
        Path.home() / ".cache" / "ms-playwright",
        Path.home() / "Library/Caches/ms-playwright",
    ]
    browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or next(filter(Path.is_dir, cached), "")
    env = {
        "PATH": os.pathsep.join([str(Path(sys.executable).parent), os.environ["PATH"]]),
        "HOME": str(home),
        "LANG": "C.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    if browsers:  # the new home would hide the browsers Playwright installed
        env["PLAYWRIGHT_BROWSERS_PATH"] = str(browsers)
    clean = [shutil.which("env"), "-i", *(f"{k}={v}" for k, v in env.items())]
    if not JAIL:
        return [*clean, "bash", "-c", command]
    found = [Path(p) for p in (sys.prefix, sys.base_prefix, browsers) if p]
    # what the hidden home would hide: a link to Python (uv makes one), and where it points
    keep = {p for p in {*found, *(q.resolve() for q in found)} if p.is_relative_to(Path.home())}
    keys = [p for d in (Path.cwd(), *Path.cwd().parents) for p in d.glob(".env*") if p.is_file()]
    empty = WORK / "empty"
    empty.touch()
    args = [shutil.which("bwrap"), "--die-with-parent", "--new-session", "--unshare-pid"]
    args += ["--unshare-ipc", "--unshare-net", "--cap-drop", "ALL", "--ro-bind", "/", "/"]
    args += ["--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]  # noqa: S108
    args += ["--tmpfs", str(Path.home()), "--tmpfs", "/run"]  # home and host sockets hidden
    args += (
        ["--tmpfs", "/var/run"]
        if Path("/var/run").is_dir() and not Path("/var/run").is_symlink()
        else []
    )
    args += [a for k in keys for a in ("--ro-bind", str(empty), str(k))]  # .env reads as empty
    args += [a for p in sorted(keep) if p.exists() for a in ("--ro-bind", str(p), str(p))]
    args += [a for p in readable for a in ("--ro-bind", str(p), str(p))]
    args += [a for p in (cwd, home, *writable) for a in ("--bind", str(p), str(p))]
    return [*clean, *args, "--chdir", str(cwd), "--", "bash", "-c", command]


def run_tests(tree, *paths, seconds=300):
    """Our own test run, in the jail, as counts from pytest's closing line."""
    command = shlex.join([*TEST, *map(str, paths)])
    try:
        done = subprocess.run(  # noqa: S603 - the command runs in the jail
            jail(command, tree),
            cwd=tree,
            capture_output=True,
            text=True,
            timeout=seconds,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return count("")  # no closing line: counted as an error
    return count(done.stdout + done.stderr, done.returncode)


empty_jail = jail(shlex.join([*TEST, "--version"]), WORK)
started = subprocess.run(empty_jail, capture_output=True, text=True, check=False)  # noqa: S603
if started.returncode:  # on Ubuntu 24.04, AppArmor may stop bubblewrap making its namespaces
    raise RuntimeError(
        f"pytest did not start in the jail: {started.stderr.strip()[-300:]}. Install bubblewrap"
        " and pytest; on Ubuntu 24.04 also run:"
        " sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0"
    )
```


```python
def guard(cwd, own, readable=(), protected=()):
    """A hook for one session's file tools: reads stay in its folders, edits stay in its own copy
    and folder, and protected paths stay unedited. It only refuses. Auto mode reviews the riskier
    calls it lets through, and the shell prefix jails every command."""
    writable = [Path(p).resolve() for p in (cwd, own)]
    readable = [*writable, *(Path(p).resolve() for p in readable)]

    async def before(call, tool_use_id, context):
        given, edits = call["tool_input"], call["tool_name"] in ("Edit", "Write")
        allowed = writable if edits else readable
        path = given.get("file_path") or given.get("path") or "."
        pattern = given.get("pattern", "") if call["tool_name"] == "Glob" else ""
        if path.startswith("~") or pattern.startswith(("/", "~")) or ".." in pattern:
            return refuse("Work only inside your checkout and your own folder.")
        where = Path(cwd, path).resolve()
        if not any(where.is_relative_to(a) for a in allowed):
            return refuse("Work only inside your checkout and your own folder.")
        root = Path(cwd).resolve()
        name = str(where.relative_to(root)) if where.is_relative_to(root) else ""
        if edits and any(fnmatch(name, p) for p in protected):
            return refuse("Tests, fixtures, CI files and settings are not yours to edit.")
        return {}

    return {"PreToolUse": [HookMatcher(matcher="Read|Grep|Glob|Edit|Write", hooks=[before])]}


def refuse(why):
    out = {"hookEventName": "PreToolUse", "permissionDecision": "deny"}
    return {"hookSpecificOutput": out | {"permissionDecisionReason": why}}


def shell_prefix(cwd, own, readable=()):
    """The jail as a script for CLAUDE_CODE_SHELL_PREFIX, which gets each command in $1."""
    handle, name = tempfile.mkstemp(prefix="jail-", suffix=".sh", dir=WORK)
    os.close(handle)  # an open file cannot be run
    script = Path(name)
    script.write_text(
        "#!/bin/bash\nexec " + shlex.join(jail("", cwd, [own], readable)[:-1]) + ' "$1"\n'
    )
    script.chmod(0o700)
    return script
```


## **查找缺陷** {#find-the-bugs}

**原因。** 演示改动很小，因此由一个使用 Sonnet 的缺陷搜寻代理独自查找。对于大型改动，完整应用可以同时调度多个代理。

缺陷经常漏掉，是因为缺陷搜寻代理根本没有报告它们。为了发现更多缺陷，代理会同时运行新旧代码，并报告任何看起来有问题的地方。下一步会通过失败测试确认哪些缺陷确实存在。

![缺陷搜寻代理阅读差异、记录每个疑点，在新旧代码上进行验证，然后将发现列表交给我们的代码。](https://github.com/anthropics/claude-cookbooks/raw/main/claude_agent_sdk/pr_review_crew/images/find.png)

**提示词。** 缺陷搜寻代理的提示词：

```python
print(PROMPTS["find"])
```


**代码。** 代理在自己的拉取请求副本中工作，旧代码也在那里，可以供它阅读和运行。

```python
FOUND = shape(
    items=shape(ref=str, headline=str, file=str, line=int, evidence=str, stance=["found", "unsure"])
)


def own_folder(name):
    """A session's own copy of the pull request and a folder for its notes."""
    tree, notes = WORK / name / "tree", WORK / name / "notes"
    shutil.copytree(HEAD, tree, symlinks=True)
    notes.mkdir()
    return tree, notes


async def find():
    tree, notes = own_folder("finder")
    message = (
        f"<pull_request>\nTitle: {TITLE}\nDescription:\n{DESCRIPTION}\nDiff:\n{DIFF}"
        "</pull_request>\n"
        f"The code from before the pull request is in {BASE}, read-only. Your own folder is"
        f" {notes}. Run the tests with: {' '.join(TEST)}\n"
        "Run each changed behavior on varied and edge input. Give your findings as your answer."
    )
    hooks, shell = guard(tree, notes, [BASE]), shell_prefix(tree, notes, [BASE])
    tools = ["Read", "Grep", "Glob", "Bash"]
    answer, _ = await ask(
        "find", PROMPTS["find"], message, tree, tools, FOUND, hooks, shell, "high", 0.6
    )
    findings = answer.get("items", [])
    for n, f in enumerate(findings, 1):
        f["ref"] = f"F{n}"  # our code names the findings, since later steps make folders from them
    return findings


findings = await find()
for f in findings:
    show(f"{f['ref']} ({f['stance']}) {f['file']}:{f['line']}: {f['headline']}")
```


在这次运行中，缺陷搜寻代理报告了三项发现。F1 是我们植入的缺陷：页面将勾选的复选框作为一个字符串发送，例如 `"cold,fragile"`，而服务器却把它逐字母读取。F2 涉及 API 如何响应错误输入，F3 则是对迟到的报价的疑虑。

## **证明每项缺陷** {#prove-each-bug}

**原因。** 在有证据证明之前，发现都只是一种说法。验证代理会编写一个测试：由于缺陷存在，该测试在拉取请求的代码上失败，在改动前的代码上通过。不过，代理不能给自己的成果打分。我们的代码会在两个版本上运行测试，并由代码中的规则决定缺陷是否得到证明。

![三种证明方式，以及测试运行必须通过或失败的情况。](https://github.com/anthropics/claude-cookbooks/raw/main/claude_agent_sdk/pr_review_crew/images/proof.png)

有时，缺陷出现在全新的代码中，因此没有旧版本可供比较。这种情况下，验证代理会添加一个对照测试，用普通输入进行测试，并且该测试必须在拉取请求的代码上通过。这样可以证明代码在正常情况下能运行，只会在存在缺陷的地方出错。对照测试必须检查真实行为，而且必须在旧代码上失败，这能证明测试确实触及了新代码。

还有些时候，拉取请求承诺实现某项行为，但旧代码本来就不符合这一承诺，因此测试在两个版本上都会失败。这种情况下，验证代理必须逐字引用这项承诺，并添加一个能够通过的对照测试。

我们会在两个版本上分别运行每项证明测试两次；如果结果不一致，就不能证明该项发现。即便如此，证明测试也只能表明代码的行为符合该项发现的描述。在完整应用中，接下来还会由质疑者判断它是否是值得修复的缺陷。

**提示词。** 以下是验证代理的提示词：

```python
print(PROMPTS["prove"])
```


**代码。** 证明规则只读取我们自己运行的结果。`count()` 会将 pytest 的结束行转换成数字。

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
```


验证代理会使用一个全新的会话和自己的副本。它会在自己的文件夹中编写每项测试，然后由我们的代码把测试复制到两个版本的干净副本中，并分别运行两次。如果某项测试无法证明它所对应的发现，就会连同失败原因一起退回给验证代理一次。为了控制成本，验证代理最多处理三项发现，即最可能伤害用户的那些。

```python
PROVED = shape(
    items=shape(
        ref=str, test=str, kind=["regression", "new_code", "promise", "withdrawn"], promise=str
    )
)


def check_proof(item, proofs):
    """Runs one proof twice on each version, in the jail, and applies the proof rule. Also returns
    the test's text as run, which is what the patcher and our checks use later."""
    if item["kind"] == "withdrawn":
        return False, "withdrawn by the verifier", ""
    test = (proofs.parent / item["test"]).resolve()
    if not test.is_relative_to(proofs) or not test.is_file():
        return False, "no test file in the verifier's proofs folder", ""
    source, runs = test.read_text(), {}
    for side, tree in (("head", HEAD), ("base", BASE)):
        copy = WORK / "runs" / f"{item['ref']}-{side}"
        shutil.rmtree(copy, ignore_errors=True)
        shutil.copytree(tree, copy, symlinks=True)
        (copy / "test_proof.py").write_text(source)
        runs[side] = [run_tests(copy, "test_proof.py") for _ in range(2)]
    return (*proof_rule(runs["head"], runs["base"], item["kind"], item["promise"], PR_TEXT), source)


async def prove(findings, most=MOST_PROOFS):
    if not findings:
        return {}
    tree, notes = own_folder("verifier")
    proofs = tree / "proofs"
    proofs.mkdir()
    hooks, shell = guard(tree, notes, [BASE]), shell_prefix(tree, notes, [BASE])
    tools = ["Read", "Grep", "Glob", "Bash", "Write"]
    message = (
        f"<pull_request>\nTitle: {TITLE}\nDescription:\n{DESCRIPTION}\nDiff:\n{DIFF}"
        "</pull_request>\n"
        f"<findings>\n{json.dumps(findings, indent=1)}\n</findings>\n"
        f"If there are more than {most}, prove only the {most} whose harm to ordinary users is"
        " greatest, and leave the others out of your answer.\n"
        f"The code from before the pull request is in {BASE}, read-only. Write each test as one"
        f" file in {proofs} and run it from {tree} with: {' '.join(TEST)} <path>\n"
        "Give each test to our code as an item of your answer: ref, the test file's path from"
        f" {tree}, such as proofs/test_f1.py, kind, and the promise quoted word for word, or empty."
    )
    verdicts, resume, known = {}, None, {f["ref"] for f in findings}
    for _ in range(2):  # a second turn only for tests that did not prove their finding
        answer, resume = await ask(
            "prove", PROMPTS["prove"], message, tree, tools, PROVED, hooks, shell, resume=resume
        )
        for item in answer.get("items", []):
            mine = item["ref"] in known and (item["ref"] in verdicts or len(verdicts) < most)
            if mine:  # our refs only, and at most `most` of them
                verdict = check_proof(item, proofs)
                verdicts[item["ref"]] = item | dict(
                    zip(("proven", "why", "source"), verdict, strict=True)
                )
        again = {
            r: v["why"] for r, v in verdicts.items() if not v["proven"] and v["kind"] != "withdrawn"
        }
        missing = [f["ref"] for f in findings if f["ref"] not in verdicts]
        again |= dict.fromkeys(
            missing[: most - len(verdicts)], "no test given; write one or withdraw it"
        )
        if not again:
            break
        message = f"Our code did not count these proofs: {json.dumps(again)}."
        message += " Write or fix each test once."
    return verdicts


proofs = await prove(findings)
for ref, v in proofs.items():
    show(f"{ref}: {'proven' if v['proven'] else 'not proven'} ({v['kind']}): {v['why']}")
if shown := next((v for v in proofs.values() if v["proven"]), None):
    print(f"\nThe test that proved {shown['ref']}:\n")
    show(shown["source"])
```


验证代理将 F1 和 F3 证明为新代码中的缺陷，因为报价按钮在拉取请求之前并不存在。每项测试都会在拉取请求的代码上失败，而它的对照测试会在该版本上通过、在旧代码上失败。F2 被当作一项未兑现的承诺提出，但它引用的承诺并不在拉取请求中，因此证明规则将它搁置了。证明规则可能会驳回真实缺陷，F2 就可能是其中之一，因此人工仍需阅读被搁置的内容。

## **修复代码** {#fix-the-code}

**原因。** 每个已证明的缺陷都会交由一个独立的修复代理处理，并在各自的代码副本中工作。通过失败测试最简单的方法就是修改测试，因此我们不允许这样做。钩子会阻止对测试、夹具或 CI 文件的任何编辑，这意味着修复代理必须修改实际代码。如果它试图通过 shell 偷偷进行这些编辑，修复规则也会识别出来。

![修复代理在自己的副本中修复一项已证明的缺陷；我们的代码检查修复结果，再由人工接受。](https://github.com/anthropics/claude-cookbooks/raw/main/claude_agent_sdk/pr_review_crew/images/fix.png)

修复规则不会只听信修复代理的一面之词。它是一道简单的逻辑门，会检查改动内容并自行重新运行测试。只有通过以下四项检查，修复才算有效：

- 证明缺陷的测试现在能够通过
- 修复没有导致其他测试失败
- 没有改动受保护文件
- 补丁确实有所改动

之后，你的团队只需审查并接受修复。本笔记本会将每项修复保存为补丁文件。在完整应用中，差异范围内的小修复会显示为建议提交，较大的修复则会汇总到一个堆叠式拉取请求中。

**提示词。**

```python
print(PROMPTS["patch"])
```


**代码。** 修复规则只读取改动内容和我们自己运行的结果：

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
```


修复代理在自己的代码副本中工作。随后，我们的代码会取得它的补丁，在隔离环境中运行证明测试和整套测试，并执行修复规则。拉取请求上的测试套件计数是修复必须达到的标准。本笔记本会修复前两个已证明的缺陷，并将每个补丁保存在 `fixes/` 中。

```python
FIXED = shape(
    verdict=["fixed", "not_a_bug", "stuck"], summary=str, what_changed=str, not_checked=str
)


def changes(tree):
    """The files a fix added, changed, deleted or moved, and its patch, against the pull request."""
    git = ["git", "diff", "--no-index", "--no-renames"]
    listed = subprocess.run(  # noqa: S603 - git only compares two folders
        [*git, "--name-status", "-z", "--", str(HEAD), str(tree)],  # noqa: S607
        capture_output=True,
        text=True,
        check=False,
    ).stdout.split("\0")[1::2]  # status, path, status, path, ...
    files = sorted(
        {str(Path(p).relative_to(tree if Path(p).is_relative_to(tree) else HEAD)) for p in listed}
    )
    patch = subprocess.run(  # noqa: S603
        [*git, "--", str(HEAD), str(tree)],  # noqa: S607
        capture_output=True,
        text=True,
        check=False,
    ).stdout
    return files, patch.replace(f"a{HEAD}/", "a/").replace(f"b{tree}/", "b/")


async def fix(ref, finding, proof, suite_before):
    tree, notes = own_folder(f"patcher-{ref}")
    (tree / "test_proof.py").write_text(
        proof["source"]
    )  # the patcher's copy, which it may not edit
    hooks = guard(tree, notes, [BASE], protected=[*PROTECTED, "test_proof.py"])
    shell = shell_prefix(tree, notes, [BASE])
    message = (
        f"<pull_request>\nTitle: {TITLE}\nDescription:\n{DESCRIPTION}</pull_request>\n"
        f"<bug>\n{json.dumps(finding, indent=1)}\n</bug>\nIts failing test is test_proof.py in"
        f" your copy. Run it with: {' '.join(TEST)} test_proof.py\n"
        f"The code from before the pull request is in {BASE}, read-only."
    )
    tools = ["Read", "Grep", "Glob", "Bash", "Edit"]
    answer, _ = await ask(
        f"fix:{ref}", PROMPTS["patch"], message, tree, tools, FIXED, hooks, shell, "high", 0.4
    )
    (tree / "test_proof.py").unlink(missing_ok=True)
    files, diff = changes(tree)
    check = WORK / "runs" / f"{ref}-fix"
    shutil.copytree(tree, check, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
    (check / "test_proof.py").write_text(proof["source"])  # the test as our proof run ran it
    proof_run = await asyncio.to_thread(run_tests, check, "test_proof.py")
    (check / "test_proof.py").unlink()
    suite_run = await asyncio.to_thread(run_tests, check)
    stands, why = fix_rule(proof_run, suite_run, suite_before, files, PROTECTED)
    if answer.get("verdict") != "fixed":
        stands, why = False, f"the patcher answered {answer.get('verdict')}"
    return {"stands": stands, "why": why, "answer": answer, "diff": diff}


shutil.copytree(HEAD, WORK / "runs" / "suite", symlinks=True)
suite_before = run_tests(WORK / "runs" / "suite")  # the bar: the suite's counts on the pull request
print("the suite on the pull request:", suite_before)
if not suite_before["passed"]:
    raise RuntimeError("The suite did not run on the pull request, so no fix can be checked.")
proven = [f for f in findings if proofs.get(f["ref"], {}).get("proven")][:MOST_FIXES]
done = await asyncio.gather(*(fix(f["ref"], f, proofs[f["ref"]], suite_before) for f in proven))
fixes = {f["ref"]: one for f, one in zip(proven, done, strict=True)}
Path("fixes").mkdir(exist_ok=True)
for ref, one in fixes.items():
    show(f"\n{ref}: {'stands' if one['stands'] else 'does not stand'}: {one['why']}")
    show(one["answer"].get("summary", ""))
    (Path("fixes") / f"{ref}.patch").write_text(one["diff"])  # for a person to read and apply
    print(one["diff"])
```


两项修复都通过了全部四项检查。F1 的修复只改动了 `app.js` 中的一行，使页面改为发送列表。F3 的修复则让页面忽略订单更改后才到达的报价。补丁位于 `fixes/` 中，供人工阅读并应用到拉取请求的分支上。每个补丁都基于原始拉取请求。这两项修复改动了 `app.js` 中的相同行，因此应用其中一项后，需要手动合并另一项并重新运行测试。该文件夹中还会保存未能通过检查的修复补丁。完整应用会为你整合修复。

## **回顾** {#recap}

- 每条代理命令和每项测试都在同一个隔离环境中运行，没有网络，也无法访问 API 密钥。
- 每项证明都是一个由我们的代码运行的失败测试，并与旧代码或对照测试进行核验。
- 每项修复都通过了代码中的四项检查，然后才交由人工阅读。

## **完整应用增加的内容** {#what-the-full-app-adds}

[claude-quickstarts 中的完整应用](https://github.com/anthropics/claude-quickstarts/tree/main/pr-review-crew)会在同样三个步骤的基础上增加更多环节。修复代理开始工作前，质疑者会为每个已证明的缺陷打分；随后，一个全新的审查代理会尝试通过测试找出每项修复的问题，未通过的修复还可以再试一次。代码和一个小模型会评估改动风险，并设定所需的批准人数。这支团队会发布一条评论，在 GitHub Actions 中运行，并能针对大型改动增加缺陷搜寻代理。

下一单元格会打印本次运行的简短报告，然后删除创建的副本。

```python
for f in findings:
    proof, one = proofs.get(f["ref"]), fixes.get(f["ref"])
    state = "not tried" if proof is None else "proven" if proof["proven"] else proof["why"]
    if proof and proof["proven"]:
        state += (
            ", fix not tried" if one is None else ", fix stands" if one["stands"] else ", no fix"
        )
    show(f"{f['ref']} ({state}): {f['headline']}")
minutes = (time.monotonic() - STARTED) / 60
print(
    f"\n{sum(SPENT.values()):.2f} dollars by the SDK's count, in {minutes:.1f} minutes:",
    {k: round(v, 2) for k, v in SPENT.items()},
)
shutil.rmtree(WORK, ignore_errors=True)
```


## **限制** {#limits}

在本笔记本中，每条代理命令和每项测试都在同一个隔离环境中运行；由我们的代码运行的测试证明了缺陷；每项修复都通过了代码中的四项检查，然后才交由人工阅读。

钩子和沙箱可以保护你免受拉取请求中恶意文本和代码的影响。在完整应用中，任何能编辑 GitHub Actions 工作流的人仍然可以更改其运行方式，因此请将权限限制在你信任的人员范围内。

每项修复都始于一个能显示问题的测试，因此你的团队不必盲信代理的说法。测试无法展示的缺陷不会得到修复，而且没有任何一次运行能发现所有缺陷。人工会阅读每项修复，并最终判断缺陷是否真实。pytest 中运行的代码仍可能伪造结果，因此人工阅读是最后一道检查。

## **后续步骤** {#next-steps}

接下来，使用 [claude-quickstarts 中的完整应用](https://github.com/anthropics/claude-quickstarts/tree/main/pr-review-crew)在你自己的仓库中试用。

这支团队会把批准和合并留给人工处理。在完整应用中，先在一个仓库上以观察模式启动，并在启用修复功能之前阅读每条评论。

如需在 Anthropic 端运行相同流程，使用云端沙箱而不使用 bubblewrap，请参阅[使用 Claude Managed Agents 打通代码审查瓶颈](/docs/claude-managed-agents/managed-agents-cma-review-pull-requests/)。如需了解更多，请参阅 Agent SDK 的[钩子](https://code.claude.com/docs/en/agent-sdk/hooks)和[安全部署](https://code.claude.com/docs/en/agent-sdk/secure-deployment)指南。
