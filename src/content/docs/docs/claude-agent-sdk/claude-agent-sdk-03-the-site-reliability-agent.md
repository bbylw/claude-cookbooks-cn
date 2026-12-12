---
title: 'SRE 事件响应智能体'
description: '凌晨 3 点，寻呼机响起，API 开始返回 500 错误。你睡眼惺忪地盯着仪表盘，在十几个服务之间关联指标和日志，而客户受到的影响每分钟都在扩大。本 Notebook 将构建一个 SRE 事件响应智能体，让它自主处理整个工作流程：调查事件、找出根本原因、实施修复措施，并记录结果。'
lastUpdated: 2026-02-16
sidebar:
  order: 4
---

## 简介 {#introduction}

凌晨 3 点，寻呼机响起，API 开始返回 500 错误。你睡眼惺忪地盯着仪表盘，在十几个服务之间关联指标和日志，而客户受到的影响每分钟都在扩大。本 Notebook 将构建一个 **SRE 事件响应智能体**，让它自主处理整个工作流程：调查事件、找出根本原因、实施修复措施，并记录结果。

在 Notebook 02 中，我们构建了一个能够从外部系统*读取*信息的可观测性智能体。本 Notebook 更进一步：智能体还可以**采取行动**，编辑配置文件并重启服务，以修复它发现的问题。它使用 [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-python)，并配合 [MCP](https://modelcontextprotocol.io/introduction) 工具，以受限方式安全访问基础设施。

### 你将学到 {#what-youll-learn}

- 如何通过限制目录、命令允许列表和验证钩子来限定 MCP 工具的范围，从而为智能体提供对基础设施的**安全写入权限**
- 为什么**清晰的工具描述**比复杂的提示词更能有效引导智能体自主行动
- 智能体如何综合**生产环境中的各类信号**，例如指标、日志、告警和配置，形成连贯的诊断结论，而这些结论无法从任何单一数据源中独立得出
- 如何构建**人在回路中的工作流程**，将调查与修复分开，让你掌控智能体何时自主采取行动

最后，我们还会介绍如何将智能体连接到你自己的基础设施，并扩展接入团队已有的平台。

### 前提条件 {#prerequisites}

运行本 Notebook 需要：

- 本地运行的 **Docker**，用于模拟基础设施（[安装指南](https://docs.docker.com/get-docker/)）
- **Anthropic API key**，用于通过 Claude Agent SDK 运行智能体（[获取 API key](https://platform.claude.com/)）
- **Python 3.11+**，并已安装 `claude-agent-sdk` 和 `httpx` 包
- 与本 Notebook 位于同一目录中的 **[`infra_setup.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/infra_setup.py)** 和 **[`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py)**（仓库中已包含）

运行本 Notebook 的核心步骤不需要其他外部账户。基础设施（PostgreSQL、Prometheus、API 服务器）完全在本地 Docker 容器中运行。后续章节将介绍如何扩展智能体，以接入外部生产服务。

> **从 [cookbooks repo](https://github.com/anthropics/claude-cookbooks) 运行？** 运行 Notebook 前，请确保当前工作目录为 `claude_agent_sdk/site_reliability_agent/`。

## 步骤 0：环境设置 {#step-0-environment-setup}

在此目录中创建一个 `.env` 文件，并填入你的 Anthropic API key：

```
ANTHROPIC_API_KEY=your-key-here
```

```python
%%capture
%pip install claude-agent-sdk httpx python-dotenv
```


```python
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ResultMessage,
    TextBlock,
    ToolUseBlock,
    query,
)

load_dotenv()

if not os.environ.get("ANTHROPIC_API_KEY"):
    raise ValueError("ANTHROPIC_API_KEY not set. Add it to a .env file.")

MODEL = "claude-opus-5-5"
```


## 步骤 1：生成基础设施文件 {#step-1-generate-infrastructure-files}

我们在本 Notebook 旁提供了两个配套文件：

1. **[`infra_setup.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/infra_setup.py)** — 生成基于 Docker 的基础设施（Compose 配置、Prometheus、API 服务器、流量生成器）。请查看此文件，了解如何设置本地环境来测试智能体。
2. **[`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py)** — 智能体与之通信的 MCP 工具服务器。这是最值得仔细阅读的文件，它展示了如何定义工具、实现安全范围受限的处理程序，以及如何使用 JSON-RPC 将所有部分连接起来。如果你正在构建自己的智能体集成，请参照此模式，了解如何为智能体提供完成任务所需的恰当工具。

### 步骤 1a：基础设施设置 {#step-1a-infrastructure-setup}

[`infra_setup.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/infra_setup.py) 会生成一个完整的本地环境，用于模拟生产事件：

- **`config/docker-compose.yml`** — 定义四个服务：PostgreSQL（数据库）、API 服务器（用于查询数据库的 FastAPI 应用）、流量生成器（持续发送 HTTP 请求以模拟负载）和 Prometheus（从 API 服务器抓取指标）。我们将在这个系统中制造故障并修复它。
- **`config/prometheus.yml`** — 配置 Prometheus 每 5 秒抓取一次 API 服务器的 `/metrics` 端点，让我们能够实时查看错误率、延迟和数据库连接使用情况。
- **`config/api-server.env`** — API 服务器的环境变量，包括 `DB_POOL_SIZE`（我们将错误配置此参数来触发事件）。
- **`services/api_server.py`** — 一个 FastAPI 应用，用于处理 HTTP 请求、连接 PostgreSQL 并公开 Prometheus 指标。它会记录请求数、延迟直方图和数据库连接池仪表值。
- **`scripts/traffic_generator.py`** — 持续向 API 服务器发送请求流，确保指标持续产生。这样一来，Prometheus 就能立即发现事件。
- **`hooks/`** — 安全钩子脚本（稍后在步骤 5 中填充）。

如果你要将其改造为适用于自己的基础设施，可以用连接到真实服务的配置替换这些生成的文件，但整体模式（Docker Compose + Prometheus + 已埋点的服务）保持不变。

```python
assert os.path.exists("infra_setup.py"), (
    "infra_setup.py not found — ensure both setup scripts are in the same directory as this notebook."
)

subprocess.run([sys.executable, "infra_setup.py"], check=True)  # noqa: S603, S607
```


### 步骤 1b：MCP 服务器 {#step-1b-the-mcp-server}

[`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py) 是 Claude Agent SDK 在执行智能体时作为子进程启动的工具服务器。它以独立 Python 文件的形式提供，方便你直接阅读和修改。

请花些时间查看 [`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py)，因为理解其结构是构建自己的智能体集成的关键。该服务器通过 stdin/stdout 实现 **JSON-RPC 协议**：当 Agent SDK 需要调用工具时，会向服务器的 stdin 写入请求；服务器将请求分发给相应的处理程序，并将结果写回 stdout。

该服务器在四个类别中注册了 **12 个工具**：

| 类别 | 工具 | 用途 |
|----------|-------|---------|
| **Prometheus** | `query_metrics`, `list_metrics`, `get_service_health` | 查询指标、发现可用数据、获取健康状况摘要 |
| **基础设施** | `read_config_file`, `edit_config_file`, `run_shell_command`, `get_container_logs` | 读取/写入配置、运行 Docker 命令、检查日志 |
| **诊断** | `get_logs`, `get_alerts`, `get_recent_deployments`, `execute_runbook` | 应用程序日志、告警历史、部署跟踪、结构化操作手册 |
| **文档** | `write_postmortem` | 将事件复盘报告写入磁盘 |

每个工具都带有 JSON Schema 定义和详尽的描述，智能体会读取这些描述来判断何时以及如何使用各个工具。编写良好的工具描述是影响智能体效能的最重要因素之一。

该服务器还包含用于 PagerDuty（事件管理）和 Confluence（事件复盘文档）的**生产环境扩展工具**；设置相应的 API key 后，这些工具就会启用。请参阅本 Notebook 末尾的“进一步探索”部分。

## 架构概览 {#architecture-overview}

SRE 智能体采用 **Model Context Protocol（MCP）** 模式：智能体通过 stdin/stdout 与作为独立子进程运行的工具服务器通信。

```
Claude Agent SDK  <-- query() loop streams responses
    │                                               
    ▼                                               
MCP Server (subprocess via stdio/JSON-RPC)          
    │                                               
    ├── Prometheus (metrics & health checks)        
    ├── Docker (container logs & commands)          
    └── Config Management (read/edit env files)     
```

**为什么使用子进程？** 将工具服务器作为独立进程运行可以实现隔离：即使工具处理程序崩溃或挂起，智能体也不会随之停止运行。这样还可以清晰地分离智能体的推理循环与基础设施访问层。

## 步骤 2：基础设施工具 — Docker 与配置管理 {#step-2-infrastructure-tools-docker-config-management}

任何 SRE 智能体的基础，都是检查和修改基础设施的能力。我们定义了两类工具：

- **读取工具**：`read_config_file`、`get_container_logs` — 可随时安全调用
- **写入工具**：`edit_config_file`、`run_shell_command` — 会修改状态，需要经过安全检查

每个工具都按照 MCP 协议定义为 JSON Schema 对象。智能体会读取这些描述，以判断何时以及如何使用各个工具。

```python
infrastructure_tools = [
    {
        "name": "read_config_file",
        "description": (
            "Read a configuration file from the project. "
            "Use this to inspect current configuration values during investigation. "
            "Common files: "
            "config/api-server.env (DB_POOL_SIZE, timeouts, etc.), "
            "config/docker-compose.yml (service definitions and resource limits)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "Relative path to config file (must be in config/ directory)",
                },
            },
            "required": ["path"],
        },
    },
    {
        "name": "edit_config_file",
        "description": (
            "Edit a configuration file to fix misconfigurations. "
            "ONLY use this for remediation after confirming the root cause. "
            "Restricted to files in the config/ directory."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "Relative path to config file (must be in config/ directory)",
                },
                "old_value": {
                    "type": "string",
                    "description": "The exact text to find and replace",
                },
                "new_value": {
                    "type": "string",
                    "description": "The new text to replace it with",
                },
            },
            "required": ["path", "old_value", "new_value"],
        },
    },
    {
        "name": "run_shell_command",
        "description": (
            "Run a shell command for infrastructure management. "
            "Restricted to docker-compose and docker commands only. "
            "Use for: restarting services, checking container status, rebuilding images."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "command": {
                    "type": "string",
                    "description": "Shell command (must start with 'docker-compose' or 'docker')",
                },
            },
            "required": ["command"],
        },
    },
    {
        "name": "get_container_logs",
        "description": (
            "Get recent logs from a Docker container. "
            "Use this to look for error messages, stack traces, or unusual patterns. "
            "Valid containers: api-server, postgres, prometheus, traffic-generator."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "container": {"type": "string", "description": "Container name"},
                "lines": {
                    "type": "integer",
                    "description": "Number of log lines (default 50)",
                    "default": 50,
                },
            },
            "required": ["container"],
        },
    },
]
```

### 基础设施工具处理程序 {#infrastructure-tool-handlers}

以下是各基础设施工具的处理程序实现。请特别注意写入工具上的安全检查——这些防护措施确保向代理授予真实基础设施访问权限是安全的：

- `edit_config_file` 将写入范围限制为仅 `config/` 目录
- `run_shell_command` 仅允许以 `docker-compose` 或 `docker` 开头的命令
- `get_container_logs` 会根据白名单验证容器名称

```python
SRE_PROJECT_ROOT = os.getcwd()


