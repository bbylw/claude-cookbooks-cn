---
title: 'ReAct 智能体'
description: '在本 notebook 中，我们将了解如何基于工具创建 ReAct 智能体。'
lastUpdated: 2024-03-02
sidebar:
  order: 6
---

在本 notebook 中，我们将了解如何基于工具创建 ReAct 智能体。

1. 基于简单计算器工具的 ReAct 智能体。
2. 基于 QueryEngine（RAG）工具的 ReAct 智能体。

### 安装 {#installation}


```python
%pip install llama-index
%pip install llama-index-llms-anthropic
%pip install llama-index-embeddings-huggingface
```


### 设置 API 密钥 {#setup-api-keys}


```python
# llama-parse is async-first, running the async code in a notebook requires the use of nest_asyncio
import nest_asyncio

nest_asyncio.apply()

import os

# Using Anthropic LLM API for LLM
os.environ["ANTHROPIC_API_KEY"] = "YOUR Claude API KEY"

from IPython.display import HTML, display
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


## 基于工具的 ReAct 智能体 {#react-agent-over-tools}

### 定义工具 {#define-tools}


```python
from llama_index.core.agent import ReActAgent
from llama_index.core.tools import FunctionTool
```



```python
def multiply(a: int, b: int) -> int:
    """Multiply two integers and returns the result integer"""
    return a * b


def add(a: int, b: int) -> int:
    """Add two integers and returns the result integer"""
    return a + b


add_tool = FunctionTool.from_defaults(fn=add)
multiply_tool = FunctionTool.from_defaults(fn=multiply)
```


### 创建 ReAct 智能体 {#create-react-agent}

基于工具创建智能体，并测试一些查询


```python
agent = ReActAgent.from_tools([multiply_tool, add_tool], llm=llm, verbose=True)
```



```python
response = agent.chat("What is 20+(2*4)? Calculate step by step ")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```


### 查看提示词 {#visit-prompts}

你可以查看智能体用于选择工具的提示词。


```python
prompt_dict = agent.get_prompts()
for k, v in prompt_dict.items():
    print(f"Prompt: {k}\n\nValue: {v.template}")
```


## 基于 `QueryEngine` 工具的 ReAct 智能体 {#react-agent-over-queryengine-tools}


```python
from llama_index.core.tools import QueryEngineTool, ToolMetadata
```


### 下载数据 {#download-data}

我们将基于使用 Uber 和 Lyft 的 10-K SEC 文件创建的 QueryEngine 工具来定义 ReAct 智能体。


```python
!mkdir -p 'data/10k/'
!wget 'https://raw.githubusercontent.com/run-llama/llama_index/main/docs/examples/data/10k/uber_2021.pdf' -O 'data/10k/uber_2021.pdf'
!wget 'https://raw.githubusercontent.com/run-llama/llama_index/main/docs/examples/data/10k/lyft_2021.pdf' -O 'data/10k/lyft_2021.pdf'
```


### 加载数据 {#load-data}


```python
from llama_index.core import SimpleDirectoryReader, VectorStoreIndex

lyft_docs = SimpleDirectoryReader(input_files=["./data/10k/lyft_2021.pdf"]).load_data()
uber_docs = SimpleDirectoryReader(input_files=["./data/10k/uber_2021.pdf"]).load_data()
```


### 构建索引 {#build-index}


```python
lyft_index = VectorStoreIndex.from_documents(lyft_docs)
uber_index = VectorStoreIndex.from_documents(uber_docs)
```


### 创建 QueryEngine {#create-queryengines}


```python
lyft_engine = lyft_index.as_query_engine(similarity_top_k=3)
uber_engine = uber_index.as_query_engine(similarity_top_k=3)
```


#### 创建 QueryEngine 工具 {#create-queryengine-tools}


```python
query_engine_tools = [
    QueryEngineTool(
        query_engine=lyft_engine,
        metadata=ToolMetadata(
            name="lyft_10k",
            description=(
                "Provides information about Lyft financials for year 2021. "
                "Use a detailed plain text question as input to the tool."
            ),
        ),
    ),
    QueryEngineTool(
        query_engine=uber_engine,
        metadata=ToolMetadata(
            name="uber_10k",
            description=(
                "Provides information about Uber financials for year 2021. "
                "Use a detailed plain text question as input to the tool."
            ),
        ),
    ),
]
```


### ReAct 智能体 {#react-agent}


```python
agent = ReActAgent.from_tools(
    query_engine_tools,
    llm=llm,
    verbose=True,
)
```


### 使用 ReAct 智能体进行查询 {#querying-with-react-agent}


```python
response = agent.chat("What was Lyft's revenue growth in 2021?")
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```



```python
response = agent.chat(
    "Compare and contrast the revenue growth of Uber and Lyft in 2021, then give an analysis"
)
```



```python
display(HTML(f'<p style="font-size:20px">{response.response}</p>'))
```
