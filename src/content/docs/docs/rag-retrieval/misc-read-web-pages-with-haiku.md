---
title: '使用 Claude Haiku 总结网页内容'
description: '在本教程中，我们将学习如何根据 URL 获取网页内容，然后使用 Anthropic 的 Claude API 生成网页内容摘要。 首先，让我们安装 Anthropic 库。'
lastUpdated: 2024-03-13
sidebar:
  order: 9
---

在本教程中，我们将学习如何根据 URL 获取网页内容，然后使用 Anthropic 的 Claude API 生成网页内容摘要。
首先，让我们安装 Anthropic 库。
## 准备工作 {#setup}
首先，安装必要的库，并使用 API 密钥设置 Anthropic 客户端。
```python
# 安装必要的库
%pip install anthropic
```
```python
# 导入所需的库
from anthropic import Anthropic
# 设置 Claude API 客户端
client = Anthropic()
MODEL_NAME = "claude-haiku-5-5"
```
## 第 1 步：获取网页内容 {#step-1-fetching-the-web-page-content}
首先，我们需要使用提供的 URL 获取网页内容。为此，我们将使用 requests 库。
```python
import requests
url = "https://en.wikipedia.org/wiki/96th_Academy_Awards"
headers = {"User-Agent": "claude-cookbook-example/1.0 (https://github.com/anthropics/claude-cookbooks)"}
response = requests.get(url, headers=headers, timeout=30)
if response.status_code == 200:
    page_content = response.text
else:
    print(f"Failed to fetch the web page. Status code: {response.status_code}")
    exit(1)
```
## 第 2 步：为 Claude 准备输入 {#step-2-preparing-the-input-for-claude}
接下来，我们将为 Claude API 准备输入。我们会创建一条消息，其中包含网页内容，以及要求 Claude 对其进行总结的提示。
```python
prompt = (f"<content>{page_content}</content>Please produce a concise summary of the web page content.")
messages = [{"role": "user", "content": prompt}]
```
## 第 3 步：生成摘要 {#step-3-generating-the-summary}
现在，我们将调用 Haiku 来生成网页内容摘要。
```python
response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=messages)
summary = "".join(block.text for block in response.content if block.type == "text")
print(summary)
```
示例输出是一篇名为“第 96 届奥斯卡金像奖”（维基百科条目）的摘要，指出颁奖典礼于 2024 年 3 月 10 日在杜比剧院举行，表彰 2023 年上映的影片；由吉米·坎摩尔第四次主持，拉吉·卡普尔和凯蒂·穆兰担任制片人，哈米什·汉密尔顿执导，并由 ABC 播出。摘要还介绍了主要获奖者《奥本海默》、表演奖得主、其他奖项、纪录、争议和反响。