async def read_config_file(path: str) -> dict[str, Any]:
    """Read a config file, restricted to the config/ directory."""
    full_path = Path(os.path.join(SRE_PROJECT_ROOT, path)).resolve()
    allowed_root = Path(SRE_PROJECT_ROOT, "config").resolve()
    if not full_path.is_relative_to(allowed_root):
        return {
            "content": [{"type": "text", "text": "Error: Can only read from config/ directory"}],
            "isError": True,
        }
    with open(full_path) as f:
        content = f.read()
    return {"content": [{"type": "text", "text": content}], "isError": False}


async def edit_config_file(path: str, old_value: str, new_value: str) -> dict[str, Any]:
    """Edit a config file by replacing old_value with new_value. Restricted to config/ directory."""
    full_path = Path(os.path.join(SRE_PROJECT_ROOT, path)).resolve()
    allowed_root = Path(SRE_PROJECT_ROOT, "config").resolve()
    if not full_path.is_relative_to(allowed_root):
        return {
            "content": [
                {
                    "type": "text",
                    "text": "Error: Can only edit files in config/ directory",
                }
            ],
            "isError": True,
        }
    with open(full_path) as f:
        content = f.read()
    if old_value not in content:
        return {
            "content": [{"type": "text", "text": f"Error: '{old_value}' not found in {path}"}],
            "isError": True,
        }
    new_content = content.replace(old_value, new_value, 1)
    with open(full_path, "w") as f:
        f.write(new_content)
    return {
        "content": [
            {
                "type": "text",
                "text": f"Updated {path}: replaced '{old_value}' with '{new_value}'",
            }
        ],
        "isError": False,
    }


