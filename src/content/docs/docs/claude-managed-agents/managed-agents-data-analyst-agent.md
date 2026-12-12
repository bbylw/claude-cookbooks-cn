---
title: '使用 Claude Managed Agents 构建数据分析师智能体'
description: '每个团队里总有那么一个人，会拿到一份 CSV 文件，然后被问：“这里面有什么值得关注的？”在本教程中，你将构建一个智能体来回答这个问题：上传 CSV 文件，获取一份带有交互式图表的叙述式 HTML 报告。'
lastUpdated: 2026-04-08
sidebar:
  order: 1
---

## 简介 {#introduction}

每个团队里总有那么一个人，会拿到一份 CSV 文件，然后被问：“这里面有什么值得关注的？”在本教程中，你将构建一个智能体来回答这个问题：上传 CSV 文件，获取一份带有交互式图表的叙述式 HTML 报告。

你将在 [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) 上运行它。这是 Anthropic 提供的托管运行时，专为有状态、可使用工具的智能体打造，基于四个核心概念：

- **智能体**：模型、系统提示词、工具、MCP 服务器和技能
- **环境**：配置好的容器模板（软件包、网络访问权限）
- **会话**：在环境中运行的智能体实例，执行特定任务并生成输出
- **事件**：应用程序与智能体之间交换的消息（用户轮次、工具结果、状态更新）

智能体加上环境，就构成了一个会话。你可以将数据作为资源挂载到会话中，然后通过发送事件来驱动智能体，并读取返回的事件流。

Anthropic 会为你处理沙箱、工具执行和上下文管理。如果你需要完全掌控智能体循环和部署，可以改用 [Claude Agent SDK](https://platform.claude.com/docs/en/api/agent-sdk/overview)。

### 你将学到什么 {#what-youll-learn}

完成本教程后，你将能够：

- 设置可重复使用的环境和数据分析智能体
- 向智能体提供数据集供其分析
- 观察智能体运行时的进度
- 下载报告和它生成的其他文件

### 前提条件 {#prerequisites}

- Python 3.11+
- 从 [Console](https://platform.claude.com/settings/keys) 获取 Anthropic API 密钥，并将其设置为 `ANTHROPIC_API_KEY`

安装依赖项：

```python
%%capture
%pip install -q "anthropic>=2.0.0" python-dotenv
```

```python
from pathlib import Path
from anthropic import Anthropic
from dotenv import load_dotenv, set_key
load_dotenv()
client = Anthropic()
MODEL = "claude-sonnet-5-5"
```

## 1. 创建环境 {#1-create-an-environment}

**环境**是一份可重复使用的容器规范。在这里声明 `pandas` 和 `plotly`，意味着每个会话启动时都会预先安装它们，这样智能体就能立即开始分析，而不必先运行 `pip install`。这里将网络设置为 `unrestricted`，这样智能体就可以从 CDN 加载 plotly；但这也会让它访问互联网的任何位置，因此在生产环境中，请改用[主机允许列表](https://platform.claude.com/docs/en/managed-agents/environments)。

```python
env = client.beta.environments.create(name="cookbook-data-analyst-env", config={"type": "cloud", "networking": {"type": "unrestricted"}, "packages": {"type": "packages", "pip": ["pandas", "plotly"]}})
```

## 2. 创建智能体 {#2-create-the-agent}

**智能体**将模型与系统提示词及一组工具组合在一起。输出质量主要取决于系统提示词；这里的提示词强调叙述结构、由具体数字支持的发现，以及在单个 HTML 文件中嵌入多个 plotly 图表的正确方式。

[`agent_toolset_20260401`](https://platform.claude.com/docs/en/managed-agents/tools) 提供八种工具：`bash`、`read`、`write`、`edit`、`glob`、`grep`、`web_fetch` 和 `web_search`。这里所有工具都设为 `always_allow`，并禁用了两个网络工具，因为本次分析在离线环境中进行。

```python
ANALYST_SYSTEM_PROMPT = """You are a senior data analyst producing a publication-quality report. Style: Professional and precise. Let the data speak with concrete numbers. Short paragraphs between charts. Lead with the most actionable finding. Execution: write .py scripts and run them. Sample large tables instead of loading everything. Sanity-check key metrics before building narrative around them. Charts: build each chart as its own go.Figure(), embed with fig.to_html(include_plotlyjs=False, full_html=False), load plotly from CDN once in head. Always set marker_color and template simple_white. Output: write a single self-contained report.html to /mnt/session/outputs/ with inline CSS, 3+ embedded plotly charts, and a closing section of actionable recommendations. Confirm Saved: report.html when done."""
agent = client.beta.agents.create(name="cookbook-data-analyst", metadata={"anthropic_cookbook": "claude-cookbooks/data-analyst-agent"}, model=MODEL, system=ANALYST_SYSTEM_PROMPT, tools=[{"type": "agent_toolset_20260401", "default_config": {"enabled": True, "permission_policy": {"type": "always_allow"}}, "configs": [{"name": "web_search", "enabled": False}, {"name": "web_fetch", "enabled": False}]}])
```

## 3. 上传数据集 {#3-upload-the-dataset}

随附的示例 CSV 有 50 行，因此分析会在几分钟内完成。你可以在这里换成任意 CSV 文件（或包含多个 CSV 的 zip 文件）；其余流程完全相同。

```python
DATA_PATH = Path("example_data/data_analyst_agent/sales_data.csv")
with DATA_PATH.open("rb") as f:
    dataset = client.beta.files.upload(file=(DATA_PATH.name, f, "text/csv"))
print(f"Uploaded {DATA_PATH.name} ({dataset.size_bytes} bytes) as {dataset.id}")
```

## 4. 创建会话并发送任务 {#4-create-a-session-and-send-the-task}

**会话**将智能体与环境以及任何已挂载的文件关联起来。传入 `{"type": "agent", "id": ..., "version": ...}`，即可复用你在上面创建的、具有指定版本的智能体。`resources` 会将上传的文件挂载到容器内给定的绝对路径。创建会话后，发送一条包含任务的 `user.message` 事件：分析 CSV，并生成带有交互式图表的叙述式 HTML 报告。然后持续接收事件，直到会话结束；打印进度，最后从会话输出中下载 report.html。

## 5. 清理 {#5-stream-the-run}

完成后，删除你创建的会话资源（智能体、环境、上传的文件），以免为未使用的资源继续付费。
