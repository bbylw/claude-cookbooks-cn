---
title: '使用上下文检索增强 RAG'
description: '注意：如需进一步了解上下文检索，包括其在各种数据集上的其他性能评估，建议阅读配套的博客文章。'
lastUpdated: 2024-09-13
sidebar:
  order: 3
---

> 注意：如需进一步了解上下文检索，包括其在各种数据集上的其他性能评估，建议阅读配套的[博客文章](https://www.anthropic.com/news/contextual-retrieval)。

检索增强生成（RAG）使 Claude 能够在回答问题时利用你的内部知识库、代码库或其他文档语料。企业正越来越多地构建 RAG 应用，以改进客户支持、基于公司内部文档的问答、财务与法律分析、代码生成等工作流程。

在[另一份指南](/docs/rag-retrieval/capabilities-retrieval-augmented-generation-guide/)中，我们介绍了如何搭建基础检索系统、评估其性能，并概述了几种提升性能的技术。在本指南中，我们将介绍一种提升检索性能的技术：上下文嵌入。

在传统 RAG 中，文档通常会被拆分成较小的块，以便高效检索。虽然这种方法适用于许多应用，但如果单个文本块缺少足够的上下文，就可能出现问题。上下文嵌入通过在生成嵌入之前为每个文本块添加相关上下文，解决了这一问题。这种方法能够提升每个嵌入文本块的质量，从而实现更准确的检索，进而提高整体性能。在我们测试的所有数据源中，上下文嵌入平均将前 20 个文本块的检索失败率降低了 35%。

同样的、针对文本块的上下文也可用于 BM25 搜索，进一步提升检索性能。我们会在“上下文 BM25”一节介绍这项技术。

在本指南中，我们将以 9 个代码库作为知识库，演示如何构建并优化上下文检索系统。内容包括：

1) 搭建基础检索流程，建立性能基线。

2) 上下文嵌入：它是什么、为何有效，以及提示缓存如何使其适用于生产场景。

3) 实现上下文嵌入并展示性能提升。

4) 上下文 BM25：通过*上下文* BM25 混合搜索提升性能。

5) 通过重排序提升性能。

### 评估指标与数据集： {#evaluation-metrics-dataset}

我们使用了一个预先分块的数据集，其中包含 9 个代码库，所有代码库均使用基础的字符切分机制进行分块。评估数据集包含 248 个查询，每个查询都对应一个“黄金文本块”。我们将使用名为 Pass@k 的指标评估性能。Pass@k 用于检查每个查询检索到的前 k 个文档中是否包含“黄金文档”。在本例中，上下文嵌入将 Pass@10 性能从约 87% 提升至约 95%。

你可以在 `data/codebase_chunks.json` 中找到代码文件及其文本块，在 `data/evaluation_set.jsonl` 中找到评估数据集。

#### 补充说明： {#additional-notes}

使用此检索方法时，提示缓存有助于控制成本。目前，Anthropic 的一方 API 已支持此功能；AWS Bedrock 和 GCP Vertex 等第三方合作伙伴环境也即将支持。我们知道，许多客户在构建 RAG 解决方案时会使用 AWS Knowledge Bases 和 GCP Vertex AI APIs。经过少量定制后，此方法可用于这两个平台。如需指导，可联系 Anthropic 或你的 AWS/GCP 客户团队！

为了让大家更方便地在 Bedrock 上使用此方法，AWS 团队提供了一段代码，可用于实现一个为每份文档添加上下文的 Lambda 函数。部署此 Lambda 函数后，你可以在配置 [Bedrock Knowledge Base](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-create.html) 时将其选作自定义分块选项。代码位于 `contextual-rag-lambda-function`。主要的 lambda 函数代码位于 `lambda_function.py`。

## 目录 {#table-of-contents}

1) 环境设置

2) 基础 RAG

3) 上下文嵌入

4) 上下文 BM25

5) 重排序

## 环境设置 {#setup}

开始本指南之前，请确保你具备以下条件：

**技术技能：**
- 中级 Python 编程能力
- 对 RAG（检索增强生成）有基本了解
- 熟悉向量数据库和嵌入
- 具备基本的命令行操作能力

**系统要求：**
- Python 3.8+
- 已安装并运行 Docker（可选，用于 BM25 搜索）
- 4GB+ 可用内存
- 向量数据库需要约 5–10 GB 磁盘空间

**API 访问权限：**
- [Anthropic API key](https://console.anthropic.com/)（免费层级即可满足需求）
- [Voyage AI API key](https://www.voyageai.com/)
- [Cohere API key](https://cohere.com/)

**时间与成本：**
- 预计完成时间：30–45 分钟
- API 成本：运行完整数据集约需 $5–10

### 库 {#libraries}

我们需要用到几个库，包括：

1) `anthropic` —— 用于与 Claude 交互

2) `voyageai` —— 用于生成高质量嵌入

3) `cohere` —— 用于重排序

4) `elasticsearch` —— 用于高性能 BM25 搜索

3) `pandas`、`numpy`、`matplotlib` 和 `scikit-learn` —— 用于数据处理和可视化

### 环境变量 {#environment-variables}

请确保已设置以下环境变量：

```
- VOYAGE_API_KEY
- ANTHROPIC_API_KEY
- COHERE_API_KEY
```

```python
%%capture
%pip install --upgrade anthropic voyageai cohere elasticsearch pandas numpy
```


我们预先定义模型名称，以便在有新模型发布时更轻松地切换模型。

```python
MODEL_NAME = "claude-haiku-5-5"
```


首先，我们将初始化用于生成上下文描述的 Anthropic 客户端。

```python
import os

import anthropic

client = anthropic.Anthropic(
    # This is the default and can be omitted
    api_key=os.getenv("ANTHROPIC_API_KEY"),
)
```


## 初始化向量数据库类 {#initialize-a-vector-db-class}

我们将创建一个 VectorDB 类来处理嵌入存储和相似度搜索。此类在我们的 RAG 流程中承担三个关键功能：

1. **生成嵌入**：使用 Voyage AI 的嵌入模型将文本块转换为向量表示
2. **存储与缓存**：将嵌入保存到磁盘，避免重复计算（从而节省时间和 API 成本）
3. **相似度搜索**：使用余弦相似度，为给定查询检索最相关的文本块

