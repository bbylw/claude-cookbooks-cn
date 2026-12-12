---
title: '多文档代理'
description: '在本笔记本中，我们将探讨如何使用 DocumentAgents 概念和 ReAct Agent，为大量文档构建 RAG。'
lastUpdated: 2024-03-02
sidebar:
  order: 4
---

在本笔记本中，我们将探讨如何使用 `DocumentAgents` 概念和 `ReAct Agent`，为大量文档构建 RAG。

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


### 下载文档 {#download-documents}

我们将使用 `Toronto`、`Seattle`、`Chicago`、`Boston` 和 `Houston` 这些城市的维基百科页面来构建 RAG 流水线。


```python
wiki_titles = ["Toronto", "Seattle", "Chicago", "Boston", "Houston"]

from pathlib import Path

import requests

for title in wiki_titles:
    response = requests.get(
        "https://en.wikipedia.org/w/api.php",
        params={
            "action": "query",
            "format": "json",
            "titles": title,
            "prop": "extracts",
            # 'exintro': True,
            "explaintext": True,
        },
        timeout=30,
    ).json()
    page = next(iter(response["query"]["pages"].values()))
    wiki_text = page["extract"]

    data_path = Path("data")
    if not data_path.exists():
        Path.mkdir(data_path)

    with open(data_path / f"{title}.txt", "w") as fp:
        fp.write(wiki_text)
```


### 加载文档 {#load-document}


```python
# Load all wiki documents

from llama_index.core import SimpleDirectoryReader

city_docs = {}
for wiki_title in wiki_titles:
    city_docs[wiki_title] = SimpleDirectoryReader(
        input_files=[f"data/{wiki_title}.txt"]
    ).load_data()
```


#### 为每个城市构建 ReAct Agent {#build-react-agent-for-each-city}


```python
from llama_index.core import SummaryIndex, VectorStoreIndex
from llama_index.core.agent import ReActAgent
from llama_index.core.tools import QueryEngineTool, ToolMetadata

# Build agents dictionary
agents = {}

for wiki_title in wiki_titles:
    # build vector index
    vector_index = VectorStoreIndex.from_documents(
        city_docs[wiki_title],
    )
    # build summary index
    summary_index = SummaryIndex.from_documents(
        city_docs[wiki_title],
    )
    # define query engines
    vector_query_engine = vector_index.as_query_engine()
    summary_query_engine = summary_index.as_query_engine()

    # define tools
    query_engine_tools = [
        QueryEngineTool(
            query_engine=vector_query_engine,
            metadata=ToolMetadata(
                name="vector_tool",
                description=(f"Useful for retrieving specific context from {wiki_title}"),
            ),
        ),
        QueryEngineTool(
            query_engine=summary_query_engine,
            metadata=ToolMetadata(
                name="summary_tool",
                description=(f"Useful for summarization questions related to {wiki_title}"),
            ),
        ),
    ]

    # build agent
    agent = ReActAgent.from_tools(
        query_engine_tools,
        llm=llm,
        verbose=True,
    )

    agents[wiki_title] = agent
```


#### 为这些 Agent 分别定义 IndexNode {#define-indexnode-for-each-of-these-agents}


```python
from llama_index.core.schema import IndexNode

# define top-level nodes
objects = []
for wiki_title in wiki_titles:
    # define index node that links to these agents
    wiki_summary = (
        f"This content contains Wikipedia articles about {wiki_title}. Use"
        " this index if you need to lookup specific facts about"
        f" {wiki_title}.\nDo not use this index if you want to analyze"
        " multiple cities."
    )
    node = IndexNode(text=wiki_summary, index_id=wiki_title, obj=agents[wiki_title])
    objects.append(node)
```


#### 定义顶层检索器以选择 Agent {#define-top-level-retriever-to-choose-an-agent}


```python
vector_index = VectorStoreIndex(
    objects=objects,
)
query_engine = vector_index.as_query_engine(similarity_top_k=1, verbose=True)
```


#### 测试查询 {#test-queries}

应根据查询，为特定 Agent 选择向量工具或摘要工具。


```python
# should use Toronto agent -> vector tool
response = query_engine.query("What is the population of Toronto?")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
# should use Houston agent -> vector tool
response = query_engine.query("Who and when was Houston founded?")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
# should use Boston agent -> summary tool
response = query_engine.query("Summarize about the sports teams in Boston")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
# should use Seattle agent -> summary tool
response = query_engine.query("Give me a summary on all the positive aspects of Chicago")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```
