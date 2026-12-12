---
title: '编排器-工作者工作流'
description: '你是否曾需要针对同一项任务获取多个视角，却无法预先判断哪些视角最有价值？编排器-工作者模式通过让一个中央 LLM 分析每项具体任务，并动态确定最适合委派给专业工作者 LLM 的子任务，解决了这个问题。'
lastUpdated: 2024-12-19
sidebar:
  order: 7
---

## 简介 {#introduction}

你是否曾需要针对同一项任务获取多个视角，却无法预先判断哪些视角最有价值？编排器-工作者模式通过让一个中央 LLM 分析每项具体任务，并动态确定最适合委派给专业工作者 LLM 的子任务，解决了这个问题。

传统方法要么需要手动多次编写提示词，要么使用硬编码的并行化方式，无论上下文如何都会生成相同的变体。

采用这种方法时，编排器 LLM 会分析任务，判断针对当前情况哪些变体最有价值，然后将任务委派给工作者 LLM，由它们分别生成各种变体。

### 你将构建什么 {#what-youll-build}

一个接收产品描述请求并能够：

1. 分析哪些类型的营销文案会有价值
2. 动态生成供工作者使用的专业任务描述
3. 生成针对不同受众优化的多个内容变体
4. 汇总并返回所有工作者协调完成的结果

### 前提条件 {#prerequisites}

- Python 3.9 或更高版本
- 将 Anthropic API 密钥设为环境变量：`export ANTHROPIC_API_KEY='your-key'`
- 具备提示词工程的基础知识
- 熟悉 Python 类和类型提示

### 何时使用此工作流 {#when-to-use-this-workflow}

对于无法预先预测所需子任务的复杂任务，这种工作流非常适用。它与简单并行化的关键区别在于灵活性——子任务不是预先定义好的，而是由编排器根据具体输入来确定。

**适合使用此模式的情况：**

- 任务需要多种不同的方法或视角
- 最合适的子任务取决于具体输入
- 你需要比较不同的策略或风格

**不适合使用此模式的情况：**

- 任务简单且只需单一输出（会带来不必要的复杂性）
- 延迟至关重要（多次 LLM 调用会增加开销）
- 子任务可预测且能够预先定义（使用更简单的并行化方式）

## 工作原理 {#how-it-works}

编排器-工作者模式分为两个阶段：

1. **分析与规划阶段**：编排器 LLM 接收任务和上下文，分析哪些方法会有价值，并以 XML 格式生成结构化的子任务描述。

2. **执行阶段**：每个工作者 LLM 会接收：
   - 用于提供上下文的原始任务
   - 特定的子任务类型及描述
   - 提供的任何其他上下文

编排器会在*运行时*决定要创建哪些子任务，因此这种方式比预定义的并行工作流更具适应性。

## 设置 {#setup}

### 安装 {#installation}
```bash
pip install anthropic
```

