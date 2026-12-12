---
title: '工具选择'
description: '工具使用支持一个名为 tool_choice 的参数，用于指定希望 Claude 如何调用工具。在本教程中，我们将了解它的工作方式以及适用场景。继续之前，请确保你已熟悉 Claude 工具使用的基础知识。'
lastUpdated: 2024-05-15
sidebar:
  order: 10
---

工具使用支持一个名为 `tool_choice` 的参数，用于指定希望 Claude 如何调用工具。在本教程中，我们将了解它的工作方式以及适用场景。继续之前，请确保你已熟悉 Claude 工具使用的基础知识。

使用 `tool_choice` 参数时，我们有三种可选项：

* `auto` 允许 Claude 自行决定是否调用所提供的工具
* `tool` 允许我们强制 Claude 始终使用某个特定工具
* `any` 告诉 Claude 必须使用所提供的某个工具，但不强制指定具体工具

下面详细了解每个选项。我们先导入 Anthropic SDK：

```python
from anthropic import Anthropic

client = Anthropic()
MODEL_NAME = "claude-haiku-5-5"
```


> **模型说明：**本教程使用 `claude-haiku-5-5`，因为 Claude Haiku 5.5 接受强制 `tool_choice`（`{"type": "tool"}` / `{"type": "any"}`），而 Claude Opus 5.5、Claude Sonnet 5.5 和 Claude Fable 5.1 会返回 400 错误。在这些模型上，请使用 `tool_choice: {"type": "auto"}` 并通过明确指令指定工具，在工具定义中添加 `"strict": true`，或使用结构化输出（`output_config.format`）。Haiku 5.5 可能会在 `tool_use` 块之前返回 `thinking` 块，因此应根据 `type` 而非位置读取各个块。

## Auto {#auto}

将 `tool_choice` 设为 `auto` 后，模型可以自动决定是否使用工具。这是使用工具时的默认行为。

为了演示这一点，我们将为 Claude 提供一个虚构的网页搜索工具。我们会向 Claude 提出一些问题，其中有些需要调用网页搜索工具，有些则 Claude 可以自行回答。

先定义一个名为 `web_search` 的工具。请注意，为了让演示保持简单，我们实际上不会在这里搜索网页：

```python
def web_search(topic):
    print(f"pretending to search the web for {topic}")


web_search_tool = {
    "name": "web_search",
    "description": "A tool to retrieve up to date information on a given topic by searching the web",
    "input_schema": {
        "type": "object",
        "properties": {
            "topic": {"type": "string", "description": "The topic to search the web for"},
        },
        "required": ["topic"],
    },
}
```


接下来，我们编写一个函数，接收 `user_query`，并将其与 `web_search_tool` 一起传递给 Claude。

我们还将 `tool_choice` 设为 `auto`：

```py
tool_choice={"type": "auto"}
```

下面是完整的函数：

```python
from datetime import date


def chat_with_web_search(user_query):
    messages = [{"role": "user", "content": user_query}]

    system_prompt = f"""
    Answer as many questions as you can using your existing knowledge.
    Only search the web for queries that you can not confidently answer.
    Today's date is {date.today().strftime("%B %d %Y")}
    If you think a user's question involves something in the future that hasn't happened yet, use the search tool.
    """

    response = client.messages.create(
        system=system_prompt,
        model=MODEL_NAME,
        messages=messages,
        max_tokens=2048,
        tool_choice={"type": "auto"},
        tools=[web_search_tool],
    )
    last_content_block = response.content[-1]
    if last_content_block.type == "text":
        print("Claude did NOT call a tool")
        print(f"Assistant: {last_content_block.text}")
    elif last_content_block.type == "tool_use":
        print("Claude wants to use a tool")
        print(last_content_block)
```


先问一个 Claude 不借助工具也能回答的问题：

```python
chat_with_web_search("What color is the sky?")
```


当我们问“What color is the sky?”时，Claude 不会使用工具。接下来试着问一个 Claude 应该使用网页搜索工具来回答的问题：

```python
chat_with_web_search("Who won the most recent Miami Grand Prix?")
```


当我们询问最近的迈阿密大奖赛时，Claude 无法确定自己的知识是否是最新的，因此它会使用网页搜索工具！

再来看几个例子：

```python
# Claude should NOT need to use the tool for this:
chat_with_web_search("Who won the superbowl in 2022?")
```


```python
# Claude SHOULD use the tool for this:
chat_with_web_search("Who won the most recent Super Bowl?")
```


### 提示词很重要！ {#your-prompt-matters}

使用 `tool_choice` 的 `auto` 选项时，花时间编写详细的提示词非常重要。Claude 有时会过于积极地调用工具。编写详细的提示词有助于 Claude 判断何时应该调用工具、何时不应该调用。在上面的例子中，我们在系统提示词中加入了具体指令：