在本指南中，我们使用一个通过 pickle 序列化的简单内存向量数据库。这让代码更容易理解，也不需要外部依赖。该类会在生成嵌入后自动将其保存到磁盘，因此嵌入成本只需支付一次。

在生产环境中，可以考虑使用托管式向量数据库解决方案。

下面的 VectorDB 类遵循了生产级解决方案常用的接口模式，因此之后替换起来很方便。其主要功能包括批处理（每次处理 128 个文本块）、使用 tqdm 跟踪进度，以及查询缓存（加快评估期间重复搜索的速度）。

```python
import json
import pickle
from typing import Any

import numpy as np
import voyageai
from tqdm import tqdm


class VectorDB:
    def __init__(self, name: str, api_key=None):
        if api_key is None:
            api_key = os.getenv("VOYAGE_API_KEY")
        self.client = voyageai.Client(api_key=api_key)
        self.name = name
        self.embeddings = []
        self.metadata = []
        self.query_cache = {}
        self.db_path = f"./data/{name}/vector_db.pkl"

    def load_data(self, dataset: list[dict[str, Any]]):
        if self.embeddings and self.metadata:
            print("Vector database is already loaded. Skipping data loading.")
            return
        if os.path.exists(self.db_path):
            print("Loading vector database from disk.")
            self.load_db()
            return

        texts_to_embed = []
        metadata = []
        total_chunks = sum(len(doc["chunks"]) for doc in dataset)

        with tqdm(total=total_chunks, desc="Processing chunks") as pbar:
            for doc in dataset:
                for chunk in doc["chunks"]:
                    texts_to_embed.append(chunk["content"])
                    metadata.append(
                        {
                            "doc_id": doc["doc_id"],
                            "original_uuid": doc["original_uuid"],
                            "chunk_id": chunk["chunk_id"],
                            "original_index": chunk["original_index"],
                            "content": chunk["content"],
                        }
                    )
                    pbar.update(1)

        self._embed_and_store(texts_to_embed, metadata)
        self.save_db()

        print(f"Vector database loaded and saved. Total chunks processed: {len(texts_to_embed)}")

    def _embed_and_store(self, texts: list[str], data: list[dict[str, Any]]):
        batch_size = 128
        with tqdm(total=len(texts), desc="Embedding chunks") as pbar:
            result = []
            for i in range(0, len(texts), batch_size):
                batch = texts[i : i + batch_size]
                batch_result = self.client.embed(batch, model="voyage-2").embeddings
                result.extend(batch_result)
                pbar.update(len(batch))

        self.embeddings = result
        self.metadata = data

    def search(self, query: str, k: int = 20) -> list[dict[str, Any]]:
        if query in self.query_cache:
            query_embedding = self.query_cache[query]
        else:
            query_embedding = self.client.embed([query], model="voyage-2").embeddings[0]
            self.query_cache[query] = query_embedding

        if not self.embeddings:
            raise ValueError("No data loaded in the vector database.")

        similarities = np.dot(self.embeddings, query_embedding)
        top_indices = np.argsort(similarities)[::-1][:k]

        top_results = []
        for idx in top_indices:
            result = {
                "metadata": self.metadata[idx],
                "similarity": float(similarities[idx]),
            }
            top_results.append(result)

        return top_results

    def save_db(self):
        data = {
            "embeddings": self.embeddings,
            "metadata": self.metadata,
            "query_cache": json.dumps(self.query_cache),
        }
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        with open(self.db_path, "wb") as file:
            pickle.dump(data, file)

    def load_db(self):
        if not os.path.exists(self.db_path):
            raise ValueError(
                "Vector database file not found. Use load_data to create a new database."
            )
        with open(self.db_path, "rb") as file:
            data = pickle.load(file)
        self.embeddings = data["embeddings"]
        self.metadata = data["metadata"]
        self.query_cache = json.loads(data["query_cache"])
```


现在，我们可以使用这个类加载数据集。

```python
# Load your transformed dataset
with open("data/codebase_chunks.json") as f:
    transformed_dataset = json.load(f)

# Initialize the VectorDB
base_db = VectorDB("base_db")

# Load and process the data
base_db.load_data(transformed_dataset)
```


## 基础 RAG {#basic-rag}

首先，我们将以最精简的方式搭建基础 RAG 流程。业界许多人有时会将其称为“朴素 RAG”。基础 RAG 流程包含以下 3 个步骤：

1) 按标题对文档分块——每个文本块仅包含相应子标题下的内容

2) 为每个文档生成嵌入

3) 使用余弦相似度检索文档，以回答查询

