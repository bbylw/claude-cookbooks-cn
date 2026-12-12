---
title: '检索增强生成'
description: 'Claude 擅长处理各种任务，但在回答与你独特业务背景相关的问题时可能会遇到困难。这正是检索增强生成（RAG）大显身手的地方。RAG 使 Claude 能够利用你的内部知识库或客户支持文档，显著增强其回答特定领域问题的能力。企业正越来越多地构建 RAG 应用，以改进客户支持、基于公司内部文档的问答、财务与法律分析等工…'
lastUpdated: 2024-07-02
sidebar:
  order: 4
---

Claude 擅长处理各种任务，但在回答与你独特业务背景相关的问题时可能会遇到困难。这正是检索增强生成（RAG）大显身手的地方。RAG 使 Claude 能够利用你的内部知识库或客户支持文档，显著增强其回答特定领域问题的能力。企业正越来越多地构建 RAG 应用，以改进客户支持、基于公司内部文档的问答、财务与法律分析等工作流程。

在本指南中，我们将演示如何使用 Claude 文档作为知识库，构建并优化 RAG 系统。我们将带你了解：

1) 使用内存向量数据库和来自 [Voyage AI](https://www.voyageai.com/) 的嵌入，搭建基本的 RAG 系统。

2) 构建可靠的评估套件。我们将超越基于“感觉”的评估，展示如何分别衡量检索流程和端到端性能。

3) 实现高级技术来改进 RAG，包括摘要索引和使用 Claude 进行重新排序。

通过一系列有针对性的改进，与基本 RAG 流水线相比，我们在以下指标上取得了显著的性能提升（稍后我们会解释这些指标的*含义*）。这些数字来自一次记录下来的运行，其中使用 Claude 3 Haiku 生成答案，并使用 Claude 3.5 Sonnet 作为评判模型，因此在当前模型上重新运行时，绝对数值可能会有所不同。

- 平均精确率：0.43 --> 0.44
- 平均召回率：0.66 --> 0.69
- 平均 F1 分数：0.52 --> 0.54
- 平均平均倒数排名（MRR）：0.74 --> 0.87
- 端到端准确率：71% --> 81%

#### 注意： {#note}

本教程中的评估旨在模拟生产环境中的评估系统，请注意，运行这些评估可能需要一些时间。另外，如果完整运行评估，根据你的使用层级，可能会遇到[速率限制](https://docs.claude.com/en/api/rate-limits)。如果你想节省令牌用量，可以考虑跳过完整的端到端评估。

## 目录 {#table-of-contents}

1) 设置

2) 第 1 级 - 基础 RAG

3) 构建评估系统

4) 第 2 级 - 摘要索引

5) 第 3 级 - 摘要索引与重新排序

## 设置 {#setup}

我们需要几个库，包括：

1) `anthropic` - 用于与 Claude 交互

2) `voyageai` - 用于生成高质量嵌入

3) `pandas`、`numpy`、`matplotlib` 和 `scikit-learn` - 用于数据处理和可视化


你还需要 [Anthropic](https://www.anthropic.com/) 和 [Voyage AI](https://www.voyageai.com/) 的 API 密钥。

```python
## setup
%pip install anthropic
%pip install voyageai
%pip install pandas
%pip install numpy
%pip install matplotlib
%pip install seaborn
%pip install -U scikit-learn
```


```python
import os

os.environ["VOYAGE_API_KEY"] = "VOYAGE KEY HERE"
os.environ["ANTHROPIC_API_KEY"] = "ANTHROPIC KEY HERE"
```


```python
import os

import anthropic

client = anthropic.Anthropic(
    # This is the default and can be omitted
    api_key=os.getenv("ANTHROPIC_API_KEY"),
)


def get_text(response):
    """Concatenate the text blocks of a response.

    Current models may return a leading thinking block, so don't index content[0].
    """
    return "".join(block.text for block in response.content if block.type == "text")
```


### 初始化向量数据库类 {#initialize-a-vector-db-class}

在本例中，我们使用内存向量数据库；但在生产应用中，你可能会想使用托管解决方案。 

```python
import json
import os
import pickle

import numpy as np
import voyageai


class VectorDB:
    def __init__(self, name, api_key=None):
        if api_key is None:
            api_key = os.getenv("VOYAGE_API_KEY")
        self.client = voyageai.Client(api_key=api_key)
        self.name = name
        self.embeddings = []
        self.metadata = []
        self.query_cache = {}
        self.db_path = f"./data/{name}/vector_db.pkl"

    def load_data(self, data):
        if self.embeddings and self.metadata:
            print("Vector database is already loaded. Skipping data loading.")
            return
        if os.path.exists(self.db_path):
            print("Loading vector database from disk.")
            self.load_db()
            return

        texts = [f"Heading: {item['chunk_heading']}\n\n Chunk Text:{item['text']}" for item in data]
        self._embed_and_store(texts, data)
        self.save_db()
        print("Vector database loaded and saved.")

    def _embed_and_store(self, texts, data):
        batch_size = 128
        result = [
            self.client.embed(texts[i : i + batch_size], model="voyage-2").embeddings
            for i in range(0, len(texts), batch_size)
        ]
        self.embeddings = [embedding for batch in result for embedding in batch]
        self.metadata = data

    def search(self, query, k=5, similarity_threshold=0.75):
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


## 第 1 级 - 基础 RAG {#level-1---basic-rag}

首先，我们将采用最基本的方法搭建 RAG 流水线。这种方法在业界通常被称为“朴素 RAG”。基本的 RAG 流水线包含以下 3 个步骤：

1) 按标题对文档分块，每个块仅包含对应子标题下的内容

2) 对每个文档进行嵌入

3) 使用余弦相似度检索文档，以回答查询

```python
import json
import logging
import re
from collections.abc import Callable
from typing import Any

import matplotlib.pyplot as plt
from tqdm import tqdm

# Load the evaluation dataset
with open("evaluation/docs_evaluation_dataset.json") as f:
    eval_data = json.load(f)

# Load the Claude Documentation
with open("data/anthropic_docs.json") as f:
    anthropic_docs = json.load(f)

# Initialize the VectorDB
db = VectorDB("anthropic_docs")
db.load_data(anthropic_docs)


def retrieve_base(query, db):
    results = db.search(query, k=3)
    context = ""
    for result in results:
        chunk = result["metadata"]
        context += f"\n{chunk['text']}\n"
    return results, context


def answer_query_base(query, db):
    documents, context = retrieve_base(query, db)
    prompt = f"""
    You have been tasked with helping us to answer the following query:
    <query>
    {query}
    </query>
    You have access to the following documents which are meant to provide context as you answer the query:
    <documents>
    {context}
    </documents>
    Please remain faithful to the underlying context, and only deviate from it if you are 100% sure that you know the answer already.
    Answer the question now, and avoid providing preamble such as 'Here is the answer', etc
    """
    response = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=2500,
        messages=[{"role": "user", "content": prompt}],
    )
    return get_text(response)