```py
 system_prompt=f"""
    Answer as many questions as you can using your existing knowledge.  
    Only search the web for queries that you can not confidently answer.
    Today's date is {date.today().strftime("%B %d %Y")}
    If you think a user's question involves something in the future that hasn't happened yet, use the search tool.
"""
```

## 强制使用特定工具 {#forcing-a-specific-tool}

我们可以通过 `tool_choice` 强制 Claude 使用某个特定工具。在下面的例子中，我们定义了两个简单的工具：

* `print_sentiment_scores`：一个“诱导”Claude 生成结构良好的 JSON 输出（包含情感分析数据）的工具。有关这种方法的更多信息，请参阅[使用 Claude 和工具使用提取结构化 JSON](/docs/responses/tool-use-extracting-structured-json/)
* `calculator`：一个非常简单的计算器工具，用于将两个数字相加

```python
tools = [
    {
        "name": "print_sentiment_scores",
        "description": "Prints the sentiment scores of a given tweet or piece of text.",
        "input_schema": {
            "type": "object",
            "properties": {
                "positive_score": {
                    "type": "number",
                    "description": "The positive sentiment score, ranging from 0.0 to 1.0.",
                },
                "negative_score": {
                    "type": "number",
                    "description": "The negative sentiment score, ranging from 0.0 to 1.0.",
                },
                "neutral_score": {
                    "type": "number",
                    "description": "The neutral sentiment score, ranging from 0.0 to 1.0.",
                },
            },
            "required": ["positive_score", "negative_score", "neutral_score"],
        },
    },
    {
        "name": "calculator",
        "description": "Adds two number",
        "input_schema": {
            "type": "object",
            "properties": {
                "num1": {"type": "number", "description": "first number to add"},
                "num2": {"type": "number", "description": "second number to add"},
            },
            "required": ["num1", "num2"],
        },
    },
]
```


我们的目标是编写一个名为 `analyze_tweet_sentiment` 的函数，它接收一条推文，并输出对该推文的基本情感分析。最终，我们会“强制”Claude 使用情感分析工具；不过，我们先看看**不**强制使用工具时会发生什么。

在这个首个“失败”的 `analyze_tweet_sentiment` 函数版本中，我们向 Claude 提供了这两个工具。为了便于比较，我们先将 `tool_choice` 设为 `"auto"`：

```py
tool_choice={"type": "auto"}
```

请注意，我们特意没有为 Claude 提供写得很好的提示词，以便更容易看出强制使用特定工具所产生的影响。

```python
def analyze_tweet_sentiment(query):
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=4096,
        tools=tools,
        tool_choice={"type": "auto"},
        messages=[{"role": "user", "content": query}],
    )
    print(response)
```


看看用推文“Holy cow, I just made the most incredible meal!”调用这个函数时会发生什么：

```python
analyze_tweet_sentiment("Holy cow, I just made the most incredible meal!")
```


Claude 没有调用我们的情感分析工具：

> "That's awesome! It sounds like you're really excited about what you cooked up! ... What did you make?"

接下来，假设有人发了这样一条推文：“I love my cats! I had four and just adopted 2 more! Guess how many I have now?”

```python
analyze_tweet_sentiment(
    "I love my cats! I had four and just adopted 2 more! Guess how many I have now?"
)
```


Claude 想要调用计算器工具：

> ToolUseBlock(id='toolu_01...', input={'num1': 4, 'num2': 2}, name='calculator', type='tool_use')

显然，目前这个实现并没有达到我们的预期（主要是因为我们故意让它失败）。

接下来，我们通过更新 `tool_choice`，强制 Claude **始终**使用 `print_sentiment_scores` 工具：

```py
tool_choice={"type": "tool", "name": "print_sentiment_scores"}
```

除了将 `type` 设为 `tool`，我们还必须指定具体的工具名称。

```python
def analyze_tweet_sentiment(query):
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=4096,
        tools=tools,
        tool_choice={"type": "tool", "name": "print_sentiment_scores"},
        messages=[{"role": "user", "content": query}],
    )
    print(response)
```


现在，如果我们用前面相同的提示词来询问 Claude，它总会调用 `print_sentiment_scores` 工具：

```python
analyze_tweet_sentiment("Holy cow, I just made the most incredible meal!")
```


Claude 调用了我们的 `print_sentiment_scores` 工具：

> ToolUseBlock(id='toolu_01...', input={'positive_score': 0.95, 'negative_score': 0.02, 'neutral_score': 0.03}, name='print_sentiment_scores', type='tool_use')

即使我们试图用一条“数学味儿”的推文来难倒 Claude，它仍然总会调用 `print_sentiment_scores` 工具：

