---
title: '使用 Claude 进行分类：保险支持工单分类器'
description: '本指南将带你构建一个高准确率分类系统，把保险支持工单归入 10 个类别。你将了解如何结合提示工程、检索增强生成（RAG）和思维链推理，逐步将分类准确率从 70% 提升至 95% 以上。'
lastUpdated: 2024-05-19
sidebar:
  order: 2
---

本指南将带你构建一个高准确率分类系统，把保险支持工单归入 10 个类别。你将了解如何结合提示工程、检索增强生成（RAG）和思维链推理，逐步将分类准确率从 70% 提升至 95% 以上。

读完本指南后，你将了解如何设计能够处理复杂业务规则、适应有限训练数据并提供可解释结果的分类系统。

## 前置条件 {#prerequisites}
- Python 3.11+，并具备基本使用经验
- Anthropic API 密钥（[在此获取](https://console.anthropic.com)）
- VoyageAI API 密钥（可选——嵌入向量已预先计算）
- 了解分类问题

## 设置 {#setup}

首先，我们将安装所需的软件包：

- anthropic 
- voyageai
- pandas
- matplotlib
- sklearn
- numpy

我们还将从环境中加载 API 密钥，并设置模型名称。

```python
%%capture
%pip install -U anthropic voyageai pandas numpy matplotlib scikit-learn
```


```python
# Setup our environment
import os

import anthropic

MODEL = "claude-haiku-5-5"
client = anthropic.Anthropic(
    # This is the default and can be omitted
    api_key=os.getenv("ANTHROPIC_API_KEY"),
)
```


## 使用 Claude 进行分类 {#classification-with-claude}

大型语言模型（LLM）彻底改变了分类领域，尤其是在传统机器学习系统面临挑战的场景中。事实证明，LLM 能够出色地处理带有复杂业务规则，以及训练数据质量较低或数量有限的分类问题。此外，LLM 还能够以自然语言解释并说明其操作理由，从而提升分类过程的可解释性和透明度。借助 LLM 的强大能力，我们可以构建超越传统机器学习方法能力的分类系统，并在数据稀缺或业务需求复杂的场景中表现出色。

本指南将探讨如何利用 LLM 应对高级分类任务。我们将介绍以下关键组成部分和步骤：

1. **数据准备**：首先准备训练数据和测试数据。训练数据用于构建分类模型，测试数据用于评估模型性能。妥善准备数据对于确保分类系统的有效性至关重要。

2. **提示工程**：提示工程对于发挥 LLM 在分类任务中的能力至关重要。我们将设计一个提示模板，用于定义分类提示的结构和格式。提示模板将包含用户查询、类别定义，以及从向量数据库中检索到的相关示例。通过精心设计提示，我们可以引导 LLM 生成准确且符合上下文的分类结果。

3. **实现检索增强生成（RAG）**：为了改进分类过程，我们将使用向量数据库存储并高效检索训练数据的嵌入向量。向量数据库支持相似度搜索，使我们能够找到与给定查询最相关的示例。通过向 LLM 提供检索到的示例，我们可以补充上下文并提高生成的分类结果的准确性。

4. **测试和评估**：构建分类系统后，我们将使用经过转换的测试数据严格测试其性能。我们将遍历测试查询，使用分类函数对每个查询分类，并将预测类别与预期类别进行比较。通过分析分类结果，我们可以评估系统的有效性，并找出需要改进的地方。

## 问题定义：保险支持工单分类器 {#problem-definition-insurance-support-ticket-classifier}

*注意：本示例中的问题定义、数据和标签均由 Claude 3 Opus 合成生成。*

在保险行业，客户支持对于确保客户满意度和留存率至关重要。保险公司每天都会收到大量支持工单，涉及账单、保单管理、理赔协助等各种主题。手动对这些工单分类既耗时又低效，可能导致响应时间延长，并对客户体验造成不利影响。

#### 类别定义 {#category-definitions}

1. 账单咨询
- 有关发票、费用、收费项目和保费的问题
- 请求说明账单明细
- 关于付款方式和到期日的咨询

2. 保单管理
- 请求变更、更新或取消保单
- 关于保单续保和恢复的问题
- 关于增加或移除保障选项的咨询

3. 理赔协助
- 关于理赔流程和申请手续的问题
- 请求协助提交理赔文件
- 关于理赔状态和赔付款时间安排的咨询

4. 保障范围说明
- 关于特定类型保单承保内容的问题
- 请求说明保障限额和除外责任
- 关于免赔额和自付费用的咨询


5. 报价与方案
- 请求获取新保单报价和价格比较
- 关于可用折扣和组合投保选项的问题
- 关于从其他保险公司转保的咨询


6. 账户管理
- 请求提供登录凭据或重置密码
- 关于在线账户功能和操作方式的问题
- 关于更新联系方式或个人信息的咨询


7. 账单争议
- 投诉意外收费或错误收费
- 请求退款或调整保费
- 关于滞纳金或催收通知的咨询


8. 理赔争议
- 投诉理赔被拒或赔付不足
- 请求重新审议理赔决定
- 关于对理赔结果提出申诉的咨询


9. 保单比较
- 关于不同保单选项之间差异的问题
- 请求协助选择不同保障级别
- 关于保单与竞争对手产品如何比较的咨询


10. 一般咨询
- 关于公司联系信息或营业时间的问题
- 请求了解产品或服务的一般信息
- 不适合归入其他类别的咨询

## 加载和准备数据 {#loading-and-preparing-the-data}

现在问题和类别已经定义好，接下来加载带标签的训练数据和测试数据。我们将读取 TSV 文件，把数据转换为结构化格式，并准备测试集用于评估。

训练数据包含 68 个带标签的示例，稍后将用于检索增强生成（RAG）。测试集也包含 68 个示例，用于评估我们的分类方法。

我们将使用以下数据集：
- `./data/test.tsv`
- `./data/train.tsv`

```python
import pandas as pd

data = {
    "train": [],
    "test": [],
}


# Helper function to convert a DataFrame to a list of dictionaries
def dataframe_to_dict_list(df):
    return df.apply(lambda x: {"text": x["text"], "label": x["label"]}, axis=1).tolist()


# Read the TSV file into a DataFrame
test_df = pd.read_csv("./data/test.tsv", sep="\t")
data["test"] = dataframe_to_dict_list(test_df)

train_df = pd.read_csv("./data/train.tsv", sep="\t")
data["train"] = dataframe_to_dict_list(train_df)


# Understand the labels in the dataset
labels = list(set(train_df["label"].unique()))

# Print the first training example and the number of training examples
print(data["train"][0], len(data["train"]))

# Create the test set
X_test = [example["text"] for example in data["test"]]
y_test = [example["label"] for example in data["test"]]

# Print the length of the test set
print(len(X_test), len(y_test))
```


## 评估框架 {#evaluation-framework}

在构建分类器之前，先搭建一个评估框架来衡量其性能。我们将创建两个关键函数：

1. **`evaluate(X, y, classifier, batch_size)`**：使用并发执行来加快速度，对所有测试示例运行分类器，然后计算准确率指标并生成混淆矩阵。参数 `batch_size` 用于控制并发 API 请求的数量。

2. **`plot_confusion_matrix(cm, labels)`**：可视化混淆矩阵，展示哪些类别容易彼此混淆，帮助找出分类器表现不佳的地方。

借助该框架，我们可以通过实测比较不同的分类方法，不仅了解整体准确率，还能找出具体哪些类别较难区分。

**速率限制**：`MAXIMUM_CONCURRENT_REQUESTS` 默认设置为 1。如果你的使用层级较高，可以增大此值以加快评估速度。请参阅[速率限制文档](https://docs.claude.com/en/api/rate-limits)，了解你的使用层级对应的限制。

```python
import concurrent.futures

import matplotlib.pyplot as plt
import numpy as np
from sklearn.metrics import classification_report, confusion_matrix

MAXIMUM_CONCURRENT_REQUESTS = 5


def plot_confusion_matrix(cm, labels):
    # Visualize the confusion matrix
    fig, ax = plt.subplots(figsize=(8, 8))
    im = ax.imshow(cm, cmap="Blues")

    # Add colorbar
    ax.figure.colorbar(im, ax=ax)

    # Set tick labels and positions
    ax.set_xticks(np.arange(len(labels)))
    ax.set_yticks(np.arange(len(labels)))
    ax.set_xticklabels(labels, rotation=45, ha="right")
    ax.set_yticklabels(labels)

    # Add labels to each cell
    thresh = cm.max() / 2.0
    for i in range(len(labels)):
        for j in range(len(labels)):
            ax.text(
                j,
                i,
                cm[i, j],
                ha="center",
                va="center",
                color="white" if cm[i, j] > thresh else "black",
            )

    # Set labels and title
    plt.xlabel("Predicted Labels")
    plt.ylabel("True Labels")
    plt.title("Confusion Matrix")
    plt.tight_layout()
    plt.show()


def evaluate(X, y, classifier, batch_size=MAXIMUM_CONCURRENT_REQUESTS):
    # Initialize lists to store the predicted and true labels
    y_true = []
    y_pred = []

    # Store results with their original index to maintain order
    results = [None] * len(X)

    # Create a ThreadPoolExecutor with limited workers
    with concurrent.futures.ThreadPoolExecutor(max_workers=batch_size) as executor:
        # Submit tasks one at a time, but executor will only run batch_size concurrently
        future_to_index = {executor.submit(classifier, x): i for i, x in enumerate(X)}

        # Process results as they complete
        for future in concurrent.futures.as_completed(future_to_index):
            index = future_to_index[future]
            predicted_label = future.result()
            results[index] = predicted_label

    # Extract predictions and true labels in order
    y_pred = results
    y_true = y

    # Normalize y_true and y_pred
    y_true = [label.strip() for label in y_true]
    y_pred = [label.strip() for label in y_pred]

    # Calculate the classification metrics
    report = classification_report(y_true, y_pred, labels=labels, zero_division=1)
    cm = confusion_matrix(y_true, y_pred, labels=labels)
    print(report)
    plot_confusion_matrix(cm, labels)
```


## 基准：随机分类器 {#baseline-random-classifier}

为了建立性能基准并验证评估框架是否正常工作，我们先从随机分类器开始，让它为每个工单随机选择一个类别。

这为性能设定了下限：任何真正的分类方法都应显著优于随机猜测（在 10 个类别中，随机猜测的准确率应约为 10%）。此基准有助于量化我们的上下文工程究竟带来了多少价值。

```python
import random


def random_classifier(text):
    return random.choice(labels)
```


```python
print("Evaluating the random classification method on the test set...")
evaluate(X_test, y_test, random_classifier)
```


正如随机猜测所预期的那样，混淆矩阵显示预测分散在所有类别中，没有明显规律。对角线（正确预测）显示每个类别只有 1–4 个正确分类，而错误则随机分布。

这证实了我们的基准准确率约为 10%——在 10 个类别中纯靠运气的表现。任何结构化的分类方法都应呈现明显更强的对角线模式，这表明模型确实学会了区分类别，而不只是在猜测。

### 简单分类测试 {#simple-classification-test}

现在，让我们使用 Claude 构建一个简单的分类器。

首先，我们将类别编码为 XML 格式。这有助于 Claude 更轻松地理解这些信息。将信息编码为 XML 是一种通用的提示策略，更多信息请[参阅此处](https://docs.claude.com/en/docs/build-with-claude/prompt-engineering/use-xml-tags)。

```python
import textwrap

categories = textwrap.dedent("""<category>
    <label>Billing Inquiries</label>
    <content> Questions about invoices, charges, fees, and premiums Requests for clarification on billing statements Inquiries about payment methods and due dates
    </content>
</category>
<category>
    <label>Policy Administration</label>
    <content> Requests for policy changes, updates, or cancellations Questions about policy renewals and reinstatements Inquiries about adding or removing coverage options
    </content>
</category>
<category>
    <label>Claims Assistance</label>
    <content> Questions about the claims process and filing procedures Requests for help with submitting claim documentation Inquiries about claim status and payout timelines
    </content>
</category>
<category>
    <label>Coverage Explanations</label>
    <content> Questions about what is covered under specific policy types Requests for clarification on coverage limits and exclusions Inquiries about deductibles and out-of-pocket expenses
    </content>
</category>
<category>
    <label>Quotes and Proposals</label>
    <content> Requests for new policy quotes and price comparisons Questions about available discounts and bundling options Inquiries about switching from another insurer
    </content>
</category>
<category>
    <label>Account Management</label>
    <content> Requests for login credentials or password resets Questions about online account features and functionality Inquiries about updating contact or personal information
    </content>
</category>
<category>
    <label>Billing Disputes</label>
    <content> Complaints about unexpected or incorrect charges Requests for refunds or premium adjustments Inquiries about late fees or collection notices
    </content>
</category>
<category>
    <label>Claims Disputes</label>
    <content> Complaints about denied or underpaid claims Requests for reconsideration of claim decisions Inquiries about appealing a claim outcome
    </content>
</category>
<category>
    <label>Policy Comparisons</label>
    <content> Questions about the differences between policy options Requests for help deciding between coverage levels Inquiries about how policies compare to competitors' offerings
    </content>
</category>
<category>
    <label>General Inquiries</label>
    <content> Questions about company contact information or hours of operation Requests for general information about products or services Inquiries that don't fit neatly into other categories
    </content>
</category>""")
```


## 构建简单分类器 {#building-the-simple-classifier}

现在，让我们使用 Claude 构建第一个真正的分类器。`simple_classify` 函数展示了三种关键的提示工程技术：

1. **结构化提示模板**：我们以清晰的 XML 格式提供类别定义和支持工单，使 Claude 能够轻松解析这些信息。

2. **使用标签和停止序列控制输出**：提示要求在 `<category>` 标签之间给出标签，并设置 `stop_sequences=["</category>"]`，让 Claude 在标签后立即停止。随后，我们提取响应文本块中 `<category>` 之后的内容，从而确保解析可靠。

3. **使用默认采样设置**：当前的 Claude 模型（包括 Claude Haiku 5.5）不接受 `temperature`、`top_p` 或 `top_k` 参数，因此我们保留默认采样设置。受限的输出格式有助于保持预测一致。

```python
def simple_classify(X):
    prompt = (
        textwrap.dedent("""
    You will classify a customer support ticket into one of the following categories:
    <categories>
        {{categories}}
    </categories>

    Here is the customer support ticket:
    <ticket>
        {{ticket}}
    </ticket>

    Respond with just the label of the category between category tags.
    """)
        .replace("{{categories}}", categories)
        .replace("{{ticket}}", X)
    )
    response = client.messages.create(
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</category>"],
        max_tokens=4096,
        model=MODEL,
    )

    # The reply is "<category>Label" (the stop sequence trims the closing tag) and may be
    # preceded by a thinking block, so read only the text blocks and take what follows the tag.
    text = "".join(b.text for b in response.content if b.type == "text")
    return text.split("<category>")[-1].strip()
```


```python
print("Evaluating the simple classification method on the test set...")
evaluate(X_test, y_test, simple_classify)
```


效果好多了！混淆矩阵呈现出明显的对角线模式，大多数类别的准确率都很高。

整体准确率约为 70%，显著优于随机猜测，但相似类别之间的混淆表明，Claude 需要更多上下文才能进行更细致的区分。

为解决这些混淆情况，我们将通过提供训练数据中的相关示例，为 Claude 添加**检索增强生成（RAG）**。其工作方式如下：

1. **嵌入训练示例**：使用 VoyageAI 的嵌入模型，将全部 68 条训练工单转换为向量嵌入
2. **语义搜索**：对于每条新工单，根据余弦相似度找出最相似的 5 个训练示例
3. **增强提示**：在分类提示中加入这些相似示例，引导 Claude 进行分类

这种方法对分类任务尤其有效，因为：
- 相似的历史示例有助于 Claude 区分语义相近的类别
- 少样本学习无需微调即可提高准确率
- 检索过程是动态的——每个查询都会获得最相关的示例

我们将构建一个简单的 `VectorDB` 类，用于存储嵌入向量并进行相似度搜索，使用的是 [VoyageAI 的嵌入模型](https://docs.claude.com/en/docs/embeddings)。

```python
import json
import os
import pickle

import numpy as np
import voyageai


class VectorDB:
    def __init__(self, api_key=None):
        if api_key is None:
            api_key = os.getenv("VOYAGE_API_KEY")
        self.client = voyageai.Client(api_key=api_key)
        self.embeddings = []
        self.metadata = []
        self.query_cache = {}
        self.db_path = "./data/vector_db.pkl"

    def load_data(self, data):
        # Check if the vector database is already loaded
        if self.embeddings and self.metadata:
            print("Vector database is already loaded. Skipping data loading.")
            return
        # Check if vector_db.pkl exists
        if os.path.exists(self.db_path):
            print("Loading vector database from disk.")
            self.load_db()
            return

        texts = [item["text"] for item in data]

        # Embed more than 128 documents with a for loop
        batch_size = 128
        result = [
            self.client.embed(texts[i : i + batch_size], model="voyage-2").embeddings
            for i in range(0, len(texts), batch_size)
        ]

        # Flatten the embeddings
        self.embeddings = [embedding for batch in result for embedding in batch]
        self.metadata = [item for item in data]
        self.save_db()
        # Save the vector database to disk
        print("Vector database loaded and saved.")

    def search(self, query, k=5, similarity_threshold=0.75):
        query_embedding = None
        if query in self.query_cache:
            query_embedding = self.query_cache[query]
        else:
            query_embedding = self.client.embed([query], model="voyage-2").embeddings[0]
            self.query_cache[query] = query_embedding

        if not self.embeddings:
            raise ValueError("No data loaded in the vector database.")

        similarities = np.dot(self.embeddings, query_embedding)
        top_indices = np.argsort(similarities)[::-1]
        top_examples = []

        for idx in top_indices:
            if similarities[idx] >= similarity_threshold:
                example = {
                    "metadata": self.metadata[idx],
                    "similarity": similarities[idx],
                }
                top_examples.append(example)

                if len(top_examples) >= k:
                    break
        self.save_db()
        return top_examples

    def save_db(self):
        data = {
            "embeddings": self.embeddings,
            "metadata": self.metadata,
            "query_cache": json.dumps(self.query_cache),
        }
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


我们可以定义向量数据库并加载训练数据。

对于没有关联信用卡的账户，VoyageAI 的速率限制为每分钟 3 次请求（3RPM）。为了便于演示，我们将使用缓存。

```python
vectordb = VectorDB()
vectordb.load_data(data["train"])
```


## RAG 增强分类器 {#rag-enhanced-classifier}

现在，让我们使用检索增强生成重新构建分类器。`rag_classify` 函数通过以下方式增强了简单分类器：

1. **检索相似示例**：对于每条工单，我们在向量数据库中搜索语义上最相似的 5 个训练示例
2. **格式化为少样本示例**：我们使用带有 `<query>` 和 `<label>` 标签的 XML 格式组织这些示例，向 Claude 展示相似工单的分类方式
3. **增强提示**：在请求 Claude 对新工单分类之前，将这些示例注入提示中

这种少样本学习方法通过提供具体示例，展示如何对语言相似的工单进行分类，帮助 Claude 更好地区分相似类别。例如，如果测试工单提到“意外收费”，检索出过往“账单争议”和“账单咨询”的示例，就能帮助 Claude 理解二者之间的细微差别。

让我们看看，这种方法能在多大程度上改善上次运行中容易混淆的类别的准确率。

```python
def rag_classify(X):
    rag = vectordb.search(X, 5)
    rag_string = ""
    for example in rag:
        rag_string += textwrap.dedent(f"""
        <example>
            <query>
                "{example["metadata"]["text"]}"
            </query>
            <label>
                {example["metadata"]["label"]}
            </label>
        </example>
        """)
    prompt = (
        textwrap.dedent("""
    You will classify a customer support ticket into one of the following categories:
    <categories>
        {{categories}}
    </categories>

    Here is the customer support ticket:
    <ticket>
        {{ticket}}
    </ticket>

    Use the following examples to help you classify the query:
    <examples>
        {{examples}}
    </examples>

    Respond with just the label of the category between category tags.
    """)
        .replace("{{categories}}", categories)
        .replace("{{ticket}}", X)
        .replace("{{examples}}", rag_string)
    )
    response = client.messages.create(
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</category>"],
        max_tokens=4096,
        model=MODEL,
    )

    text = "".join(b.text for b in response.content if b.type == "text")
    return text.split("<category>")[-1].strip()
```


```python
print("Evaluating the RAG method on the test set...")
evaluate(X_test, y_test, rag_classify)
```


## RAG 结果分析 {#rag-results-analysis}

RAG 将准确率从约 70% 提升到了 **94%**。混淆矩阵的对角线明显更强，大多数类别现在都达到了完美或接近完美的准确率。

剩余的少数错误表明，即便有相关示例，一些边界情况仍然存在歧义。思维链推理可以帮助 Claude 更仔细地分析这些细微差别。

## 使用思维链推理的 RAG {#rag-with-chain-of-thought-reasoning}

思维链（CoT）提示要求 Claude 在做出分类决定之前“把思考过程说出来”。

这一显式推理过程有助于 Claude 注意到直接分类时可能忽略的细微差别。例如，要区分“我想问一下我的账单”（账单咨询）和“这笔费用看起来不对”（账单争议），需要理解意图和语气——逐步分析有助于完成这项工作。

`rag_chain_of_thought_classify` 函数加入了 `<scratchpad>` 部分，让 Claude 在输出最终的 `<category>` 之前进行推理。

```python
def rag_chain_of_thought_classify(X):
    rag = vectordb.search(X, 5)
    rag_string = ""
    for example in rag:
        rag_string += textwrap.dedent(f"""
        <example>
            <query>
                "{example["metadata"]["text"]}"
            </query>
            <label>
                {example["metadata"]["label"]}
            </label>
        </example>
        """)
    prompt = (
        textwrap.dedent("""
    You will classify a customer support ticket into one of the following categories:
    <categories>
        {{categories}}
    </categories>

    Here is the customer support ticket:
    <ticket>
        {{ticket}}
    </ticket>

    Use the following examples to help you classify the query:
    <examples>
        {{examples}}
    </examples>

    First you will think step-by-step about the problem in scratchpad tags.
    You should consider all the information provided and create a concrete argument for your classification.

    Respond using this format:
    <response>
        <scratchpad>Your thoughts and analysis go here</scratchpad>
        <category>The category label you chose goes here</category>
    </response>
    """)
        .replace("{{categories}}", categories)
        .replace("{{ticket}}", X)
        .replace("{{examples}}", rag_string)
    )
    response = client.messages.create(
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</category>"],
        max_tokens=4096,
        model=MODEL,
    )

    # The prompt asks for <response><scratchpad>...</scratchpad><category>Label</category>;
    # take what follows <category> in the text blocks.
    text = "".join(b.text for b in response.content if b.type == "text")
    return text.split("<category>")[-1].strip()
```


```python
print("Evaluating the RAG method with Chain of Thought on the test set...")
evaluate(X_test, y_test, rag_chain_of_thought_classify)
```


## 思维链结果分析 {#chain-of-thought-results-analysis}

思维链推理将准确率提升至 **97%**，解决了之前方法难以处理的大多数边界情况。

**逐步改进总结：**
- 随机基准：准确率约 10%
- 简单分类器：准确率约 70%
- RAG 分类器：准确率 94%
- **RAG + 思维链：准确率 97%**

通过对每项分类决定进行显式推理，Claude 能更好地区分含糊不清的情况。

## 使用 Promptfoo 扩展评估 {#scaling-evaluation-with-promptfoo}

在本指南中，我们一直在展示**实证评估**在提示工程中的重要性。我们没有依赖直觉，而是在每一步都测量了性能：

- 随机基准：约 10% → 简单分类器：约 70% → RAG：94% → RAG + CoT：97%

这种数据驱动的方法揭示了具体哪些技术（RAG、思维链）带来了价值，以及提升了多少。关于这种方法的更多信息，请参阅我们的[提示工程指南](https://docs.claude.com/en/docs/prompt-engineering)。

## 超越 Notebook {#moving-beyond-notebooks}

Jupyter Notebook 非常适合快速迭代和探索，但生产环境中的分类系统需要更可靠的评估基础设施：

- **更大的测试集**：你需要在数百或数千个示例上进行评估，而不只是 68 个
- **多种提示变体**：对不同措辞、结构和方法进行 A/B 测试
- **模型比较**：使用不同的 Claude 模型（Haiku 与 Sonnet）或温度设置进行测试
- **回归检测**：确保提示变更不会意外降低准确率
- **版本控制**：随着系统演进，持续跟踪提示的性能变化

这时，[Promptfoo](https://www.promptfoo.dev/) 等专用评估工具就必不可少了。

## 运行 Promptfoo 评估 {#running-promptfoo-evaluation}

Promptfoo 是一款开源 LLM 评估工具包，可自动测试多种配置下的提示。本指南中，我们设置了一个 Promptfoo 评估，用于测试三种方法（Simple、RAG、RAG w/ CoT）。仓库中提交的配置和 `data/results.csv` 是使用 `claude-haiku-4-5` 在五种温度设置下运行并记录的；当前模型不再接受 `temperature` 参数，因此如需在 Claude Haiku 5.5 上重新运行，请删除 `temperature` 行并改为比较不同模型。

**运行评估：**

1. 切换到评估目录：`cd ./evaluation`
2. 按照 `./evaluation/README.md` 中的设置说明操作
3. 运行评估，然后返回此处分析下方结果

结果将展示每种提示变体在完整测试集上的表现，揭示仅通过 Notebook 测试可能不易发现的规律。

```python
import json

import pandas as pd

promptfoo_results = pd.read_csv("./data/results.csv")
examples_columns = promptfoo_results.columns[2:]

number_of_providers = 5
number_of_prompts = 3

prompts = ["Simple", "RAG", "RAG w/ CoT"]

columns = ["label", "text"] + [
    json.loads(examples_columns[prompt * number_of_providers + provider])["provider"]
    + " Prompt: "
    + str(prompts[prompt])
    for prompt in range(number_of_prompts)
    for provider in range(number_of_providers)
]

promptfoo_results.columns = columns

result = (
    promptfoo_results.iloc[:, 2:].astype(str).apply(lambda x: x.str.count("PASS")).sum()
    / len(promptfoo_results)
    * 100
).sort_values(ascending=False)

print(result)
```


## 使用 Promptfoo 进行系统化评估 {#systematic-evaluation-with-promptfoo}

以上结果展示了大规模系统化提示评估的优势。Notebook 让我们能够在开发期间快速迭代，而 [Promptfoo](https://www.promptfoo.dev/) 则帮助我们从多个维度严格测试提示：

### 测试内容 {#what-we-tested}

使用 Promptfoo，我们评估了三种提示方法（Simple、RAG、RAG w/ CoT），并进行了以下测试：
- **多种温度设置**（0.0、0.2、0.4、0.6、0.8），使用 `claude-haiku-4-5` 记录：测试确定性分类（T=0.0）是否优于带有少量随机性的输出。当前模型不接受 `temperature` 参数，因此该维度仅适用于上述记录的运行。
- **相同的测试集**（68 个示例）：确保所有配置之间的比较公平
- **自动通过/失败检查**：自动将每项预测与真实标签进行比较

### 主要发现 {#key-findings}

Promptfoo 的结果证实了我们在 Notebook 中的发现，同时揭示了更多信息：

1. **温度对 CoT 的影响很小**：RAG w/ CoT 在 T=0.0、0.2 和 0.8 时的准确率始终为 95.59%，这表明无论采样随机性如何，思维链推理都能稳定输出结果

2. **RAG 对温度变化具有稳健性**：在大多数温度设置下，RAG 的表现都很强（89–94%），其中 T=0.0 的表现最佳（94.12%）

3. **简单提示对温度不敏感**：无论温度如何，简单分类器的准确率都在 70% 左右，证实在没有 RAG 或 CoT 的情况下，模型主要依赖类别定义

4. **生产环境建议**：使用 RAG w/ CoT（本次记录运行中的准确率为 95.59%）以获得最佳准确率；对于当前模型，保留默认采样设置即可

如需自行运行这些评估，请参阅 `./evaluation/README.md` 中的设置说明。
