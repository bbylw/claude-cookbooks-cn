---
title: 'RouterQuery Engine'
description: '在本笔记本中，我们将了解 RouterQueryEngine，它可以将用户查询路由到可用的查询引擎工具之一。这些工具可以针对相同文档使用不同的索引或查询引擎，也可以针对不同的文档。'
lastUpdated: 2024-03-01
sidebar:
  order: 7
---

在本笔记本中，我们将了解 `RouterQueryEngine`，它可以将用户查询路由到可用的查询引擎工具之一。这些工具可以针对相同文档使用不同的索引或查询引擎，也可以针对不同的文档。

### 安装 {#installation}


```python
%pip install llama-index
%pip install llama-index-llms-anthropic
%pip install llama-index-embeddings-huggingface
```


### 设置日志记录 {#set-logging}


```python
# NOTE: This is ONLY necessary in jupyter notebook.
# Details: Jupyter runs an event-loop behind the scenes.
#          This results in nested event-loops when we start an event-loop to make async queries.
#          This is normally not allowed, we use nest_asyncio to allow it for convenience.
import nest_asyncio

nest_asyncio.apply()

import logging
import sys

# Set up the root logger
logger = logging.getLogger()
logger.setLevel(logging.INFO)  # Set logger level to INFO

# Clear out any existing handlers
logger.handlers = []

# Set up the StreamHandler to output to sys.stdout (Colab's output)
handler = logging.StreamHandler(sys.stdout)
handler.setLevel(logging.INFO)  # Set handler level to INFO

# Add the handler to the logger
logger.addHandler(handler)

from IPython.display import HTML, display
```


### 设置 Claude API 密钥 {#set-claude-api-key}


```python
import os

os.environ["ANTHROPIC_API_KEY"] = "YOUR Claude API KEY"
```


### 设置 LLM 和嵌入模型 {#set-llm-and-embedding-model}

我们将使用 Anthropic 的 `Claude Opus 5.5` LLM。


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


### 下载文档 {#download-document}


```python
!mkdir -p 'data/paul_graham/'
!wget 'https://raw.githubusercontent.com/jerryjliu/llama_index/main/docs/examples/data/paul_graham/paul_graham_essay.txt' -O 'data/paul_graham/paul_graham_essay.txt'
```


### 加载文档 {#load-document}


```python
# load documents
from llama_index.core import SimpleDirectoryReader

documents = SimpleDirectoryReader("data/paul_graham").load_data()
```


### 创建索引和查询引擎。 {#create-indices-and-query-engines}


```python
from llama_index.core import SummaryIndex, VectorStoreIndex

# Summary Index for summarization questions
summary_index = SummaryIndex.from_documents(documents)

# Vector Index for answering specific context questions
vector_index = VectorStoreIndex.from_documents(documents)
```



```python
# Summary Index Query Engine
summary_query_engine = summary_index.as_query_engine(
    response_mode="tree_summarize",
    use_async=True,
)

# Vector Index Query Engine
vector_query_engine = vector_index.as_query_engine()
```


### 为摘要查询引擎和向量查询引擎创建工具。 {#create-tools-for-summary-and-vector-query-engines}


```python
from llama_index.core.tools.query_engine import QueryEngineTool

# Summary Index tool
summary_tool = QueryEngineTool.from_defaults(
    query_engine=summary_query_engine,
    description="Useful for summarization questions related to Paul Graham eassy on What I Worked On.",
)

# Vector Index tool
vector_tool = QueryEngineTool.from_defaults(
    query_engine=vector_query_engine,
    description="Useful for retrieving specific context from Paul Graham essay on What I Worked On.",
)
```


### 创建路由查询引擎 {#create-router-query-engine}


```python
from llama_index.core.query_engine.router_query_engine import RouterQueryEngine
from llama_index.core.selectors.llm_selectors import LLMSingleSelector
```



```python
# Create Router Query Engine
query_engine = RouterQueryEngine(
    selector=LLMSingleSelector.from_defaults(),
    query_engine_tools=[
        summary_tool,
        vector_tool,
    ],
)
```


### 测试查询 {#test-queries}


```python
response = query_engine.query("What is the summary of the document?")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
response = query_engine.query("What did Paul Graham do growing up?")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```
