---
title: '将计算器工具与 Claude 配合使用'
description: '在本教程中，我们将演示如何为 Claude 提供计算器工具，使其能够准确执行算术运算。这很有用，因为 LLM 在算术方面出了名地不擅长，而为 Claude 提供数学工具可以确保计算结果可靠。'
lastUpdated: 2024-04-03
sidebar:
  order: 6
---

在本教程中，我们将演示如何为 Claude 提供计算器工具，使其能够准确执行算术运算。这很有用，因为 LLM 在算术方面出了名地不擅长，而为 Claude 提供数学工具可以确保计算结果可靠。

## 第 1 步：设置 Claude {#step-1-set-up-the-environment}
首先，我们来设置 Claude 客户端并定义模型名称。

```python
import os
from anthropic import Anthropic
client = Anthropic(api_key=os.environ.get('ANTHROPIC_API_KEY'))
MODEL_NAME = "claude-sonnet-5-5"
```

## 第 2 步：定义计算器工具 {#step-2-define-the-calculator-tool}
我们将创建一个 Claude 可以使用的计算器工具。该工具接收数学表达式作为输入，并返回计算结果。

```python
def calculate(expression):
    # 移除所有非数字、运算符或小数点的字符
    import re
    expression = re.sub(r'[^0-9+\-*/.() ]', '', expression)
    try:
        result = eval(expression)
        return str(result)
    except Exception as e:
        return f"Error: {str(e)}"
tools = [{"name": "calculator", "description": "A calculator tool that evaluates mathematical expressions. Use this tool for arithmetic operations.", "input_schema": {"type": "object", "properties": {"expression": {"type": "string", "description": "The mathematical expression to evaluate (e.g., '2 + 3 * 4')."}}, "required": ["expression"]}}]
```

在这个示例中，我们定义了一个 `calculate` 函数，它接收数学表达式作为输入，使用正则表达式移除所有非数字或非运算符字符，然后使用内置的 `eval()` 函数计算表达式。如果计算成功，就以字符串形式返回结果。如果计算过程中发生错误，则返回错误消息。

接着，我们定义计算器工具的输入架构，其中要求提供一个类型为字符串的 `expression` 属性。

## 第 3 步：与 Claude 交互 {#step-3-interact-with-claude}
现在，我们来看看 Claude 如何与计算器工具交互以解决数学问题。

```python
def process_tool_call(tool_name, tool_input):
    if tool_name == "calculator":
        return calculate(tool_input["expression"])
def chat_with_claude(user_message):
    message = client.messages.create(model=MODEL_NAME, max_tokens=4096, messages=[{"role": "user", "content": user_message}], tools=tools)
    print(message)
    if message.stop_reason == "tool_use":
        tool_use = next(block for block in message.content if block.type == "tool_use")
        tool_result = process_tool_call(tool_use.name, tool_use.input)
        response = client.messages.create(model=MODEL_NAME, max_tokens=4096, messages=[{"role": "user", "content": user_message}, {"role": "assistant", "content": message.content}, {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_use.id, "content": tool_result}]}], tools=tools)
    else:
        response = message
    final_response = next((block.text for block in response.content if hasattr(block, "text")), None)
    print(final_response)
    return final_response
```

## 第 4 步：试一试！ {#step-4-try-it-out}
现在 Claude 可以使用计算器了，我们来给它几个数学问题试试。
```python
chat_with_claude("What is the result of 1,984,135 * 9,343,116?")
chat_with_claude("Calculate (12851 - 593) * 301 + 76")
chat_with_claude("What is 15910385 divided by 193053?")
```
