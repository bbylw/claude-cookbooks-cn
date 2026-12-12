---
title: 'SubQuestionQueryEngine'
description: '我们经常会遇到查询涉及多个文档的场景。'
lastUpdated: 2024-03-01
sidebar:
  order: 8
---

我们经常会遇到查询涉及多个文档的场景。

在本 notebook 中，我们将探讨如何处理跨多个文档的复杂查询：先将其拆分为更简单的子查询，再使用 `SubQuestionQueryEngine` 生成答案。

### 安装 {#installation}


```python
%pip install llama-index
%pip install llama-index-llms-anthropic
%pip install llama-index-embeddings-huggingface
```


### 设置 API 密钥 {#setup-api-key}


```python
import os

os.environ["ANTHROPIC_API_KEY"] = "YOUR Claude API KEY"
```


### 设置 LLM 和嵌入模型 {#setup-llm-and-embedding-model}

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


### 设置日志记录 {#setup-logging}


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


### 下载数据 {#download-data}

我们将使用 Uber 和 Lyft 2021 年的 SEC 10-K 文件。


```python
!wget 'https://raw.githubusercontent.com/run-llama/llama_index/main/docs/examples/data/10k/uber_2021.pdf' -O './uber_2021.pdf'
!wget 'https://raw.githubusercontent.com/run-llama/llama_index/main/docs/examples/data/10k/lyft_2021.pdf' -O './lyft_2021.pdf'
```


### 加载数据 {#load-data}


```python
from llama_index.core import SimpleDirectoryReader

lyft_docs = SimpleDirectoryReader(input_files=["lyft_2021.pdf"]).load_data()
uber_docs = SimpleDirectoryReader(input_files=["uber_2021.pdf"]).load_data()
```



```python
print(f"Loaded lyft 10-K with {len(lyft_docs)} pages")
print(f"Loaded Uber 10-K with {len(uber_docs)} pages")
```


### 为数据建立索引 {#index-data}


```python
from llama_index.core import VectorStoreIndex

lyft_index = VectorStoreIndex.from_documents(lyft_docs[:100])
uber_index = VectorStoreIndex.from_documents(uber_docs[:100])
```


### 创建查询引擎 {#create-query-engines}


```python
lyft_engine = lyft_index.as_query_engine(similarity_top_k=5)
```



```python
uber_engine = uber_index.as_query_engine(similarity_top_k=5)
```


### 执行查询 {#querying}


```python
response = await lyft_engine.aquery(
    "What is the revenue of Lyft in 2021? Answer in millions with page reference"
)
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
response = await uber_engine.aquery(
    "What is the revenue of Uber in 2021? Answer in millions, with page reference"
)
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```


### 创建工具 {#create-tools}


```python
from llama_index.core.query_engine import SubQuestionQueryEngine
from llama_index.core.tools import QueryEngineTool, ToolMetadata

query_engine_tools = [
    QueryEngineTool(
        query_engine=lyft_engine,
        metadata=ToolMetadata(
            name="lyft_10k", description="Provides information about Lyft financials for year 2021"
        ),
    ),
    QueryEngineTool(
        query_engine=uber_engine,
        metadata=ToolMetadata(
            name="uber_10k", description="Provides information about Uber financials for year 2021"
        ),
    ),
]
```


### 创建 `SubQuestionQueryEngine` {#create-subquestionqueryengine}


```python
sub_question_query_engine = SubQuestionQueryEngine.from_defaults(
    query_engine_tools=query_engine_tools
)
```


### 执行查询 {#querying-1}


```python
response = await sub_question_query_engine.aquery(
    "Compare revenue growth of Uber and Lyft from 2020 to 2021"
)
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
response = await sub_question_query_engine.aquery("Compare the investments made by Uber and Lyft")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```
