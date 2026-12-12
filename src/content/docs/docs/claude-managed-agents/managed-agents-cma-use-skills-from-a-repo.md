---
title: 'Skills：自动发现仓库中的 `.claude/skills`'
description: '已经为 Claude Code 编写 Skills 的团队，会将它们保存在仓库中，路径为 .claude/skills//SKILL.md，并与其描述的代码一同进行版本管理。把每个 Skill 上传到 Skills API，再为每个 agent 固定版本，不仅会重复这项工作，而且只要有人修改仓库，二者就会立刻产生偏差。'
lastUpdated: 2026-07-23
sidebar:
  order: 14
---

已经为 Claude Code 编写 Skills 的团队，会将它们保存在仓库中，路径为 `.claude/skills/<skill-name>/SKILL.md`，并与其描述的代码一同进行版本管理。把每个 Skill 上传到 Skills API，再为每个 agent 固定版本，不仅会重复这项工作，而且只要有人修改仓库，二者就会立刻产生偏差。

当会话挂载 GitHub 仓库时，运行环境会在会话开始时扫描仓库根目录下的 `.claude/skills/`，并将找到的每个 Skill 注入 agent 的系统提示：包括 Skill 的名称、描述，以及它在沙盒中的路径。当请求符合某个 Skill 的描述时，模型会立即使用内置的 `read` 工具读取该 Skill 的 `SKILL.md`，然后遵循其中的指示，包括使用该 Skill 附带的脚本或参考文件。不需要上传、不需要在 agent 上设置 `skills` 字段，也不需要管理版本。你拿到的 Skill，就是你检出的分支上的那个版本。

本笔记将介绍：

- 扫描器预期的磁盘布局
- 如何挂载仓库以发现其中的 Skills
- 如何确认发现结果并观察“先读取，再遵循”的流程
- 适用边界：布局规则、Skill 数量上限，以及会话中途的变更

## 1. 设置客户端 {#1-set-up-the-client}

你需要在环境中设置 `GITHUB_TOKEN`。由于本笔记挂载的仓库是公开的，具有公开仓库读取权限的细粒度个人访问令牌就足够了。仓库 Skills 只会在 Anthropic 托管的环境（`anthropic_cloud`）中发现。自托管沙盒不会克隆 GitHub 仓库，因此此功能不适用于这类环境。

```python
%%capture
%pip install -qU "anthropic>=2.0.0" python-dotenv
```


```python
import os

import anthropic
from dotenv import load_dotenv

load_dotenv()

BETAS = ["managed-agents-2026-04-01"]
MODEL = os.environ.get("COOKBOOK_MODEL", "claude-sonnet-5-5")
GH_TOKEN = os.environ.get("GITHUB_TOKEN")
if not GH_TOKEN:
    raise SystemExit(
        "Set GITHUB_TOKEN in your environment (a fine-grained PAT with public-repo read)."
    )
client = anthropic.Anthropic()
```


## 2. 扫描器查找的布局 {#2-the-layout-the-scanner-looks-for}

Skills 只会从一个位置发现：仓库根目录下的 `.claude/skills/`。每个 Skill 各有一个目录，并且顶层必须包含 `SKILL.md`。这与 Claude Code 使用的约定相同。

```
your-repo/
└── .claude/
    └── skills/
        ├── cookbook-audit/
        │   ├── SKILL.md          <- name + description frontmatter, then instructions
        │   ├── style_guide.md    <- reference file the instructions point at
        │   └── validate_notebook.py  <- script the instructions run
        └── another-skill/
            └── SKILL.md
```

`SKILL.md` 以 YAML frontmatter 开头，其中包含 `name` 和 `description`。模型会根据 description 判断是否打开该文件，因此 description 应该像触发条件一样描述 Skill 的功能，以及何时应使用它。

```markdown
---
name: cookbook-audit
description: Audit an Anthropic Cookbook notebook based on a rubric. Use whenever a notebook review or audit is requested.
---

# Cookbook Audit
...
```

