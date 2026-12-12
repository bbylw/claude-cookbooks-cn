---
title: 'Claude Skills 简介'
description: '了解如何使用 Claude 的 Skills 功能，通过 Excel、PowerPoint 和 PDF 生成来创建专业文档、分析数据并自动化业务工作流。'
lastUpdated: 2025-10-14
sidebar:
  order: 1
---

了解如何使用 Claude 的 Skills 功能，通过 Excel、PowerPoint 和 PDF 生成来创建专业文档、分析数据并自动化业务工作流。

> **观看实际演示：** 你将了解的 Skills 为 Claude 的文件创建能力提供支持！查看 **[Claude 创建文件](https://www.anthropic.com/news/create-files)**，了解这些 Skills 如何让 Claude 直接在 Claude.ai 中创建和编辑文档。

## 目录 {#table-of-contents}

1. [设置与安装](#setup)
2. [了解 Skills](#understanding)
3. [发现可用的 Skills](#discovering)
4. [快速入门：Excel](#excel-quickstart)
5. [快速入门：PowerPoint](#powerpoint-quickstart)
6. [快速入门：PDF](#pdf-quickstart)
7. [故障排除](#troubleshooting)

## 1. 设置与安装 {#setup}

### 前提条件 {#prerequisites}

开始之前，请确保你具备：
- Python 3.8 或更高版本
- 从 [console.anthropic.com](https://console.anthropic.com/) 获取的 Anthropic API 密钥

### 环境设置（仅首次需要） {#environment-setup-first-time-only}

**如果你尚未设置环境**，请按照以下步骤操作：

#### 步骤 1：创建虚拟环境 {#step-1-create-virtual-environment}

```bash
# Navigate to the skills directory
cd /path/to/claude-cookbooks/skills

# Create virtual environment
python -m venv venv

# Activate it
source venv/bin/activate  # On macOS/Linux
# OR
venv\Scripts\activate     # On Windows
```

#### 步骤 2：安装依赖项 {#step-2-install-dependencies}

```bash
# With venv activated, install requirements
pip install -r requirements.txt
```

#### 步骤 3：在 VSCode/Jupyter 中选择内核 {#step-3-select-kernel-in-vscodejupyter}

**在 VSCode 中：**
1. 打开此 notebook
2. 点击右上角的内核选择器（例如，“Python 3.11.x”）
3. 选择“Python Environments...”
4. 选择 `./venv/bin/python` 解释器

**在 Jupyter 中：**
1. 在 Kernel 菜单中选择 → Change Kernel
2. 选择与你的 venv 对应的内核

#### 步骤 4：配置 API 密钥 {#step-4-configure-api-key}

```bash
# Copy the example file
cp .env.example .env

# Edit .env and add your API key:
# ANTHROPIC_API_KEY=sk-ant-api03-...
```

### 快速检查安装 {#quick-installation-check}

运行下面的单元格，确认环境设置正确：

**如果上方出现任何 ❌ 或 ⚠️ 警告**，请先完成设置步骤再继续。

**如果 anthropic SDK 版本过旧（需要 2.0.0 或更高版本）：**
```bash
pip install "anthropic>=2.0.0"
```
然后**重新启动 Jupyter 内核**，以加载新版本。

---

### API 配置 {#api-configuration}

现在，我们来加载 API 密钥并配置客户端：

### API 配置 {#api-configuration-1}

**⚠️ 重要提示**：请在 skills 目录中创建 `.env` 文件：

```bash
# Copy the example file
cp ../.env.example ../.env
```

然后编辑 `../.env`，添加你的 Anthropic API 密钥。

```python
import os
import sys
from pathlib import Path

# Add parent directory to path for imports
sys.path.insert(0, str(Path.cwd().parent))


from anthropic import Anthropic
from dotenv import load_dotenv

# Import our file utilities
from file_utils import (
    download_all_files,
    extract_file_ids,
    get_file_info,
    print_download_summary,
)

# Load environment variables from parent directory
load_dotenv(Path.cwd().parent / ".env")

API_KEY = os.getenv("ANTHROPIC_API_KEY")
MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")

if not API_KEY:
    raise ValueError(
        "ANTHROPIC_API_KEY not found. Copy ../.env.example to ../.env and add your API key."
    )

# Initialize client
# Note: We'll add beta headers per-request when using Skills
client = Anthropic(api_key=API_KEY)

# Create outputs directory if it doesn't exist
OUTPUT_DIR = Path.cwd().parent / "outputs"
OUTPUT_DIR.mkdir(exist_ok=True)

print("✓ API key loaded")
print(f"✓ Using model: {MODEL}")
print(f"✓ Output directory: {OUTPUT_DIR}")
print("\n📝 Note: Beta headers will be added per-request when using Skills")
```


### 测试连接 {#test-connection}

我们来验证 API 连接是否正常：

```python
# Simple test to verify API connection
test_response = client.messages.create(
    model=MODEL,
    max_tokens=1024,
    messages=[
        {
            "role": "user",
            "content": "Say 'Connection successful!' if you can read this.",
        }
    ],
)

print("API Test Response:")
print("".join(block.text for block in test_response.content if block.type == "text"))
print(
    f"\n✓ Token usage: {test_response.usage.input_tokens} in, {test_response.usage.output_tokens} out"
)
```


## 2. 了解 Skills {#understanding}

### 什么是 Skills？ {#what-are-skills}

**Skills** 是由指令、可执行代码和资源组成的结构化包，能赋予 Claude 针对特定任务的专业能力。你可以把它们看作 Claude 能够发现并动态加载的“专业知识包”。

📖 阅读我们的工程博客文章：[通过 Skills 赋能智能体，应对真实世界](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)

### Skills 为何重要 {#why-skills-matter}

了解 MCP（模型上下文协议）和工具后，你可能会想知道 Skills 为什么重要：

- **Skills 的层级高于**单个工具——它们将指令、代码和资源组合在一起
- **Skills 可以组合使用**——多个 skill 能够无缝协作
- **Skills 高效**——渐进式披露意味着你只需为实际使用的内容付费
- **Skills 包含经过验证的代码**——可靠运行的辅助脚本可以节省时间并减少错误

### 主要优势 {#key-benefits}

- **专家级表现**：无需经历学习过程，即可获得专业成果
- **经过验证的辅助脚本**：Skills 包含经过测试、可正常运行的代码，Claude 可以立即使用
- **组织知识**：将公司工作流和最佳实践打包
- **成本效益**：渐进式披露最大限度地减少 token 用量
- **可靠性**：经过预先测试的脚本意味着更少的错误和更稳定的结果
- **节省时间**：Claude 使用现成方案，而不是从零开始生成代码
- **可组合**：多个 skill 可以协同处理复杂工作流

### 渐进式披露架构 {#progressive-disclosure-architecture}

Skills 使用三级加载模型：

![渐进式披露——Skills 如何加载](https://github.com/anthropics/claude-cookbooks/raw/main/skills/assets/prog-disc-1.png)

1. **元数据**（名称：64 个字符，描述：1024 个字符）：Claude 可以看到 skill 名称和描述
2. **完整指令**（少于 5k 个 token）：skill 与当前任务相关时加载
3. **关联文件**：仅在需要时加载其他资源

![渐进式披露阶段](https://github.com/anthropics/claude-cookbooks/raw/main/skills/assets/prog-disc-2.png)

这种方式既能保持操作高效，又能按需提供深入的专业知识。起初，Claude 只能看到 SKILL.md YAML 前置元数据中的信息。只有当某个 skill 与当前任务相关时，Claude 才会加载完整内容，包括所有辅助脚本和资源。

### Skill 类型 {#skill-types}

| 类型 | 描述 | 示例 |
|------|-------------|----------|
| **Anthropic 管理** | 由 Anthropic 维护的预构建 skills | `xlsx`、`pptx`、`pdf`、`docx` |
| **自定义** | 用户为特定工作流定义的 skills | 品牌指南、财务模型 |

### Skills 概念概览 {#skills-conceptual-overview}

![Skills 概念示意图](https://github.com/anthropics/claude-cookbooks/raw/main/skills/assets/skills-conceptual-diagram.png)

此图说明了：
- **Skill 目录结构**：Skills 如何通过 SKILL.md 和支持文件进行组织
- **YAML 前置元数据**：Claude 初始时看到的元数据
- **渐进式加载**：Skills 如何按需被发现和加载
- **可组合性**：多个 Skills 如何在单个请求中协同工作

### Skills 如何与代码执行配合使用 {#how-skills-work-with-code-execution}

Skills 需要启用**代码执行**工具。以下是典型工作流：

```python
# Use client.beta.messages.create() for Skills support
response = client.beta.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=4096,
    container={
        "skills": [
            {"type": "anthropic", "skill_id": "xlsx", "version": "latest"}
        ]
    },
    tools=[{"type": "code_execution_20250825", "name": "code_execution"}],
    messages=[{"role": "user", "content": "Create an Excel file..."}],
    # Use betas parameter instead of extra_headers
    betas=["code-execution-2025-08-25", "files-api-2025-04-14", "skills-2025-10-02"]
)
```

**会发生什么：**
1. Claude 收到请求，其中已加载 xlsx skill
2. Claude 使用代码执行来创建文件
3. 响应中包含所创建文件的 `file_id`
4. 你使用 **Files API** 下载文件

**重要提示：Beta API**
- 使用 `client.beta.messages.create()`（而不是 `client.messages.create()`）
- `container` 参数仅在 beta API 中可用
- 使用 `betas` 参数启用 beta 功能：
  - `code-execution-2025-08-25` - 启用代码执行
  - `files-api-2025-04-14` - 下载文件所必需
  - `skills-2025-10-02` - 启用 Skills 功能

⚠️ **注意**：使用 Skills 时，请务必在请求中包含 code_execution 工具。

### 优化 Token 用量 {#token-usage-optimization}

与在提示词中提供指令相比，Skills 能大幅减少 token 用量：

| 方式 | Token 成本 | 表现 |
|----------|------------|-------------|
| 手动提供指令 | 每个请求 5,000-10,000 个 token | 质量不定 |
| Skills（仅元数据） | 极少（仅名称/描述） | 专家级 |
| Skills（完整加载） | 使用 skill 时约 5,000 个 token | 专家级 |

**显著优势：** 你可以在提示词中加入多个 skills，而不会让提示词变得臃肿。每个 skill 在实际使用前只需占用元数据（名称 + 描述）的 token。

**示例**：创建带格式的 Excel 文件
- 不使用 Skills：需要约 8,000 个 token，预先解释所有 Excel 功能
- 使用 Skills：初始元数据开销极少，只有调用 Excel skill 时才需要约 5,000 个 token
- **重要认识**：98% 的节省适用于初始上下文。开始使用 skill 后，就会加载完整指令。

**其他优势：**
- Skills 包含已验证可用的辅助脚本，提升可靠性
- Claude 使用经过验证的代码模式，而不是从头生成代码，从而节省时间
- 结果更加一致、专业

### ⏱️ 预计生成时间 {#-expected-generation-times}

**⚠️ 重要提示**：使用 Skills 生成文档需要执行代码和创建文件，这需要时间。请耐心等待单元格执行完毕。

**观察到的生成时间：**
- **Excel 文件**：约 2 分钟（包含图表和格式设置）
- **PowerPoint 演示文稿**：约 1-2 分钟（包含图表的简单 2 页演示文稿）
- **PDF 文档**：约 40-60 秒（简单文档）

**预期情况：**
- 单元格运行时会显示 `[*]`
- 你可能会看到“Executing...”状态持续 1-2 分钟
- **不要中断单元格**——请让它完整执行

**💡 建议：**
1. **从简单示例开始**：先用最简示例确认设置无误
2. **逐步增加复杂度**：逐步添加功能
3. **耐心等待**：操作通常需要 40 秒到 2 分钟
4. **注意**：非常复杂的文档可能需要更长时间——请让示例保持精简

## 3. 发现可用的 Skills {#discovering}

### 列出所有内置 Skills {#list-all-built-in-skills}

我们来看看有哪些由 Anthropic 管理的 skills 可用：

```python
# List all available Anthropic skills
# Note: the Skills API is GA in SDK 2.x (client.skills), no beta header needed
skills_response = client.skills.list(source="anthropic")

print("Available Anthropic-Managed Skills:")
print("=" * 80)

for skill in skills_response.data:
    print(f"\n📦 Skill ID: {skill.id}")
    print(f"   Name: {skill.display_name}")
    print(f"   Latest Version: {skill.latest_version_id}")
    print(f"   Created: {skill.created_at}")

    # Get version details
    try:
        version_info = client.skills.versions.retrieve(
            skill_id=skill.id, version=skill.latest_version_id
        )
        print(f"   Name: {version_info.name}")
        print(f"   Description: {version_info.description}")
    except Exception as e:
        print(f"   (Unable to fetch version details: {e})")

print(f"\n\n✓ Found {len(skills_response.data)} Anthropic-managed skills")
```


### 了解 Skill 元数据 {#understanding-skill-metadata}

每个 skill 都有：
- **skill_id**：唯一标识符（例如，“xlsx”、“pptx”）
- **version**：版本号或 `"latest"`
- **name**：易于阅读的名称
- **description**：skill 的功能说明
- **directory**：skill 的文件夹结构

### 版本策略 {#versioning-strategy}

- Anthropic skills 建议使用 `"latest"`
- Anthropic 会自动更新 skills
- 在生产环境中固定特定版本，以确保稳定性
- 自定义 skills 使用纪元时间戳作为版本

### 示例：月度预算电子表格 {#excel-quickstart}

我们将从两个示例开始——一个简短的一句话提示和一个详细请求。

#### 简单示例（1-2 行） {#simple-example-1-2-lines}
首先，我们来看看 Skills 如何处理最简提示：

```python
# Simple prompt - Skills handle the complexity
prompt = "Create a quarterly sales report Excel file with revenue data and a chart"
```

#### 详细示例 {#detailed-example}
如需更多控制，可以提供具体要求：
- 收入和支出类别
- 总额计算公式
- 基本格式设置

### 示例：月度预算电子表格 {#example-monthly-budget-spreadsheet}

我们将创建一个简单的预算电子表格，其中包含：
- 收入和支出类别
- 总额计算公式
- 基本格式设置

**⏱️ 注意**：生成 Excel 通常需要 **1-2 分钟**（包含图表和格式设置）。单元格运行时会显示 `[*]`——请耐心等待！

```python
# Create an Excel budget spreadsheet
excel_response = client.beta.messages.create(  # Note: Using beta.messages for Skills support
    model=MODEL,
    max_tokens=4096,
    container={"skills": [{"type": "anthropic", "skill_id": "xlsx", "version": "latest"}]},
    tools=[{"type": "code_execution_20250825", "name": "code_execution"}],
    messages=[
        {
            "role": "user",
            "content": """Create a monthly budget Excel spreadsheet with the following:

Income:
- Salary: $5,000
- Freelance: $1,200
- Investments: $300

Expenses:
- Rent: $1,500
- Utilities: $200
- Groceries: $600
- Transportation: $300
- Entertainment: $400
- Savings: $1,000

Include:
1. Formulas to calculate total income and total expenses
2. A formula for net savings (income - expenses)
3. Format currency values properly
4. Add a simple column chart showing income vs expenses
5. Use professional formatting with headers
""",
        }
    ],
    # Use betas parameter for beta features
    betas=["code-execution-2025-08-25", "files-api-2025-04-14", "skills-2025-10-02"],
)

print("Excel Response:")
print("=" * 80)
for content in excel_response.content:
    if content.type == "text":
        print(content.text)
    elif content.type == "tool_use":
        print(f"\n🔧 Tool: {content.name}")
        if hasattr(content, "input"):
            print(f"   Input preview: {str(content.input)[:200]}...")

print("\n\n📊 Token Usage:")
print(f"   Input: {excel_response.usage.input_tokens}")
print(f"   Output: {excel_response.usage.output_tokens}")
```


### 下载 Excel 文件 {#download-the-excel-file}

现在，我们来提取 file_id 并下载生成的 Excel 文件：

```python
# Extract file IDs from the response
file_ids = extract_file_ids(excel_response)

if file_ids:
    print(f"✓ Found {len(file_ids)} file(s)\n")

    # Download all files
    results = download_all_files(
        client, excel_response, output_dir=str(OUTPUT_DIR), prefix="budget_"
    )

    # Print summary
    print_download_summary(results)

    # Show file details
    for file_id in file_ids:
        info = get_file_info(client, file_id)
        if info:
            print("\n📄 File Details:")
            print(f"   Filename: {info['filename']}")
            print(f"   Size: {info['size'] / 1024:.1f} KB")
            print(f"   Created: {info['created_at']}")
else:
    print("❌ No files found in response")
    print("\nDebug: Response content types:")
    for i, content in enumerate(excel_response.content):
        print(f"  {i}. {content.type}")
```


**✨ 刚才发生了什么？**

1. Claude 使用 `xlsx` skill 创建了专业的 Excel 文件
2. skill 处理了所有 Excel 专属的格式设置和公式
3. 文件在 Claude 的代码执行环境中创建
4. 我们从响应中提取了 `file_id`
5. 我们使用 Files API 下载了文件
6. 文件现已保存到 `outputs/budget_*.xlsx`

在 Excel 中打开文件，查看结果！

## 5. 快速入门：PowerPoint {#powerpoint-quickstart}

现在，我们使用 `pptx` skill 创建一份 PowerPoint 演示文稿。

### 示例：营收演示文稿 {#example-revenue-presentation}

#### 简单示例（1 行） {#simple-example-1-line}
```python
# Minimal prompt - let Skills handle the details
prompt = "Create an executive summary presentation with 3 slides about Q3 results"
```

#### 详细示例 {#detailed-example-1}
**注意**：这里有意保持简单（2 页幻灯片、1 个图表），以尽量缩短生成时间并展示核心功能。

### 示例：简单营收演示文稿 {#example-simple-revenue-presentation}

**注意**：这里有意保持简单（2 页幻灯片、1 个图表），以尽量缩短生成时间并展示核心功能。

```python
# Create a PowerPoint presentation
pptx_response = client.beta.messages.create(
    model=MODEL,
    max_tokens=4096,
    container={"skills": [{"type": "anthropic", "skill_id": "pptx", "version": "latest"}]},
    tools=[{"type": "code_execution_20250825", "name": "code_execution"}],
    messages=[
        {
            "role": "user",
            "content": """Create a simple 2-slide PowerPoint presentation:

Slide 1: Title slide
- Title: "Q3 2025 Results"
- Subtitle: "Acme Corporation"

Slide 2: Revenue Overview
- Title: "Quarterly Revenue"
- Add a simple column chart showing:
  - Q1: $12M
  - Q2: $13M
  - Q3: $14M

Use clean, professional formatting.
""",
        }
    ],
    betas=["code-execution-2025-08-25", "files-api-2025-04-14", "skills-2025-10-02"],
)

print("PowerPoint Response:")
print("=" * 80)
for content in pptx_response.content:
    if content.type == "text":
        print(content.text)

print("\n\n📊 Token Usage:")
print(f"   Input: {pptx_response.usage.input_tokens}")
print(f"   Output: {pptx_response.usage.output_tokens}")
```


### 下载 PowerPoint 文件 {#download-the-powerpoint-file}

```python
# Download the PowerPoint file
file_ids = extract_file_ids(pptx_response)

if file_ids:
    results = download_all_files(
        client, pptx_response, output_dir=str(OUTPUT_DIR), prefix="q3_review_"
    )

    print_download_summary(results)

    print("\n✅ Open the presentation in PowerPoint or Google Slides to view!")
else:
    print("❌ No files found in response")
```


**⏱️ 注意**：生成简单 PDF 文档通常需要 **1-2 分钟**。单元格运行时会显示 `[*]`——请耐心等待！

### 示例：PDF 文档 {#pdf-quickstart}

#### 简单示例（1 行） {#simple-example-1-line-1}
```python
# Quick PDF generation
prompt = "Create a professional invoice PDF for $500 consulting services"
```

#### 详细示例：收据 {#detailed-example-receipt}
**注意**：这里有意保持简单，以确保格式整洁。

### 示例：简单收据 {#example-simple-receipt}

**注意**：这里有意保持简单，以确保格式整洁。

```python
# Create a PDF receipt
pdf_response = client.beta.messages.create(
    model=MODEL,
    max_tokens=4096,
    container={"skills": [{"type": "anthropic", "skill_id": "pdf", "version": "latest"}]},
    tools=[{"type": "code_execution_20250825", "name": "code_execution"}],
    messages=[
        {
            "role": "user",
            "content": """Create a simple receipt PDF:

RECEIPT

Acme Corporation
Date: January 15, 2025
Receipt #: RCT-2025-001

Customer: Jane Smith

Items:
- Product A: $50.00
- Product B: $75.00
- Product C: $25.00

Subtotal: $150.00
Tax (8%): $12.00
Total: $162.00

Thank you for your business!

Use simple, clean formatting with clear sections.
""",
        }
    ],
    betas=["code-execution-2025-08-25", "files-api-2025-04-14", "skills-2025-10-02"],
)

print("PDF Response:")
print("=" * 80)
for content in pdf_response.content:
    if content.type == "text":
        print(content.text)

print("\n\n📊 Token Usage:")
print(f"   Input: {pdf_response.usage.input_tokens}")
print(f"   Output: {pdf_response.usage.output_tokens}")
```


### 下载并验证 PDF {#download-and-verify-the-pdf}

```python
# Download the PDF file
file_ids = extract_file_ids(pdf_response)

if file_ids:
    results = download_all_files(
        client, pdf_response, output_dir=str(OUTPUT_DIR), prefix="receipt_"
    )

    print_download_summary(results)

    # Verify PDF integrity
    for result in results:
        if result["success"]:
            file_path = result["output_path"]
            file_size = result["size"]

            # Basic PDF validation
            with open(file_path, "rb") as f:
                header = f.read(5)
                if header == b"%PDF-":
                    print(f"\n✅ PDF file is valid: {file_path}")
                    print(f"   File size: {file_size / 1024:.1f} KB")
                else:
                    print(f"\n⚠️ File may not be a valid PDF: {file_path}")
else:
    print("❌ No files found in response")
```


## 7. 故障排除 {#troubleshooting}

### 常见问题及解决方案 {#common-issues-and-solutions}

### 问题 1：未找到 API 密钥 {#issue-1-api-key-not-found}

**错误：**
```
ValueError: ANTHROPIC_API_KEY not found
```

**解决方案：**
1. 确认 `.env` 文件位于上级目录中
2. 检查是否已设置 `ANTHROPIC_API_KEY=sk-ant-api03-...`
3. 创建或编辑 `.env` 后，重新启动 Jupyter 内核

### 问题 2：无法识别 Container 参数 {#issue-2-container-parameter-not-recognized}

**错误：**
```
TypeError: Messages.create() got an unexpected keyword argument 'container'
```

**解决方案：**
使用 `client.beta.messages.create()`，而不是 `client.messages.create()`：
```python
# ✅ Correct - use beta.messages
response = client.beta.messages.create(
    model=MODEL,
    container={"skills": [...]},
    tools=[{"type": "code_execution_20250825", "name": "code_execution"}],
    messages=[...],
    betas=["code-execution-2025-08-25", "files-api-2025-04-14", "skills-2025-10-02"]
)

# ❌ Incorrect - regular messages doesn't support container
response = client.messages.create(
    model=MODEL,
    container={"skills": [...]},  # Error!
    messages=[...]
)
```

### 问题 3：Skills Beta 需要代码执行工具 {#issue-3-skills-beta-requires-code-execution-tool}

**错误：**
```
BadRequestError: Skills beta requires the code_execution tool to be included in the request.
```

**解决方案：**
使用 Skills 时，请务必包含 code_execution 工具：
```python
# ✅ Correct
response = client.beta.messages.create(
    model=MODEL,
    tools=[{"type": "code_execution_20250825", "name": "code_execution"}],
    messages=[...],
    betas=["...", "skills-2025-10-02"]
)

# ❌ Incorrect - missing code_execution tool
response = client.beta.messages.create(
    model=MODEL,
    messages=[...],
    betas=["...", "skills-2025-10-02"]
)
```

### 问题 4：响应中未找到文件 {#issue-4-no-files-found-in-response}

**错误：**
```
❌ No files found in response
```

**解决方案：**
1. 检查请求中是否包含代码执行工具
2. 确认 skill 已加载（检查响应内容）
3. 确保任务确实需要创建文件
4. 查看响应文本中是否有错误消息

### 问题 5：文件下载失败 {#issue-5-file-download-failed}

**错误：**
```
Error retrieving file: File not found
```

**解决方案：**
1. Anthropic 服务器上的文件可能有保存期限
2. 创建文件后立即下载
3. 检查是否从响应中正确提取了 file_id
4. 确认 betas 列表中包含 Files API beta

### Token 优化技巧 {#token-optimization-tips}

1. Anthropic skills 使用 `"latest"` 版本——自动进行优化
2. **批量操作**——尽可能在一次对话中创建多个文件
3. **复用容器**——使用先前响应中的 `container.id`，避免重新加载 skills
4. **明确具体**——清晰的指令意味着更少的迭代

### API 速率限制 {#api-rate-limiting}

如果遇到速率限制：
- 重试时采用指数退避策略
- 使用批处理来处理多个文件
- 考虑升级 API 套餐以获得更高的限制

## 后续步骤 {#next-steps}

🎉 **恭喜！** 你已了解 Claude Skills 的基础知识。

### 查看 Skills 实际演示 {#see-skills-in-action}

查看官方公告，了解这些 Skills 如何为 Claude 的文件创建能力提供支持：
- **[Claude 创建文件](https://www.anthropic.com/news/create-files)** - 了解 Skills 如何让 Claude 直接创建和编辑 Excel、PowerPoint 和 PDF 文件

### 继续学习： {#continue-learning}

- **[Notebook 2：财务应用](/docs/skills/skills-notebooks-02-skills-financial-applications/)** - 使用财务数据解决真实业务问题
- **[Notebook 3：自定义 Skills 开发](/docs/skills/skills-notebooks-03-skills-custom-development/)** - 构建你自己的专用 skills

### 支持文章： {#support-articles}

- 📚 **[按照你的工作方式教 Claude 使用 Skills](https://support.claude.com/en/articles/12580051-teach-claude-your-way-of-working-using-skills)** - 使用 Skills 的用户指南
- 🛠️ **[如何通过对话与 Claude 一起创建 skill](https://support.claude.com/en/articles/12599426-how-to-create-a-skill-with-claude-through-conversation)** - 交互式 skill 创建指南

### 资源： {#resources}

- [Claude API 文档](https://docs.anthropic.com/en/api/messages)
- [Skills 文档](https://docs.claude.com/en/docs/agents-and-tools/agent-skills/overview)
- [Skills 最佳实践](https://docs.claude.com/en/docs/agents-and-tools/agent-skills/best-practices)
- [Files API 文档](https://docs.claude.com/en/api/files-content)
- [Claude 支持](https://support.claude.com)

### 试试这些实验： {#try-these-experiments}

1. 先用简单的一行提示，看看 Skills 如何发挥作用
2. 修改预算示例，加入更多类别
3. 使用你自己的数据创建演示文稿
4. 生成结合文本和表格的 PDF 报告
5. 在单个请求中组合使用多个 skills