```python
import json
from collections.abc import Callable
from typing import Any

from tqdm import tqdm


def load_jsonl(file_path: str) -> list[dict[str, Any]]:
    """Load JSONL file and return a list of dictionaries."""
    with open(file_path) as file:
        return [json.loads(line) for line in file]


def evaluate_retrieval(
    queries: list[dict[str, Any]], retrieval_function: Callable, db, k: int = 20
) -> dict[str, float]:
    total_score = 0
    total_queries = len(queries)

    for query_item in tqdm(queries, desc="Evaluating retrieval"):
        query = query_item["query"]
        golden_chunk_uuids = query_item["golden_chunk_uuids"]

        # Find all golden chunk contents
        golden_contents = []
        for doc_uuid, chunk_index in golden_chunk_uuids:
            golden_doc = next(
                (doc for doc in query_item["golden_documents"] if doc["uuid"] == doc_uuid), None
            )
            if not golden_doc:
                print(f"Warning: Golden document not found for UUID {doc_uuid}")
                continue

            golden_chunk = next(
                (chunk for chunk in golden_doc["chunks"] if chunk["index"] == chunk_index), None
            )
            if not golden_chunk:
                print(
                    f"Warning: Golden chunk not found for index {chunk_index} in document {doc_uuid}"
                )
                continue

            golden_contents.append(golden_chunk["content"].strip())

        if not golden_contents:
            print(f"Warning: No golden contents found for query: {query}")
            continue

        retrieved_docs = retrieval_function(query, db, k=k)

        # Count how many golden chunks are in the top k retrieved documents
        chunks_found = 0
        for golden_content in golden_contents:
            for doc in retrieved_docs[:k]:
                retrieved_content = (
                    doc["metadata"]
                    .get("original_content", doc["metadata"].get("content", ""))
                    .strip()
                )
                if retrieved_content == golden_content:
                    chunks_found += 1
                    break

        query_score = chunks_found / len(golden_contents)
        total_score += query_score

    average_score = total_score / total_queries
    pass_at_n = average_score * 100
    return {"pass_at_n": pass_at_n, "average_score": average_score, "total_queries": total_queries}


def retrieve_base(query: str, db, k: int = 20) -> list[dict[str, Any]]:
    """
    Retrieve relevant documents using either VectorDB or ContextualVectorDB.

    :param query: The query string
    :param db: The VectorDB or ContextualVectorDB instance
    :param k: Number of top results to retrieve
    :return: List of retrieved documents
    """
    return db.search(query, k=k)


def evaluate_db(db, original_jsonl_path: str, k):
    # Load the original JSONL data for queries and ground truth
    original_data = load_jsonl(original_jsonl_path)

    # Evaluate retrieval
    results = evaluate_retrieval(original_data, retrieve_base, db, k)
    return results


def evaluate_and_display(db, jsonl_path: str, k_values: list[int] = None, db_name: str = ""):
    """
    Evaluate retrieval performance across multiple k values and display formatted results.

    Args:
        db: Vector database instance (VectorDB or ContextualVectorDB)
        jsonl_path: Path to evaluation dataset
        k_values: List of k values to evaluate (default: [5, 10, 20])
        db_name: Optional name for the database being evaluated

    Returns:
        Dict mapping k values to their results
    """
    if k_values is None:
        k_values = [5, 10, 20]
    results = {}

    print(f"{'=' * 60}")
    if db_name:
        print(f"Evaluation Results: {db_name}")
    else:
        print("Evaluation Results")
    print(f"{'=' * 60}\n")

    for k in k_values:
        print(f"Evaluating Pass@{k}...")
        results[k] = evaluate_db(db, jsonl_path, k)
        print()  # Add spacing between evaluations

    # Print summary table
    print(f"{'=' * 60}")
    print(f"{'Metric':<15} {'Pass Rate':<15} {'Score':<15}")
    print(f"{'-' * 60}")
    for k in k_values:
        pass_rate = f"{results[k]['pass_at_n']:.2f}%"
        score = f"{results[k]['average_score']:.4f}"
        print(f"{'Pass@' + str(k):<15} {pass_rate:<15} {score:<15}")
    print(f"{'=' * 60}\n")

    return results
```


现在，我们来评估基础 RAG 系统，确定其基线性能。我们将在 k=5、10 和 20 时进行测试，观察前 k 个检索结果中包含多少黄金文本块。这样就能建立一个基准，用来衡量后续改进幅度。

```python
results = evaluate_and_display(
    base_db, "data/evaluation_set.jsonl", k_values=[5, 10, 20], db_name="Baseline RAG"
)
```


这些结果展示了 RAG 的基线性能。系统在前 5 个结果中有 81% 的概率成功检索到正确文本块；在前 10 个结果中提升至 87%，在前 20 个结果中达到 90%。

## 上下文嵌入 {#contextual-embeddings}

使用基础 RAG 时，单个文本块在独立生成嵌入后往往缺少足够的上下文。上下文嵌入通过让 Claude 生成一段简短描述，将每个文本块“定位”到其来源文档中，从而解决这个问题。随后，我们将文本块与该上下文一同生成嵌入，得到信息更丰富的向量表示。

对于代码库数据集中的每个文本块，我们会将该文本块及其完整源文件一并传给 Claude。Claude 会简明说明文本块包含什么内容，以及它在整个文件中的位置。生成的上下文会添加到文本块之前，然后再生成嵌入。

### 成本与延迟方面的考量 {#cost-and-latency-considerations}

**何时产生这项成本？** 上下文生成只在数据摄取时进行一次，而不是每次查询都进行。HyDE（假设性文档嵌入）等技术会增加每次搜索的延迟，而上下文嵌入则是在构建向量数据库时一次性产生的成本。提示缓存使这种方法切实可行。由于我们会按顺序处理同一文档中的所有文本块，因此可以利用提示缓存显著节省成本。

1. 第一个文本块：将完整文档写入缓存（需要支付少量额外费用）
2. 后续文本块：从缓存读取文档（这些 token 可享受 90% 的折扣）
3. 缓存有效期为 5 分钟，足以处理完文档中的所有文本块

**成本示例**：对于 8k-token 文档中的 800-token 文本块，以及 100 个 token 的生成上下文，记录的运行结果（使用较早版本的 Haiku 模型）显示，每百万文档 token 的总成本为 $1.02；按当前 Claude Haiku 5.5 的价格计算，预计会有所不同。运行下面的代码时，你可以在日志中看到缓存带来的成本节省。

**注意：** 某些嵌入模型的输入 token 限制是固定的。如果使用上下文嵌入后性能反而变差，可能是带上下文的文本块被截断了——可以考虑改用上下文窗口更大的嵌入模型。

---

我们先为单个文本块生成上下文，看看上下文嵌入的工作方式。我们将使用 Claude 创建定位上下文，你还会看到提示缓存指标的实际表现。

```python
DOCUMENT_CONTEXT_PROMPT = """
<document>
{doc_content}
</document>
"""

CHUNK_CONTEXT_PROMPT = """
Here is the chunk we want to situate within the whole document
<chunk>
{chunk_content}
</chunk>

Please give a short succinct context to situate this chunk within the overall document for the purposes of improving search retrieval of the chunk.
Answer only with the succinct context and nothing else.
"""


def situate_context(doc: str, chunk: str) -> str:
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=2048,
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": DOCUMENT_CONTEXT_PROMPT.format(doc_content=doc),
                        "cache_control": {
                            "type": "ephemeral"
                        },  # we will make use of prompt caching for the full documents
                    },
                    {
                        "type": "text",
                        "text": CHUNK_CONTEXT_PROMPT.format(chunk_content=chunk),
                    },
                ],
            }
        ],
    )
    return response


jsonl_data = load_jsonl("data/evaluation_set.jsonl")
# Example usage
doc_content = jsonl_data[0]["golden_documents"][0]["content"]
chunk_content = jsonl_data[0]["golden_chunks"][0]["content"]

response = situate_context(doc_content, chunk_content)
situated = "".join(b.text for b in response.content if b.type == "text")
print(f"Situated context: {situated}")
print("-" * 10)
# Print cache performance metrics
print(f"Input tokens: {response.usage.input_tokens}")
print(f"Output tokens: {response.usage.output_tokens}")
print(f"Cache creation input tokens: {response.usage.cache_creation_input_tokens}")
print(f"Cache read input tokens: {response.usage.cache_read_input_tokens}")
```


