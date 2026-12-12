---
title: '使用 Pydantic 和 Anthropic 工具调用的笔记保存工具'
description: '在本示例中，我们将创建一个工具，用于保存包含作者和元数据的笔记，并在调用该工具时使用 Pydantic 验证模型的响应。我们将定义必要的 Pydantic 模型、处理工具调用，并确保模型的响应符合预期的架构。'
lastUpdated: 2024-04-12
sidebar:
  order: 11
---

在本示例中，我们将创建一个工具，用于保存包含作者和元数据的笔记，并在调用该工具时使用 Pydantic 验证模型的响应。我们将定义必要的 Pydantic 模型、处理工具调用，并确保模型的响应符合预期的架构。

## 步骤 1：设置环境 {#step-1-set-up-the-environment}
首先，让我们安装所需的库并设置 Claude API 客户端。

```bash
%pip install anthropic pydantic 'pydantic[email]'
```


```python
from anthropic import Anthropic
from pydantic import BaseModel, EmailStr, Field

client = Anthropic()
MODEL_NAME = "claude-opus-5-5"
```


## 步骤 2：定义 Pydantic 模型 {#step-2-define-the-pydantic-models}

我们将定义 Pydantic 模型，用于表示笔记、作者以及模型响应的预期架构。这样，在保存笔记时，我们就可以验证模型的响应并检查其类型。

```python
class Author(BaseModel):
    name: str
    email: EmailStr


class Note(BaseModel):
    note: str
    author: Author
    tags: list[str] | None = None
    priority: int = Field(ge=1, le=5, default=3)
    is_public: bool = False


class SaveNoteResponse(BaseModel):
    success: bool
    message: str
```


## 步骤 3：定义客户端工具 {#step-3-define-the-client-side-tool}

接下来，我们将定义聊天机器人用于保存笔记的客户端工具。

```python
tools = [
    {
        "name": "save_note",
        "description": "A tool that saves a note with the author and metadata.",
        "input_schema": {
            "type": "object",
            "properties": {
                "note": {"type": "string", "description": "The content of the note to be saved."},
                "author": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string", "description": "The name of the author."},
                        "email": {
                            "type": "string",
                            "format": "email",
                            "description": "The email address of the author.",
                        },
                    },
                    "required": ["name", "email"],
                },
                "priority": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 5,
                    "default": 3,
                    "description": "The priority level of the note (1-5).",
                },
                "is_public": {
                    "type": "boolean",
                    "default": False,
                    "description": "Indicates whether the note is publicly accessible.",
                },
            },
            "required": ["note", "author"],
        },
    }
]
```


## 步骤 4：实现笔记保存工具 {#step-4-implement-the-note-saving-tool}
我们将创建一个简单的笔记保存函数，它只会打印笔记已成功保存。如果你确实希望将笔记保存到某个位置，可以实现这个函数。

```python
def save_note(note: str, author: dict, priority: int = 3, is_public: bool = False) -> None:
    print("Note saved successfully!")
```


## 步骤 5：处理工具调用并生成响应 {#step-5-process-the-tool-call-and-generate-the-response}
我们将创建一些函数，用于处理 Claude 发起的工具调用，并生成表示笔记保存成功的响应。

```python
def process_tool_call(tool_name, tool_input):
    if tool_name == "save_note":
        note = Note(
            note=tool_input["note"],
            author=Author(name=tool_input["author"]["name"], email=tool_input["author"]["email"]),
            priority=tool_input.get("priority", 3),
            is_public=tool_input.get("is_public", False),
        )
        save_note(note.note, note.author.model_dump(), note.priority, note.is_public)
        return SaveNoteResponse(success=True, message="Note saved successfully!")


def generate_response(save_note_response):
    return f"Response: {save_note_response.message}"
```


## 步骤 6：与聊天机器人交互 {#step-6-interact-with-the-chatbot}

现在，让我们创建一个与聊天机器人交互的函数。我们将发送一条用户消息，处理 Claude 发起的工具调用，生成响应，使用 Pydantic 验证模型的响应，然后将最终响应返回给用户。

```python
def chatbot_interaction(user_message):
    print(f"\n{'=' * 50}\nUser Message: {user_message}\n{'=' * 50}")

    messages = [{"role": "user", "content": user_message}]

    message = client.messages.create(
        model=MODEL_NAME, max_tokens=4096, tools=tools, messages=messages
    )

    print("\nInitial Response:")
    print(f"Stop Reason: {message.stop_reason}")
    print(f"Content: {message.content}")

    if message.stop_reason == "tool_use":
        tool_use = next(block for block in message.content if block.type == "tool_use")
        tool_name = tool_use.name
        tool_input = tool_use.input

        print(f"\nTool Used: {tool_name}")
        print(f"Tool Input: {tool_input}")

        save_note_response = process_tool_call(tool_name, tool_input)

        print(f"Tool Result: {save_note_response}")

        response = client.messages.create(
            model=MODEL_NAME,
            max_tokens=4096,
            messages=[
                {"role": "user", "content": user_message},
                {"role": "assistant", "content": message.content},
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": tool_use.id,
                            "content": str(save_note_response),
                        }
                    ],
                },
            ],
            tools=tools,
        )
    else:
        response = message

    final_response = next(
        (block.text for block in response.content if hasattr(block, "text")),
        None,
    )
    print(response.content)
    print(f"\nFinal Response: {final_response}")

    return final_response
```


## 步骤 7：测试聊天机器人 {#step-7-test-the-chatbot}
让我们使用一个示例查询来测试聊天机器人，看看它能否保存笔记。

```python
chatbot_interaction("""
Can you save a private note with the following details?
Note: Remember to buy milk and eggs.
Author: John Doe (johndoe@gmail.com)
Priority: 4
""")
```


在本示例中，我们创建了一个工具，用于保存包含作者和元数据的笔记。聊天机器人使用 save_note 工具保存笔记，而 Pydantic 则用于在调用工具时验证模型的响应。Note、Author 和 SaveNoteResponse 模型可确保工具输入和模型响应符合预期的架构。

通过定义清晰的 Pydantic 模型，并使用这些模型验证模型的响应，我们在与聊天机器人交互和保存笔记时，增加了一层可靠性与安全性。
