---
title: '通过 API 将 PDF“上传”到 Claude'
description: 'Claude.ai 的一个非常实用的功能是可以上传 PDF。我们来在 notebook 中模拟这个功能，然后通过总结一份较长的 PDF 来测试一下。'
lastUpdated: 2023-08-15
sidebar:
  order: 8
---

[Claude.ai](https://www.claude.ai) 的一个非常实用的功能是可以上传 PDF。我们来在 notebook 中模拟这个功能，然后通过总结一份较长的 PDF 来测试一下。

首先，我们要安装 Anthropic 客户端，并创建一个实例，供整个 notebook 使用。


```python
%pip install anthropic
```



```python
from anthropic import Anthropic

client = Anthropic()
MODEL_NAME = "claude-sonnet-5-5"
```


`../multimodal/documents` 目录中已经有一个 PDF 文件。我们将把 PDF 文件转换为 base64 编码的字节。这是 Claude API 中 [PDF 文档块](https://docs.claude.com/en/docs/build-with-claude/pdf-support)所需的格式。请注意，这种提取方式既适用于文本，也适用于视觉元素（如图表和示意图）。


```python
import base64


# Start by reading in the PDF and encoding it as base64
file_name = "../multimodal/documents/constitutional-ai-paper.pdf"
with open(file_name, "rb") as pdf_file:
  binary_data = pdf_file.read()
  base64_encoded_data = base64.standard_b64encode(binary_data)
  base64_string = base64_encoded_data.decode("utf-8")
```


下载论文并载入内存后，我们就可以让 Claude 用它来完成各种有趣的任务。我们会将文档和一个简单的问题一起传给模型。


```python
prompt = """
Please do the following:
1. Summarize the abstract at a kindergarten reading level. (In <kindergarten_abstract> tags.)
2. Write the Methods section as a recipe from the Moosewood Cookbook. (In <moosewood_methods> tags.)
3. Compose a short poem epistolizing the results in the style of Homer. (In <homer_results> tags.)
"""
messages = [
    {
        "role": 'user',
        "content": [
            {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": base64_string}},
            {"type": "text", "text": prompt}
        ]
    }
]
```



```python
def get_completion(client, messages):
    response = client.messages.create(model=MODEL_NAME, max_tokens=4096, messages=messages)
    # The response can start with a thinking block, so read the text block rather than content[0].
    return next(block.text for block in response.content if block.type == "text")
```



```python
completion = get_completion(client, messages)
print(completion)
```