```python
analyze_tweet_sentiment(
    "I love my cats! I had four and just adopted 2 more! Guess how many I have now?"
)
```


强制指定工具可以确保调用所命名的工具，但不能阻止 Claude 在同一轮中调用*其他*工具：在上面的运行中，它还并行调用了 `calculator`。如果你需要确保只调用一个工具，请在 `tool_choice` 中同时传入 `disable_parallel_tool_use=True`。

即使我们强制 Claude 调用 `print_sentiment_scores` 工具，仍然应该使用一些基本的提示词工程技巧：

```python
def analyze_tweet_sentiment(query):
    prompt = f"""
    Analyze the sentiment in the following tweet:
    <tweet>{query}</tweet>
    """

    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=4096,
        tools=tools,
        tool_choice={"type": "auto"},
        messages=[{"role": "user", "content": prompt}],
    )
    print(response)
```


## Any {#any}

`tool_choice` 的最后一个选项是 `any`，它允许我们告诉 Claude：“你必须调用一个工具，但可以自行选择调用哪个。”设想我们要使用 Claude 创建一个短信聊天机器人。这个聊天机器人与用户“交流”的唯一方式是发送短信。

在下面的例子中，我们创建了一个非常简单的短信助手，它可以使用两个工具：

* `send_text_to_user`：向用户发送短信
* `get_customer_info`：根据用户名查询客户数据

我们的目标是创建一个始终调用其中一个工具、绝不以非工具响应作答的聊天机器人。无论遇到什么情况，Claude 都应该尝试发送短信，或调用 `get_customer_info` 来获取更多客户信息。

最重要的是，我们将 `tool_choice` 设为 `"any"`：

```py
tool_choice={"type": "any"}
```

```python
def send_text_to_user(text):
    # Sends a text to the user
    # We'll just print out the text to keep things simple:
    print(f"TEXT MESSAGE SENT: {text}")


def get_customer_info(username):
    return {
        "username": username,
        "email": f"{username}@email.com",
        "purchases": [
            {"id": 1, "product": "computer mouse"},
            {"id": 2, "product": "screen protector"},
            {"id": 3, "product": "usb charging cable"},
        ],
    }


tools = [
    {
        "name": "send_text_to_user",
        "description": "Sends a text message to a user",
        "input_schema": {
            "type": "object",
            "properties": {
                "text": {
                    "type": "string",
                    "description": "The piece of text to be sent to the user via text message",
                },
            },
            "required": ["text"],
        },
    },
    {
        "name": "get_customer_info",
        "description": "gets information on a customer based on the customer's username.  Response includes email, username, and previous purchases. Only call this tool once a user has provided you with their username",
        "input_schema": {
            "type": "object",
            "properties": {
                "username": {
                    "type": "string",
                    "description": "The username of the user in question. ",
                },
            },
            "required": ["username"],
        },
    },
]

system_prompt = """
All your communication with a user is done via text message.
Only call tools when you have enough information to accurately call them.
Do not call the get_customer_info tool until a user has provided you with their username. This is important.
If you do not know a user's username, simply ask a user for their username.
"""


def sms_chatbot(user_message):
    messages = [{"role": "user", "content": user_message}]

    response = client.messages.create(
        system=system_prompt,
        model=MODEL_NAME,
        max_tokens=4096,
        tools=tools,
        tool_choice={"type": "any"},
        messages=messages,
    )
    if response.stop_reason == "tool_use":
        last_content_block = response.content[-1]
        if last_content_block.type == "tool_use":
            tool_name = last_content_block.name
            tool_inputs = last_content_block.input
            print(f"=======Claude Wants To Call The {tool_name} Tool=======")
            if tool_name == "send_text_to_user":
                send_text_to_user(tool_inputs["text"])
            elif tool_name == "get_customer_info":
                print(get_customer_info(tool_inputs["username"]))
            else:
                print("Oh dear, that tool doesn't exist!")

    else:
        print("No tool was called. This shouldn't happen!")
```


先从简单的例子开始：

```python
sms_chatbot("Hey there! How are you?")
```


Claude 通过调用 `send_text_to_user` 工具作出响应。

接下来，我们给 Claude 提一个稍微棘手的问题：

```python
sms_chatbot("I need help looking up an order")
```


Claude 想要发送一条短信，要求用户提供用户名。

现在，看看向 Claude 提供我们的用户名后会发生什么：

```python
sms_chatbot("I need help looking up an order.  My username is jenny76")
```


Claude 如我们所愿，调用了 `get_customer_info` 工具！

即使我们向 Claude 发送一条毫无意义的消息，它仍然会调用其中一个工具：

```python
sms_chatbot("askdj aksjdh asjkdbhas kjdhas 1+1 ajsdh")
```
