---
title: '如何使用 Claude 和 MongoDB 构建 RAG 系统'
description: '本教程实现了一个聊天机器人，并提示它扮演一名风险投资科技分析师。该聊天机器人是一个简单的 RAG 系统，以一组科技新闻文章作为其知识来源。'
lastUpdated: 2024-03-06
sidebar:
  order: 9
---

本教程实现了一个聊天机器人，并提示它扮演一名风险投资科技分析师。该聊天机器人是一个简单的 RAG 系统，以一组科技新闻文章作为其知识来源。

本笔记本涵盖以下内容：

1. 学习如何设置开发环境的完整教程，包括安装必要的库和配置 MongoDB 数据库。
2. 学习高效的数据处理方法，包括创建向量搜索索引，以及为数据摄取和查询处理准备数据。
3. 了解如何在 RAG 系统中使用 Claude 模型，根据从数据库检索到的上下文信息生成准确回复。

你需要准备以下内容：

- Claude API Key
- VoyageAI API Key
- Hugging Face Access Token

## 步骤 1：安装库、加载和准备数据 {#step-1-library-installation-data-loading-and-preparation}

下面简要介绍实现代码中使用的工具和库：

- anthropic：Anthropic 官方 Python 库，可用于访问先进的语言模型。此库提供对 Claude 系列模型的访问，这些模型能够理解文本和图像。
- datasets：此库属于 Hugging Face 生态系统。安装 `datasets` 后，我们便可以访问多个预处理且可直接使用的数据集，这些数据集对于训练和微调机器学习模型或评估其性能至关重要。
- pandas：这个数据科学库提供了强大的数据结构和方法，用于数据操作、处理和分析。
- voyageai：这是用于访问 VoyageAI 嵌入模型套件的官方 Python 客户端库。
- pymongo：PyMongo 是 MongoDB 的 Python 工具包，可用于与 MongoDB 数据库交互。

```bash
%pip install pymongo datasets pandas anthropic voyageai
```


下面的代码片段执行以下步骤：

1. 导入必要的库：
- `os` 用于与操作系统交互，
- `requests` 用于发送 HTTP 请求，
- 从 io 模块导入的 `BytesIO` 用于处理字节对象，例如内存中的文件，
- `pandas`（作为 pd）用于数据操作和分析，以及
- 来自 google.colab 的 `userdata` 用于访问存储在 Google Colab 密钥中的环境变量。