### 构建上下文向量数据库 {#building-the-contextual-vector-database}

了解如何为单个文本块生成上下文描述后，我们来扩展处理范围，处理整个数据集。下面的 `ContextualVectorDB` 类扩展了基础 `VectorDB`，使其能够在数据摄取期间自动添加上下文。

**主要功能：**

- **并行处理**：使用 ThreadPoolExecutor 同时为多个文本块添加上下文（线程数可配置）
- **自动提示缓存**：按文档逐一处理文本块，最大限度地提高缓存命中率
- **Token 跟踪**：监控缓存性能并计算实际节省的成本
- **持久化存储**：将嵌入和添加了上下文的元数据一并保存到磁盘

运行代码时，请留意 token 使用统计数据——你会看到 70–80% 的输入 token 是从缓存读取的，这体现了提示缓存带来的巨大成本节省。在包含 737 个文本块的数据集中，这使原本约 $15 的数据摄取任务降至约 $3。

```python
import json
import os
import pickle
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import anthropic
import numpy as np
import voyageai
from tqdm import tqdm


class ContextualVectorDB:
    def __init__(self, name: str, voyage_api_key=None, anthropic_api_key=None):
        if voyage_api_key is None:
            voyage_api_key = os.getenv("VOYAGE_API_KEY")
        if anthropic_api_key is None:
            anthropic_api_key = os.getenv("ANTHROPIC_API_KEY")

        self.voyage_client = voyageai.Client(api_key=voyage_api_key)
        self.anthropic_client = anthropic.Anthropic(api_key=anthropic_api_key)
        self.name = name
        self.embeddings = []
        self.metadata = []
        self.query_cache = {}
        self.db_path = f"./data/{name}/contextual_vector_db.pkl"

        self.token_counts = {"input": 0, "output": 0, "cache_read": 0, "cache_creation": 0}
        self.token_lock = threading.Lock()

    def situate_context(self, doc: str, chunk: str) -> tuple[str, Any]:
        DOCUMENT_CONTEXT_PROMPT = """
        <document>
        {doc_content}
        </document>
        """

        CHUNK_CONTEXT_PROMPT = """
        Here is the chunk we want to situate within the whole document
        <chunk>
        {chunk_content}
        </chunk>

        Please give a short succinct context to situate this chunk within the overall document for the purposes of improving search retrieval of the chunk.
        Answer only with the succinct context and nothing else.
        """

        response = self.anthropic_client.messages.create(
            model=MODEL_NAME,
            max_tokens=2048,
            messages=[
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": DOCUMENT_CONTEXT_PROMPT.format(doc_content=doc),
                            "cache_control": {
                                "type": "ephemeral"
                            },  # we will make use of prompt caching for the full documents
                        },
                        {
                            "type": "text",
                            "text": CHUNK_CONTEXT_PROMPT.format(chunk_content=chunk),
                        },
                    ],
                },
            ],
        )
        text = "".join(b.text for b in response.content if b.type == "text")
        return text, response.usage

    def load_data(self, dataset: list[dict[str, Any]], parallel_threads: int = 1):
        if self.embeddings and self.metadata:
            print("Vector database is already loaded. Skipping data loading.")
            return
        if os.path.exists(self.db_path):
            print("Loading vector database from disk.")
            self.load_db()
            return

        texts_to_embed = []
        metadata = []
        total_chunks = sum(len(doc["chunks"]) for doc in dataset)

        def process_chunk(doc, chunk):
            # for each chunk, produce the context
            contextualized_text, usage = self.situate_context(doc["content"], chunk["content"])
            with self.token_lock:
                self.token_counts["input"] += usage.input_tokens
                self.token_counts["output"] += usage.output_tokens
                self.token_counts["cache_read"] += usage.cache_read_input_tokens
                self.token_counts["cache_creation"] += usage.cache_creation_input_tokens

            return {
                # append the context to the original text chunk
                "text_to_embed": f"{contextualized_text}\n\n{chunk['content']}",
                "metadata": {
                    "doc_id": doc["doc_id"],
                    "original_uuid": doc["original_uuid"],
                    "chunk_id": chunk["chunk_id"],
                    "original_index": chunk["original_index"],
                    "original_content": chunk["content"],
                    "contextualized_content": contextualized_text,
                },
            }

        print(f"Processing {total_chunks} chunks with {parallel_threads} threads")
        with ThreadPoolExecutor(max_workers=parallel_threads) as executor:
            futures = []
            for doc in dataset:
                for chunk in doc["chunks"]:
                    futures.append(executor.submit(process_chunk, doc, chunk))

            for future in tqdm(as_completed(futures), total=total_chunks, desc="Processing chunks"):
                result = future.result()
                texts_to_embed.append(result["text_to_embed"])
                metadata.append(result["metadata"])

        self._embed_and_store(texts_to_embed, metadata)
        self.save_db()

        # logging token usage
        print(
            f"Contextual Vector database loaded and saved. Total chunks processed: {len(texts_to_embed)}"
        )
        print(f"Total input tokens without caching: {self.token_counts['input']}")
        print(f"Total output tokens: {self.token_counts['output']}")
        print(f"Total input tokens written to cache: {self.token_counts['cache_creation']}")
        print(f"Total input tokens read from cache: {self.token_counts['cache_read']}")

        total_tokens = (
            self.token_counts["input"]
            + self.token_counts["cache_read"]
            + self.token_counts["cache_creation"]
        )
        savings_percentage = (
            (self.token_counts["cache_read"] / total_tokens) * 100 if total_tokens > 0 else 0
        )
        print(
            f"Total input token savings from prompt caching: {savings_percentage:.2f}% of all input tokens used were read from cache."
        )
        print("Tokens read from cache come at a 90 percent discount!")

    # we use voyage AI here for embeddings. Read more here: https://docs.voyageai.com/docs/embeddings
    def _embed_and_store(self, texts: list[str], data: list[dict[str, Any]]):
        batch_size = 128
        result = [
            self.voyage_client.embed(texts[i : i + batch_size], model="voyage-2").embeddings
            for i in range(0, len(texts), batch_size)
        ]
        self.embeddings = [embedding for batch in result for embedding in batch]
        self.metadata = data

    def search(self, query: str, k: int = 20) -> list[dict[str, Any]]:
        if query in self.query_cache:
            query_embedding = self.query_cache[query]
        else:
            query_embedding = self.voyage_client.embed([query], model="voyage-2").embeddings[0]
            self.query_cache[query] = query_embedding

        if not self.embeddings:
            raise ValueError("No data loaded in the vector database.")

        similarities = np.dot(self.embeddings, query_embedding)
        top_indices = np.argsort(similarities)[::-1][:k]

        top_results = []
        for idx in top_indices:
            result = {
                "metadata": self.metadata[idx],
                "similarity": float(similarities[idx]),
            }
            top_results.append(result)
        return top_results

    def save_db(self):
        data = {
            "embeddings": self.embeddings,
            "metadata": self.metadata,
            "query_cache": json.dumps(self.query_cache),
        }
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        with open(self.db_path, "wb") as file:
            pickle.dump(data, file)

    def load_db(self):
        if not os.path.exists(self.db_path):
            raise ValueError(
                "Vector database file not found. Use load_data to create a new database."
            )
        with open(self.db_path, "rb") as file:
            data = pickle.load(file)
        self.embeddings = data["embeddings"]
        self.metadata = data["metadata"]
        self.query_cache = json.loads(data["query_cache"])
```