公开的 `anthropics/claude-cookbooks` 仓库恰好包含这个 Skill，其中 `style_guide.md` 提供评分标准，`validate_notebook.py` 是一个脚本。挂载该仓库后，你就能一次性获得包含指示、参考文件和可运行脚本的 Skill。

## 3. 创建未附加任何 Skills 的 agent {#3-create-an-agent-with-no-skills-attached}

agent 的任何配置都不会提及 Skills。它会获得标准工具集和通用提示。Skills 随仓库一起提供，而不是随 agent 定义提供。

```python
env = client.beta.environments.create(
    name="repo-skills-demo",
    config={"type": "anthropic_cloud", "networking": {"type": "unrestricted"}},
    betas=BETAS,
)

reviewer = client.beta.agents.create(
    name="cookbook_reviewer",
    description="Reviews notebooks in a mounted cookbook repository.",
    # Tells Anthropic which cookbook this agent came from. Safe to remove.
    metadata={"anthropic_cookbook": "claude-cookbooks/cma-use-skills-from-a-repo"},
    model={"id": MODEL},
    system="You review notebooks in the repository mounted under /workspace. "
    "When the repository provides a process for a task, follow it.",
    tools=[{"type": "agent_toolset_20260401"}],
    betas=BETAS,
)
print(f"{reviewer.name}: {reviewer.id} v{reviewer.version}")
```


## 4. 挂载仓库 {#4-mount-the-repository}

`github_repository` 资源会在会话开始时将仓库克隆到容器中。`url` 使用普通的 `https://github.com/{owner}/{repo}` 格式（不带 `.git` 后缀，也不使用 SSH 格式）。`checkout` 用于指定分支或提交，`mount_path` 则用于覆盖默认路径 `/workspace/<repo-name>`。Skill 发现结果取决于检出的引用，因此不同分支上的 Skills 也可能不同。

```python
session = client.beta.sessions.create(
    agent=reviewer.id,
    environment_id=env.id,
    title="Cookbook audit",
    resources=[
        {
            "type": "github_repository",
            "url": "https://github.com/anthropics/claude-cookbooks",
            "authorization_token": GH_TOKEN,
            "checkout": {"type": "branch", "name": "main"},
            # mount_path defaults to /workspace/claude-cookbooks
        }
    ],
    betas=BETAS,
)
print(session.id, session.status)
```


## 5. 询问 agent 有哪些 Skills {#5-ask-the-agent-what-skills-it-has}

会话开始时就已完成发现，因此回答这个问题无需探索文件。agent 会直接从系统提示中说出 `cookbook-audit` 及其 `SKILL.md` 的路径。

```python
from utilities import stream_until_end_turn

client.beta.sessions.events.send(
    session.id,
    events=[
        {
            "type": "user.message",
            "content": [{"type": "text", "text": "What skills are available to you in this repo?"}],
        }
    ],
    betas=BETAS,
)
stream_until_end_turn(client, session.id)
```


## 6. 不提 Skill 名称，直接触发它 {#6-trigger-the-skill-without-naming-it}

description 的作用是让模型根据意图进行路由。下面的请求完全没有提到“skill”或“cookbook-audit”，而是直接要求 Skill 能完成的工作。

观察工具事件。该轮对话中的第一个 `read` 会打开 Skill 的 `SKILL.md`。随后，agent 会按照 Skill 的指示操作：读取 `style_guide.md`、运行 `validate_notebook.py`，并根据评分标准评分，而不是自行编造审核流程。

```python
client.beta.sessions.events.send(
    session.id,
    events=[
        {
            "type": "user.message",
            "content": [
                {
                    "type": "text",
                    "text": "Do a notebook audit of "
                    "managed_agents/CMA_iterate_fix_failing_tests.ipynb "
                    "against the cookbook style guide, and give me the score.",
                }
            ],
        }
    ],
    betas=BETAS,
)

with client.beta.sessions.events.stream(session.id, betas=BETAS) as stream:
    for ev in stream:
        if ev.type == "agent.tool_use":
            target = ev.input.get("file_path") or ev.input.get("command") or ""
            print(f"[{ev.name}] {str(target)[:100]}")
        elif ev.type == "agent.message":
            print("".join(b.text for b in ev.content if b.type == "text"), end="")
        elif ev.type == "session.status_idle":
            print(f"\n[idle] stop_reason={ev.stop_reason.type}")
            break
```