2. 定义函数：定义 `download_and_combine_parquet_files` 函数，该函数有两个参数：
- `parquet_file_urls`：字符串 URL 列表，每个 URL 都指向一个 Parquet 文件，其中包含 tech-news-embedding 数据集的一个子集。
- `hf_token` 是一个字符串，表示 Hugging Face 授权令牌。可以在 [Hugging Face 平台](https://huggingface.co/docs/hub/en/security-tokens#:~:text=To%20create%20an%20access%20token,you%27re%20ready%20to%20go!) 创建或复制访问令牌。

3. 下载并读取 Parquet 文件：函数遍历 `parquet_file_urls` 中的每个 URL。对于每个 URL，它会：
- 使用 `requests.get` 方法发送 GET 请求，并传入 URL 和授权标头。
- 检查响应状态码是否为 200 (OK)，以确认请求成功。
- 如果成功，则将响应内容读入 `BytesIO` 对象（以便将其作为内存中的文件处理），然后使用 `pandas.read_parquet` 从该对象中读取 Parquet 文件，并将其载入 Pandas DataFrame。
- 将 DataFrame 添加到 `all_dataframes` 列表中。

4. 合并 DataFrame：下载并读取所有 Parquet 文件到 DataFrame 后，代码会检查 `all_dataframes` 是否非空。如果有可处理的 DataFrame，则使用 `pd.concat` 将它们合并为一个 DataFrame，并设置 `ignore_index=True` 为新的合并 DataFrame 重新编制索引。这个合并后的 DataFrame 是 `download_and_combine_parquet_files` 函数整体流程的输出。

```python
from io import BytesIO

import pandas as pd
import requests
from google.colab import userdata


def download_and_combine_parquet_files(parquet_file_urls, hf_token):
    """
    Downloads Parquet files from the provided URLs using the given Hugging Face token,
    and returns a combined DataFrame.

    Parameters:
    - parquet_file_urls: List of strings, URLs to the Parquet files.
    - hf_token: String, Hugging Face authorization token.

    Returns:
    - combined_df: A pandas DataFrame containing the combined data from all Parquet files.
    """
    headers = {"Authorization": f"Bearer {hf_token}"}
    all_dataframes = []

    for parquet_file_url in parquet_file_urls:
        response = requests.get(parquet_file_url, headers=headers, timeout=60)
        if response.status_code == 200:
            parquet_bytes = BytesIO(response.content)
            df = pd.read_parquet(parquet_bytes)
            all_dataframes.append(df)
        else:
            print(
                f"Failed to download Parquet file from {parquet_file_url}: {response.status_code}"
            )

    if all_dataframes:
        combined_df = pd.concat(all_dataframes, ignore_index=True)
        return combined_df
    else:
        print("No dataframes to concatenate.")
        return None
```


下面列出了本教程所需的 Parquet 文件。所有文件的完整列表位于[此处](https://huggingface.co/datasets/MongoDB/tech-news-embeddings/tree/refs%2Fconvert%2Fparquet/default/train)。每个 Parquet 文件约包含 45,000 个数据点。

在下面的代码片段中，tech-news-embeddings 数据集的一个子集被合并到单个 DataFrame 中，然后赋值给变量 `combined_df`。

```python
# Uncomment the links below to load more data
# For the full list of data visit: https://huggingface.co/datasets/MongoDB/tech-news-embeddings/tree/refs%2Fconvert%2Fparquet/default/train
parquet_files = [
    "https://huggingface.co/api/datasets/AIatMongoDB/tech-news-embeddings/parquet/default/train/0000.parquet",
    # "https://huggingface.co/api/datasets/AIatMongoDB/tech-news-embeddings/parquet/default/train/0001.parquet",
    # "https://huggingface.co/api/datasets/AIatMongoDB/tech-news-embeddings/parquet/default/train/0002.parquet",
    # "https://huggingface.co/api/datasets/AIatMongoDB/tech-news-embeddings/parquet/default/train/0003.parquet",
    # "https://huggingface.co/api/datasets/AIatMongoDB/tech-news-embeddings/parquet/default/train/0004.parquet",
    # "https://huggingface.co/api/datasets/AIatMongoDB/tech-news-embeddings/parquet/default/train/0005.parquet",
]

hf_token = userdata.get("HF_TOKEN")
combined_df = download_and_combine_parquet_files(parquet_files, hf_token)
```


作为数据准备的最后一个阶段，下面的代码片段展示了从分组后的数据集中移除 `_id` 列的步骤，因为本教程的后续步骤不需要此列。此外，为了避免数据摄取期间出现不兼容数据类型相关的错误，每个数据点的 embedding 列中的数据都会从 numpy 数组转换为 Python 列表。

```python
# Remove the _id coloum from the intital dataset
combined_df = combined_df.drop(columns=["_id"])

# Remove the initial embedding coloumn as we are going to create new embeddings with VoyageAI embedding model
combined_df = combined_df.drop(columns=["embedding"])
```


```python
combined_df.head()
```


```python
# Limiting the amount of document used to 500 for this demo due to the rate limit on VoyageAI API
# Read more on VoyageAI rate limits: https://docs.voyageai.com/docs/rate-limits
max_documents = 500

if len(combined_df) > max_documents:
    combined_df = combined_df[:max_documents]
```


```python
import voyageai

vo = voyageai.Client(api_key=userdata.get("VOYAGE_API_KEY"))


def get_embedding(text: str) -> list[float]:
    if not text.strip():
        print("Attempted to get embedding for empty text.")
        return []

    embedding = vo.embed(text, model="voyage-large-2", input_type="document")

    return embedding.embeddings[0]


combined_df["embedding"] = combined_df["description"].apply(get_embedding)

combined_df.head()
```


## 步骤 2：创建数据库和集合 {#step-2-database-and-collection-creation}

**要创建新的 MongoDB 数据库，请先设置数据库集群：**

1. 注册一个 [MongoDB Atlas 免费账户](https://www.mongodb.com/cloud/atlas/register?utm_campaign=devrel&utm_source=community&utm_medium=cta&utm_content=Partner%20Cookbook&utm_term=richmond.alake)，如果你已有账户，则[登录 MongoDB Atlas](https://account.mongodb.com/account/login?utm_campaign=devrel&utm_source=community&utm_medium=cta&utm_content=Partner%20Cookbook&utm_term=richmond.alake)
2. 在左侧面板中选择“Database”选项，进入 Database Deployment 页面，其中会显示任何现有集群的部署规格。点击“+Create”按钮创建新的数据库集群。
3. 如需有关设置数据库集群和获取 URI 的帮助，请参阅我们的 MongoDB 集群设置和获取连接字符串指南。

注意：创建概念验证时，别忘了将 Python 主机的 IP 地址加入白名单，或者允许任何 IP 地址（0.0.0.0/0）。

4. 集群成功创建并部署后，即可在“Database Deployment”页面访问该集群。
5. 点击集群的“Connect”按钮，即可查看通过各种语言驱动程序设置集群连接的选项。
6. 本教程只需要集群的 URI（唯一资源标识符）。获取该 URI，并将其复制到 Google Colabs Secrets 环境中名为 MONGO_URI 的变量里，或者将其放入 .env 文件或同等位置。

创建集群后，前往集群页面，点击 + Create Database，在 MongoDB Atlas 集群中创建数据库和集合。

数据库名称为 `tech_news`，集合名称为 `hacker_noon_tech_news`。

## 步骤 3：创建向量搜索索引 {#step-3-vector-search-index-creation}

到这一步，你已经创建了集群、数据库和集合。

本节中的步骤对于确保能够使用输入到聊天机器人中的查询进行向量搜索，并在 hacker_noon_tech_news 集合中的记录中执行搜索至关重要。本步骤的目标是创建向量搜索索引。请参阅官方的[向量搜索索引创建指南](https://www.mongodb.com/docs/atlas/atlas-vector-search/create-index/)。

使用 MongoDB Atlas 上的 JSON 编辑器创建向量搜索索引时，请确保索引名称为 vector_index，并按以下内容定义向量搜索索引：

```
{
 "fields": [{
     "numDimensions": 1536,
     "path": "embedding",
     "similarity": "cosine",
     "type": "vector"
   }]
}
```

## 步骤 4：数据摄取 {#step-4-data-ingestion}

要将数据摄取到前面步骤中创建的 MongoDB 数据库，需要执行以下操作：

- 连接到数据库和集合
- 清除集合中现有的所有记录
- 在摄取前将数据集的 Pandas DataFrame 转换为字典
- 使用批量操作将字典摄取到 MongoDB

本教程需要集群的 URI（唯一资源标识符）。获取该 URI，并将其复制到 Google Colab Secrets 环境中名为 MONGO_URI 的变量里，或者将其放入 .env 文件或同等位置。

```python
import pymongo
from google.colab import userdata


def get_mongo_client(mongo_uri):
    """Establish connection to the MongoDB."""
    try:
        client = pymongo.MongoClient(mongo_uri)
        print("Connection to MongoDB successful")
        return client
    except pymongo.errors.ConnectionFailure as e:
        print(f"Connection failed: {e}")
        return None


mongo_uri = userdata.get("MONGO_URI")
if not mongo_uri:
    print("MONGO_URI not set in environment variables")

mongo_client = get_mongo_client(mongo_uri)

DB_NAME = "tech_news"
COLLECTION_NAME = "hacker_noon_tech_news"

db = mongo_client[DB_NAME]
collection = db[COLLECTION_NAME]
```


```python
# To ensure we are working with a fresh collection
# delete any existing records in the collection
collection.delete_many({})
```


```python
# Data Ingestion
combined_df_json = combined_df.to_dict(orient="records")
collection.insert_many(combined_df_json)
```


## 步骤 5：向量搜索 {#step-5-vector-search}

本节展示如何创建向量搜索自定义函数。该函数接受用户查询，对应于用户输入给聊天机器人的内容。函数还接受第二个参数 `collection`，它指向数据库集合，其中包含要执行向量搜索的记录。

`vector_search` 函数通过 MongoDB 聚合管道中一系列操作生成向量搜索结果。该管道包含 `$vectorSearch` 和 `$project` 阶段，并根据用户查询的向量嵌入执行查询。随后，它会对结果进行格式化，省略后续处理不需要的记录属性。

下面的代码片段执行以下操作，以实现对电影的语义搜索：

1. 定义 `vector_search` 函数，该函数接受用户的查询字符串和 MongoDB 集合作为输入，并根据向量相似度搜索返回与查询匹配的文档列表。
2. 调用先前定义的函数 `get_embedding`，为用户查询生成嵌入；该函数会将查询字符串转换为向量表示。
3. 为 MongoDB 的 aggregate 函数构建管道，其中包含两个主要阶段：`$vectorSearch` 和 `$project`。
4. `$vectorSearch` 阶段执行实际的向量搜索。index 字段指定用于向量搜索的向量索引，并且应与前面步骤中向量搜索索引定义所使用的名称相对应。queryVector 字段接收用户查询的嵌入表示。path 字段对应于包含嵌入的文档字段。`numCandidates` 指定要考虑的候选文档数量，以及要返回的结果数量上限。
5. `$project` 阶段会格式化结果，排除 `_id` 和 `embedding` 字段。
6. aggregate 会执行定义好的管道以获取向量搜索结果。最后一步会将数据库返回的游标转换为列表。

```python
def vector_search(user_query, collection):
    """
    Perform a vector search in the MongoDB collection based on the user query.

    Args:
    user_query (str): The user's query string.
    collection (MongoCollection): The MongoDB collection to search.

    Returns:
    list: A list of matching documents.
    """

    # Generate embedding for the user query
    query_embedding = get_embedding(user_query)

    if query_embedding is None:
        return "Invalid query or embedding generation failed."

    # Define the vector search pipeline
    pipeline = [
        {
            "$vectorSearch": {
                "index": "vector_index",
                "queryVector": query_embedding,
                "path": "embedding",
                "numCandidates": 150,  # Number of candidate matches to consider
                "limit": 5,  # Return top 5 matches
            }
        },
        {
            "$project": {
                "_id": 0,  # Exclude the _id field
                "embedding": 0,  # Exclude the embedding field
                "score": {
                    "$meta": "vectorSearchScore"  # Include the search score
                },
            }
        },
    ]

    # Execute the search
    results = collection.aggregate(pipeline)
    return list(results)
```


## 步骤 6：使用 Claude 处理用户查询 {#step-6-handling-user-queries-with-claude}

本教程的最后一节概述了以下操作流程：

- 接受字符串形式的用户查询。
- 使用 VoyageAI 嵌入模型为用户查询生成嵌入。
- 加载 Anthropic 的 Claude，具体使用 `claude-opus-5-5` 模型，作为 RAG 系统的基础模型。
- 使用用户查询的嵌入执行向量搜索，从知识库中获取相关信息，为基础模型提供额外上下文。
- 将用户查询和收集到的额外信息一起提交给基础模型，以生成回复。

需要特别注意的是，用户查询嵌入的维度必须与 MongoDB Atlas 上向量搜索索引定义中设置的维度一致。

本节的下一步是导入 anthropic 库并加载客户端，以便使用 anthropic 的方法处理消息并访问 Claude 模型。请确保从 [Anthropic 官方网站](https://console.anthropic.com/settings/keys)的设置页面获取 Claude API 密钥。

```python
import anthropic

client = anthropic.Client(api_key=userdata.get("ANTHROPIC_API_KEY"))
```


下面对以下代码片段中的操作进行更详细的说明：

1. 执行向量搜索：函数首先调用 `vector_search`，并将用户查询和指定的集合作为参数。这会在集合中执行搜索，利用向量嵌入查找与查询相关的信息。
2. 汇总搜索结果：将 `search_result` 初始化为空字符串，以汇总搜索信息。通过遍历 `vector_search` 返回的结果来汇总搜索结果，将每个条目的详细信息（标题、公司名称、URL、发布日期、文章 URL 和描述）格式化为易于阅读的字符串，并在每个条目末尾添加换行符 \n，将其追加到 `search_result` 中。
3. 使用 Anthropic 客户端生成回复：随后，函数通过客户端对象（推测是先前创建的 `anthropic.Client` 类实例）向 Claude API 构造请求。请求指定：
- 要使用的模型（`claude-opus-5-5`），表示 Claude Opus 模型版本。
- 生成回复的最大 token 数（max_tokens=1024）。
- 系统描述，引导模型扮演“风险投资科技分析师”，使其能够获取科技公司文章和相关信息，并利用这些上下文提供建议。
- 要由模型处理的实际消息，该消息将用户查询与汇总后的搜索结果结合起来作为上下文。
4. 返回生成的回复和搜索结果：将回复 content 中的文本块连接起来，并将连接后的文本与汇总的搜索结果一起返回。

```python
def handle_user_query(query, collection):
    get_knowledge = vector_search(query, collection)

    search_result = ""
    for result in get_knowledge:
        search_result += (
            f"Title: {result.get('title', 'N/A')}, "
            f"Company Name: {result.get('companyName', 'N/A')}, "
            f"Company URL: {result.get('companyUrl', 'N/A')}, "
            f"Date Published: {result.get('published_at', 'N/A')}, "
            f"Article URL: {result.get('url', 'N/A')}, "
            f"Description: {result.get('description', 'N/A')}, \n"
        )

    response = client.messages.create(
        model="claude-opus-5-5",
        max_tokens=1024,
        system="You are Venture Captital Tech Analyst with access to some tech company articles and information. You use the information you are given to provide advice.",
        messages=[
            {
                "role": "user",
                "content": "Answer this user query: "
                + query
                + " with the following context: "
                + search_result,
            }
        ],
    )

    response_text = "".join(block.text for block in response.content if block.type == "text")
    return response_text, search_result
```


本教程的最后一步是初始化查询，将其传入 `handle_user_query` 函数，并打印返回的回复。

```python
# Conduct query with retrieval of sources
query = "Give me the best tech stock to invest in and tell me why"
response, source_information = handle_user_query(query, collection)

print(f"Response: {response}")
print(f"\\nSource Information: \\n{source_information}")
```
