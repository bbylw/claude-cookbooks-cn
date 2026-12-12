---
title: '使用 Claude 将文本转换为 SQL'
description: '文本转 SQL 是一项自然语言处理任务，可将人类可读的文本查询转换为结构化的 SQL 查询。这样，用户就能通过自然语言与数据库交互。'
lastUpdated: 2024-09-23
sidebar:
  order: 6
---

## 简介 {#introduction}

文本转 SQL 是一项自然语言处理任务，可将人类可读的文本查询转换为结构化的 SQL 查询。这样，用户就能通过自然语言与数据库交互。

Claude 能够理解上下文、解析复杂查询并生成准确的 SQL 语句。本指南将重点介绍如何使用 Claude 构建健壮的文本转 SQL 系统。

## 文本转 SQL 有什么用？ {#why-is-text-to-sql-useful}

文本转 SQL 有以下几方面的价值：

1. **易用性**：非技术用户无需了解 SQL 语法即可查询数据库，让组织内部的数据访问变得更加容易。

2. **效率**：数据分析师和科学家可以使用自然语言快速构建查询原型。

3. **集成**：它能让应用程序和聊天机器人中的数据库交互界面更加直观。

4. **生成复杂查询**：LLM 可以生成涉及多个连接、子查询和聚合的复杂 SQL 查询，而人工编写这些查询可能非常耗时。

## 本指南涵盖的内容 {#what-this-guide-covers}

本指南将逐步介绍如何使用 LLM 构建文本转 SQL 系统。内容包括：

1. 设置一个用于测试的 SQLite 数据库
2. 编写有效提示词以进行文本转 SQL 转换
3. 使用 RAG（检索增强生成）处理更复杂的数据库系统
4. 对 Claude 的输出进行自我改进和迭代
5. 评估

读完本指南后，你将了解如何使用 Claude 实现和优化文本转 SQL 任务，并掌握一套可应用于自己项目的技术框架。

## 目录 {#table-of-contents}