```


## 评估设置 {#eval-setup}

评估 RAG 应用时，分别评估检索系统和端到端系统的性能至关重要。

我们通过合成方式生成了一个包含 100 个样本的评估数据集，其中包括：

- 一个问题
- 文档中与该问题相关的文本块。这些是我们期望系统在收到问题时检索到的内容
- 该问题的正确答案。

这是一个相对有挑战性的数据集。我们的一些问题需要综合多个文本块的信息才能正确作答，因此系统必须能够一次加载多个文本块。你可以打开 `evaluation/docs_evaluation_dataset.json` 查看数据集。

运行下一个单元格，预览数据集。

```python
# previewing our eval dataset
import json


def preview_json(file_path, num_items=3):
    try:
        with open(file_path) as file:
            data = json.load(file)

        if isinstance(data, list):
            preview_data = data[:num_items]
        elif isinstance(data, dict):
            preview_data = dict(list(data.items())[:num_items])
        else:
            print(f"Unexpected data type: {type(data)}. Cannot preview.")
            return

        print(f"Preview of the first {num_items} items from {file_path}:")
        print(json.dumps(preview_data, indent=2))
        print(f"\nTotal number of items: {len(data)}")

    except FileNotFoundError:
        print(f"File not found: {file_path}")
    except json.JSONDecodeError:
        print(f"Invalid JSON in file: {file_path}")
    except Exception as e:
        print(f"An error occurred: {str(e)}")


