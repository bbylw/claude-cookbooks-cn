---
title: '使用 LangChain v1 构建 Claude RAG Agent'
description: 'LangChain v1 带来了许多变化。对比 0.0.3xx 到 0.1.x 版本的 LangChain，推荐的用法发生了不少变化。Agent 也不例外。'
lastUpdated: 2024-03-14
sidebar:
  order: 10
---

```bash
!python --version
```



LangChain v1 带来了许多变化。对比 `0.0.3xx` 到 `0.1.x` 版本的 LangChain，推荐的用法发生了不少变化。Agent 也不例外。

初始化和使用 Agent 的方式通常比过去更清晰了——虽然仍然存在许多抽象层，但我们可以（也鼓励我们）更贴近 Agent 本身的逻辑。这一开始可能会让人有些困惑，但理解之后，新逻辑会比之前的版本清晰许多。

在这个示例中，我们将使用 LangChain v1 构建一个 RAG Agent。我们将使用 Claude 作为 LLM，使用 Voyage AI 生成知识嵌入，并使用 Pinecone 实现知识检索。

首先，安装所需的依赖：

```bash
%pip install -qU \
    langchain==0.1.11 \
    langchain-core==0.1.30 \
    langchain-community==0.0.27 \
    langchain-anthropic==0.1.4 \
    langchainhub==0.1.15 \
    anthropic==0.19.1 \
    voyageai==0.2.1 \
    pinecone-client==3.1.0 \
    datasets==2.16.1
```