async def run_shell_command(command: str) -> dict[str, Any]:
    """Run a shell command. Restricted to docker/docker-compose commands."""
    args = shlex.split(command)
    if not args or args[0] not in ("docker-compose", "docker"):
        return {
            "content": [
                {
                    "type": "text",
                    "text": "Error: Only docker and docker-compose commands are allowed",
                }
            ],
            "isError": True,
        }
    result = subprocess.run(args, capture_output=True, text=True, cwd=SRE_PROJECT_ROOT, timeout=60)  # noqa: S603
    output = result.stdout + result.stderr
    return {
        "content": [{"type": "text", "text": output or "(no output)"}],
        "isError": result.returncode != 0,
    }


async def get_container_logs(container: str, lines: int = 50) -> dict[str, Any]:
    """Get container logs. Validates container name against whitelist."""
    allowed = {"api-server", "postgres", "prometheus", "traffic-generator"}
    if container not in allowed:
        return {
            "content": [{"type": "text", "text": f"Error: Container must be one of {allowed}"}],
            "isError": True,
        }
    result = subprocess.run(  # noqa: S603
        [  # noqa: S607
            "docker-compose",
            "-f",
            "config/docker-compose.yml",
            "logs",
            "--tail",
            str(lines),
            container,
        ],
        capture_output=True,
        text=True,
        cwd=SRE_PROJECT_ROOT,
    )
    return {
        "content": [{"type": "text", "text": result.stdout or result.stderr or "(no logs)"}],
        "isError": False,
    }
```


## 第 3 步：Prometheus — 指标与健康检查 {#step-3-prometheus-metrics-health-checks}

Prometheus 是 SRE 代理的可观测性层。它提供定量信号，用于指示是否出现问题，例如错误率飙升、延迟上升或数据库连接耗尽。

我们定义了三个 Prometheus 工具：

- **`query_metrics`** — 运行任意 PromQL 查询（代理可以根据正在调查的问题自行构造查询）
- **`list_metrics`** — 查找有哪些可用指标
- **`get_service_health`** — 预先构建的健康摘要，通过一次调用检查错误率、延迟和 DB 连接

```python
PROMETHEUS_URL = "http://localhost:9090"

prometheus_tools = [
    {
        "name": "query_metrics",
        "description": (
            "Query Prometheus metrics using PromQL. "
            "Common investigation queries: "
            'Error rate: rate(http_requests_total{status="500"}[1m]), '
            'Error ratio: sum(rate(http_requests_total{status="500"}[1m])) by (service) / sum(rate(http_requests_total[1m])) by (service), '
            "DB connections: db_connections_active, "
            'Latency P99: http_request_duration_milliseconds{quantile="0.99"}, '
            "CPU usage: process_cpu_seconds_total."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "promql": {"type": "string", "description": "PromQL query expression"},
            },
            "required": ["promql"],
        },
    },
    {
        "name": "list_metrics",
        "description": "List all available Prometheus metric names. Use this to discover what metrics are being collected.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_service_health",
        "description": (
            "Get a comprehensive health summary for all services. "
            "Returns error rates, latency percentiles, and DB connection status in one call. "
            "Use this as a starting point for any investigation."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
]
```


### Prometheus 工具处理程序 {#prometheus-tool-handlers}

以下处理程序会查询 Prometheus HTTP API。`get_service_health` 将多个 PromQL 查询汇总为一份结构化健康报告，让代理在决定深入调查的方向之前快速了解整体情况。

```python
async def query_metrics(promql: str) -> dict[str, Any]:
    """Query Prometheus with a PromQL expression."""
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(
                f"{PROMETHEUS_URL}/api/v1/query",
                params={"query": promql},
                timeout=10.0,
            )
            response.raise_for_status()
            data = response.json()

        if data["status"] != "success" or not data["data"]["result"]:
            return {
                "content": [{"type": "text", "text": f"No results for query: {promql}"}],
                "isError": False,
            }

        results = []
        for r in data["data"]["result"]:
            metric = r["metric"]
            value = r["value"][1] if "value" in r else "N/A"
            label = ", ".join(f"{k}={v}" for k, v in metric.items() if k != "__name__")
            name = metric.get("__name__", "")
            results.append(f"{name}{{{label}}}: {value}")

        return {
            "content": [{"type": "text", "text": "\n".join(results)}],
            "isError": False,
        }
    except Exception as e:
        return {
            "content": [{"type": "text", "text": f"Prometheus query error: {e}"}],
            "isError": True,
        }


async def list_metrics() -> dict[str, Any]:
    """List all available Prometheus metric names."""
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(
                f"{PROMETHEUS_URL}/api/v1/label/__name__/values", timeout=10.0
            )
            response.raise_for_status()
            data = response.json()
        metrics = data.get("data", [])
        return {
            "content": [
                {
                    "type": "text",
                    "text": f"Available metrics ({len(metrics)}):\n" + "\n".join(sorted(metrics)),
                }
            ],
            "isError": False,
        }
    except Exception as e:
        return {
            "content": [{"type": "text", "text": f"Error listing metrics: {e}"}],
            "isError": True,
        }


async def get_service_health() -> dict[str, Any]:
    """Get a comprehensive health summary across all services."""
    health_queries = {
        "error_rate_per_service": 'sum(rate(http_requests_total{status="500"}[1m])) by (service)',
        "request_rate_per_service": "sum(rate(http_requests_total[1m])) by (service)",
        "p99_latency": 'http_request_duration_milliseconds{quantile="0.99"}',
        "p50_latency": 'http_request_duration_milliseconds{quantile="0.5"}',
        "db_connections_active": "db_connections_active",
        "db_pool_size": "db_pool_size",
    }
    results = {}
    try:
        async with httpx.AsyncClient() as client:
            for name, promql in health_queries.items():
                response = await client.get(
                    f"{PROMETHEUS_URL}/api/v1/query",
                    params={"query": promql},
                    timeout=10.0,
                )
                data = response.json()
                if data["status"] == "success" and data["data"]["result"]:
                    for r in data["data"]["result"]:
                        label = r["metric"].get("service", r["metric"].get("__name__", name))
                        results[f"{name}[{label}]"] = r["value"][1]
                else:
                    results[name] = "no data"

        summary = "Service Health Summary:\n"
        for k, v in sorted(results.items()):
            summary += f"  {k}: {v}\n"
        return {"content": [{"type": "text", "text": summary}], "isError": False}
    except Exception as e:
        return {
            "content": [{"type": "text", "text": f"Health check error: {e}"}],
            "isError": True,
        }
```


## 第 4 步：组装工具注册表 {#step-4-assembling-the-tool-registry}

现在，我们将所有工具定义合并到一个注册表中。MCP 服务器 ([`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py)) 还包含了我们在 notebook 中定义之外的其他工具：