preview_json("evaluation/docs_evaluation_dataset.json")
```


## 指标定义 {#metric-definitions}

我们将根据 5 个关键指标评估系统：精确率、召回率、F1 分数、平均倒数排名（MRR）和端到端准确率。

## 检索指标： {#retrieval-metrics}

### 精确率 {#precision}

精确率表示检索到的文本块中实际相关内容所占的比例。它回答了这样一个问题：“我们检索到的文本块中，有多少是正确的？”

要点：

- 精确率高说明系统效率高，误报较少。
- 精确率低则说明检索到了许多不相关的文本块。
- 我们的系统每次查询至少检索 3 个文本块，这可能会影响精确率得分。

公式：
$$
\text{Precision} = \frac{\text{True Positives}}{\text{Total Retrieved}} = \frac{|\text{Retrieved} \cap \text{Correct}|}{|\text{Retrieved}|}
$$

### 召回率 {#recall}

召回率衡量检索系统的完整性。它回答了这样一个问题：“所有正确的文本块中，我们成功检索到了多少？”

要点：

- 召回率高说明必要信息得到了全面覆盖。
- 召回率低则说明遗漏了重要文本块。
- 召回率对于确保 LLM 能够访问所有必要信息至关重要。

公式：
$$
\text{Recall} = \frac{\text{True Positives}}{\text{Total Correct}} = \frac{|\text{Retrieved} \cap \text{Correct}|}{|\text{Correct}|}
$$

### F1 分数 {#f1-score}

F1 分数综合衡量精确率和召回率。当你需要用单一指标评估系统性能时，它尤其有用，特别是在类别分布不均衡的情况下。

要点：

- F1 分数范围为 0 到 1，1 表示精确率和召回率都达到完美水平。
- 它是精确率和召回率的调和平均数，数值会偏向两者中较低的一项。
- 适用于误报和漏报都很重要的场景。

公式：
$$
\text{F1 Score} = 2 \times \frac{\text{Precision} \times \text{Recall}}{\text{Precision} + \text{Recall}}
$$

如何解读 F1 分数：

- F1 分数为 1.0 表示精确率和召回率都达到完美水平。
- F1 分数为 0.0 表示性能最差。
- 通常，F1 分数越高，整体性能越好。

### 平衡精确率、召回率和 F1 分数： {#balancing-precision-recall-and-f1-score}

- 精确率与召回率之间往往需要权衡。
- 我们的系统设置了最小检索文本块数量，因此更偏重召回率而非精确率。
- 最佳平衡取决于具体用例。
- 在许多 RAG 系统中，通常优先考虑较高的召回率，因为 LLM 可以在生成过程中筛除不太相关的信息。

### 平均倒数排名（MRR）@k {#mean-reciprocal-rank-mrr-k}

MRR 衡量系统对相关信息排序的效果。它可以帮助我们了解：如果用户从检索结果顶部开始查找，需要多久才能找到所需内容。

要点：

- MRR 范围为 0 到 1，1 表示完美（正确答案始终排在第一位）。
- 它仅考虑每个查询中第一个正确结果的排名。
- MRR 越高，表示相关信息的排序效果越好。

公式：
$$
\text{MRR} = \frac{1}{|Q|} \sum_{i=1}^{|Q|} \frac{1}{\text{rank}_i}
$$

其中：

- |Q| 是查询总数
- rank_i 是第 i 个查询中第一个相关项的位置

## 端到端指标： {#end-to-end-metrics}

### 端到端准确率 {#end-to-end-accuracy}

我们使用 LLM-as-judge（Claude Sonnet 5.5），根据问题和标准答案评估生成的答案是否正确。

公式：
$$
\text{End to End Accuracy} = \frac{\text{Number of Correct Answers}}{\text{Total Number of Questions}}
$$

该指标评估从检索到答案生成的整个流水线。

## 定义指标计算函数 {#defining-our-metric-calculation-functions}

```python
def calculate_mrr(retrieved_links: list[str], correct_links: set[str]) -> float:
    for i, link in enumerate(retrieved_links, 1):
        if link in correct_links:
            return 1 / i
    return 0


def evaluate_retrieval(
    retrieval_function: Callable, evaluation_data: list[dict[str, Any]], db: Any
) -> tuple[float, float, float, float, list[float], list[float], list[float]]:
    precisions = []
    recalls = []
    mrrs = []

    for i, item in enumerate(tqdm(evaluation_data, desc="Evaluating Retrieval")):
        try:
            retrieved_chunks, _ = retrieval_function(item["question"], db)
            retrieved_links = [
                chunk["metadata"].get("chunk_link", chunk["metadata"].get("url", ""))
                for chunk in retrieved_chunks
            ]
        except Exception as e:
            logging.error(f"Error in retrieval function: {e}")
            continue

        correct_links = set(item["correct_chunks"])

        true_positives = len(set(retrieved_links) & correct_links)
        precision = true_positives / len(retrieved_links) if retrieved_links else 0
        recall = true_positives / len(correct_links) if correct_links else 0
        mrr = calculate_mrr(retrieved_links, correct_links)

        precisions.append(precision)
        recalls.append(recall)
        mrrs.append(mrr)

        if (i + 1) % 10 == 0:
            print(
                f"Processed {i + 1}/{len(evaluation_data)} items. Current Avg Precision: {sum(precisions) / len(precisions):.4f}, Avg Recall: {sum(recalls) / len(recalls):.4f}, Avg MRR: {sum(mrrs) / len(mrrs):.4f}"
            )

    avg_precision = sum(precisions) / len(precisions) if precisions else 0
    avg_recall = sum(recalls) / len(recalls) if recalls else 0
    avg_mrr = sum(mrrs) / len(mrrs) if mrrs else 0
    f1 = (
        2 * (avg_precision * avg_recall) / (avg_precision + avg_recall)
        if (avg_precision + avg_recall) > 0
        else 0
    )

    return avg_precision, avg_recall, avg_mrr, f1, precisions, recalls, mrrs


