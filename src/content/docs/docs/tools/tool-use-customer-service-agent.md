---
title: '使用客户端工具创建客户服务代理'
description: '本教程将演示如何结合 Claude 和客户端工具创建客户服务聊天机器人。该聊天机器人能够查询客户信息、获取订单详情，并代表客户取消订单。我们将定义所需的工具，并模拟生成响应，以展示聊天机器人的功能。'
lastUpdated: 2024-04-03
sidebar:
  order: 7
---

本教程将演示如何结合 Claude 和客户端工具创建客户服务聊天机器人。该聊天机器人能够查询客户信息、获取订单详情，并代表客户取消订单。我们将定义所需的工具，并模拟生成响应，以展示聊天机器人的功能。

## 步骤 1：设置环境 {#step-1-set-up-the-environment}

首先，安装所需的库并设置 Claude API 客户端。


```bash
%pip install anthropic
```




```python
import anthropic

client = anthropic.Client()
MODEL_NAME = "claude-opus-5-5"
```



## 步骤 2：定义客户端工具 {#step-2-define-the-client-side-tools}

接下来，我们将定义聊天机器人用来协助客户的客户端工具。我们将创建三个工具：get_customer_info、get_order_details 和 cancel_order。


```python
tools = [
    {
        "name": "get_customer_info",
        "description": "Retrieves customer information based on their customer ID. Returns the customer's name, email, and phone number.",
        "input_schema": {
            "type": "object",
            "properties": {
                "customer_id": {
                    "type": "string",
                    "description": "The unique identifier for the customer.",
                }
            },
            "required": ["customer_id"],
        },
    },
    {
        "name": "get_order_details",
        "description": "Retrieves the details of a specific order based on the order ID. Returns the order ID, product name, quantity, price, and order status.",
        "input_schema": {
            "type": "object",
            "properties": {
                "order_id": {
                    "type": "string",
                    "description": "The unique identifier for the order.",
                }
            },
            "required": ["order_id"],
        },
    },
    {
        "name": "cancel_order",
        "description": "Cancels an order based on the provided order ID. Returns a confirmation message if the cancellation is successful.",
        "input_schema": {
            "type": "object",
            "properties": {
                "order_id": {
                    "type": "string",
                    "description": "The unique identifier for the order to be cancelled.",
                }
            },
            "required": ["order_id"],
        },
    },
]
```



## 步骤 3：模拟工具响应 {#step-3-simulate-synthetic-tool-responses}

由于我们没有真实的客户数据或订单信息，因此将为这些工具模拟生成响应。在实际场景中，这些函数会与您实际的客户数据库和订单管理系统交互。


```python
def get_customer_info(customer_id):
    # Simulated customer data
    customers = {
        "C1": {"name": "John Doe", "email": "john@example.com", "phone": "123-456-7890"},
        "C2": {"name": "Jane Smith", "email": "jane@example.com", "phone": "987-654-3210"},
    }
    return customers.get(customer_id, "Customer not found")


def get_order_details(order_id):
    # Simulated order data
    orders = {
        "O1": {
            "id": "O1",
            "product": "Widget A",
            "quantity": 2,
            "price": 19.99,
            "status": "Shipped",
        },
        "O2": {
            "id": "O2",
            "product": "Gadget B",
            "quantity": 1,
            "price": 49.99,
            "status": "Processing",
        },
    }
    return orders.get(order_id, "Order not found")


def cancel_order(order_id):
    # Simulated order cancellation
    if order_id in ["O1", "O2"]:
        return True
    else:
        return False
```



## 步骤 4：处理工具调用并返回结果 {#step-4-process-tool-calls-and-return-results}

我们将创建一个函数，用于处理 Claude 发出的工具调用，并返回相应的结果。


```python
def process_tool_call(tool_name, tool_input):
    if tool_name == "get_customer_info":
        return get_customer_info(tool_input["customer_id"])
    elif tool_name == "get_order_details":
        return get_order_details(tool_input["order_id"])
    elif tool_name == "cancel_order":
        return cancel_order(tool_input["order_id"])
```



## 步骤 5：与聊天机器人交互 {#step-5-interact-with-the-chatbot}

现在，我们来创建一个与聊天机器人交互的函数。我们将发送一条用户消息，处理 Claude 发出的任何工具调用，并向用户返回最终响应。


```python
import json


def chatbot_interaction(user_message):
    print(f"\n{'=' * 50}\nUser Message: {user_message}\n{'=' * 50}")

    messages = [{"role": "user", "content": user_message}]

    response = client.messages.create(
        model=MODEL_NAME, max_tokens=4096, tools=tools, messages=messages
    )

    print("\nInitial Response:")
    print(f"Stop Reason: {response.stop_reason}")
    print(f"Content: {response.content}")

    while response.stop_reason == "tool_use":
        tool_use = next(block for block in response.content if block.type == "tool_use")
        tool_name = tool_use.name
        tool_input = tool_use.input

        print(f"\nTool Used: {tool_name}")
        print("Tool Input:")
        print(json.dumps(tool_input, indent=2))

        tool_result = process_tool_call(tool_name, tool_input)

        print("\nTool Result:")
        print(json.dumps(tool_result, indent=2))

        messages = [
            {"role": "user", "content": user_message},
            {"role": "assistant", "content": response.content},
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
        ]

        response = client.messages.create(
            model=MODEL_NAME, max_tokens=4096, tools=tools, messages=messages
        )

        print("\nResponse:")
        print(f"Stop Reason: {response.stop_reason}")
        print(f"Content: {response.content}")

    final_response = next(
        (block.text for block in response.content if hasattr(block, "text")),
        None,
    )

    print(f"\nFinal Response: {final_response}")

    return final_response
```



## 步骤 6：测试聊天机器人 {#step-6-test-the-chatbot}

让我们用几个示例问题测试客户服务聊天机器人。


```python
chatbot_interaction("Can you tell me the email address for customer C1?")
chatbot_interaction("What is the status of order O2?")
chatbot_interaction("Please cancel order O1 for me.")
```



完成了！我们使用 Claude 和客户端工具创建了一个客户服务聊天机器人。该聊天机器人可以根据用户的请求查询客户信息、获取订单详情并取消订单。通过定义清晰的工具说明和架构，我们可以让 Claude 有效地理解并使用可用工具来协助客户。

您可以在此示例的基础上进行扩展，例如接入实际的客户数据库和订单管理系统，并添加更多工具来处理更多类型的客户服务任务。