- `get_logs` — 检索应用程序级日志
- `get_alerts` — 告警历史记录（模拟）
- `get_recent_deployments` — 部署跟踪（模拟）
- `execute_runbook` — 结构化调查操作手册
- `write_postmortem` — 事件文档记录

```python
ALL_TOOLS = infrastructure_tools + prometheus_tools
```


### MCP 服务器协议参考 {#mcp-server-protocol-reference}

MCP 服务器作为独立进程运行，并通过 stdin/stdout 使用 JSON-RPC 进行通信。当 Claude Agent SDK 需要调用工具时，它会发送请求；服务器将请求路由至相应的处理程序并返回结果。

服务器处理四种 JSON-RPC 方法：
- `initialize` — 与 SDK 握手（返回服务器功能）
- `notifications/initialized` — 确认（无需响应）
- `tools/list` — 返回所有可用的工具架构
- `tools/call` — 执行特定工具并返回结果

服务器循环从 stdin 读取 JSON-RPC 请求，将请求分派给相应的处理程序，并将结果写回 stdout：

```python
async def main():
    reader = asyncio.StreamReader()
    protocol = asyncio.StreamReaderProtocol(reader)
    await loop.connect_read_pipe(lambda: protocol, sys.stdin)

    while True:
        line = await reader.readline()
        request = json.loads(line)

        if request["method"] == "initialize":
            send_result(request["id"], server_info)
        elif request["method"] == "tools/list":
            send_result(request["id"], {"tools": ALL_TOOLS})
        elif request["method"] == "tools/call":
            result = await dispatch(request["params"])
            send_result(request["id"], result)
```

每次工具调用的流程如下：SDK 发送 JSON-RPC 请求 → 服务器将请求分派给处理程序 → 处理程序返回结果 → SDK 接收响应。完整实现请参阅 [`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py)。

## 第 5 步：安全钩子 — 写入操作的防护措施 {#step-5-safety-hooks-guardrails-on-write-operations}

MCP 工具处理程序包含基本的安全检查（限制目录、允许的命令前缀）。钩子提供第二层防护：这些 shell 脚本会验证代理所更改内容的*内容本身*，而不仅仅是检查代理在*哪里*进行更改。

钩子会在工具执行前自动运行。如果 `PreToolUse` 钩子以非零状态码退出，该工具调用就会被**阻止**。随后，代理会看到错误，并必须调整其处理方式。

[`infra_setup.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/infra_setup.py) 会在 `hooks/` 目录中生成两个钩子脚本：

1. **`validate_pool_size.sh`** — 从 `edit_config_file` 调用中解析 `new_value` 字段。如果新的 `DB_POOL_SIZE` 值超出安全范围（5–100），钩子将以非零状态码退出，从而阻止编辑。
2. **`validate_config_before_deploy.sh`** — 在重新部署 api-server 的 `run_shell_command` 调用之前触发。该脚本读取 `config/api-server.env`，如果 `DB_POOL_SIZE` 超出安全范围，就会阻止部署。

以下代理配置会将这两个钩子注册为 `PreToolUse` 钩子——SDK 会在相应工具执行前自动运行它们。

## 第 6 步：基线 — 代理面对健康系统时的表现 {#step-6-baseline-the-agent-on-a-healthy-system}

在引入故障之前，我们先启动 Docker 堆栈，并让代理针对一个**健康**系统运行。这将建立基线——代理应报告所有服务均运行正常。

我们启动所有服务（PostgreSQL、API 服务器、流量生成器、Prometheus），等待指标开始流入，然后让代理进行调查。

```python
config_path = os.path.join(SRE_PROJECT_ROOT, "config", "api-server.env")
with open(config_path) as f:
    content = f.read()
if "DB_POOL_SIZE=1" in content:
    with open(config_path, "w") as f:
        f.write(content.replace("DB_POOL_SIZE=1", "DB_POOL_SIZE=20"))

result = subprocess.run(  # noqa: S603
    ["docker-compose", "-f", "config/docker-compose.yml", "up", "-d"],  # noqa: S607
    cwd=SRE_PROJECT_ROOT,
    capture_output=True,
    text=True,
    check=True,
)

print("Waiting for Prometheus to begin scraping metrics...")
time.sleep(30)
print("Metrics are flowing.")
```


