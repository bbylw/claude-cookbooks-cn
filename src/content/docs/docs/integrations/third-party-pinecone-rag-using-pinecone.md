---
title: '使用 Pinecone 进行检索增强生成'
description: '本笔记本演示如何通过一种称为检索增强生成（RAG）的技术，将 Claude 与 Pinecone 向量数据库中的数据连接起来。我们将介绍以下步骤：'
lastUpdated: 2024-02-18
sidebar:
  order: 11
---

本笔记本演示如何通过一种称为检索增强生成（RAG）的技术，将 Claude 与 Pinecone 向量数据库中的数据连接起来。我们将介绍以下步骤：

1. 使用 Voyage AI 的嵌入模型对数据集进行嵌入
2. 将嵌入向量上传到 Pinecone 索引
3. 从向量数据库中检索信息
4. 使用 Claude 根据数据库中的信息回答问题

## 设置 {#setup}

首先，安装所需的库，并设置在本笔记本中需要使用的 API 密钥。我们需要获取 [Claude API key](https://docs.claude.com/en/api/overview)、免费的 [Pinecone API key](https://docs.pinecone.io/docs/quickstart)，以及免费的 [Voyage AI API key](https://docs.voyageai.com/install/)。

```bash
%pip install anthropic datasets pinecone-client voyageai
```


```python
# Insert your API keys here
ANTHROPIC_API_KEY = "<YOUR_ANTHROPIC_API_KEY>"
PINECONE_API_KEY = "<YOUR_PINECONE_API_KEY>"
VOYAGE_API_KEY = "<YOUR_VOYAGE_API_KEY>"
```


## 下载数据集 {#download-the-dataset}

现在，让我们下载 Amazon 产品数据集。该数据集包含超过 1 万条 Amazon 产品描述，并将其加载到 DataFrame 中。

```python
import pandas as pd

# Download the JSONL file
!wget  https://www-cdn.anthropic.com/48affa556a5af1de657d426bcc1506cdf7e2f68e/amazon-products.jsonl

data = []
with open("amazon-products.jsonl") as file:
    for line in file:
        try:
            data.append(eval(line))  # noqa: S307
        except (SyntaxError, ValueError):
            # Skip malformed lines in the dataset
            pass

df = pd.DataFrame(data)
display(df.head())
len(df)
```


## 向量数据库 {#vector-database}

要创建向量数据库，我们首先需要一个免费的 Pinecone API 密钥。获取密钥后，可以按如下方式初始化数据库：

```python
from pinecone import Pinecone

pc = Pinecone(api_key=PINECONE_API_KEY)
```


接下来，设置索引规格，以便定义要部署索引的云服务提供商和区域。你可以在[此处](https://docs.pinecone.io/guides/index-data/indexing-overview)查看所有可用的提供商和区域。

```python
from pinecone import ServerlessSpec

spec = ServerlessSpec(cloud="aws", region="us-west-2")
```


然后，初始化索引。我们将使用 Voyage 的“voyage-2”模型生成嵌入，因此将维度设为 1024。

```python
import time

index_name = "amazon-products"
existing_indexes = [index_info["name"] for index_info in pc.list_indexes()]

# check if index already exists (it shouldn't if this is first time)
if index_name not in existing_indexes:
    # if does not exist, create index
    pc.create_index(
        index_name,
        dimension=1024,  # dimensionality of voyage-2 embeddings
        metric="dotproduct",
        spec=spec,
    )
    # wait for index to be initialized
    while not pc.describe_index(index_name).status["ready"]:
        time.sleep(1)

# connect to index
index = pc.Index(index_name)
time.sleep(1)
# view index stats
index.describe_index_stats()
```


由于尚未添加任何向量，我们应该会看到新建的 Pinecone 索引的 total_vector_count 为 0。

## 嵌入 {#embeddings}

要开始使用 Voyage 的嵌入功能，请前往[此处](https://www.voyageai.com)获取 API 密钥。

现在，让我们设置 Voyage 客户端，并演示如何使用 `embed` 方法创建嵌入。要了解如何将 Voyage 嵌入与 Claude 配合使用，请参阅[此笔记本](https://github.com/anthropics/claude-cookbooks/blob/main/third_party/VoyageAI/how_to_create_embeddings.md)。

```python
import voyageai

vo = voyageai.Client(api_key=VOYAGE_API_KEY)

texts = ["Sample text 1", "Sample text 2"]

result = vo.embed(texts, model="voyage-2", input_type="document")
print(result.embeddings[0])
print(result.embeddings[1])
```


## 将数据上传到 Pinecone 索引 {#uploading-data-to-the-pinecone-index}

设置好嵌入模型后，我们就可以对产品描述进行嵌入，并将嵌入向量上传到 Pinecone 索引。

```python
from time import sleep

from tqdm.auto import tqdm

descriptions = df["text"].tolist()
batch_size = 100  # how many embeddings we create and insert at once

for i in tqdm(range(0, len(descriptions), batch_size)):
    # find end of batch
    i_end = min(len(descriptions), i + batch_size)
    descriptions_batch = descriptions[i:i_end]
    # create embeddings (try-except added to avoid RateLimitError. Voyage currently allows 300/requests per minute.)
    done = False
    while not done:
        try:
            res = vo.embed(descriptions_batch, model="voyage-2", input_type="document")
            done = True
        except Exception:
            sleep(5)

    embeds = [record for record in res.embeddings]
    # create unique IDs for each text
    ids_batch = [f"description_{idx}" for idx in range(i, i_end)]

    # Create metadata dictionaries for each text
    metadata_batch = [{"description": description} for description in descriptions_batch]

    to_upsert = list(zip(ids_batch, embeds, metadata_batch, strict=False))

    # upsert to Pinecone
    index.upsert(vectors=to_upsert)
```


## 发起查询 {#making-queries}

索引填充完成后，我们可以开始发起查询并获取结果。我们可以将自然语言问题转换为嵌入向量，再针对索引进行查询，从而返回语义相似的产品描述。

```python
USER_QUESTION = (
    "I want to get my daughter more interested in science. What kind of gifts should I get her?"
)

question_embed = vo.embed([USER_QUESTION], model="voyage-2", input_type="query")
results = index.query(vector=question_embed.embeddings, top_k=5, include_metadata=True)
results
```


## 优化搜索 {#optimizing-search}

这些结果不错，但我们还可以进一步优化。借助 Claude，我们可以根据用户的问题生成搜索关键词。这样便能在索引中进行范围更广、更多样的搜索，从而找到更相关的产品描述。

```python
import anthropic

client = anthropic.Anthropic(api_key=ANTHROPIC_API_KEY)
MODEL_NAME = "claude-haiku-5-5"


def get_completion(messages):
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        messages=messages,
    )
    return "".join(b.text for b in response.content if b.type == "text")
```


```python
def create_keyword_messages(question):
    user_content = f"""Given a question, generate a list of 5 very diverse search keywords that can be used to search for products on Amazon.

The question is: {question}

Output your keywords as a JSON object that has one property "keywords" that is a list of strings. Wrap the JSON in <json></json> tags and output nothing else."""
    return [{"role": "user", "content": user_content}]
```


设置好 Anthropic 客户端并创建提示词后，我们就可以根据问题生成关键词。提示词要求 Claude 将 JSON 放在 `<json></json>` 标签中，以便我们可靠地提取内容。

```python
import re

raw = get_completion(create_keyword_messages(USER_QUESTION))
keyword_json = re.search(r"<json>(.*?)</json>", raw, re.DOTALL).group(1).strip()
print(keyword_json)
```


```python
import json

# Extract the keywords from the JSON
data = json.loads(keyword_json)
keywords_list = data["keywords"]
print(keywords_list)
```


现在，关键词已经整理成列表。接下来，让我们分别对每个关键词生成嵌入，针对索引进行查询，并返回最相关的前 3 条产品描述。

```python
results_list = []
for keyword in keywords_list:
    # get the embeddings for the keywords
    query_embed = vo.embed([keyword], model="voyage-2", input_type="query")
    # search for the embeddings in the Pinecone index
    search_results = index.query(vector=query_embed.embeddings, top_k=3, include_metadata=True)
    # append the search results to the list
    for search_result in search_results.matches:
        results_list.append(search_result["metadata"]["description"])
print(len(results_list))
```


## 使用 Claude 生成答案 {#answering-with-claude}

现在，我们已经有了一组产品描述。让我们将它们整理成 Claude 训练时使用的搜索模板格式，并将格式化后的描述传入另一个提示词。

```python
# Formatting search results
def format_results(extracted: list[str]) -> str:
    result = "\n".join(
        [
            f'<item index="{i + 1}">\n<page_content>\n{r}\n</page_content>\n</item>'
            for i, r in enumerate(extracted)
        ]
    )

    return f"\n<search_results>\n{result}\n</search_results>"


def create_answer_messages(results_list, question):
    user_content = f"""{format_results(results_list)}

Using the search results provided within the <search_results></search_results> tags, please answer the following question <question>{question}</question>. Do not reference the search results in your answer."""
    return [{"role": "user", "content": user_content}]
```


最后，让我们提出用户最初的问题，并获取 Claude 给出的答案。

```python
answer = get_completion(create_answer_messages(results_list, USER_QUESTION))
print(answer)
```