def evaluate_end_to_end(answer_query_function, db, eval_data):
    correct_answers = 0
    results = []
    total_questions = len(eval_data)

    for i, item in enumerate(tqdm(eval_data, desc="Evaluating End-to-End")):
        query = item["question"]
        correct_answer = item["correct_answer"]
        generated_answer = answer_query_function(query, db)

        prompt = f"""
        You are an AI assistant tasked with evaluating the correctness of answers to questions about Anthropic's documentation.

        Question: {query}

        Correct Answer: {correct_answer}

        Generated Answer: {generated_answer}

        Is the Generated Answer correct based on the Correct Answer? You should pay attention to the substance of the answer, and ignore minute details that may differ.

        Small differences or changes in wording don't matter. If the generated answer and correct answer are saying essentially the same thing then that generated answer should be marked correct.

        However, if there is any critical piece of information which is missing from the generated answer in comparison to the correct answer, then we should mark this as incorrect.

        Finally, if there are any direct contradictions between the correect answer and generated answer, we should deem the generated answer to be incorrect.

        Respond in the following XML format:
        <evaluation>
        <content>
        <explanation>Your explanation here</explanation>
        <is_correct>true/false</is_correct>
        </content>
        </evaluation>
        """

        try:
            response = client.messages.create(
                model="claude-sonnet-5-5",
                max_tokens=1500,
                messages=[{"role": "user", "content": prompt}],
                stop_sequences=["</evaluation>"],
            )

            response_text = get_text(response)
            print(response_text)
            # Pull <is_correct> out directly; the reply may include the opening
            # <evaluation> tag or a short preamble, so don't rely on a fixed root element.
            match = re.search(r"<is_correct>(.*?)</is_correct>", response_text, re.DOTALL)
            if match is None:
                raise ValueError("no <is_correct> tag in judge response")
            is_correct = match.group(1).strip().lower() == "true"

            if is_correct:
                correct_answers += 1
            results.append(is_correct)

            logging.info(f"Question {i + 1}/{total_questions}: {query}")
            logging.info(f"Correct: {is_correct}")
            logging.info("---")

        except ValueError as e:
            logging.error(f"Response parsing error: {e}")
            is_correct = "true" in response_text.lower()
            results.append(is_correct)
        except Exception as e:
            logging.error(f"Unexpected error: {e}")
            results.append(False)

        if (i + 1) % 10 == 0:
            current_accuracy = correct_answers / (i + 1)
            print(
                f"Processed {i + 1}/{total_questions} questions. Current Accuracy: {current_accuracy:.4f}"
            )
        # time.sleep(2)
    accuracy = correct_answers / total_questions
    return accuracy, results
```


## 用于绘制性能图表的辅助函数 {#helper-function-to-plot-performance}

```python
import json
import os

import matplotlib.pyplot as plt
import seaborn as sns


def plot_performance(results_folder="evaluation/json_results", include_methods=None, colors=None):
    # Set default colors
    default_colors = ["skyblue", "lightgreen", "salmon"]
    if colors is None:
        colors = default_colors

    # Load JSON files
    results = []
    for filename in os.listdir(results_folder):
        if filename.endswith(".json"):
            file_path = os.path.join(results_folder, filename)
            with open(file_path) as f:
                try:
                    data = json.load(f)
                    if "name" not in data:
                        print(f"Warning: {filename} does not contain a 'name' field. Skipping.")
                        continue
                    if include_methods is None or data["name"] in include_methods:
                        results.append(data)
                except json.JSONDecodeError:
                    print(f"Warning: {filename} is not a valid JSON file. Skipping.")

    if not results:
        print("No JSON files found with matching 'name' fields.")
        return

    # Validate data
    required_metrics = [
        "average_precision",
        "average_recall",
        "average_f1",
        "average_mrr",
        "end_to_end_accuracy",
    ]
    for result in results.copy():
        if not all(metric in result for metric in required_metrics):
            print(f"Warning: {result['name']} is missing some required metrics. Skipping.")
            results.remove(result)

    if not results:
        print("No valid results remaining after validation.")
        return

    # Sort results based on end-to-end accuracy
    results.sort(key=lambda x: x["end_to_end_accuracy"])

    # Prepare data for plotting
    methods = [result["name"] for result in results]
    metrics = required_metrics

    # Set up the plot
    plt.figure(figsize=(14, 6))
    sns.set_style("whitegrid")

    x = range(len(metrics))
    width = 0.8 / len(results)

    # Create color palette
    num_methods = len(methods)
    color_palette = colors[:num_methods] + sns.color_palette("husl", num_methods - len(colors))

    # Plot bars for each method
    for i, (result, color) in enumerate(zip(results, color_palette, strict=False)):
        values = [result[metric] for metric in metrics]
        offset = (i - len(results) / 2 + 0.5) * width
        bars = plt.bar([xi + offset for xi in x], values, width, label=result["name"], color=color)

        # Add value labels on the bars
        for bar in bars:
            height = bar.get_height()
            plt.text(
                bar.get_x() + bar.get_width() / 2.0,
                height,
                f"{height:.2f}",
                ha="center",
                va="bottom",
                fontsize=8,
            )

    # Customize the plot
    plt.xlabel("Metrics", fontsize=12)
    plt.ylabel("Values", fontsize=12)
    plt.title("RAG Performance Metrics (Sorted by End-to-End Accuracy)", fontsize=16)
    plt.xticks(x, metrics, rotation=45, ha="right")
    plt.legend(title="Methods", bbox_to_anchor=(1.05, 1), loc="upper left")
    plt.ylim(0, 1)

    plt.tight_layout()
    plt.show()
```


## 评估基准情况 {#evaluating-our-base-case}

```python
import pandas as pd

avg_precision, avg_recall, avg_mrr, f1, precisions, recalls, mrrs = evaluate_retrieval(
    retrieve_base, eval_data, db
)
e2e_accuracy, e2e_results = evaluate_end_to_end(answer_query_base, db, eval_data)

# Create a DataFrame
df = pd.DataFrame(
    {
        "question": [item["question"] for item in eval_data],
        "retrieval_precision": precisions,
        "retrieval_recall": recalls,
        "retrieval_mrr": mrrs,
        "e2e_correct": e2e_results,
    }
)

