---
title: '使用 LlamaIndex 构建 RAG 流水线'
description: '在本 notebook 中，我们将了解如何使用 LlamaIndex 构建基础 RAG 流水线。该流水线包含以下步骤： 1. 设置 LLM 和嵌入模型。 2. 下载数据。 3. 加载数据。 4. 为数据建立索引。 5. 创建查询引擎。 6. 执行查询。'
lastUpdated: 2024-03-01
sidebar:
  order: 3
---

在本 notebook 中，我们将了解如何使用 LlamaIndex 构建基础 RAG 流水线。该流水线包含以下步骤：
1. 设置 LLM 和嵌入模型。
2. 下载数据。
3. 加载数据。
4. 为数据建立索引。
5. 创建查询引擎。
6. 执行查询。
### 安装 {#installation}
```python
%pip install llama-index
%pip install llama-index-llms-anthropic
%pip install llama-index-embeddings-huggingface
```
### 设置 API 密钥 {#setup-api-keys}
```python
import os
os.environ["ANTHROPIC_API_KEY"] = "YOUR Claude API KEY"
```
### 设置 LLM 和嵌入模型 {#setup-llm-and-embedding-model}
我们将使用 Anthropic 的 `Claude Opus 5.5` 模型。
```python
from llama_index.embeddings.huggingface import HuggingFaceEmbedding
from llama_index.llms.anthropic import Anthropic
```
```python
llm = Anthropic(model="claude-opus-5-5")
embed_model = HuggingFaceEmbedding(model_name="BAAI/bge-base-en-v1.5")
```
```python
from llama_index.core import Settings
Settings.llm = llm
Settings.embed_model = embed_model
Settings.chunk_size = 512
```
### 下载数据 {#download-data}
```python
!mkdir -p 'data/paul_graham/'
!wget 'https://raw.githubusercontent.com/run-llama/llama_index/main/docs/examples/data/paul_graham/paul_graham_essay.txt' -O 'data/paul_graham/paul_graham_essay.txt'
```
### 加载数据 {#load-data}
```python
documents = SimpleDirectoryReader("./data/paul_graham").load_data()
```
### 为数据建立索引 {#index-data}
```python
index = VectorStoreIndex.from_documents(documents,)
```
### 创建查询引擎 {#create-query-engine}
```python
query_engine = index.as_query_engine(similarity_top_k=3)
```
### 测试查询 {#test-query}
```python
response = query_engine.query("What did author do growing up?")
```
```python
print(response)
```
示例输出：根据提供的信息，这位作者在上大学前主要在校外做两件事：写作和编程。在写作方面，他刚开始时写过短篇小说，不过觉得写得很糟糕。在编程方面，九年级时，他在一台 IBM 1401 计算机上尝试编写了自己的第一个程序；他和朋友一起使用穿孔卡片，以早期的 Fortran 语言进行编程。