### 辅助函数 {#helper-functions}
此示例使用 [util.py](https://github.com/anthropics/claude-cookbooks/blob/main/patterns/agents/util.py) 中的辅助函数来调用 LLM 和解析 XML 响应：

- `llm_call(prompt, system_prompt="", model="claude-sonnet-5-5")`：向 Claude 发送提示词并返回文本响应
- `extract_xml(text, tag)`：使用正则表达式从 XML 标签中提取内容

这些实用工具会处理 API 身份验证（从环境中读取 `ANTHROPIC_API_KEY`），并为编排器-工作者模式提供简单的接口。你可以在 [util.py](https://github.com/anthropics/claude-cookbooks/blob/main/patterns/agents/util.py) 中查看完整实现。

## 实现 {#implementation}

`FlexibleOrchestrator` 类负责协调这两个阶段的工作流：

**关键设计决策：**
- 提示词采用模板形式，可接收运行时变量（`task`、`context`），提高灵活性
- 使用 XML 解析结构化输出（可靠且适合语言模型的格式）
- 工作者会同时收到原始任务和各自的具体指令，以便更好地理解上下文
- 错误处理会验证工作者是否返回了非空响应

实现中包含：
- `parse_tasks()`：将编排器的 XML 输出解析为结构化任务字典
- `FlexibleOrchestrator.process()`：主要协调逻辑，先调用编排器，再调用工作者
- 响应验证，用于发现并处理工作者的空输出

```python
from util import extract_xml, llm_call

# Model configuration
MODEL = "claude-sonnet-5-5"  # Fast, capable model for both orchestrator and workers


def parse_tasks(tasks_xml: str) -> list[dict]:
    """Parse XML tasks into a list of task dictionaries."""
    tasks = []
    current_task = {}

    for line in tasks_xml.split("\n"):
        line = line.strip()
        if not line:
            continue

        if line.startswith("<task>"):
            current_task = {}
        elif line.startswith("<type>"):
            current_task["type"] = line[6:-7].strip()
        elif line.startswith("<description>"):
            current_task["description"] = line[12:-13].strip()
        elif line.startswith("</task>"):
            if "description" in current_task:
                if "type" not in current_task:
                    current_task["type"] = "default"
                tasks.append(current_task)

    return tasks


class FlexibleOrchestrator:
    """Break down tasks and run them in parallel using worker LLMs."""

    def __init__(
        self,
        orchestrator_prompt: str,
        worker_prompt: str,
        model: str = MODEL,
    ):
        """Initialize with prompt templates and model selection."""
        self.orchestrator_prompt = orchestrator_prompt
        self.worker_prompt = worker_prompt
        self.model = model

    def _format_prompt(self, template: str, **kwargs) -> str:
        """Format a prompt template with variables."""
        try:
            return template.format(**kwargs)
        except KeyError as e:
            raise ValueError(f"Missing required prompt variable: {e}") from e

    def process(self, task: str, context: dict | None = None) -> dict:
        """Process task by breaking it down and running subtasks in parallel."""
        context = context or {}

        # Step 1: Get orchestrator response
        orchestrator_input = self._format_prompt(self.orchestrator_prompt, task=task, **context)
        orchestrator_response = llm_call(orchestrator_input, model=self.model)

        # Parse orchestrator response
        analysis = extract_xml(orchestrator_response, "analysis")
        tasks_xml = extract_xml(orchestrator_response, "tasks")
        tasks = parse_tasks(tasks_xml)

        print("\n" + "=" * 80)
        print("ORCHESTRATOR ANALYSIS")
        print("=" * 80)
        print(f"\n{analysis}\n")

        print("\n" + "=" * 80)
        print(f"IDENTIFIED {len(tasks)} APPROACHES")
        print("=" * 80)
        for i, task_info in enumerate(tasks, 1):
            print(f"\n{i}. {task_info['type'].upper()}")
            print(f"   {task_info['description']}")

        print("\n" + "=" * 80)
        print("GENERATING CONTENT")
        print("=" * 80 + "\n")

        # Step 2: Process each task
        worker_results = []
        for i, task_info in enumerate(tasks, 1):
            print(f"[{i}/{len(tasks)}] Processing: {task_info['type']}...")

            worker_input = self._format_prompt(
                self.worker_prompt,
                original_task=task,
                task_type=task_info["type"],
                task_description=task_info["description"],
                **context,
            )

            worker_response = llm_call(worker_input, model=self.model)
            worker_content = extract_xml(worker_response, "response")

            # Validate worker response - handle empty outputs
            if not worker_content or not worker_content.strip():
                print(f"⚠️  Warning: Worker '{task_info['type']}' returned no content")
                worker_content = f"[Error: Worker '{task_info['type']}' failed to generate content]"

            worker_results.append(
                {
                    "type": task_info["type"],
                    "description": task_info["description"],
                    "result": worker_content,
                }
            )

        # Display results
        print("\n" + "=" * 80)
        print("RESULTS")
        print("=" * 80)
        for i, result in enumerate(worker_results, 1):
            print(f"\n{'-' * 80}")
            print(f"Approach {i}: {result['type'].upper()}")
            print(f"{'-' * 80}")
            print(f"\n{result['result']}\n")

        return {
            "analysis": analysis,
            "worker_results": worker_results,
        }
```


## 示例用例：生成营销文案变体 {#example-use-case-marketing-variation-generation}

现在，让我们通过一个实际示例，看看编排器-工作者模式如何生成某款产品的多种风格营销文案。

**此示例充分展示了该模式的原因：**
- 不同产品适合不同的营销角度
- 哪些变体“最好”，取决于具体的产品特性和目标受众
- 编排器可以根据输入调整策略，而不是使用固定模板

**提示词设计说明：**
- 编排器提示词要求提供 2-3 种方案，并给出 XML 结构指引
- 工作者提示词为工作者提供完整上下文（原始任务、各自的风格和指导原则）
- 两个提示词都采用清晰的 XML 格式，以确保可靠解析

```python
ORCHESTRATOR_PROMPT = """
Analyze this task and break it down into 2-3 distinct approaches:

Task: {task}

Return your response in this format:

<analysis>
Explain your understanding of the task and which variations would be valuable.
Focus on how each approach serves different aspects of the task.
</analysis>

<tasks>
    <task>
    <type>formal</type>
    <description>Write a precise, technical version that emphasizes specifications</description>
    </task>
    <task>
    <type>conversational</type>
    <description>Write an engaging, friendly version that connects with readers</description>
    </task>
</tasks>
"""

WORKER_PROMPT = """
Generate content based on:
Task: {original_task}
Style: {task_type}
Guidelines: {task_description}

Return your response in this format:

<response>
Your content here, maintaining the specified style and fully addressing requirements.
</response>
"""


orchestrator = FlexibleOrchestrator(
    orchestrator_prompt=ORCHESTRATOR_PROMPT,
    worker_prompt=WORKER_PROMPT,
)

results = orchestrator.process(
    task="Write a product description for a new eco-friendly water bottle",
    context={
        "target_audience": "environmentally conscious millennials",
        "key_features": ["plastic-free", "insulated", "lifetime warranty"],
    },
)
```


## 总结 {#summary}

现在，你已经实现了一种编排器-工作者模式，可以根据具体输入动态调整任务拆分方式。此模式生成了多个营销文案变体，分别面向不同的受众和情境，无需预先定义这些变体应该是什么样子。

### 核心要点 {#key-takeaways}

**模式优势：**
- **适应性**：编排器会针对每个独特输入确定最佳方法
- **灵活性**：只需更改提示词，就能轻松应用到不同领域
- **结构化协调**：基于 XML 的通信确保可靠解析
- **错误恢复能力**：通过验证发现并处理工作者故障

**此模式特别适用的场景：**
- 需要多种视角的内容生成（营销、文档、创意写作）
- 适合从不同分析角度开展的分析任务
- 分解策略取决于问题本身的问题求解任务

### 局限性与注意事项 {#limitations-considerations}

**成本与延迟：**
- 需要 N+1 次 LLM 调用（1 次编排器调用 + N 次工作者调用）
- 此实现采用顺序处理（工作者一次运行一个）
- 如需提高性能，可考虑使用 `asyncio` 或线程池并行调用工作者

**不适合使用此模式的情况：**
- 任务简单且输出明确唯一（额外的复杂性并不值得）
- 对延迟要求严格的应用（多次 API 调用会增加开销）
- 子任务始终相同的任务（改用预定义的并行化方式）

**需要考虑的故障模式：**
- 编排器可能无法以最佳方式拆分任务（提示词工程至关重要）
- 工作者可能返回空响应或格式错误的响应（我们通过验证来处理）
- 如果模型未能严格遵循格式，XML 解析可能会失败（可考虑改用 JSON）

### 后续步骤 {#next-steps}

**增强此实现：**
1. 使用 `asyncio` 增加并行工作者执行，以提升性能
2. 为执行失败的工作者实现重试逻辑
3. 添加一个综合阶段，让 LLM 合并工作者的输出
4. 尝试不同的编排器策略（例如，要求提供更多或更少的子任务）

**适配你的使用场景：**
- 修改编排器提示词，引导其针对你的领域拆分任务
- 调整工作者提示词，提供领域专属的指令
- 添加与你的应用相关的上下文参数
- 考虑使用 Claude Opus 作为编排器、Claude Haiku 作为工作者，以平衡成本与质量