1. [简介](#introduction)
2. [设置](#setup)
3. [创建基础文本转 SQL 提示词](#creating-a-basic-text-to-sql-prompt)
4. [通过示例改进提示词](#improving-the-prompt-with-examples)
5. [使用思维链提示](#using-chain-of-thought-prompting)
6. [为复杂数据库架构实现 RAG](#implementing-rag-for-complex-database-schemas)
7. [实现查询自我改进](#implementing-query-self-improvement)
8. [评估](#evaluations)
9. [进一步探索与后续步骤](#further-exploration--next-steps)

## 设置 {#setup}

我们先设置运行环境，并创建一个包含两个表（`employees` 和 `departments`）的 SQLite 测试数据库。本指南将始终使用这个数据库。

```bash
%pip install -q anthropic pandas voyageai matplotlib seaborn
```


```python
import os
import sqlite3

import pandas as pd
from anthropic import Anthropic
from IPython.display import display

# Set your Claude API key
os.environ["ANTHROPIC_API_KEY"] = "YOUR_ANTHROPIC_API_KEY"
os.environ["VOYAGE_API_KEY"] = "YOUR_VOYAGE_API_KEY"

# Initialize the Anthropic client
client = Anthropic()
MODEL_NAME = "claude-sonnet-5-5"

# Filepath to the SQLite database
DATABASE_PATH = "data/data.db"
```


### 创建测试数据库 {#create-a-test-database}

```python
import random
from datetime import datetime, timedelta

if not os.path.exists(DATABASE_PATH):
    print("Database does not exist. Creating and populating...")
    # Create a new SQLite database and tables
    with sqlite3.connect(DATABASE_PATH) as conn:
        cursor = conn.cursor()

        cursor.executescript("""
        CREATE TABLE IF NOT EXISTS departments (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            location TEXT
        );
        CREATE TABLE IF NOT EXISTS employees (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            age INTEGER,
            department_id INTEGER,
            salary REAL,
            hire_date DATE,
            FOREIGN KEY (department_id) REFERENCES departments (id)
        );
        """)

        # Insert sample data
        cursor.executemany(
            "INSERT INTO departments VALUES (?,?,?)",
            [
                (1, "HR", "New York"),
                (2, "Engineering", "San Francisco"),
                (3, "Marketing", "Chicago"),
                (4, "Sales", "Los Angeles"),
                (5, "Finance", "Boston"),
                (6, "Customer Support", "Dallas"),
                (7, "Research", "Seattle"),
                (8, "Legal", "Washington D.C."),
                (9, "Product", "Austin"),
                (10, "Operations", "Denver"),
            ],
        )

        first_names = [
            "John",
            "Jane",
            "Bob",
            "Alice",
            "Charlie",
            "Diana",
            "Edward",
            "Fiona",
            "George",
            "Hannah",
            "Ian",
            "Julia",
            "Kevin",
            "Laura",
            "Michael",
            "Nora",
            "Oliver",
            "Patricia",
            "Quentin",
            "Rachel",
            "Steve",
            "Tina",
            "Ulysses",
            "Victoria",
            "William",
            "Xena",
            "Yannick",
            "Zoe",
        ]
        last_names = [
            "Smith",
            "Johnson",
            "Williams",
            "Jones",
            "Brown",
            "Davis",
            "Miller",
            "Wilson",
            "Moore",
            "Taylor",
            "Anderson",
            "Thomas",
            "Jackson",
            "White",
            "Harris",
            "Martin",
            "Thompson",
            "Garcia",
            "Martinez",
            "Robinson",
            "Clark",
            "Rodriguez",
            "Lewis",
            "Lee",
            "Walker",
            "Hall",
            "Allen",
            "Young",
            "King",
        ]

        employees_data = []
        for i in range(1, 201):  # Generate 200 employees
            name = f"{random.choice(first_names)} {random.choice(last_names)}"
            age = random.randint(22, 65)
            department_id = random.randint(1, 10)
            salary = round(random.uniform(40000, 200000), 2)
            hire_date = (datetime.now() - timedelta(days=random.randint(0, 3650))).strftime(
                "%Y-%m-%d"
            )
            employees_data.append((i, name, age, department_id, salary, hire_date))

        cursor.executemany("INSERT INTO employees VALUES (?,?,?,?,?,?)", employees_data)

    print("Database created and populated successfully.")
else:
    print("Database already exists. Skipping creation and population.")

# Display table contents
with sqlite3.connect(DATABASE_PATH) as conn:
    for table in ["departments", "employees"]:
        df = pd.read_sql_query(f"SELECT * FROM {table}", conn)
        print(f"\n{table.capitalize()} table:")
        display(df)
```


## 创建基础文本转 SQL 提示词 {#creating-a-basic-text-to-sql-prompt}

现在数据库已经准备就绪，我们来创建一个用于文本转 SQL 转换的基础提示词。一个好的提示词应包含：

1. 对模型任务的明确说明
2. 用户的查询
3. 数据库架构，以便 Claude 知道如何将用户的查询转换为 SQL

```python
def get_schema_info(db_path):
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()

    schema_info = []

    # Get all tables
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
    tables = cursor.fetchall()

    for (table_name,) in tables:
        # Get columns for this table
        cursor.execute(f"PRAGMA table_info({table_name})")
        columns = cursor.fetchall()

        table_info = f"Table: {table_name}\n"
        table_info += "\n".join(f"  - {col[1]} ({col[2]})" for col in columns)
        schema_info.append(table_info)

    conn.close()
    return "\n\n".join(schema_info)


# Get the schema info
schema = get_schema_info(DATABASE_PATH)
print(schema)
```


掌握架构信息后，我们来创建一个基础提示词：

```python
def generate_prompt(schema, query):
    return f"""
        You are an AI assistant that converts natural language queries into SQL.
        Given the following SQL database schema:

        <schema>
        {schema}
        </schema>

        Convert the following natural language query into SQL:
        <query>
        {query}
        </query>

        Provide only the SQL query in your response, enclosed within <sql> tags.
    """


# Test the prompt
user_query = "What are the names of all employees in the Engineering department?"
prompt = generate_prompt(schema, user_query)
print(prompt)
```


现在，我们使用这个提示词调用 Claude API 来生成 SQL：

```python
def generate_sql(prompt):
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=1000,
        messages=[{"role": "user", "content": prompt}],
    )
    # Read the text blocks by type; current models may return a leading thinking block
    return "".join(block.text for block in response.content if block.type == "text").strip()


# Generate SQL
result = generate_sql(prompt)
sql = result.split("<sql>")[1].split("</sql>")[0].strip()
print("Generated SQL:")
print(sql)
```


接下来，在数据库中运行生成的 SQL，测试其效果：

```python
def run_sql(sql):
    conn = sqlite3.connect(DATABASE_PATH)
    result = pd.read_sql_query(sql, conn)
    conn.close()
    return result


result = run_sql(sql)
print("Query result:")
display(result)
```


## 通过示例改进提示词 {#improving-the-prompt-with-examples}

基础提示词虽然有效，但加入示例可以进一步提升效果。这种称为少样本学习的技术，通过提供具体的输入—输出示例，帮助模型更好地理解任务。

我们来修改 `generate_prompt` 函数，加入一些示例：

```python
def generate_prompt_with_examples(schema, query):
    examples = """
        Example 1:
        <query>List all employees in the HR department.</<query>
        <output>SELECT e.name FROM employees e JOIN departments d ON e.department_id = d.id WHERE d.name = 'HR';</output>

        Example 2:
        User: What is the average salary of employees in the Engineering department?
        SQL: SELECT AVG(e.salary) FROM employees e JOIN departments d ON e.department_id = d.id WHERE d.name = 'Engineering';

        Example 3:
        User: Who is the oldest employee?
        SQL: SELECT name, age FROM employees ORDER BY age DESC LIMIT 1;
    """

    return f"""
        You are an AI assistant that converts natural language queries into SQL.
        Given the following SQL database schema:

        <schema>
        {schema}
        </schema>

        Here are some examples of natural language queries and their corresponding SQL:

        <examples>
        {examples}
        </examples>

        Now, convert the following natural language query into SQL:
        <query>
        {query}
        </query>

        Provide only the SQL query in your response, enclosed within <sql> tags.
    """


# Test the new prompt
user_query = "What are the names and salaries of employees in the Marketing department?"
prompt = generate_prompt_with_examples(schema, user_query)
print(prompt)
```


现在，使用改进后的提示词生成 SQL：

```python
# Generate SQL using the improved prompt
result = generate_sql(prompt)
sql = result.split("<sql>")[1].split("</sql>")[0].strip()
print("Generated SQL:")
print(sql)

# Run the generated SQL
result = run_sql(sql)
print("\nQuery result:")
display(result)
```


通过在提示词中加入示例，我们让模型更清楚地理解如何组织回复。这有助于生成更准确、更一致的 SQL，尤其是在处理复杂查询时。

**注意**：还可以尝试另一种提示技术：除了数据库架构，在提示词中加入几行真实数据。这可能会让 Claude 更好地了解数据的结构和内容。

下一节将介绍如何处理更复杂的查询，以及如何使用思维链提示改进模型的推理过程。

## 使用思维链提示 {#using-chain-of-thought-prompting}

思维链提示鼓励模型将复杂问题拆解成多个步骤。对于文本转 SQL 任务，这有助于处理需要执行多项操作或仔细考虑数据库架构的复杂查询。

我们来修改提示词，通过 XML 标签加入思维链推理：

```python
def generate_prompt_with_cot(schema, query):
    examples = """
    <example>
    <query>List all employees in the HR department.</query>
    <thought_process>
    1. We need to join the employees and departments tables.
    2. We'll match employees.department_id with departments.id.
    3. We'll filter for the HR department.
    4. We only need to return the employee names.
    </thought_process>
    <sql>SELECT e.name FROM employees e JOIN departments d ON e.department_id = d.id WHERE d.name = 'HR';</sql>
    </example>

    <example>
    <query>What is the average salary of employees hired in 2022?</query>
    <thought_process>
    1. We need to work with the employees table.
    2. We need to filter for employees hired in 2022.
    3. We'll use the YEAR function to extract the year from the hire_date.
    4. We'll calculate the average of the salary column for the filtered rows.
    </thought_process>
    <sql>SELECT AVG(salary) FROM employees WHERE YEAR(hire_date) = 2022;</sql>
    </example>
    """

    return f"""You are an AI assistant that converts natural language queries into SQL.
    Given the following SQL database schema:

    <schema>
    {schema}
    </schema>

    Here are some examples of natural language queries, thought processes, and their corresponding SQL:

    <examples>
    {examples}
    </examples>

    Now, convert the following natural language query into SQL:
    <query>
    {query}
    </query>

    Within <thought_process> tags, explain your thought process for creating the SQL query.
    Then, within <sql> tags, provide your output SQL query.
    """


# Test the new prompt
user_query = "What are the names and hire dates of employees in the Engineering department, ordered by their salary?"
prompt = generate_prompt_with_cot(schema, user_query)
print(prompt)
```


现在，使用带有 XML 标签的思维链提示词生成 SQL：

```python
# Generate SQL using the chain-of-thought prompt
result = generate_sql(prompt)
print("Raw response from Claude:")
print(result)

# Extract thought process and SQL query
thought_process = result.split("<thought_process>")[1].split("</thought_process>")[0].strip()
sql = result.split("<sql>")[1].split("</sql>")[0].strip()

print("\nThought Process:")
print(thought_process)

print("\nGenerated SQL:")
print(sql)

# Run the generated SQL
query_result = run_sql(sql)
print("\nQuery result:")
display(query_result)
```


## 为复杂数据库架构实现 RAG {#implementing-rag-for-complex-database-schemas}

随着数据库规模扩大、复杂度提高，每次提示都提供完整架构会变得不切实际。检索增强生成（RAG）可以根据用户查询动态检索最相关的架构信息，从而帮助应对这种复杂性。

首先，我们来构建一个简单的 VectorDB 类，利用 VoyageAI 创建的嵌入模型：

```python
import json
import os
import pickle
import sqlite3

import numpy as np
import voyageai


class VectorDB:
    def __init__(self, db_path="./data/vector_db.pkl"):
        self.client = voyageai.Client(api_key=os.getenv("VOYAGE_API_KEY"))
        self.db_path = db_path
        self.load_db()

    def load_db(self):
        if os.path.exists(self.db_path):
            with open(self.db_path, "rb") as file:
                data = pickle.load(file)
            self.embeddings, self.metadata, self.query_cache = (
                data["embeddings"],
                data["metadata"],
                json.loads(data["query_cache"]),
            )
        else:
            self.embeddings, self.metadata, self.query_cache = [], [], {}

    def load_data(self, data):
        if not self.embeddings:
            texts = [item["text"] for item in data]
            self.embeddings = [
                emb
                for batch in range(0, len(texts), 128)
                for emb in self.client.embed(
                    texts[batch : batch + 128], model="voyage-2"
                ).embeddings
            ]
            self.metadata = [item["metadata"] for item in data]  # Store only the inner metadata
            self.save_db()

    def search(self, query, k=5, similarity_threshold=0.3):
        if query not in self.query_cache:
            self.query_cache[query] = self.client.embed([query], model="voyage-2").embeddings[0]
            self.save_db()

        similarities = np.dot(self.embeddings, self.query_cache[query])
        top_indices = np.argsort(similarities)[::-1]

        return [
            {"metadata": self.metadata[i], "similarity": similarities[i]}
            for i in top_indices
            if similarities[i] >= similarity_threshold
        ][:k]

    def save_db(self):
        with open(self.db_path, "wb") as file:
            pickle.dump(
                {
                    "embeddings": self.embeddings,
                    "metadata": self.metadata,
                    "query_cache": json.dumps(self.query_cache),
                },
                file,
            )


# Initialize and load schema data
vectordb = VectorDB()
if not vectordb.embeddings:
    with sqlite3.connect(DATABASE_PATH) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
        schema_data = [
            {
                "text": f"Table: {table[0]}, Column: {col[1]}, Type: {col[2]}",
                "metadata": {"table": table[0], "column": col[1], "type": col[2]},
            }
            for table in cursor.fetchall()
            for col in cursor.execute(f"PRAGMA table_info({table[0]})").fetchall()
        ]
    vectordb.load_data(schema_data)

# Test the search functionality
test_query = "What is the average salary of employees in each department?"
results = vectordb.search(test_query)
print("Search results:")
for result in results:
    print(f"Similarity: {result['similarity']}, Metadata: {result['metadata']}")
```


现在，我们来更新提示词生成函数，让它使用 RAG：

```python
def generate_prompt_with_rag(query):
    relevant_schema = vectordb.search(query, k=10, similarity_threshold=0.3)
    schema_info = "\n".join(
        [
            f"Table: {item['metadata']['table']}, Column: {item['metadata']['column']}, Type: {item['metadata']['type']}"
            for item in relevant_schema
        ]
    )

    return generate_prompt_with_cot(schema_info, query)


# Test the RAG-based prompt
user_query = "What is the average salary of employees in each department?"
prompt = generate_prompt_with_rag(user_query)
print("Generated prompt:")
print(prompt)

# Generate and execute SQL
result = generate_sql(prompt)
print("\nGenerated result:")
print(result)

# Extract and run the SQL query
sql = result.split("<sql>")[1].split("</sql>")[0].strip()
print("\nExtracted SQL:")
print(sql)

query_result = run_sql(sql)
print("\nQuery result:")
display(query_result)
```


## 实现查询自我改进 {#implementing-query-self-improvement}

这里，我们将使用 Claude 构建一个自我改进循环。Claude 可以执行自己生成的 SQL、分析执行结果或错误，并在必要时改进查询。

这种技术有助于：

1. 错误处理：捕获并处理 SQL 语法错误或其他执行问题。
2. 迭代优化：模型可以从自身的错误和思考过程中学习，并改进输出。
3. 性能：提高生成有效且可执行 SQL 查询的可能性。

在实际应用中，你可能需要根据具体用例和性能要求调整 `max_attempts` 的值。

首先，我们来创建一个函数，尝试执行 SQL 并提供反馈：

```python
def execute_sql_with_feedback(sql):
    try:
        result = run_sql(sql)
        return True, result, "Query executed successfully."
    except Exception as e:
        return False, None, str(e)


def generate_prompt_with_self_improvement(query, max_attempts=3):
    feedback = None
    sql = None

    for attempt in range(max_attempts):
        if attempt == 0:
            prompt = generate_prompt_with_rag(query)
        else:
            prompt = f"""
            The previous SQL query resulted in this error: {feedback}
            Analyze the error and provide an improved SQL query.
            Original query: {sql}
            Explain your changes in <thought_process> tags and provide the corrected SQL in <sql> tags.
            """

        response = generate_sql(prompt)
        sql = response.split("<sql>")[1].split("</sql>")[0].strip()

        print(f"\nAttempt {attempt + 1}:")

        success, result, feedback = execute_sql_with_feedback(sql)
        if success:
            print("SQL executed successfully!")
            return sql, result
        else:
            print("SQL failed to execute")

    print("Maximum attempts reached. Could not generate a valid SQL query.")
    return None, None


# Test the self-improving SQL generation
user_query = "For each department, show the ratio of the highest paid employee's salary to the lowest paid employee's salary, but only for departments where this ratio is greater than 3"
final_sql, result = generate_prompt_with_self_improvement(user_query)

if final_sql:
    print("\nFinal SQL query:")
    print(final_sql)
    print("\nQuery result:")
    display(result)
else:
    print("Failed to generate a valid SQL query.")
```


这个自我改进循环能让我们的文本转 SQL 系统在实际应用中可靠得多。

## 评估 {#evaluations}

评估文本转 SQL 系统并不总是那么直接。SQL 查询可能编写正确，却无法给出正确答案；也可能能够运行，但并非获取结果的最佳方式。有些查询简单易生成，有些则非常复杂。

这里，我们将介绍如何使用开源 LLM 评估工具包 [Promptfoo](https://promptfoo.dev) 构建评估框架。若要开始，请查看 `./evaluation/README.md`。

我们的框架包含难度各异的测试，并从多个维度评估系统：

1. **模型类型**：我们评估 Haiku 模型和 Sonnet 模型（参见 `evaluation/promptfooconfig.yaml`）。
2. **语法**：检查生成的 SQL 是否符合语法规范，能否无错误执行。这是任何文本转 SQL 系统的基本要求。
3. **查询语义**：验证生成的 SQL 是否准确表达了自然语言查询的意图，例如是否选择了正确的表、是否使用了恰当的连接，以及聚合和分组是否适当。
4. **结果正确性**：在测试数据库中执行生成的 SQL，并将结果与预期结果进行比较。这能确保查询不仅看起来正确，也能返回正确的数据。
5. **处理复杂查询的能力**：测试系统处理日益复杂查询的能力，包括多表连接、子查询、窗口函数和复杂聚合。

### 结果 {#results}

我们将使用下面的代码，将一次记录的运行结果可视化；该运行比较了 Claude 3 Haiku（“3H”）和 Claude 3.5 Sonnet（“3.5S”）。通过率、延迟、令牌数和成本均根据该次运行的结果硬编码，因此请重新运行 promptfoo 评估，以获取当前模型的数据。在那次运行中，Claude 3.5 Sonnet 使用我们介绍的技术后，更稳定地通过了断言，但其延迟、成本和令牌用量都高于 Claude 3 Haiku。

你可以创建并使用类似的评估，根据自己的用例做出恰当的权衡。

```python
import matplotlib.pyplot as plt
import numpy as np

# Data from the recorded promptfoo run (Claude 3 Haiku = "3H", Claude 3.5 Sonnet = "3.5S").
# Replace with your own numbers after re-running the eval on current models.
models = [
    "3H Basic",
    "3H Few-Shot",
    "3H CoT+Few-Shot",
    "3H RAG+Few-Shot+CoT",
    "3.5S Basic",
    "3.5S Few-Shot",
    "3.5S CoT+Few-Shot",
    "3.5S RAG+Few-Shot+CoT",
]
pass_rates = [83.3, 77.8, 88.9, 88.9, 88.9, 94.4, 100, 100]
avg_latencies = [1561, 1758, 2187, 2564, 1887, 2297, 3900, 4614]
avg_tokens = [383, 572, 765, 1001, 309, 496, 765, 984]
costs = [0.0023, 0.0027, 0.0034, 0.0044, 0.020, 0.024, 0.041, 0.050]

# Normalize the data
max_latency = max(avg_latencies)
max_tokens = max(avg_tokens)
max_cost = max(costs)
norm_latencies = [latency / max_latency * 100 for latency in avg_latencies]
norm_tokens = [t / max_tokens * 100 for t in avg_tokens]
norm_costs = [c / max_cost * 100 for c in costs]

# Set up the plot
x = np.arange(len(models))
width = 0.2

fig, ax = plt.subplots(figsize=(15, 8))

# Create the bars
ax.bar(x - 1.5 * width, pass_rates, width, label="Pass Rate (%)", color="green")
ax.bar(x - 0.5 * width, norm_latencies, width, label="Avg. Latency (normalized)", color="blue")
ax.bar(x + 0.5 * width, norm_tokens, width, label="Avg. Tokens (normalized)", color="orange")
ax.bar(x + 1.5 * width, norm_costs, width, label="Cost (normalized)", color="red")

# Customize the plot
ax.set_ylabel("Percentage / Normalized Value")
ax.set_title("Comparison of Model Performance")
ax.set_xticks(x)
ax.set_xticklabels(models, rotation=45, ha="right")
ax.legend()


# Add value labels on the bars
def add_labels(rects):
    for rect in rects:
        height = rect.get_height()
        ax.annotate(
            f"{height:.1f}",
            xy=(rect.get_x() + rect.get_width() / 2, height),
            xytext=(0, 3),  # 3 points vertical offset
            textcoords="offset points",
            ha="center",
            va="bottom",
            rotation=90,
        )


add_labels(ax.containers[0])  # Only add labels for pass rates

plt.tight_layout()
plt.show()
```


### 运行 Promptfoo {#running-promptfoo}

可以使用命令 `promptfoo eval` 运行评估。使用命令 `promptfoo view` 可以呈现评估结果。以下是结果示例：

![image-2.png](https://github.com/anthropics/claude-cookbooks/raw/main/capabilities/text_to_sql/attachment%3Aimage-2.png)
![image-5.png](https://github.com/anthropics/claude-cookbooks/raw/main/capabilities/text_to_sql/attachment%3Aimage-5.png)
![image.png](https://github.com/anthropics/claude-cookbooks/raw/main/capabilities/text_to_sql/attachment%3Aimage.png)

## 进一步探索与后续步骤 {#further-exploration--next-steps}

本指南介绍了使用 Claude 构建文本转 SQL 系统的基础知识。以下方向可以帮助你进一步改进解决方案：

### 优化检索效果 {#refining-retrieval-performance}

随着数据库不断扩展，确保 RAG 系统找到最相关且最新的信息非常重要：

1. **近期使用情况筛选**：只将指定时间范围内被查询达到一定次数的表纳入 RAG 检索，从而优先关注正在维护且数据较新的内容。

2. **按查询频率排序**：根据生产环境中各表被查询的频率对 RAG 结果排序，优先处理使用更频繁的数据。

3. **定期更新**：在架构发生变化时更新向量数据库，使其与数据库保持同步。

4. **结合上下文的嵌入**：尝试将表之间的关系和使用模式与表名一并进行嵌入，从而提高搜索相关性。

### 在提示词中添加更多上下文 {#adding-more-context-to-prompts}

除了数据库架构，在提示词中向 Claude 提供有关数据结构和内容的更多信息，也有助于它生成更好的查询：

1. **数据样例**：在提示词中加入每个相关表的几行真实数据。例如：

```text
<data_sample>
employees 表的样例数据：
id | name         | age | department_id | salary  | hire_date
1  | John Doe     | 35  | 2             | 75000.0 | 2020-01-15
2  | Jane Smith   | 28  | 3             | 65000.0 | 2021-03-01
</data_sample>
```

2. **列统计信息**：为每一列添加有用的信息，例如：
   - 空值的百分比
   - 数值列的最小值和最大值
   - 类别列中最常见的值

3. **数据质量说明**：说明特定列或表中已知的问题或特殊情况。

4. **数据目录信息**：如果你使用 dbt 等工具管理数据，可以加入数据目录中的相关信息：
   - dbt .yml 文件中的表概述
   - 列说明，包括计算方式或业务规则
   - 表之间的关系和数据血缘
   - 数据质量检查和预期
   - 与时效性查询相关的更新频率

5. **业务背景**：补充数据在组织中的用途、常见分析类型，或根据数据得出的重要业务指标。
