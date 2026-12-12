---
title: '使用 Claude 处理视觉任务的最佳实践'
description: '视觉功能为与 Claude 互动带来了全新的方式。我们整理了一些技巧，帮助你更好地处理图像。在开始之前，我们先设置运行笔记本所需的代码。'
lastUpdated: 2024-05-08
sidebar:
  order: 2
---

视觉功能为与 Claude 互动带来了全新的方式。我们整理了一些技巧，帮助你更好地处理图像。在开始之前，我们先设置运行笔记本所需的代码。

```bash
%pip install anthropic IPython
```


```python
import base64

from anthropic import Anthropic
from IPython.display import Image

client = Anthropic()
MODEL_NAME = "claude-opus-5-5"


def get_base64_encoded_image(image_path):
    with open(image_path, "rb") as image_file:
        binary_data = image_file.read()
        base_64_encoded_data = base64.b64encode(binary_data)
        base64_string = base_64_encoded_data.decode("utf-8")
        return base64_string


def get_response_text(response):
    # The response may lead with a thinking block, so read text blocks by type, not position.
    return "".join(block.text for block in response.content if block.type == "text")
```


## 将传统技巧应用于多模态任务 {#applying-traditional-techniques-to-multimodal}

你可以使用角色设定等传统提示工程技巧来解决幻觉问题。来看一个例子：

假设我想让 Claude 数一数这张图片里有多少只狗：

```python
Image(filename="../images/best_practices/nine_dogs.jpg")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/jpeg",
                    "data": get_base64_encoded_image("../images/best_practices/nine_dogs.jpg"),
                },
            },
            {"type": "text", "text": "How many dogs are in this picture?"},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


其实只有 9 只狗，但 Claude 认为有 10 只！我们稍微运用一下提示工程技巧，再试一次。

```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/jpeg",
                    "data": get_base64_encoded_image("../images/best_practices/nine_dogs.jpg"),
                },
            },
            {
                "type": "text",
                "text": "You have perfect vision and pay great attention to detail which makes you an expert at counting objects in images. How many dogs are in this picture? Before providing the answer in <answer> tags, think step by step in <thinking> tags and analyze every part of the image.",
            },
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


很好！经过一些提示工程调整后，我们看到 Claude 现在能正确数出 9 只狗了。

## 视觉提示 {#visual-prompting}

图像输入让我们可以直接在图像中提供提示。来看几个例子。

这张图片里，我们写了一些文字并画了一个箭头。我们先不附加任何文字提示，直接把图片传给 Claude。

```python
Image(filename="../images/best_practices/circle.png")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/circle.png"),
                },
            },
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


如你所见，由于我们没有提出问题，Claude 尝试描述这张图片。现在我们在图片中加上一个问题，再次传给它。

```python
Image(filename="../images/best_practices/labeled_circle.png")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/labeled_circle.png"),
                },
            },
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


我们也可以突出显示图像中的特定部分，并针对这些部分提问。

这两个数字有什么区别？

```python
Image(filename="../images/best_practices/table.png")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/table.png"),
                },
            },
            {"type": "text", "text": "What’s the difference between these two numbers?"},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


## 少样本示例 {#few-shot-examples}

在提示中添加示例，同样可以提高视觉任务的准确性。我们来让 Claude 读一下这张车速表的图片。

```python
Image(filename="../images/best_practices/140.png")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/140.png"),
                },
            },
            {"type": "text", "text": "What speed am I going?"},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


Claude 的回答似乎不太对：它认为我们的速度是每小时 140 公里，而不是每小时 140 英里！我们再试一次，这次在提示中加入一些示例。

```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/70.png"),
                },
            },
            {"type": "text", "text": "What speed am I going?"},
        ],
    },
    {
        "role": "assistant",
        "content": [{"type": "text", "text": "You are going 70 miles per hour."}],
    },
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/100.png"),
                },
            },
            {"type": "text", "text": "What speed am I going?"},
        ],
    },
    {
        "role": "assistant",
        "content": [{"type": "text", "text": "You are going 100 miles per hour."}],
    },
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/140.png"),
                },
            },
            {"type": "text", "text": "What speed am I going?"},
        ],
    },
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


太好了！通过这些示例，Claude 学会了如何读取车速表上的速度。不过要注意，图像少样本提示并非总是有效，但针对你的使用场景，值得一试。

## 将多张图像作为输入 {#multiple-images-as-input}

Claude 还可以在同一个提示中一次接收并分析多张图像！例如，假设你有一张特别大的图片，比如一张很长的收据。我们可以把图片切分成若干块，然后将每一块都传给 Claude。

```python
Image(filename="../images/best_practices/receipt1.png")
```


```python
Image(filename="../images/best_practices/receipt2.png")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/receipt1.png"),
                },
            },
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/receipt2.png"),
                },
            },
            {"type": "text", "text": "Output the name of the restaurant and the total."},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


## 根据示例识别物体 {#object-identification-from-examples}

使用图像输入时，你可以在提示中加入其他图像，Claude 会利用这些信息来回答问题。来看一个例子。

假设我们想识别图片中裤子的类型。我们可以在提示中向 Claude 提供几种不同类型裤子的示例。

```python
Image(filename="../images/best_practices/officer_example.png")
```


```python
message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/wrinkle.png"),
                },
            },
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/officer.png"),
                },
            },
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/best_practices/chinos.png"),
                },
            },
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image(
                        "../images/best_practices/officer_example.png"
                    ),
                },
            },
            {
                "type": "text",
                "text": "These pants are (in order) WRINKLE-RESISTANT DRESS PANT, ITALIAN MELTON OFFICER PANT, SLIM RAPID MOVEMENT CHINO. What pant is shown in the last image?",
            },
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```