提取 `read` 调用，可以单独查看整个流程：首先读取 Skill 的 `SKILL.md`，然后读取 Skill 附带的参考文件和脚本，最后读取工作中涉及的其他仓库文件。

```python
reads = [
    ev.input.get("file_path")
    for ev in client.beta.sessions.events.list(session.id, limit=1000, betas=BETAS)
    if ev.type == "agent.tool_use" and ev.name == "read"
]
for path in reads:
    print(path)
```


## 7. 扫描器执行的规则 {#7-the-rules-the-scanner-enforces}

**布局要求严格。** 只有位于仓库根目录 `.claude/skills/<name>/SKILL.md` 的文件才会在会话开始时公布。没有子目录的 `.claude/skills/SKILL.md`、嵌套了两层的 `.claude/skills/a/b/SKILL.md`，以及缺少 `.claude` 父目录的 `skills/<name>/SKILL.md`，都会被忽略。

**Frontmatter 要求宽松。** 即使 `SKILL.md` 没有 frontmatter，仍会公布该 Skill，并以目录名作为名称，description 则为空。较长的 description 会被合并为一行，超过 2,000 个字符的部分会被截断。CRLF 换行符也可以正常解析。

**数量有限制。** 只会公布前 64 个 Skill 目录。超出部分会被直接忽略，不会报错。因此，拥有大型 Skill 库的仓库应将会话依赖的 Skills 放在靠前的位置，并尽量控制数量。

**扫描只运行一次。** 发现操作在会话开始时进行，结果会在该会话中保持不变。会话进行期间向仓库推送新 Skill，不会影响正在运行的会话。基于该仓库创建的下一个会话才能发现它。

**嵌套 Skills 会延迟发现。** 如果仓库包含 `packages/foo/.claude/skills/lint/SKILL.md`，且没有根目录级别的 Skills，那么会话开始时不会公布任何 Skill。当 agent 使用内置 `read` 工具读取 `packages/foo/` 下的文件后，运行环境会发现嵌套的 `.claude/skills/` 目录，并在该会话剩余时间内公布 `lint`。通过 `bash`（`cat`）读取同一文件不会触发发现。只有 `read` 工具会触发这一操作。

## 8. 仓库 Skills 与 Skills API 并用 {#8-repository-skills-next-to-the-skills-api}

这两种机制可以在同一个会话中共存，agent 的 Skills 列表中会显示这两种来源的 Skills。

如果 Skill 应与代码放在一起，就使用仓库 Skills：例如构建和测试约定、代码审查清单、部署操作手册，以及任何你希望随源代码一同通过拉取请求变更的内容。无论是人还是 agent，只要克隆仓库，就能获得相同的指示。

如果 Skill 是跨多个仓库的组织级资产，需要独立于任何代码库进行版本管理，或者必须在完全不挂载仓库的会话中可用，就使用 [Skills API](https://platform.claude.com/docs/en/managed-agents/skills)（在 agent 上设置 `skills=[{"type": "custom", "skill_id": ...}]`）。

两种来源的 Skill 可以重名：仓库中的 `verify` Skill 和组织级的 `verify` Skill 会同时显示在列表中，但路径不同，模型会根据请求选择。如果挂载的两个仓库都包含同名 Skill，两者都会公布，并保留各自不同的挂载路径。

## 9. 清理 {#9-clean-up}

```python
from utilities import wait_for_idle_status

wait_for_idle_status(client, session.id)
client.beta.sessions.archive(session.id, betas=BETAS)
client.beta.environments.archive(env.id, betas=BETAS)
print("archived")
```