# Save to CSV
df.to_csv("evaluation/csvs/evaluation_results_detailed.csv", index=False)
print("Detailed results saved to evaluation/csvs/evaluation_results_one.csv")

# Print the results
print(f"Average Precision: {avg_precision:.4f}")
print(f"Average Recall: {avg_recall:.4f}")
print(f"Average MRR: {avg_mrr:.4f}")
print(f"Average F1: {f1:.4f}")
print(f"End-to-End Accuracy: {e2e_accuracy:.4f}")

# Save the results to a file
with open("evaluation/json_results/evaluation_results_one.json", "w") as f:
    json.dump(
        {
            "name": "Basic RAG",
            "average_precision": avg_precision,
            "average_recall": avg_recall,
            "average_f1": f1,
            "average_mrr": avg_mrr,
            "end_to_end_accuracy": e2e_accuracy,
        },
        f,
        indent=2,
    )

print(
    "Evaluation complete. Results saved to evaluation_results_one.json, evaluation_results_one.csv"
)
```


```python
# let's visualize our performance
plot_performance("evaluation/json_results", ["Basic RAG"], colors=["skyblue"])
```


## 第 2 级：通过文档摘要增强检索 {#level-2-document-summarization-for-enhanced-retrieval}

在本节中，我们将通过加入文档摘要来改进检索系统。我们不会直接对文档中的文本块进行嵌入，而是为每个文本块生成简洁摘要，并在嵌入过程中同时使用摘要和原始内容。

此方法旨在更有效地捕捉每个文档文本块的核心内容，从而有望提升检索性能。

此过程的关键步骤：

1. 加载原始文档文本块。
2. 使用 Claude 为每个文本块生成 2-3 句话的摘要。
3. 将每个文本块的原始内容和摘要一并存储到新的 json 文件中：`data/anthropic_summary_indexed_docs.json`

这种摘要增强方法旨在为嵌入和检索阶段提供更多上下文，从而有望提升系统理解用户查询并匹配最相关文档的能力。

## 生成摘要并存储 {#generating-the-summaries-and-storing-them}

```python
import json

from tqdm import tqdm


def generate_summaries(input_file, output_file):
    # Load the original documents
    with open(input_file) as f:
        docs = json.load(f)

    # Prepare the context about the overall knowledge base
    knowledge_base_context = "This is documentation for Anthropic's, a frontier AI lab building Claude, an LLM that excels at a variety of general purpose tasks. These docs contain model details and documentation on Anthropic's APIs."

    summarized_docs = []

    for doc in tqdm(docs, desc="Generating summaries"):
        prompt = f"""
        You are tasked with creating a short summary of the following content from Anthropic's documentation.

        Context about the knowledge base:
        {knowledge_base_context}

        Content to summarize:
        Heading: {doc["chunk_heading"]}
        {doc["text"]}

        Please provide a brief summary of the above content in 2-3 sentences. The summary should capture the key points and be concise. We will be using it as a key part of our search pipeline when answering user queries about this content.

        Avoid using any preamble whatsoever in your response. Statements such as 'here is the summary' or 'the summary is as follows' are prohibited. You should get straight into the summary itself and be concise. Every word matters.
        """

        response = client.messages.create(
            model="claude-haiku-5-5",
            max_tokens=1024,
            messages=[{"role": "user", "content": prompt}],
        )

        summary = get_text(response).strip()

        summarized_doc = {
            "chunk_link": doc["chunk_link"],
            "chunk_heading": doc["chunk_heading"],
            "text": doc["text"],
            "summary": summary,
        }
        summarized_docs.append(summarized_doc)

    # Save the summarized documents to a new JSON file
    with open(output_file, "w") as f:
        json.dump(summarized_docs, f, indent=2)

    print(f"Summaries generated and saved to {output_file}")


# generate_summaries('data/anthropic_docs.json', 'data/anthropic_summary_indexed_docs.json')
```


## 创建摘要索引向量数据库 {#summary-indexed-vector-database-creation}

在这里，我们将创建一个新的向量数据库，其中包含经摘要增强的文档文本块。此方法将原文、文本块标题和新生成的摘要合并为一段文本，用于嵌入。

此过程的主要特点：

1. 使用 Voyage AI API 为组合文本（标题 + 摘要 + 原始内容）创建嵌入。
2. 将嵌入和完整元数据（包括摘要）存储在向量数据库中。
3. 实施缓存机制，提高重复查询时的效率。
4. 将数据库保存到磁盘，以便持久化存储并在后续会话中快速加载。

这种摘要索引方法旨在创建信息量更丰富的嵌入，从而有望实现更准确且与上下文更相关的文档检索。

```python
import json
import os
import pickle

import numpy as np
import voyageai