然后获取所需的 API 密钥。我们需要 [Claude](https://docs.claude.com/claude/reference/getting-started-with-the-api)、[Voyage AI](https://docs.voyageai.com/install/) 和 [Pinecone](https://docs.pinecone.io/docs/quickstart) 的 API 密钥。

```python
# Insert your API keys here
ANTHROPIC_API_KEY = "<YOUR_ANTHROPIC_API_KEY>"
PINECONE_API_KEY = "<YOUR_PINECONE_API_KEY>"
VOYAGE_API_KEY = "<YOUR_VOYAGE_API_KEY>"
```


## 查找知识 {#finding-knowledge}

使用 RAG 的 Agent 首先需要一个知识来源。我们将使用 AI ArXiv 数据集的 v2 版本，该数据集可在 Hugging Face Datasets 上获取：[`jamescalam/ai-arxiv2-chunks`](https://huggingface.co/datasets/jamescalam/ai-arxiv2-chunks)。

_注意：我们使用的是预先分块的数据集。原始版本请参阅 [`jamescalam/ai-arxiv2`](https://huggingface.co/datasets/jamescalam/ai-arxiv2)。_

```python
from datasets import load_dataset

dataset = load_dataset("jamescalam/ai-arxiv2-chunks", split="train[:20000]")
dataset
```


```python
dataset[1]
```


## 构建知识库 {#building-the-knowledge-base}

要构建知识库，我们需要_两样东西_：

1. 嵌入模型。我们将使用 `VoyageEmbeddings` 和 Voyage AI 的嵌入模型，这需要一个 [API 密钥](https://dash.voyageai.com/api-keys)。
2. 向量数据库，用于存储和查询嵌入。我们将使用 Pinecone，同样需要一个[免费 API 密钥](https://app.pinecone.io)。

首先，初始化与 Voyage AI 的连接，并定义用于生成嵌入的 `embed` 对象：

```python
from langchain_community.embeddings import VoyageEmbeddings

embed = VoyageEmbeddings(voyage_api_key=VOYAGE_API_KEY, model="voyage-2")
```


接着，初始化与 Pinecone 的连接：

```python
from pinecone import Pinecone

# configure client
pc = Pinecone(api_key=PINECONE_API_KEY)
```


现在设置索引规格，以便定义要部署索引的云服务提供商和区域。你可以在[这里](https://docs.pinecone.io/docs/projects)查看所有[可用的服务提供商和区域](https://docs.pinecone.io/docs/projects)。

```python
from pinecone import ServerlessSpec

spec = ServerlessSpec(cloud="aws", region="us-west-2")
```


创建索引之前，我们需要知道 Voyage AI 嵌入模型的维度。只需创建一个嵌入并检查其长度即可轻松获取：

```python
vec = embed.embed_documents(["ello"])
len(vec[0])
```


现在，我们使用嵌入维度创建索引，并选用与模型兼容的度量方式（可以是 cosine 或 dotproduct）。我们还会将规格传递给索引初始化过程。

```python
import time

index_name = "claude-3-rag"

# check if index already exists (it shouldn't if this is first time)
if index_name not in pc.list_indexes().names():
    # if does not exist, create index
    pc.create_index(
        index_name,
        dimension=len(vec[0]),  # dimensionality of voyage model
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


### 填充索引 {#populating-our-index}

现在知识库已准备就绪，可以填入数据了。我们将使用 `embed` 辅助函数为文档生成嵌入，然后将它们添加到索引中。

我们还会包含每条记录的元数据。

```python
from tqdm.auto import tqdm

# easier to work with dataset as pandas dataframe
data = dataset.to_pandas()

batch_size = 100

for i in tqdm(range(0, len(data), batch_size)):
    i_end = min(len(data), i + batch_size)
    # get batch of data
    batch = data.iloc[i:i_end]
    # generate unique ids for each chunk
    ids = [f"{x['doi']}-{x['chunk-id']}" for i, x in batch.iterrows()]
    # get text to embed
    texts = [x["chunk"] for _, x in batch.iterrows()]
    # embed text
    embeds = embed.embed_documents(texts)
    # get metadata to store in Pinecone
    metadata = [
        {"text": x["chunk"], "source": x["source"], "title": x["title"]}
        for i, x in batch.iterrows()
    ]
    # add to Pinecone
    index.upsert(vectors=zip(ids, embeds, metadata, strict=False))
```


创建一个工具，供 Agent 搜索 ArXiv 论文时使用：

```python
from langchain.agents import tool


@tool
def arxiv_search(query: str) -> str:
    """Use this tool when answering questions about AI, machine learning, data
    science, or other technical questions that may be answered using arXiv
    papers.
    """
    # create query vector
    xq = embed.embed_query(query)
    # perform search
    out = index.query(vector=xq, top_k=5, include_metadata=True)
    # reformat results into string
    results_str = "\n\n".join([x["metadata"]["text"] for x in out["matches"]])
    return results_str


tools = [arxiv_search]
```


Agent 使用此工具时，会像这样执行：

```python
print(arxiv_search.run(tool_input={"query": "can you tell me about llama 2?"}))
```


## 定义 XML Agent {#defining-xml-agent}

XML Agent 主要是为支持 Anthropic 模型而构建的。Anthropic 模型经过训练，可以使用诸如 `<input>{some input}</input` 这样的 XML 标签；使用工具时，则会使用：

```
<tool>{tool name}</tool>
<tool_input>{tool input}</tool_input>
```

这与典型 ReAct Agent 生成的格式有很大区别，而 Anthropic 模型对后者的支持不如 XML 格式。

要创建 XML Agent，我们需要 `prompt`、`llm` 和 `tools` 列表。我们可以从 LangChain hub 下载一个预先构建的对话式 XML Agent 提示词。

```python
from langchain import hub

prompt = hub.pull("hwchase17/xml-agent-convo")
prompt
```


可以看到，提示词中多处使用了 XML 格式，用来向 LLM 说明应如何使用工具。

接下来，初始化与 Anthropic 的连接。为此，我们需要一个 [Claude API 密钥](https://console.anthropic.com/)。

```python
from langchain_anthropic import ChatAnthropic

# chat completion llm
llm = ChatAnthropic(
    ANTHROPIC_API_KEY=ANTHROPIC_API_KEY,
    model_name="claude-opus-5-5",  # change "opus" -> "sonnet" for speed
)
```


运行 Agent 时，我们会传入一个 `input`——也就是用户输入的文本。不过，在 Agent 的逻辑中还会传入一个 *agent_scratchpad* 对象，其中包含工具信息。要将这些信息传递给 LLM，我们需要将其转换为上文所述的 XML 格式。我们定义 `convert_intermediate_steps` 函数来处理这一转换。

```python
def convert_intermediate_steps(intermediate_steps):
    log = ""
    for action, observation in intermediate_steps:
        log += (
            f"<tool>{action.tool}</tool><tool_input>{action.tool_input}"
            f"</tool_input><observation>{observation}</observation>"
        )
    return log
```


我们还必须将工具解析为包含 `tool_name: tool_description` 的字符串——这由 `convert_tools` 函数处理。

```python
def convert_tools(tools):
    return "\n".join([f"{tool.name}: {tool.description}" for tool in tools])
```


一切准备就绪后，我们就可以使用 [**L**ang**C**hain **E**xpression **L**anguage (LCEL)](https://www.pinecone.io/learn/series/langchain/langchain-expression-language/) 初始化 Agent 对象。我们通过 `llm.bind(stop=[...])` 添加 LLM 应停止生成内容的指令，最后使用 `XMLAgentOutputParser` 对象解析 Agent 的输出。

```python
from langchain.agents.output_parsers import XMLAgentOutputParser

agent = (
    {
        "input": lambda x: x["input"],
        # without "chat_history", tool usage has no context of prev interactions
        "chat_history": lambda x: x["chat_history"],
        "agent_scratchpad": lambda x: convert_intermediate_steps(x["intermediate_steps"]),
    }
    | prompt.partial(tools=convert_tools(tools))
    | llm.bind(stop=["</tool_input>", "</final_answer>"])
    | XMLAgentOutputParser()
)
```


初始化 `agent` 对象后，将它与原来的 `tools` 列表一起传入 `AgentExecutor` 对象：

```python
from langchain.agents import AgentExecutor

agent_executor = AgentExecutor(agent=agent, tools=tools, verbose=True)
```


现在可以通过 `invoke` 方法调用 Agent：

```python
user_msg = "can you tell me about llama 2?"

out = agent_executor.invoke({"input": user_msg, "chat_history": ""})

print(out["output"])
```


效果不错，但目前我们的 Agent 是_无状态的_，因此很难与它进行对话。我们可以通过多种方式为它添加记忆，其中最简单的方法之一是使用 `ConversationBufferWindowMemory`。

```python
from langchain.chains.conversation.memory import ConversationBufferWindowMemory

# conversational memory
conversational_memory = ConversationBufferWindowMemory(
    memory_key="chat_history", k=5, return_messages=True
)
```


我们还没有将对话记忆附加到 Agent 上，因此 `conversational_memory` 对象仍然是空的：

```python
conversational_memory.chat_memory.messages
```


我们必须手动将自己与 Agent 之间的交互添加到记忆中。

```python
conversational_memory.chat_memory.add_user_message(user_msg)
conversational_memory.chat_memory.add_ai_message(out["output"])

conversational_memory.chat_memory.messages
```


现在可以看到，记忆中添加了_两条_消息：我们的 `HumanMessage` 和 Agent 的 `AIMessage` 回复。遗憾的是，我们不能直接将这些消息发送给 XML Agent，而是需要传入以下格式的字符串：

```
Human: {human message}
AI: {AI message}
```

我们来编写一个简单的 `memory2str` 辅助函数来处理这个转换：

```python
from langchain_core.messages.human import HumanMessage


def memory2str(memory: ConversationBufferWindowMemory):
    messages = memory.chat_memory.messages
    memory_list = [
        f"Human: {mem.content}" if isinstance(mem, HumanMessage) else f"AI: {mem.content}"
        for mem in messages
    ]
    memory_str = "\n".join(memory_list)
    return memory_str
```


```python
print(memory2str(conversational_memory))
```


现在再编写一个名为 `chat` 的辅助函数，帮助我们处理 Agent 的_状态_：

```python
def chat(text: str):
    out = agent_executor.invoke({"input": text, "chat_history": memory2str(conversational_memory)})
    conversational_memory.chat_memory.add_user_message(text)
    conversational_memory.chat_memory.add_ai_message(out["output"])
    return out["output"]
```


现在只需与 Agent 对话，它就会记住之前交互的上下文。

```python
print(chat("was any red teaming done with the model?"))
```


我们可以提出一些遗漏关键信息的后续问题。不过，多亏了对话历史，LLM 能理解上下文，并据此调整搜索查询。例如，我们询问了 `red teaming`，但没有提到 `llama 2`——Claude 根据聊天历史，将 `"llama 2 red teaming"` 加入了搜索查询。

---
