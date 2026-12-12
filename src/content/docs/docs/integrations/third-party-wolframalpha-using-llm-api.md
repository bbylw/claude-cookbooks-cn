---
title: '将 Wolfram Alpha LLM API 作为工具与 Claude 配合使用'
description: '在本教程中，我们将演示如何将 Wolfram Alpha LLM API 集成为 Claude 可使用的工具。Claude 将能够向 Wolfram Alpha API 发送查询并接收计算结果，然后利用这些结果回答用户的问题。'
lastUpdated: 2024-04-03
sidebar:
  order: 12
---

在本教程中，我们将演示如何将 Wolfram Alpha LLM API 集成为 Claude 可使用的工具。Claude 将能够向 Wolfram Alpha API 发送查询并接收计算结果，然后利用这些结果回答用户的问题。

## 步骤 1：设置环境 {#step-1-set-up-the-environment}
首先，我们来安装所需的库并设置 Claude API 客户端。我们还需要设置用于 WolframAlpha 的 APP ID。你可以免费[在此处](https://developer.wolframalpha.com/access)注册并为此项目创建一个新的 App ID。


```python
import json
import urllib.parse

import requests
from anthropic import Anthropic

client = Anthropic()

# Replace 'YOUR_APP_ID' with your actual Wolfram Alpha AppID
WOLFRAM_APP_ID = "YOUR_APP_ID"
MODEL_NAME = "claude-haiku-5-5"
```



## 步骤 2：定义 Wolfram Alpha LLM API 工具 {#step-2-define-the-wolfram-alpha-llm-api-tool}
我们将定义一个工具，让 Claude 能够向 Wolfram Alpha LLM API 发送查询并接收计算结果。


```python
import urllib.parse

import requests


def wolfram_alpha_query(query):
    # URL-encode the query
    encoded_query = urllib.parse.quote(query)

    # Make a request to the Wolfram Alpha LLM API
    url = (
        f"https://www.wolframalpha.com/api/v1/llm-api?input={encoded_query}&appid={WOLFRAM_APP_ID}"
    )
    response = requests.get(url, timeout=30)

    if response.status_code == 200:
        return response.text
    else:
        return f"Error: {response.status_code}: {response.text}"


tools = [
    {
        "name": "wolfram_alpha",
        "description": "A tool that allows querying the Wolfram Alpha knowledge base. Useful for mathematical calculations, scientific data, and general knowledge questions.",
        "input_schema": {
            "type": "object",
            "properties": {
                "search_query": {
                    "type": "string",
                    "description": "The query to send to the Wolfram Alpha API.",
                }
            },
            "required": ["search_query"],
        },
    }
]
```



在这段代码中，我们定义了一个 `wolfram_alpha_query` 函数，它接受查询作为输入，对查询进行 URL 编码，并使用提供的 AppID 向 Wolfram Alpha LLM API 发送请求。如果请求成功，该函数会返回 API 的计算结果；如果出现问题，则返回错误消息。

然后，我们定义了 `wolfram_alpha` 工具，其输入架构要求包含一个类型为字符串的 `query` 属性。

## 步骤 3：与 Claude 交互 {#step-3-interact-with-claude}
现在，我们来看看 Claude 如何使用 Wolfram Alpha 工具回答用户的问题。


```python
def process_tool_call(tool_name, tool_input):
    if tool_name == "wolfram_alpha":
        return wolfram_alpha_query(tool_input["search_query"])


def chat_with_claude(user_message):
    print(f"\n{'=' * 50}\nUser Message: {user_message}\n{'=' * 50}")
    prompt = f"""Here is a question: {user_message}. Please use the Wolfram Alpha tool to answer it. Do not reflect on the quality of the returned search results in your response."""

    message = client.messages.create(
        model=MODEL_NAME,
        max_tokens=4096,
        tools=tools,
        messages=[{"role": "user", "content": prompt}],
    )

    print("\nInitial Response:")
    print(f"Stop Reason: {message.stop_reason}")
    print(f"Content: {message.content}")

    if message.stop_reason == "tool_use":
        tool_use = next(block for block in message.content if block.type == "tool_use")
        tool_name = tool_use.name
        tool_input = tool_use.input

        print(f"\nTool Used: {tool_name}")
        print("Tool Input:")
        print(json.dumps(tool_input, indent=2))

        tool_result = process_tool_call(tool_name, tool_input)

        print("\nTool Result:")
        print(str(json.dumps(tool_result, indent=2)))

        response = client.messages.create(
            model=MODEL_NAME,
            max_tokens=2000,
            tools=tools,
            messages=[
                {"role": "user", "content": prompt},
                {"role": "assistant", "content": message.content},
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": tool_use.id,
                            "content": str(tool_result),
                        }
                    ],
                },
            ],
        )

        print("\nResponse:")
        print(f"Stop Reason: {response.stop_reason}")
        print(f"Content: {response.content}")
    else:
        response = message

    final_response = None
    for block in response.content:
        if block.type == "text":
            final_response = block.text
            break

    print(f"\nFinal Response: {final_response}")

    return final_response
```



## 步骤 4：试用一下！ {#step-4-try-it-out}
既然 Claude 已经可以使用 Wolfram Alpha，我们来试着向它提出几个示例问题。


```python
# Example usage
print(chat_with_claude("What are the 5 largest countries in the world by population?"))
print(chat_with_claude("Calculate the square root of 1764."))
print(chat_with_claude("What is the distance between Earth and Mars?"))
```