class SummaryIndexedVectorDB:
    def __init__(self, name, api_key=None):
        if api_key is None:
            api_key = os.getenv("VOYAGE_API_KEY")
        self.client = voyageai.Client(api_key=api_key)
        self.name = name
        self.embeddings = []
        self.metadata = []
        self.query_cache = {}
        self.db_path = f"./data/{name}/summary_indexed_vector_db.pkl"

    def load_data(self, data_file):
        # Check if the vector database is already loaded
        if self.embeddings and self.metadata:
            print("Vector database is already loaded. Skipping data loading.")
            return
        # Check if vector_db.pkl exists
        if os.path.exists(self.db_path):
            print("Loading vector database from disk.")
            self.load_db()
            return

        with open(data_file) as f:
            data = json.load(f)

        texts = [
            f"{item['chunk_heading']}\n\n{item['text']}\n\n{item['summary']}" for item in data
        ]  # Embed Chunk Heading + Text + Summary Together
        # Embed more than 128 documents with a for loop
        batch_size = 128
        result = [
            self.client.embed(texts[i : i + batch_size], model="voyage-2").embeddings
            for i in range(0, len(texts), batch_size)
        ]

        # Flatten the embeddings
        self.embeddings = [embedding for batch in result for embedding in batch]
        self.metadata = data  # Store the entire item as metadata
        self.save_db()
        # Save the vector database to disk
        print("Vector database loaded and saved.")

    def search(self, query, k=3, similarity_threshold=0.75):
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

        # Ensure the directory exists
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


## 使用摘要索引嵌入增强检索 {#enhanced-retrieval-using-summary-indexed-embeddings}

在本节中，我们将使用新的摘要索引向量数据库实现检索流程。此方法利用了我们创建的增强嵌入，其中结合了文档摘要和原始内容。

此更新版检索流程的主要特点：

1. 使用查询嵌入搜索向量数据库，检索相似度最高的前 k 个文档。
2. 对于每个检索到的文档，将文本块标题、摘要和全文纳入提供给 LLM 的上下文。
3. 然后使用丰富后的上下文生成对用户查询的回答。

通过在嵌入和检索阶段都加入摘要，我们希望为 LLM 提供更全面、更聚焦的上下文。这有望带来更准确、更相关的回答，因为 LLM 可以同时获取每个相关文档文本块的简要概览（摘要）和详细信息（全文）。

```python
def retrieve_level_two(query, db):
    results = db.search(query, k=3)
    context = ""
    for result in results:
        chunk = result["metadata"]
        context += f"\n <document> \n {chunk['chunk_heading']}\n\nText\n {chunk['text']} \n\nSummary: \n {chunk['summary']} \n </document> \n"  # show model all 3 items
    return results, context


def answer_query_level_two(query, db):
    documents, context = retrieve_base(query, db)
    prompt = f"""
    You have been tasked with helping us to answer the following query:
    <query>
    {query}
    </query>
    You have access to the following documents which are meant to provide context as you answer the query:
    <documents>
    {context}
    </documents>
    Please remain faithful to the underlying context, and only deviate from it if you are 100% sure that you know the answer already.
    Answer the question now, and avoid providing preamble such as 'Here is the answer', etc
    """
    response = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=2500,
        messages=[{"role": "user", "content": prompt}],
    )
    return get_text(response)
```


```python
# Initialize the SummaryIndexedVectorDB
level_two_db = SummaryIndexedVectorDB("anthropic_docs_v2")
level_two_db.load_data("data/anthropic_summary_indexed_docs.json")

import pandas as pd

# Run the evaluations
avg_precision, avg_recall, avg_mrr, f1, precisions, recalls, mrrs = evaluate_retrieval(
    retrieve_level_two, eval_data, level_two_db
)
e2e_accuracy, e2e_results = evaluate_end_to_end(answer_query_level_two, level_two_db, eval_data)

# Create a DataFrame
df = pd.DataFrame(
    {
        "question": [item["question"] for item in eval_data],
        "retrieval_precision": precisions,
        "retrieval_recall": recalls,
        "retrieval_mrr": mrrs,
        "e2e_correct": e2e_results,
    }
)

# Save to CSV
df.to_csv("evaluation/csvs/evaluation_results_detailed_level_two.csv", index=False)
print("Detailed results saved to evaluation_results_detailed.csv")

# Print the results
print(f"Average Precision: {avg_precision:.4f}")
print(f"Average Recall: {avg_recall:.4f}")
print(f"Average MRR: {avg_mrr:.4f}")
print(f"Average F1: {f1:.4f}")
print(f"End-to-End Accuracy: {e2e_accuracy:.4f}")

# Save the results to a file
with open("evaluation/json_results/evaluation_results_level_two.json", "w") as f:
    json.dump(
        {
            "name": "Summary Indexing",
            "average_precision": avg_precision,
            "average_recall": avg_recall,
            "average_f1": f1,
            "average_mrr": avg_mrr,
            "end_to_end_accuracy": e2e_accuracy,
        },
        f,
        indent=2,
    )

print(
    "Evaluation complete. Results saved to evaluation_results_level_two.json, evaluation_results_detailed_level_two.csv"
)
```


## 将此方法与基础 RAG 进行评估比较 {#evaluating-this-method-vs-basic-rag}

```python
# visualizing our performance
plot_performance("evaluation/json_results", ["Basic RAG", "Summary Indexing"])
```


## 第 3 级 - 使用 Claude 重新排序 {#level-3---re-ranking-with-claude}

