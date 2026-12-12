---
title: '02 - 可观测性代理'
description: '在前面的笔记本中，我们构建了一个基础研究代理和一个幕僚长多代理框架。虽然我们构建的代理已经很强大，但它们能够完成的任务仍然有限：网页搜索代理只能搜索互联网，而我们的幕僚长代理只能与自己的文件系统交互。'
lastUpdated: 2025-09-12
sidebar:
  order: 3
---

```python
import os
import shutil
import subprocess
from typing import Any

from dotenv import load_dotenv
from IPython.display import Markdown, display
from utils.agent_visualizer import (
    display_agent_response,
    print_activity,
    reset_activity_context,
    visualize_conversation,
)

from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient
```



在前面的笔记本中，我们构建了一个基础研究代理和一个幕僚长多代理框架。虽然我们构建的代理已经很强大，但它们能够完成的任务仍然有限：网页搜索代理只能搜索互联网，而我们的幕僚长代理只能与自己的文件系统交互。

这是一个严重的限制：现实世界中的代理通常需要与其他系统交互，例如数据库、API、文件系统和其他专用服务。[MCP（模型上下文协议）](https://modelcontextprotocol.io/docs/getting-started/intro)是一项用于 AI 工具集成的开源标准，可让我们的代理轻松连接这些外部系统。在本笔记本中，我们将探索如何将 MCP 服务器连接到代理。

**想进一步了解 MCP？** 如需全面的设置说明、配置最佳实践和故障排除提示，请参阅 [Claude Code MCP 文档](https://docs.claude.com/en/docs/claude-code/mcp)。

## MCP 服务器简介 {#introduction-to-the-mcp-server}
### 1. Git MCP 服务器 {#1-the-git-mcp-server}

首先，让我们的代理具备理解和操作 Git 仓库的能力。将 [Git MCP 服务器](https://github.com/modelcontextprotocol/servers/tree/main/src/git)添加到代理后，它便可以使用 13 种 Git 专用工具，检查提交历史、查看文件变更、创建分支，甚至进行提交。这使我们的代理从被动观察者转变为开发工作流中的主动参与者。在这个示例中，我们将配置代理，仅使用 Git 工具来探索仓库历史。这相当简单，但了解这一点后，不难想象代理可以自动创建拉取请求、分析代码演进模式，或帮助管理跨多个仓库的复杂 Git 工作流。

```python
# Get the git repository root (mcp_server_git requires a valid git repo path)
# os.getcwd() may return a subdirectory, so we find the actual repo root
git_executable = shutil.which("git")
if git_executable is None:
    raise RuntimeError("Git executable not found in PATH")

git_repo_root = subprocess.run(  # noqa: S603
    [git_executable, "rev-parse", "--show-toplevel"],
    capture_output=True,
    text=True,
    check=True,
).stdout.strip()

# Define our git MCP server (installed via uv sync from pyproject.toml)
git_mcp: dict[str, Any] = {
    "git": {
        "command": "uv",
        "args": ["run", "python", "-m", "mcp_server_git", "--repository", git_repo_root],
    }
}
```


```python
messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model="claude-opus-5-5",
        mcp_servers=git_mcp,
        allowed_tools=["mcp__git"],
        # disallowed_tools ensures the agent ONLY uses MCP tools, not Bash with git commands.
        # "Agent" is the subagent tool (named "Task" before claude-agent-sdk 0.2).
        disallowed_tools=["Bash", "Agent", "WebSearch", "WebFetch"],
        permission_mode="acceptEdits",
        setting_sources=[],  # only the MCP servers configured here; no user/project settings
    )
) as agent:
    await agent.query(
        "Explore this repo's git history and provide a brief summary of recent activity."
    )
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)
```


```python
display(Markdown(f"\nResult:\n{messages[-1].result}"))
```


### 2. GitHub MCP 服务器 {#2-the-github-mcp-server}

现在，让我们从本地 Git 操作升级到完整的 GitHub 平台集成。切换到[官方 GitHub MCP 服务器](https://github.com/github/github-mcp-server/tree/main)后，代理便可以使用 100 多种工具，与 GitHub 的整个生态系统进行交互——从管理议题和拉取请求，到监控 CI/CD 工作流和分析代码安全警报。该服务器既支持公共仓库，也支持私有仓库，因此代理可以自动化处理复杂的 GitHub 工作流，而这些工作流通常需要多个手动步骤才能完成。

#### 步骤 1：设置 GitHub Token {#step-1-set-up-your-github-token}

你需要一个 GitHub 个人访问令牌。请在[此处](https://github.com/settings/personal-access-tokens/new)获取，并将其放入 .env 文件中，写作 ```GITHUB_TOKEN="<token>"```
> 注意：获取令牌时，请选择带默认选项的“Fine-grained”令牌（即公共仓库，不授予账户权限），这样最容易让此演示成功运行。

此外，此示例还要求你的机器上运行着 [Docker](https://www.docker.com/products/docker-desktop/)。由于 GitHub MCP 服务器运行在容器化环境中，以确保安全与隔离，因此需要 Docker。

**Docker 快速设置：**
- 从 [docker.com](https://www.docker.com/products/docker-desktop/) 安装 Docker Desktop
- 确保 Docker 正在运行（你会在系统托盘中看到 Docker 图标）
- 在终端中运行 `docker --version` 进行验证
- **故障排除：** 如果 Docker 无法启动，请检查 BIOS 中是否启用了虚拟化。有关详细设置说明，请参阅 [Docker 文档](https://docs.docker.com/get-docker/)

#### 步骤 2：定义 MCP 服务器并启动代理循环！ {#step-2-define-the-mcp-server-and-start-the-agent-loop}

```python
# define our github mcp server
load_dotenv(override=True)
github_mcp: dict[str, Any] = {
    "github": {
        "command": "docker",
        "args": [
            "run",
            "-i",
            "--rm",
            "-e",
            "GITHUB_PERSONAL_ACCESS_TOKEN",
            "ghcr.io/github/github-mcp-server",
        ],
        "env": {"GITHUB_PERSONAL_ACCESS_TOKEN": os.environ.get("GITHUB_TOKEN")},
    }
}
```


```python
# run our agent
messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model="claude-opus-5-5",
        mcp_servers=github_mcp,
        allowed_tools=["mcp__github"],
        # disallowed_tools ensures the agent ONLY uses MCP tools, not Bash with gh CLI
        disallowed_tools=["Bash", "Agent", "WebSearch", "WebFetch"],
        permission_mode="acceptEdits",
        setting_sources=[],
    )
) as agent:
    await agent.query(
        "Search for the anthropics/claude-agent-sdk-python repository and give me a few key facts about it."
    )
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)
```


```python
display(Markdown(f"\nResult:\n{messages[-1].result}"))
```


## 实际用例：可观测性代理 {#real-use-case-an-observability-agent}

通过这样简单的设置，我们现在就能拥有一个可充当自愈软件系统的代理！

```python
load_dotenv(override=True)

prompt = """Analyze the CI health for facebook/react repository.

Examine the most recent runs of the 'CI' workflow and provide:
1. Current status and what triggered the run (push, PR, schedule, etc.)
2. If failing: identify the specific failing jobs/tests and assess severity
3. If passing: note any concerning patterns (long duration, flaky history)
4. Recommended actions with priority (critical/high/medium/low)

Provide a concise operational summary suitable for an on-call engineer.
Do not create issues or PRs - this is a read-only analysis."""

github_mcp: dict[str, Any] = {
    "github": {
        "command": "docker",
        "args": [
            "run",
            "-i",
            "--rm",
            "-e",
            "GITHUB_PERSONAL_ACCESS_TOKEN",
            "ghcr.io/github/github-mcp-server",
        ],
        "env": {"GITHUB_PERSONAL_ACCESS_TOKEN": os.environ.get("GITHUB_TOKEN")},
    }
}

messages = []
async with ClaudeSDKClient(
    options=ClaudeAgentOptions(
        model="claude-opus-5-5",
        mcp_servers=github_mcp,
        allowed_tools=["mcp__github"],
        # IMPORTANT: disallowed_tools is required to actually RESTRICT tool usage.
        # Without this, allowed_tools only controls permission prompting, not availability.
        # The agent would still have access to Bash (and could use `gh` CLI instead of MCP).
        disallowed_tools=["Bash", "Agent", "WebSearch", "WebFetch"],
        permission_mode="acceptEdits",
        setting_sources=[],
    )
) as agent:
    await agent.query(prompt)
    async for msg in agent.receive_response():
        print_activity(msg)
        messages.append(msg)
```


```python
display(Markdown(f"\nResult:\n{messages[-1].result}"))
```


```python
reset_activity_context()
visualize_conversation(messages)
```


```python
reset_activity_context()
display_agent_response(messages)
```


### 将可观测性代理用作模块 {#observability-agent-as-module}

`observability_agent/agent.py` 模块将可观测性模式封装为可复用的 `send_query` 函数。它在内部导入并使用来自 `utils.agent_visualizer` 的共享可视化工具：
- **`reset_activity_context()`**：在每次查询开始时自动调用
- **`print_activity()`**：在执行过程中提供实时反馈
- **`display_agent_response()`**：呈现最终结果（由 `display_result` 参数控制）

这意味着你只需编写少量代码即可使用该模块：

```python
# Reload the module to pick up any changes (useful during development)
from observability_agent.agent import send_query

# The module handles activity display, context reset, and result visualization internally
result = await send_query(
    "Check the CI status for the last 2 runs in anthropics/claude-agent-sdk-python. Just do 3 tool calls, be efficient."
)
```


多轮对话也能无缝进行——只需传入 `continue_conversation=True`：

```python
# Example 2: Multi-turn conversation for deeper monitoring
result1 = await send_query("What's the current CI status for facebook/react?")
```


```python
# Continue the conversation to dig deeper
result2 = await send_query(
    "Are there any flaky tests in the recent failures? You can only make one tool call.",
    continue_conversation=True,
)
```


## 总结 {#conclusion}

我们演示了 Claude Code SDK 如何通过模型上下文协议（MCP）实现与外部系统的无缝集成。从通过 Git MCP 服务器执行本地 Git 操作开始，我们逐步扩展到完整的 GitHub 平台集成，并获得了 100 多种 GitHub 专用工具。这使我们的代理从本地助手转变为强大的可观测性系统，能够监控工作流、分析 CI/CD 故障，并为生产系统提供可执行的见解。

通过将 MCP 服务器连接到代理，我们创建了一个自主可观测性系统，它可以监控 GitHub Actions 工作流，区分真实故障与安全限制，并对测试失败进行详细分析。该系统展示了代理如何积极参与 DevOps 工作流，从被动监控迈向智能事件响应。

至此，我们暂时结束 Claude Code SDK 教程系列的学习之旅。我们从简单的研究代理逐步进阶到复杂的多代理编排，最终实现通过 MCP 集成外部系统。这些模式共同构成了构建生产就绪型智能代理系统的基础，使其能够处理现实世界的复杂性，同时满足治理、合规和可观测性要求。

### 你在所有笔记本中学到的内容 {#what-youve-learned-across-all-notebooks}

**来自笔记本 00（研究代理）**
- 使用 `query()` 和 `ClaudeSDKClient` 掌握 SDK 核心基础知识
- 使用 WebSearch 和 Read 等工具
- 简单的代理循环和对话管理

**来自笔记本 01（幕僚长）**
- 高级功能：记忆、输出风格、规划模式
- 通过子代理实现多代理协作
- 通过钩子和自定义命令实现治理
- 面向企业的代理架构

**来自笔记本 02（可观测性代理）**
- 通过 MCP 服务器集成外部系统
- 实时监控和事件响应
- 生产工作流自动化
- 可扩展的代理部署模式

这三个代理的完整实现分别位于各自的目录（`research_agent/`、`chief_of_staff_agent/`、`observability_agent/`）中，可供你参考并集成到生产系统中。