```python
# Load the transformed dataset
with open("data/codebase_chunks.json") as f:
    transformed_dataset = json.load(f)

# Initialize the ContextualVectorDB
contextual_db = ContextualVectorDB("my_contextual_db")

# Load and process the data
# note: consider increasing the number of parallel threads to run this faster, or reducing the number of parallel threads if concerned about hitting your API rate limit
contextual_db.load_data(transformed_dataset, parallel_threads=5)
```


这些数字展现了提示缓存对上下文嵌入的强大作用：

- 我们处理了 9 个代码库文件中的 **737 个文本块**
- **61.83% 的输入 token** 来自缓存读取（227 万个 token，享受 90% 的折扣）
- 在记录的运行结果中（使用较早版本的 Haiku 模型），若不使用缓存，输入 token 的成本将达到 **约 $9.20**
- 使用缓存后，实际成本降至 **约 $2.85**（节省 69%）

缓存命中率取决于每份文档包含多少个文本块。文本块较多的文件能从缓存中获益更多，因为我们只需将完整文档写入缓存一次，然后在处理该文件的每个文本块时反复读取。这就是为什么按顺序处理文档（而不是随机打乱文本块）对最大限度提高缓存效率至关重要。

现在，我们来评估与基线相比，添加上下文能在多大程度上提升检索性能。

```python
results = evaluate_and_display(
    contextual_db,
    "data/evaluation_set.jsonl",
    k_values=[5, 10, 20],
    db_name="Contextual Embeddings",
)
```


在生成嵌入之前为每个文本块添加上下文后，所有 k 值下的检索失败率都降低了**约 30–40%**。这意味着前几个检索结果中无关内容更少，将这些文本块传给 Claude 生成最终回复时，答案也会更好。

在 Pass@5 上，提升最为明显，而此时精确度最为重要。这说明添加上下文的文本块不仅更容易被检索到，而且在相关时排名也更靠前。

## 上下文 BM25：混合搜索 {#contextual-bm25-hybrid-search}

仅使用上下文嵌入，就已将 Pass@10 从 87% 提升到 92%。通过使用**上下文 BM25** 将语义搜索与基于关键词的搜索结合起来，我们还能进一步提升性能。这种混合方法可以进一步降低检索失败率。

### 为什么要使用混合搜索？ {#why-hybrid-search}

语义搜索擅长理解含义和上下文，但可能会漏掉精确的关键词匹配。BM25（一种概率关键词排序算法）擅长查找特定术语，但缺乏语义理解能力。将两者结合，就能兼得其长：

- **语义搜索**：捕捉概念上的相似性和释义表达
- **BM25**：匹配精确术语、函数名称和特定短语
- **倒数排名融合**：智能合并来自两个来源的结果

### 什么是 BM25？ {#what-is-bm25}