在对检索系统进行的最后一项改进中，我们加入了重新排序步骤，进一步提升检索文档的相关性。此方法利用 Claude 的能力，更好地理解查询和检索文档的上下文及细微差别。

`rerank_results` 函数使用 Claude 重新评估并调整初次检索到的文档顺序：

1. 向 Claude 提供查询和所有检索文档的摘要。
2. 要求 Claude 选择相关性最高的文档并为其排序。
3. 解析 Claude 的回复，获取重新排序后的文档索引。
4. 在发生错误或结果不足时启用回退机制。
5. 最后，为重新排序后的结果分配递减的相关性分数。

`retrieve_advanced` 函数实现了新的检索流水线：

1. 首先从向量数据库中检索超过所需数量的文档（默认 20 个，可通过 `initial_k` 配置）。
2. 然后使用 `rerank_results` 函数，从这批较大的文档中筛选出相关性最高的文档（默认 3 个，可通过 `k` 配置）。
3. 最后，根据这些重新排序后的文档生成新的上下文字符串。

此过程先广泛检索，再借助 AI 聚焦于最相关的信息。通过结合基于向量的检索和 LLM 重新排序，此方法旨在为用户查询提供更准确且更符合上下文的回答。

在记录下来的运行中（由 Claude 3 Haiku 生成答案，并由 Claude 3.5 Sonnet 进行评判），我们的评估显示出显著改进：

- 准确率从上一系统的 78% 提升至 85%。
- 通过使用重新排序器减少呈现给 LLM 的文档数量，精确率得到了提升。
- 通过要求 Claude 按相关性为文档排序，MRR（平均倒数排名）可能也有所提升。

这些改进展现了在检索流程中引入 AI 驱动的重新排序技术的有效性。

```python
def rerank_results(query: str, results: list[dict], k: int = 5) -> list[dict]:
    # Prepare the summaries with their indices
    summaries = []
    print(len(results))

    for i, result in enumerate(results):
        summary = f"[{i}] Document Summary: {result['metadata']['summary']}"
        summaries.append(summary)
    joined_summaries = "\n\n".join(summaries)

    prompt = f"""
    Query: {query}
    You are about to be given a group of documents, each preceded by its index number in square brackets. Your task is to select the only {k} most relevant documents from the list to help us answer the query.

    <documents>
    {joined_summaries}
    </documents>

    Output only the indices of {k} most relevant documents in order of relevance, separated by commas, enclosed in XML tags here:
    <relevant_indices>put the numbers of your indices here, seeparted by commas</relevant_indices>
    """
    try:
        response = client.messages.create(
            model="claude-haiku-5-5",
            max_tokens=1024,
            messages=[{"role": "user", "content": prompt}],
            stop_sequences=["</relevant_indices>"],
        )

        # The reply is "<relevant_indices>1, 4, 7" (the stop sequence trims the closing tag);
        # keep only what follows the opening tag.
        response_text = get_text(response).strip()
        indices_str = response_text.split("<relevant_indices>")[-1].strip()
        relevant_indices = []
        for idx in indices_str.split(","):
            try:
                relevant_indices.append(int(idx.strip()))
            except ValueError:
                continue  # Skip invalid indices
        print(indices_str)
        print(relevant_indices)
        # If we didn't get enough valid indices, fall back to the top k by original order
        if len(relevant_indices) == 0:
            relevant_indices = list(range(min(k, len(results))))

        # Ensure we don't have out-of-range indices
        relevant_indices = [idx for idx in relevant_indices if idx < len(results)]

        # Return the reranked results
        reranked_results = [results[idx] for idx in relevant_indices[:k]]
        # Assign descending relevance scores
        for i, result in enumerate(reranked_results):
            result["relevance_score"] = (
                100 - i
            )  # Highest score is 100, decreasing by 1 for each rank

        return reranked_results

    except Exception as e:
        print(f"An error occurred during reranking: {str(e)}")
        # Fall back to returning the top k results without reranking
        return results[:k]


def retrieve_advanced(
    query: str, db: SummaryIndexedVectorDB, k: int = 3, initial_k: int = 20
) -> tuple[list[dict], str]:
    # Step 1: Get initial results
    initial_results = db.search(query, k=initial_k)

    # Step 2: Re-rank results
    reranked_results = rerank_results(query, initial_results, k=k)

    # Step 3: Generate new context string from re-ranked results
    new_context = ""
    for result in reranked_results:
        chunk = result["metadata"]
        new_context += (
            f"\n <document> \n {chunk['chunk_heading']}\n\n{chunk['text']} \n </document> \n"
        )

    return reranked_results, new_context


# The answer_query_advanced function remains unchanged
def answer_query_advanced(query: str, db: SummaryIndexedVectorDB):
    documents, context = retrieve_advanced(query, db)
    prompt = f"""
    You have been tasked with helping us to answer the following query:
    <query>
    {query}
    </query>
    You have access to the following documents which are meant to provide context as you answer the query:
    <documents>
    {context}
    </documents>
    Please remain faithful to the underlying context, and only deviate from it if you are 100% sure that you know the answer already.
    Answer the question now, and avoid providing preamble such as 'Here is the answer', etc
    """
    response = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=2500,
        messages=[{"role": "user", "content": prompt}],
    )
    return get_text(response)
```


