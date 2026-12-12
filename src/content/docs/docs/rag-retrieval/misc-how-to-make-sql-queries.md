---
title: '如何使用 Claude 编写 SQL 查询'
description: '在本笔记本中，我们将探索如何使用 Claude 根据自然语言问题生成 SQL 查询。我们将设置一个测试数据库，将数据库架构提供给 Claude，并演示它如何理解人类语言并将其转换为 SQL 查询。'
lastUpdated: 2024-03-03
sidebar:
  order: 7
---

在本笔记本中，我们将探索如何使用 Claude 根据自然语言问题生成 SQL 查询。我们将设置一个测试数据库，将数据库架构提供给 Claude，并演示它如何理解人类语言并将其转换为 SQL 查询。

## 设置 {#setup}

首先，我们来安装必要的库，并使用 API key 设置 Anthropic 客户端。

```python
# Install the necessary libraries
%pip install anthropic
```


```python
# Import the required libraries
import sqlite3

from anthropic import Anthropic

# Set up the Claude API client
client = Anthropic()
MODEL_NAME = "claude-opus-5-5"
```


## 创建测试数据库 {#creating-a-test-database}

我们将使用 SQLite 创建一个测试数据库，并填入示例数据：

```python
# Connect to the test database (or create it if it doesn't exist)
conn = sqlite3.connect("test_db.db")
cursor = conn.cursor()

# Create a sample table
cursor.execute("""
    CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY,
        name TEXT,
        department TEXT,
        salary INTEGER
    )
""")

# Insert sample data
sample_data = [
    (1, "John Doe", "Sales", 50000),
    (2, "Jane Smith", "Engineering", 75000),
    (3, "Mike Johnson", "Sales", 60000),
    (4, "Emily Brown", "Engineering", 80000),
    (5, "David Lee", "Marketing", 55000),
]
cursor.executemany("INSERT INTO employees VALUES (?, ?, ?, ?)", sample_data)
conn.commit()
```


## 使用 Claude 生成 SQL 查询 {#generating-sql-queries-with-claude}

现在，我们来定义一个函数，将自然语言问题发送给 Claude，并获取生成的 SQL 查询：

```python
# Define a function to send a query to Claude and get the response
def ask_claude(query, schema):
    prompt = f"""Here is the schema for a database:

{schema}

Given this schema, can you output a SQL query to answer the following question? Only output the SQL query and nothing else. Do not wrap it in a code block.

Question: {query}
"""

    response = client.messages.create(
        model=MODEL_NAME, max_tokens=2048, messages=[{"role": "user", "content": prompt}]
    )
    # The response can start with a thinking block, so read the text block rather than content[0].
    sql = next(block.text for block in response.content if block.type == "text").strip()
    # Strip a Markdown code fence if the model added one anyway.
    return sql.removeprefix("```sql").removeprefix("```").removesuffix("```").strip()
```


我们将获取数据库架构，并将其格式化为字符串：

```python
# Get the database schema
schema = cursor.execute("PRAGMA table_info(employees)").fetchall()
schema_str = (
    "CREATE TABLE EMPLOYEES (\n" + "\n".join([f"{col[1]} {col[2]}" for col in schema]) + "\n)"
)
print(schema_str)
```


现在，我们来提供一个自然语言问题示例，并将其发送给 Claude：

```python
# Example natural language question
question = "What are the names and salaries of employees in the Engineering department?"
# Send the question to Claude and get the SQL query
sql_query = ask_claude(question, schema_str)
print(sql_query)
```


## 执行生成的 SQL 查询 {#executing-the-generated-sql-query}

最后，我们将在测试数据库上执行生成的 SQL 查询，并打印结果：

```python
# Execute the SQL query and print the results
results = cursor.execute(sql_query).fetchall()

for row in results:
    print(row)
```


完成后，别忘了关闭数据库连接：

```python
# Close the database connection
conn.close()
```