BM25 是一种概率排序函数，它通过考虑文档长度和词项饱和度对 TF-IDF 进行改进。它因在关键词相关性排序方面表现出色，被广泛用于生产级搜索引擎（包括 Elasticsearch）。有关技术细节，请参阅[这篇博客文章](https://www.elastic.co/blog/practical-bm25-part-2-the-bm25-algorithm-and-its-variables)。

我们不只搜索原始文本块内容，还会同时搜索文本块*以及*之前生成的上下文描述。这样一来，BM25 就能匹配原文或解释性上下文中的关键词。

### 设置：运行 Elasticsearch {#setup-running-elasticsearch}

运行下面的代码之前，你需要在本地启动 Elasticsearch。最简单的方式是使用 Docker：

```bash
docker run -d --name elasticsearch -p 9200:9200 -p 9300:9300 \
  -e "discovery.type=single-node" \
  -e "xpack.security.enabled=false" \
  elasticsearch:9.2.0
```

## 故障排查： {#troubleshooting}
- 确认服务正在运行：docker ps | grep elasticsearch
- 如果 9200 端口已被占用：docker stop elasticsearch && docker rm elasticsearch
- 如果出现问题，查看日志：docker logs elasticsearch

## 混合搜索的工作方式 {#how-the-hybrid-search-works}

下面的 retrieve_advanced 函数实现了一个三步流程：

1. 检索候选项：从语义搜索和 BM25 各自获取排名前 150 的结果
2. 分数融合：使用加权倒数排名融合合并排名
    - 默认情况下：语义搜索权重为 80%，BM25 权重为 20%
    - 这些权重可以调整——请尝试不同设置，为你的使用场景找到最佳方案
3. 返回前 k 个结果：融合后选出得分最高的结果

权重机制让你可以根据数据的特点，在语义理解和关键词精确匹配之间进行平衡。

```python
import json
import os
from typing import Any

from elasticsearch import Elasticsearch
from elasticsearch.helpers import bulk
from tqdm import tqdm


class ElasticsearchBM25:
    def __init__(self, index_name: str = "contextual_bm25_index"):
        self.es_client = Elasticsearch("http://localhost:9200")
        self.index_name = index_name
        self.create_index()

    def create_index(self):
        index_settings = {
            "settings": {
                "analysis": {"analyzer": {"default": {"type": "english"}}},
                "similarity": {"default": {"type": "BM25"}},
                "index.queries.cache.enabled": False,
            },
            "mappings": {
                "properties": {
                    "content": {"type": "text", "analyzer": "english"},
                    "contextualized_content": {"type": "text", "analyzer": "english"},
                    "doc_id": {"type": "keyword", "index": False},
                    "chunk_id": {"type": "keyword", "index": False},
                    "original_index": {"type": "integer", "index": False},
                }
            },
        }

        # Change this line - remove 'body=' parameter
        if not self.es_client.indices.exists(index=self.index_name):
            self.es_client.indices.create(
                index=self.index_name,
                settings=index_settings["settings"],
                mappings=index_settings["mappings"],
            )
            print(f"Created index: {self.index_name}")

    def index_documents(self, documents: list[dict[str, Any]]):
        actions = [
            {
                "_index": self.index_name,
                "_source": {
                    "content": doc["original_content"],
                    "contextualized_content": doc["contextualized_content"],
                    "doc_id": doc["doc_id"],
                    "chunk_id": doc["chunk_id"],
                    "original_index": doc["original_index"],
                },
            }
            for doc in documents
        ]
        success, _ = bulk(self.es_client, actions)
        self.es_client.indices.refresh(index=self.index_name)
        return success

    def search(self, query: str, k: int = 20) -> list[dict[str, Any]]:
        self.es_client.indices.refresh(index=self.index_name)

        # Change this - remove 'body=' and pass query directly
        response = self.es_client.search(
            index=self.index_name,
            query={
                "multi_match": {
                    "query": query,
                    "fields": ["content", "contextualized_content"],
                }
            },
            size=k,
        )

        return [
            {
                "doc_id": hit["_source"]["doc_id"],
                "original_index": hit["_source"]["original_index"],
                "content": hit["_source"]["content"],
                "contextualized_content": hit["_source"]["contextualized_content"],
                "score": hit["_score"],
            }
            for hit in response["hits"]["hits"]
        ]


def create_elasticsearch_bm25_index(db: ContextualVectorDB):
    es_bm25 = ElasticsearchBM25()
    es_bm25.index_documents(db.metadata)
    return es_bm25


def retrieve_advanced(
    query: str,
    db: ContextualVectorDB,
    es_bm25: ElasticsearchBM25,
    k: int,
    semantic_weight: float = 0.8,
    bm25_weight: float = 0.2,
):
    num_chunks_to_recall = 150

    # Semantic search
    semantic_results = db.search(query, k=num_chunks_to_recall)
    ranked_chunk_ids = [
        (result["metadata"]["doc_id"], result["metadata"]["original_index"])
        for result in semantic_results
    ]

    # BM25 search using Elasticsearch
    bm25_results = es_bm25.search(query, k=num_chunks_to_recall)
    ranked_bm25_chunk_ids = [
        (result["doc_id"], result["original_index"]) for result in bm25_results
    ]

    # Combine results
    chunk_ids = list(set(ranked_chunk_ids + ranked_bm25_chunk_ids))
    chunk_id_to_score = {}

    # Initial scoring with weights
    for chunk_id in chunk_ids:
        score = 0
        if chunk_id in ranked_chunk_ids:
            index = ranked_chunk_ids.index(chunk_id)
            score += semantic_weight * (1 / (index + 1))  # Weighted 1/n scoring for semantic
        if chunk_id in ranked_bm25_chunk_ids:
            index = ranked_bm25_chunk_ids.index(chunk_id)
            score += bm25_weight * (1 / (index + 1))  # Weighted 1/n scoring for BM25
        chunk_id_to_score[chunk_id] = score

    # Sort chunk IDs by their scores in descending order
    sorted_chunk_ids = sorted(
        chunk_id_to_score.keys(), key=lambda x: (chunk_id_to_score[x], x[0], x[1]), reverse=True
    )

    # Assign new scores based on the sorted order
    for index, chunk_id in enumerate(sorted_chunk_ids):
        chunk_id_to_score[chunk_id] = 1 / (index + 1)

    # Prepare the final results
    final_results = []
    semantic_count = 0
    bm25_count = 0
    for chunk_id in sorted_chunk_ids[:k]:
        chunk_metadata = next(
            chunk
            for chunk in db.metadata
            if chunk["doc_id"] == chunk_id[0] and chunk["original_index"] == chunk_id[1]
        )
        is_from_semantic = chunk_id in ranked_chunk_ids
        is_from_bm25 = chunk_id in ranked_bm25_chunk_ids
        final_results.append(
            {
                "chunk": chunk_metadata,
                "score": chunk_id_to_score[chunk_id],
                "from_semantic": is_from_semantic,
                "from_bm25": is_from_bm25,
            }
        )

        if is_from_semantic and not is_from_bm25:
            semantic_count += 1
        elif is_from_bm25 and not is_from_semantic:
            bm25_count += 1
        else:  # it's in both
            semantic_count += 0.5
            bm25_count += 0.5

    return final_results, semantic_count, bm25_count


def evaluate_db_advanced(
    db: ContextualVectorDB,
    original_jsonl_path: str,
    k_values: list[int] = None,
    db_name: str = "Hybrid Search",
):
    """
    Evaluate hybrid search (semantic + BM25) at multiple k values with formatted results.

    Args:
        db: ContextualVectorDB instance
        original_jsonl_path: Path to evaluation dataset
        k_values: List of k values to evaluate (default: [5, 10, 20])
        db_name: Name for the evaluation display

    Returns:
        Dict mapping k values to their results and source breakdowns
    """
    if k_values is None:
        k_values = [5, 10, 20]
    original_data = load_jsonl(original_jsonl_path)
    es_bm25 = create_elasticsearch_bm25_index(db)
    results = {}

    print(f"{'=' * 70}")
    print(f"Evaluation Results: {db_name}")
    print(f"{'=' * 70}\n")

    try:
        # Warm-up queries
        warm_up_queries = original_data[:10]
        for query_item in warm_up_queries:
            _ = retrieve_advanced(query_item["query"], db, es_bm25, k_values[0])

        for k in k_values:
            print(f"Evaluating Pass@{k}...")

            total_score = 0
            total_semantic_count = 0
            total_bm25_count = 0
            total_results = 0

            for query_item in tqdm(original_data, desc=f"Pass@{k}"):
                query = query_item["query"]
                golden_chunk_uuids = query_item["golden_chunk_uuids"]

                golden_contents = []
                for doc_uuid, chunk_index in golden_chunk_uuids:
                    golden_doc = next(
                        (doc for doc in query_item["golden_documents"] if doc["uuid"] == doc_uuid),
                        None,
                    )
                    if golden_doc:
                        golden_chunk = next(
                            (
                                chunk
                                for chunk in golden_doc["chunks"]
                                if chunk["index"] == chunk_index
                            ),
                            None,
                        )
                        if golden_chunk:
                            golden_contents.append(golden_chunk["content"].strip())

                if not golden_contents:
                    continue

                retrieved_docs, semantic_count, bm25_count = retrieve_advanced(
                    query, db, es_bm25, k
                )

                chunks_found = 0
                for golden_content in golden_contents:
                    for doc in retrieved_docs[:k]:
                        retrieved_content = doc["chunk"]["original_content"].strip()
                        if retrieved_content == golden_content:
                            chunks_found += 1
                            break

                query_score = chunks_found / len(golden_contents)
                total_score += query_score

                total_semantic_count += semantic_count
                total_bm25_count += bm25_count
                total_results += len(retrieved_docs)

            total_queries = len(original_data)
            average_score = total_score / total_queries
            pass_at_n = average_score * 100

            semantic_percentage = (
                (total_semantic_count / total_results) * 100 if total_results > 0 else 0
            )
            bm25_percentage = (total_bm25_count / total_results) * 100 if total_results > 0 else 0

            results[k] = {
                "pass_at_n": pass_at_n,
                "average_score": average_score,
                "total_queries": total_queries,
                "semantic_percentage": semantic_percentage,
                "bm25_percentage": bm25_percentage,
            }

            print(f"Pass@{k}: {pass_at_n:.2f}%")
            print(f"Semantic: {semantic_percentage:.1f}% | BM25: {bm25_percentage:.1f}%\n")

        # Print summary table
        print(f"{'=' * 70}")
        print(f"{'Metric':<12} {'Pass Rate':<12} {'Score':<12} {'Semantic':<12} {'BM25':<12}")
        print(f"{'-' * 70}")
        for k in k_values:
            r = results[k]
            print(
                f"{'Pass@' + str(k):<12} {r['pass_at_n']:>10.2f}% {r['average_score']:>10.4f} "
                f"{r['semantic_percentage']:>10.1f}% {r['bm25_percentage']:>10.1f}%"
            )
        print(f"{'=' * 70}\n")

        return results

    finally:
        # Delete the Elasticsearch index
        if es_bm25.es_client.indices.exists(index=es_bm25.index_name):
            es_bm25.es_client.indices.delete(index=es_bm25.index_name)
            print(f"Deleted Elasticsearch index: {es_bm25.index_name}")
```


```python
results = evaluate_db_advanced(
    contextual_db,
    "data/evaluation_set.jsonl",
    k_values=[5, 10, 20],
    db_name="Contextual BM25 Hybrid Search",
)
```


## 重排序 {#reranking}

混合搜索已取得不错的结果（Pass@10 为 93.21%），但还有一种技术可以进一步提升性能：**重排序**。

### 什么是重排序？ {#what-is-reranking}

重排序是一种两阶段检索方法：

1. **阶段 1——广泛检索**：扩大检索范围，获取比实际需求更多的候选项（例如，检索 100 个文本块）
2. **阶段 2——精准筛选**：使用专门的重排序模型为这些候选项评分，并只选出最相关的前 k 个

**为什么有效？** 初始检索方法（嵌入、BM25）针对数百万文档的快速检索进行了优化。重排序模型速度较慢，但准确度更高——候选项集合较小时，它们可以进行更深入的分析。这种速度与准确度之间的权衡在实际应用中效果很好。

### 我们的重排序方法 {#our-reranking-approach}

在这个示例中，我们将使用一个更简单的重排序流程，仅基于上下文嵌入（不使用完整的混合搜索）。流程如下：

1. **过量检索**：获取所需结果数量的 10 倍（例如，需要 10 个时先检索 100 个文本块）
2. **使用 Cohere 重排序**：使用 Cohere 的 `rerank-english-v3.0` 模型为所有候选项评分
3. **选出前 k 个**：只返回得分最高的结果

重排序模型可以同时访问原始文本块内容和我们生成的上下文描述，因此能够利用丰富的信息，准确判断相关性。

### 预期性能 {#expected-performance}

加入重排序可以带来幅度不大但意义显著的性能提升：
- **不使用重排序**：Pass@10 为 92.34%（仅使用上下文嵌入）
- **使用重排序**：Pass@10 约为 95%（额外提升 2–3%）

这个提升幅度看起来可能不大，但在生产系统中，将失败率从 7.66% 降至约 5%，可以显著改善用户体验。需要权衡的是查询延迟——根据候选项集合的大小，重排序会使每次查询增加约 100–200ms 延迟。

```python
import json
from collections.abc import Callable
from typing import Any

import cohere
from tqdm import tqdm


def evaluate_db_rerank(
    db, original_jsonl_path: str, k_values: list[int] = None, db_name: str = "Reranking"
):
    """
    Evaluate reranking performance at multiple k values with formatted results.

    Args:
        db: ContextualVectorDB instance
        original_jsonl_path: Path to evaluation dataset
        k_values: List of k values to evaluate (default: [5, 10, 20])
        db_name: Name for the evaluation display

    Returns:
        Dict mapping k values to their results
    """
    if k_values is None:
        k_values = [5, 10, 20]
    original_data = load_jsonl(original_jsonl_path)
    co = cohere.Client(os.getenv("COHERE_API_KEY"))
    results = {}

    print(f"{'=' * 60}")
    print(f"Evaluation Results: {db_name}")
    print(f"{'=' * 60}\n")

    for k in k_values:
        print(f"Evaluating Pass@{k} with reranking...")

        total_score = 0
        total_queries = len(original_data)

        for query_item in tqdm(original_data, desc=f"Pass@{k}"):
            query = query_item["query"]
            golden_chunk_uuids = query_item["golden_chunk_uuids"]

            # Find golden contents
            golden_contents = []
            for doc_uuid, chunk_index in golden_chunk_uuids:
                golden_doc = next(
                    (doc for doc in query_item["golden_documents"] if doc["uuid"] == doc_uuid), None
                )
                if golden_doc:
                    golden_chunk = next(
                        (chunk for chunk in golden_doc["chunks"] if chunk["index"] == chunk_index),
                        None,
                    )
                    if golden_chunk:
                        golden_contents.append(golden_chunk["content"].strip())

            if not golden_contents:
                continue

            # Retrieve and rerank
            semantic_results = db.search(query, k=k * 10)

            # Prepare documents for reranking
            documents = [
                f"{res['metadata']['original_content']}\n\nContext: {res['metadata']['contextualized_content']}"
                for res in semantic_results
            ]

            # Rerank
            rerank_response = co.rerank(
                model="rerank-english-v3.0", query=query, documents=documents, top_n=k
            )
            time.sleep(0.1)  # Rate limiting

            # Get final results
            retrieved_docs = []
            for r in rerank_response.results:
                original_result = semantic_results[r.index]
                retrieved_docs.append(
                    {"chunk": original_result["metadata"], "score": r.relevance_score}
                )

            # Check if golden chunks are in results
            chunks_found = 0
            for golden_content in golden_contents:
                for doc in retrieved_docs[:k]:
                    retrieved_content = doc["chunk"]["original_content"].strip()
                    if retrieved_content == golden_content:
                        chunks_found += 1
                        break

            query_score = chunks_found / len(golden_contents)
            total_score += query_score

        average_score = total_score / total_queries
        pass_at_n = average_score * 100

        results[k] = {
            "pass_at_n": pass_at_n,
            "average_score": average_score,
            "total_queries": total_queries,
        }

        print(f"Pass@{k}: {pass_at_n:.2f}%")
        print(f"Average Score: {average_score:.4f}\n")

    # Print summary table
    print(f"{'=' * 60}")
    print(f"{'Metric':<15} {'Pass Rate':<15} {'Score':<15}")
    print(f"{'-' * 60}")
    for k in k_values:
        pass_rate = f"{results[k]['pass_at_n']:.2f}%"
        score = f"{results[k]['average_score']:.4f}"
        print(f"{'Pass@' + str(k):<15} {pass_rate:<15} {score:<15}")
    print(f"{'=' * 60}\n")

    return results
```


```python
results = evaluate_db_rerank(
    contextual_db,
    "data/evaluation_set.jsonl",
    k_values=[5, 10, 20],
    db_name="Contextual Embeddings + Reranking",
)
```


重排序取得了最好的结果，几乎消除了检索失败。下面来看看各项技术如何在前一项技术的基础上逐步提升性能。

我们的 RAG 基线系统 Pass@10 为 87%。通过系统地应用先进检索技术，我们将其提升到了 95% 以上。每种方法都针对不同的短板：上下文嵌入解决“孤立文本块”问题；混合搜索找出嵌入方法会漏掉的关键词特定查询；重排序则通过更复杂的相关性评分来优化最终结果。

| 方法 | Pass@5 | Pass@10 | Pass@20 |
|----------|--------|---------|---------|
| **RAG 基线** | 80.92% | 87.15% | 90.06% |
| **+ 上下文嵌入** | 88.12% | 92.34% | 94.29% |
| **+ 混合搜索（BM25）** | 86.43% | 93.21% | 94.99% |
| **+ 重排序** | 92.15% | 95.26% | 97.45% |

**主要结论：**

1. **上下文嵌入带来了最大幅度的单项提升**（提升 5–7 个百分点），这验证了为文本块添加文档级上下文能显著改善检索质量。仅使用这项技术，就能达到最佳性能的 90%。

2. **重排序取得了最高的绝对性能**，Pass@10 达到 95.26%——也就是说，95% 的查询都能在前 10 个结果中找到正确文本块。与 RAG 基线相比，这意味着检索失败减少了 **47%**（失败率从 12.85% 降至 4.74%）。

3. **需要考虑各种权衡**：每项技术都会增加复杂度和成本：
   - 上下文嵌入：一次性数据摄取成本（使用提示缓存处理此数据集约需 $3）
   - 混合搜索：需要部署和维护 Elasticsearch 基础设施
   - 重排序：每次查询增加 100–200ms 延迟，并产生按查询计费的 API 成本（每次查询约 $0.002）

4. **根据需求选择方法**：
   - **高查询量、成本敏感**：仅使用上下文嵌入（Pass@10 为 92%，无按查询计费的成本）
   - **追求最高准确度、可接受较高延迟**：完整的重排序流程（Pass@10 为 95%，精度最佳）
   - **均衡的生产系统**：使用混合搜索，在无需按查询付费的情况下取得良好性能（Pass@10 为 93%）

对于大多数生产级 RAG 系统，上下文嵌入能提供最佳的性能成本比：只需承担一次性数据摄取成本，即可达到 92% 的 Pass@10。如果你需要额外提升 2–3 个百分点的精度，并能承担相应的额外基础设施或查询成本，还可以使用混合搜索和重排序。

### 后续步骤与主要结论 {#next-steps-and-key-takeaways}

1) 我们演示了如何使用上下文嵌入提升检索性能，并通过上下文 BM25 和重排序进一步改善结果。

2) 本示例使用的是代码库，但这些方法也适用于其他类型的数据，例如公司内部知识库、财务与法律内容、教育内容等。

3) 如果你是 AWS 用户，可以从 `contextual-rag-lambda-function` 中的 Lambda 函数开始；如果你是 GCP 用户，则可以启动自己的 Cloud Run 实例，并采用类似的模式！