## 评估 {#evaluation}

```python
# Initialize the SummaryIndexedVectorDB
level_three_db = SummaryIndexedVectorDB("anthropic_docs_v3")
level_three_db.load_data("data/anthropic_summary_indexed_docs.json")

import pandas as pd

# Run the evaluations
avg_precision, avg_recall, avg_mrr, f1, precisions, recalls, mrrs = evaluate_retrieval(
    retrieve_advanced, eval_data, level_three_db
)
e2e_accuracy, e2e_results = evaluate_end_to_end(answer_query_advanced, level_two_db, eval_data)

# Create a DataFrame
df = pd.DataFrame(
    {
        "question": [item["question"] for item in eval_data],
        "retrieval_precision": precisions,
        "retrieval_recall": recalls,
        "retrieval_mrr": mrrs,
        "e2e_correct": e2e_results,
    }
)

# Save to CSV
df.to_csv("evaluation/csvs/evaluation_results_detailed_level_three.csv", index=False)
print("Detailed results saved to evaluation_results_detailed_level_three.csv")

# Plot the results
# Print the results
print(f"Average Precision: {avg_precision:.4f}")
print(f"Average Recall: {avg_recall:.4f}")
print(f"Average F1: {f1:.4f}")
print(f"Average Mean Reciprocal Rank: {avg_mrr:4f}")
print(f"End-to-End Accuracy: {e2e_accuracy:.4f}")

# Save the results to a file
with open("evaluation/json_results/evaluation_results_level_three.json", "w") as f:
    json.dump(
        {
            "name": "Summary Indexing + Re-Ranking",
            "average_precision": avg_precision,
            "average_recall": avg_recall,
            "average_f1": f1,
            "average_mrr": avg_mrr,
            "end_to_end_accuracy": e2e_accuracy,
        },
        f,
        indent=2,
    )

print(
    "Evaluation complete. Results saved to evaluation_results_level_three.json, evaluation_results_detailed_level_three.csv, and evaluation_results_level_three.png"
)
```


```python
# visualizing our performance
plot_performance(
    "evaluation/json_results",
    ["Basic RAG", "Summary Indexing", "Summary Indexing + Re-Ranking"],
    colors=["skyblue", "lightgreen", "salmon"],
)
```


## 评估 - 使用 Promptfoo 深入分析 {#evaluation---going-deeper-with-promptfoo}

本指南展示了在提示工程过程中通过实证方法衡量提示性能的重要性。你可以在此处进一步了解我们的提示工程实证方法。使用 Jupyter Notebook 是开始提示工程的好方法，但随着数据集增大、提示数量增多，使用能够随你一同扩展的工具就变得非常重要。

在本指南的本节中，我们将介绍如何使用 Promptfoo 这一开源 LLM 评估工具包。首先进入 ./evaluation 目录，并查看 ./evaluation/README.md。

Promptfoo 可以轻松构建自动化测试套件，用于比较不同模型、超参数选项和提示之间的表现。

例如，你可以运行下面的单元格，查看各个提供商在所有测试用例上的平均表现。已检入的 `data/end_to_end_results.json` 是一次记录下来的运行结果，其中比较了 Claude 3 Haiku（“Haiku: T-0.0”）和 Claude 3.5 Sonnet（“3.5 Sonnet: T-0.0”）。重新运行 promptfoo 评估会覆盖该文件，并写入 `promptfooconfig_end_to_end.yaml` 中模型对应的结果。

```python
import json

import numpy as np
import pandas as pd

# Load the JSON file
with open("data/end_to_end_results.json") as f:
    data = json.load(f)

# Extract the results
results = data["results"]["results"]

# Create a DataFrame
df = pd.DataFrame(results)

# Extract provider, prompt, and score information
df["provider"] = df["provider"].apply(lambda x: x["label"] if isinstance(x, dict) else x)
df["prompt"] = df["prompt"].apply(lambda x: x["label"] if isinstance(x, dict) else x)


# Function to safely extract scores
def extract_score(x):
    if isinstance(x, dict) and "score" in x:
        return x["score"] * 100  # Convert to percentage
    return np.nan


df["score"] = df["gradingResult"].apply(extract_score)

# Group by provider and prompt, then calculate mean scores
result = df.groupby(["provider", "prompt"])["score"].mean().unstack()

# Fill NaN values with 0
result = result.fillna(0)

# Calculate the average score across all prompts for each provider
result["Average"] = result.mean(axis=1)

# Sort the result by the average score
result = result.sort_values(by="Average", ascending=False)

# Round the results to 2 decimal places
result = result.round(2)
# Calculate overall statistics
overall_average = result["Average"].mean()
overall_std = result["Average"].std()
best_provider = result["Average"].idxmax()
worst_provider = result["Average"].idxmin()

print("\nOverall Statistics:")
print(f"Best Performing Provider: {best_provider} ({result.loc[best_provider, 'Average']:.2f}%)")
print(f"Worst Performing Provider: {worst_provider} ({result.loc[worst_provider, 'Average']:.2f}%)")
```
