---
title: '如何使用 Claude 转录文档'
description: 'Claude 擅长读取非结构化文本，以及图像和 PDF 中的信息，并将其转换为结构化文本。我们来看几个示例，不过首先先设置运行笔记本所需的代码。'
lastUpdated: 2024-03-03
sidebar:
  order: 4
---

Claude 擅长读取非结构化文本，以及图像和 PDF 中的信息，并将其转换为结构化文本。我们来看几个示例，不过首先先设置运行笔记本所需的代码。


```python
%pip install anthropic IPython
```



```python
import base64

from anthropic import Anthropic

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


## 转录印刷文本 {#transcribing-typed-text}

与传统 OCR 系统相比，使用 Claude 的优势在于，凭借 Claude 强大的推理能力，你可以精确指定要转录的内容。对于这张图片，我们只转录答案中的代码。


```python
from IPython.display import Image

Image(filename="../images/transcribe/stack_overflow.png")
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
                    "data": get_base64_encoded_image("../images/transcribe/stack_overflow.png"),
                },
            },
            {"type": "text", "text": "Transcribe the code in the answer. Only output the code."},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


## 转录手写文本 {#transcribing-handwritten-text}

不错，不过我们来试试难度稍高的内容。Claude 同样擅长转录手写文本。我们来让 Claude 转录这张手写处方单。


```python
Image(filename="../images/transcribe/school_notes.png")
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
                    "data": get_base64_encoded_image("../images/transcribe/school_notes.png"),
                },
            },
            {
                "type": "text",
                "text": "Transcribe this text. Only output the text and nothing else.",
            },
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


## 转录表单 {#transcribing-forms}

我们来试试同时包含印刷文本和手写文本的内容如何？保险表单和报告表单等各类文档中都很常见这种情况。


```python
Image(filename="../images/transcribe/vehicle_form.jpg")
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
                    "data": get_base64_encoded_image("../images/transcribe/vehicle_form.jpg"),
                },
            },
            {"type": "text", "text": "Transcribe this form exactly."},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


## 复杂文档问答 {#complicated-document-qa}

借助 Claude，我们不仅可以转录内容，还可以针对非结构化文档中的信息提出具体问题。


```python
Image(filename="../images/transcribe/page.jpeg")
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
                    "data": get_base64_encoded_image("../images/transcribe/page.jpeg"),
                },
            },
            {"type": "text", "text": "Which is the most critical issue for live rep support?"},
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```


## 非结构化信息 → JSON {#unstructured-information---json}

来看看如何使用 Claude 将图像中的非结构化信息转换为结构化的 JSON 输出。


```python
Image(filename="../images/transcribe/org_chart.jpeg")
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
                    "data": get_base64_encoded_image("../images/transcribe/org_chart.jpeg"),
                },
            },
            {
                "type": "text",
                "text": "Turn this org chart into JSON indicating who reports to who. Only output the JSON and nothing else.",
            },
        ],
    }
]

response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print(get_response_text(response))
```