### 配置代理 {#configure-the-agent}

在这里，我们将所有内容整合起来，使用 Claude Agent SDK 构建代理。

下面的**系统提示**刻意保持简单。它为 Claude 提供通用的调查方法（从健康检查开始，深入查看指标，检查日志，并关联调查结果），但并不规定要调用哪些工具、调用顺序，也不规定如何解读结果。Claude 足够智能，仅凭工具描述就能自行判断。

这是构建有效代理的关键要点：要让 Claude 能够访问合适的工具和环境，以便执行任务。MCP 服务器的工具定义（你可以在 [`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py) 中查看）会告诉 Claude 每个工具的用途、需要哪些输入，以及何时使用。借助这些上下文和代理循环，Claude 能够自主形成假设、选择合适的工具、解读结果，并调整调查方向——就像经验丰富的 SRE 一样。

```python
SYSTEM_PROMPT = """You are an expert SRE incident response bot. Your job is to investigate
production incidents quickly and thoroughly.

Investigation approach:
1. Start with get_service_health for a quick overview
2. Drill into error rates to identify affected services
3. Check latency — high latency often precedes errors
4. Investigate resources — DB connections, CPU, memory
5. Read container logs for specific error messages
6. Check config files for misconfigurations
7. Correlate and conclude — connect symptoms to root cause

Note: The api-server has baseline error noise (~0.1-0.2 errors/sec). Focus on significant spikes.

Be thorough but efficient. Always explain your reasoning."""
```


```python
MCP_SERVER_PATH = Path(SRE_PROJECT_ROOT) / "sre_mcp_server.py"
assert MCP_SERVER_PATH.exists(), f"MCP server not found at {MCP_SERVER_PATH}"

HOOKS_DIR = os.path.join(SRE_PROJECT_ROOT, "hooks")

options = ClaudeAgentOptions(
    system_prompt=SYSTEM_PROMPT,
    mcp_servers={
        "sre": {
            "command": sys.executable,
            "args": [str(MCP_SERVER_PATH)],
        }
    },
    allowed_tools=[
        # Investigation tools
        "mcp__sre__query_metrics",
        "mcp__sre__list_metrics",
        "mcp__sre__get_service_health",
        "mcp__sre__get_logs",
        "mcp__sre__get_alerts",
        "mcp__sre__get_recent_deployments",
        "mcp__sre__execute_runbook",
        # Remediation tools
        "mcp__sre__read_config_file",
        "mcp__sre__edit_config_file",
        "mcp__sre__run_shell_command",
        "mcp__sre__get_container_logs",
        # Documentation tools
        "mcp__sre__write_postmortem",
    ],
    hooks={
        "PreToolUse": [
            {
                "matcher": "mcp__sre__edit_config_file",
                "hooks": [
                    {
                        "type": "command",
                        "command": f"bash {HOOKS_DIR}/validate_pool_size.sh",
                    }
                ],
            },
            {
                "matcher": "mcp__sre__run_shell_command",
                "hooks": [
                    {
                        "type": "command",
                        "command": f"bash {HOOKS_DIR}/validate_config_before_deploy.sh",
                    }
                ],
            },
        ],
    },
    permission_mode="acceptEdits",
    model=MODEL,
    # Keep the run self-contained: don't load user/project Claude Code settings.
    setting_sources=[],
)
```


### 运行基线健康检查 {#run-baseline-health-check}

现在，代理将调查这个健康系统。它应查询指标、检查服务健康状况，并确认一切运行正常。

```python
incident_report = """Check the health of all services and give me a quick status report.
Check error rates, latency, and DB connections."""
```


```python
messages = []
async for message in query(prompt=incident_report, options=options):
    if isinstance(message, AssistantMessage):
        for block in message.content:
            if isinstance(block, TextBlock) and block.text.strip():
                print(f"\n{block.text.strip()}")
            elif isinstance(block, ToolUseBlock):
                tool_name = block.name.replace("mcp__sre__", "")
                print(f"\n[Tool] {tool_name}")
    elif isinstance(message, ResultMessage):
        if message.is_error:
            print(f"\nERROR: {message.result}")
    messages.append(message)
```


## 第 7 步：触发事件 {#step-7-triggering-the-incident}

现在，我们引入一个破坏性更改，观察代理如何诊断并修复问题。

这次事件模拟了经典的 SRE 场景：**数据库连接池耗尽**。我们将 API 服务器的连接池从 20 个连接缩减到 1 个。由于流量生成器持续发送请求，单个连接会立即不堪重负，导致：

- 500 错误率飙升至 20% 以上
- P99 延迟跃升至 1000ms 以上
- DB 连接池显示已耗尽
- 容器日志中充斥连接超时错误

这正是那种会在深夜呼叫工程师处理的事件。

**预期结果**：配置更改生效，api-server 重新部署，30 秒后即可在 Prometheus 指标中看到该事件。

> **运行下一个单元格之前**，请打开 `config/api-server.env`，并记下 `DB_POOL_SIZE=20`。下面的单元格会将其改为 `1` 并重新部署——之后请再次检查该文件，确认更改已生效。

```python
config_path = os.path.join(SRE_PROJECT_ROOT, "config", "api-server.env")
with open(config_path) as f:
    content = f.read()

content = content.replace("DB_POOL_SIZE=20", "DB_POOL_SIZE=1")
with open(config_path, "w") as f:
    f.write(content)

subprocess.run(  # noqa: S603
    ["docker-compose", "-f", "config/docker-compose.yml", "up", "-d", "api-server"],  # noqa: S607
    cwd=SRE_PROJECT_ROOT,
    capture_output=True,
    text=True,
    check=True,
)

print("Fault injected: DB_POOL_SIZE=1. Waiting 30s for error metrics to accumulate...")
time.sleep(30)
print("Error successfully injected.")
```


### 在 Prometheus 中验证事件 {#verify-the-incident-in-prometheus}

将问题交给代理之前，先花点时间确认 Prometheus 中能看到该事件。在浏览器中打开 [http://localhost:9090](http://localhost:9090)，然后尝试运行此 PromQL 查询：

```
rate(http_requests_total{status="500"}[1m])
```
点击“Graph”选项卡后，你应该会看到 `/api/users` 端点的错误率飙升。基线期间，该错误率接近于零；现在应该已显著升高。

这些正是代理会自主发现的信号。不同之处在于，代理还会将这些信号关联起来，追溯到 `config/api-server.env` 中的问题，修复错误配置，重新部署并验证修复效果——这一切都不需要告诉它要运行哪些查询或要查找什么。

### 第 7a 步：调查事件 {#step-7a-investigate-the-incident}

首先，我们让代理**仅进行调查**——诊断问题，但不采取任何补救措施。提示刻意写得比较模糊，类似值班工程师从用户投诉中收到的信息。代理必须自行判断其余事项。

观察代理如何逐步开展调查：
- 它先进行全面的健康检查，然后将范围缩小到出现故障的服务
- 它根据发现的情况选择要运行的 PromQL 查询（而不是照着脚本执行）
- 它关联多个信号（错误率 + 延迟 + DB 连接 + 日志）以作出诊断
- 它读取配置文件以确认根本原因

**预期结果**：代理识别出 `DB_POOL_SIZE=1` 是此次事件的根本原因。

```python
incident_report = """We're getting reports of API errors and timeouts from users.
Something is wrong with the api-server. Please investigate thoroughly:
- Check service health and error rates
- Look at DB connections and latency
- Check container logs for errors
- Look at the config files for any misconfigurations
- Identify the root cause

Report your findings but do NOT apply any fixes yet."""
```

```python
investigation_messages = []
async for message in query(prompt=incident_report, options=options):
    if isinstance(message, AssistantMessage):
        for block in message.content:
            if isinstance(block, TextBlock) and block.text.strip():
                print(f"\n{block.text.strip()}")
            elif isinstance(block, ToolUseBlock):
                tool_name = block.name.replace("mcp__sre__", "")
                print(f"\n[Tool] {tool_name}")
    elif isinstance(message, ResultMessage):
        if message.is_error:
            print(f"\nERROR: {message.result}")
    investigation_messages.append(message)
```


### 调查要点 {#takeaways-from-the-investigation}

查看上方智能体的输出。请注意以下几点：

1. **智能体自行选择了调查路径。** 我们给了它一个含糊的提示（“api-server 好像出了问题”），它便自行决定要调用哪些工具、查询哪些指标，以及如何关联这些信号。系统提示提供了通用方法，但智能体会根据每一步发现的情况进行调整。

2. **工具描述影响了工具选择。** 无需告诉智能体“使用 `query_metrics` 运行 `rate(http_requests_total{status="500"}[1m])`”——它会读取工具描述，理解可以通过 PromQL 查询错误率，并自行构造正确的查询。这就是为什么投入精力编写清晰、详尽的工具描述，比编写复杂提示更重要。

3. **智能体循环支持多步推理。** 单次 LLM 调用无法完成这项任务。智能体需要先观察健康指标，发现异常，再查询具体错误率、检查数据库连接、读取日志，随后读取配置文件，让每一步的结果为下一步提供依据。这种“观察 → 推理 → 行动”的循环，正是智能体能够胜任运维任务的原因。

4. **这种模式具有通用性。** 相同的架构（MCP 工具 + 智能体循环 + 简单的系统提示）也适用于竞争情报、基础设施分析、部署验证和合规审计等其他运维领域。关键在于为你的领域定义合适且范围明确的工具集。

现在让智能体应用修复方案。

### 步骤 7b：应用修复方案 {#step-7b-apply-the-fix}

现在让智能体**修复**它诊断出的问题。这是一个单独的步骤，因为在生产环境中，你可能希望由人工先审核诊断结果，再授权执行修复。这是思考智能体开发中人机协作的一个好例子：哪些时候希望智能体自主执行，哪些时候又需要人工参与？

> **运行下一个单元格之前**，打开 `config/api-server.env` 并确认 `DB_POOL_SIZE=1`——这是智能体需要修复的错误状态。智能体运行后，再检查该文件，确认其已恢复为 `20`。

智能体应当：
1. 编辑 `config/api-server.env`，将 `DB_POOL_SIZE` 恢复为 `20`
2. 使用修复后的配置重新部署 api-server
3. 重新检查健康指标，验证修复结果
4. 撰写一份记录此次事件的事后总结

**预期输出**：智能体修复配置、重新部署、确认指标恢复正常，并撰写事后总结。

```python
fix_prompt = """Based on your investigation, the root cause is DB_POOL_SIZE=1 in config/api-server.env.
Please:
1. Fix the configuration by editing config/api-server.env to set DB_POOL_SIZE back to 20
2. Redeploy the api-server using run_shell_command with docker-compose
3. Wait a moment, then verify the fix by checking service health metrics
4. Write a post-mortem using the write_postmortem tool documenting what happened, the root cause, and the fix."""
```


```python
remediation_messages = []
async for message in query(prompt=fix_prompt, options=options):
    if isinstance(message, AssistantMessage):
        for block in message.content:
            if isinstance(block, TextBlock) and block.text.strip():
                print(f"\n{block.text.strip()}")
            elif isinstance(block, ToolUseBlock):
                tool_name = block.name.replace("mcp__sre__", "")
                print(f"\n[Tool] {tool_name}")
    elif isinstance(message, ResultMessage):
        if message.is_error:
            print(f"\nERROR: {message.result}")
    remediation_messages.append(message)
```


### 事件摘要 {#incident-summary}

智能体分两个阶段处理了完整的事件生命周期：
- **调查**：使用只读工具诊断根本原因
- **修复**：使用写入权限修复配置、重新部署并记录事件

这种分离反映了现实世界中的事件响应流程：诊断与行动是不同的阶段，通常由不同人员执行，或需要不同级别的授权。

> **检查结果**：打开 `config/api-server.env`，确认 `DB_POOL_SIZE` 已恢复为 `20`。然后查看 `postmortems/` 目录，找到智能体生成的事件报告——报告应包含摘要、根本原因分析、时间线和后续行动项。

## 步骤 8：清理 {#step-8-cleanup}

智能体应已在修复过程中将 `DB_POOL_SIZE` 恢复为 `20`。下方单元格会验证修复结果、关闭 Docker 服务栈，并显示智能体撰写的任何事后总结。

```python
config_path = os.path.join(SRE_PROJECT_ROOT, "config", "api-server.env")
with open(config_path) as f:
    content = f.read()
if "DB_POOL_SIZE=1" in content:
    with open(config_path, "w") as f:
        f.write(content.replace("DB_POOL_SIZE=1", "DB_POOL_SIZE=20"))
    print("Config still had DB_POOL_SIZE=1 — restored to 20")
else:
    print("DB_POOL_SIZE=20 confirmed (agent fixed it successfully)")

subprocess.run(  # noqa: S603
    ["docker-compose", "-f", "config/docker-compose.yml", "down"],  # noqa: S607
    cwd=SRE_PROJECT_ROOT,
    capture_output=True,
    text=True,
    check=True,
)
print("Docker stack stopped.")

postmortems_dir = os.path.join(SRE_PROJECT_ROOT, "postmortems")
if os.path.exists(postmortems_dir):
    files = sorted(os.listdir(postmortems_dir))
    if files:
        print(f"\nPost-mortem: postmortems/{files[-1]}")
        with open(os.path.join(postmortems_dir, files[-1])) as f:
            print(f.read())
```


---

## 扩展智能体：技能与运行手册 {#extending-the-agent-skills-runbooks}

上文构建的智能体是通用型的。它可以查询 Prometheus、读取日志和编辑配置，但并未包含任何针对你基础设施的组织内部知识。实际上，SRE 团队会维护运行手册、升级策略和事后总结模板，以记录来之不易的运维经验。你可以将这些知识编码为智能体会自动遵循的**技能**。

技能是一些 Markdown 文件，用于告诉智能体*何时*以及*如何*应用特定领域的流程。下面是一个示例技能文件，用于教智能体识别常见的事件模式：

```markdown
---
name: runbook
description: Execute documented runbooks for common SRE incidents.
---

## When to Use This Skill

Trigger this skill when you identify one of these patterns:

### Database Connection Exhaustion
- `db_connections_active` > 90
- "too many connections" in logs

### High Latency Cascade
- P99 latency > 1000ms on api-server
- Latency spreading to downstream services

## Workflow
1. Identify the incident type from symptoms
2. Call `execute_runbook` with `phase="investigate"`
3. Follow the diagnostic steps
4. Call `execute_runbook` with `phase="remediate"`
5. Present remediation options before taking action
```

通过 `ClaudeAgentOptions` 将技能传递给智能体：

```python
options = ClaudeAgentOptions(
    system_prompt=SYSTEM_PROMPT,
    skills=[
        ".claude/skills/runbook/SKILL.md",
        ".claude/skills/postmortem/SKILL.md",
        ".claude/skills/code-review/SKILL.md",
    ],
    mcp_servers={"sre": {...}},
)
```

你可以为自己的环境构建以下技能：

- **事件运行手册** — 将团队现有的运行手册编码进去，让智能体遵循既定流程
- **事后总结模板** — 统一事后总结的结构，使其符合组织格式
- **升级策略** — 告知智能体各项服务归属哪个团队，以及何时需要升级处理
- **变更审查** — 在应用配置变更前，根据检查清单进行验证

---

## 更进一步：生产环境集成 {#going-further-production-integrations}

本笔记本中构建的智能体是调查与修复引擎。要将其部署到生产环境中，你可以把它集成到团队已有的平台中。MCP 服务器模式让这一过程简单直接：将外部 API 封装为带有清晰描述的 MCP 工具，把工具添加到 `allowed_tools`，智能体便会自动发现它们。

```
                         ┌─────────────────┐                                  
                         │  Slack          │  Messaging interface             
                         │  @SRE Bot help! │  Engineers report incidents here 
                         └────────┬────────┘                                  
                                  │                                           
                                  ▼                                           
┌──────────────┐      ┌─────────────────────┐      ┌─────────────────┐        
│  PagerDuty   │◄────▶│   Claude Agent SDK  │◄────▶│  Confluence     │        
│  Incidents   │      │   + MCP Server      │      │  Post-mortems   │        
│  On-call     │      │                     │      │  Knowledge base │        
└──────────────┘      └─────────────────────┘      └─────────────────┘        
```

[`sre_mcp_server.py`](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk/site_reliability_agent/sre_mcp_server.py) 已包含 PagerDuty 和 Confluence 的完整实现。这些工具是**按条件注册**的：只有设置了相应的 API 密钥，它们才会出现。这意味着你只需添加环境变量即可启用它们，无需修改代码。

### 配置凭据 {#setting-up-credentials}

在项目根目录下创建一个 `.env` 文件，填入你想启用的集成所需的凭据：

```bash
# PagerDuty (https://support.pagerduty.com/docs/api-access-keys)
PAGERDUTY_API_KEY=your-pagerduty-api-key
PAGERDUTY_SERVICE_ID=your-service-id          # The service to create incidents against
PAGERDUTY_FROM_EMAIL=oncall@yourcompany.com   # Email associated with your PagerDuty account

# Confluence (https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/)
CONFLUENCE_BASE_URL=https://yourcompany.atlassian.net/wiki
CONFLUENCE_API_TOKEN=your-confluence-api-token
CONFLUENCE_USER_EMAIL=you@yourcompany.com
CONFLUENCE_SPACE_KEY=SRE                      # Confluence space for post-mortems
CONFLUENCE_PARENT_PAGE_ID=12345               # Parent page ID for post-mortem pages
```

MCP 服务器启动时，会检查这些环境变量。如果设置了 `PAGERDUTY_API_KEY`，则会提供 4 个 PagerDuty 工具。如果设置了 `CONFLUENCE_BASE_URL` 和 `CONFLUENCE_API_TOKEN`，则会提供 3 个 Confluence 工具。智能体会通过 `tools/list` 自动发现这些工具。

### PagerDuty：事件管理 {#pagerduty-incident-management}

智能体可以在创建事件前检查是否已有相关事件，以避免重复；创建新事件通知值班人员；在调查期间确认事件；并在修复后添加详细备注并解决事件。

| 工具 | 用途 |
|------|---------|
| `pagerduty_list_incidents` | 检查是否已有相关事件 |
| `pagerduty_create_incident` | 通知值班工程师 |
| `pagerduty_update_incident` | 确认事件或将其标记为已解决 |
| `pagerduty_get_incident` | 获取事件详情 |

### Confluence：知识库 {#confluence-knowledge-base}
解决问题后，智能体可以利用已有的调查上下文，在 Confluence 中生成包含摘要、时间线、根本原因、影响和行动项等部分的结构化事后复盘页面。这取代了本 notebook 中使用的本地 `write_postmortem` 工具。

| 工具 | 用途 |
|------|---------|
| `confluence_create_postmortem` | 生成结构化事后复盘页面 |
| `confluence_list_postmortems` | 搜索以往事件 |
| `confluence_get_page` | 获取现有页面 |

### Slack：消息交互界面 {#slack-messaging-interface}

工程师在 Slack 频道中提及智能体，即可与其交互。智能体会在对话线程中展开调查，并实时流式传输工具调用和调查结果。同一线程中的后续消息会延续对话。Slack 集成需要单独的部署文件（例如使用 `slack-bolt` 的 [`sre_bot_slack.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/examples/sre_bot_slack.py)），以监听 @提及并将消息转发给智能体。实现示例请参见 [`examples/sre_bot_slack.py`](https://github.com/anthropics/claude-cookbooks/blob/main/claude_agent_sdk/examples/sre_bot_slack.py)。

### 在智能体中启用工具 {#enabling-tools-in-the-agent}

在智能体配置的 `allowed_tools` 中添加集成工具：

```python
options = ClaudeAgentOptions(
    ...
    allowed_tools=[
        # ... existing investigation + remediation tools ...

        # PagerDuty (requires PAGERDUTY_API_KEY, PAGERDUTY_SERVICE_ID)
        "mcp__sre__pagerduty_create_incident",
        "mcp__sre__pagerduty_update_incident",
        "mcp__sre__pagerduty_get_incident",
        "mcp__sre__pagerduty_list_incidents",

        # Confluence (requires CONFLUENCE_BASE_URL, CONFLUENCE_API_TOKEN)
        "mcp__sre__confluence_create_postmortem",
        "mcp__sre__confluence_get_page",
        "mcp__sre__confluence_list_postmortems",
    ],
)
```

无需修改系统提示词或 MCP 服务器。智能体会从服务器发现新工具，并在适当时使用它们。

## 总结 {#conclusion}

本 notebook 展示了为 Claude 提供智能体循环和适当工具后会发生什么。借助一条简单的系统提示词和通用调查指南，Claude 利用 12 个描述完善的 MCP 工具，自主完成了以下工作：

- 查询 Prometheus，检测错误率和延迟是否升高
- 关联多个信号，将问题范围缩小至数据库连接耗尽
- 查看容器日志，验证假设
- 检查配置文件，找出根本原因
- 修改配置、重新部署服务并验证修复效果
- 在事后复盘中记录整个事件

智能体自行决定调用哪些工具、编写什么查询，以及如何解读结果，并根据每一步的发现调整方法。这就是智能体循环的强大之处：**观察 → 推理 → 行动 → 重复**。

下图展示了本 notebook 中构建的智能体如何扩展到生产部署。核心智能体循环（Claude Agent SDK）保持不变；变化的是接入的工具、平台和技能。在本 notebook 中，我们使用了 Prometheus 和 Docker。在生产环境中，你可以添加用于 Kubernetes、Slack、Confluence 和自有可观测性技术栈的 MCP 服务器，以及自定义 Skills 和 Hooks。每个 MCP 服务器都会提供一组限定范围的工具，供智能体自动发现。想想你的值班工程师在处理事件时会使用哪些工具——这些就是你可以构建的工具。

![SRE Agent Architecture](https://raw.githubusercontent.com/anthropics/claude-cookbooks/main/claude_agent_sdk/site_reliability_agent/examples/architecture_diagram.png)

### 从 Notebook 02 到 Notebook 03 {#from-notebook-02-to-notebook-03}

在 Notebook 02 中，智能体可以通过查询指标、检查 CI 状态和查看日志来观察系统。在本 notebook 中，智能体可以采取行动。从只读观察跨越到读写式修复，正是智能体在生产环境中真正发挥作用的关键。核心设计洞见是：通过内置安全检查的狭义 MCP 工具提供写入权限，而不是开放广泛的 shell 访问权限。

### 后续方向 {#where-to-go-from-here}

同样的模式（智能体循环 + 限定范围的工具 + 简单提示词）适用于许多智能体用例，例如：

**运维与基础设施：**
- **安全事件分诊** — 关联告警、检查访问日志、隔离受影响系统
- **基础设施成本分析** — 查询云 API、找出浪费并提出和应用优化方案
- **部署验证** — 检查部署后的健康指标；如果发现异常则回滚

**业务流程自动化：**
- **电子邮件分诊与回复** — 阅读收到的邮件、判断紧急程度、起草回复，并在需要时升级处理
- **客户支持分流** — 分析工单、调取相关文档、建议解决方案并更新 CRM
- **发票处理** — 从文档中提取数据、与采购订单核对，并标记差异

**研究与分析：**
- **竞争情报** — 监控信息来源、提取关键信号并汇总成结构化简报
- **合规审计** — 根据政策扫描配置、标记违规项并生成报告
- **数据管道监控** — 检查数据时效性、验证行数，并在发现异常时发出告警

在每种情况下，方法都相同：为涉及的系统定义限定范围的工具，为 Claude 提供智能体循环，并编写描述目标的提示词。
