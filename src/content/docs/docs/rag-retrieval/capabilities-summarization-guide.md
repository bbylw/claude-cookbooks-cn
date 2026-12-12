---
title: '使用 Claude 进行摘要'
description: '摘要是自然语言处理中的一项关键任务，旨在将大量文本浓缩为更短、更易于消化的形式，同时保留关键信息。在当今信息丰富的世界中，快速从长篇文档中提取并综合要点的能力，在各行各业和各种应用场景中都极具价值。'
lastUpdated: 2024-08-07
sidebar:
  order: 5
---

## 简介 {#introduction}

摘要是自然语言处理中的一项关键任务，旨在将大量文本浓缩为更短、更易于消化的形式，同时保留关键信息。在当今信息丰富的世界中，快速从长篇文档中提取并综合要点的能力，在各行各业和各种应用场景中都极具价值。

本指南重点介绍如何利用 Claude 的能力进行摘要，尤其关注法律文档。法律文档往往篇幅很长，读起来也很枯燥，尤其是在包含大量细则和法律术语时。我们将探讨如何有效地概括此类文档、如何评估摘要质量，以及如何系统地提升摘要效果。

我们将涵盖以下关键内容：
- 撰写有效的摘要提示词
- 从文档中提取特定元数据
- 处理超出常见令牌限制的长文档
- 使用自动化方法评估摘要质量（例如 ROUGE 分数和 [Promptfoo](https://www.promptfoo.dev/) 自定义方法）
- 通过迭代提升摘要效果
- 优化摘要工作流程的一般性总结建议

读完本指南后，你将全面了解如何使用 Claude 实施和改进摘要任务，并掌握一套可应用于自身特定用例的方法框架。

开始之前，值得先谈谈本指南中的评估。评估摘要质量向来是一项颇具挑战的工作。与许多其他自然语言处理任务不同，摘要评估往往缺乏明确、客观的衡量指标。这个过程可能非常主观，因为不同读者看重摘要的不同方面。ROUGE 分数等传统实证方法虽然有用，但在捕捉连贯性、事实准确性和相关性等细微方面时存在局限。此外，所谓“最佳”摘要也可能因具体用例、目标受众和所需细节程度而异。尽管存在这些挑战，本指南仍会探讨几种不同的方法，将自动化指标、正则表达式和任务特定标准结合起来加以应用。本指南认为，最有效的方法往往是根据手头的具体摘要任务，灵活组合并量身定制多种技术。

## 目录 {#table-of-contents}

1. [环境设置](#setup)
2. [数据准备](#data-preparation)
3. [基础摘要](#basic-summarization)
4. [多示例基础摘要](#multi-shot-basic-summarization)
5. [高级技巧](#advanced-techniques)
    - [引导式摘要](#guided-summarization)
    - [领域特定的引导式摘要](#domain-specific-guided-summarization)
    - [元摘要](#including-the-context-of-the-entire-document-meta-summarization)
6. [摘要索引文档：高级 RAG 方法](#summary-indexed-documents-an-advanced-rag-approach)
    - [摘要 RAG 的最佳实践](#best-practices-for-summarization-rag)
7. [评估](#evaluations)
8. [迭代改进](#iterative-improvement)
9. [结论与最佳实践](#conclusion-and-best-practices)

## 环境设置 {#setup}

完成本指南需要安装以下软件包：
- anthropic
- pypdf
- pandas
- matplotlib
- sklearn
- numpy
- rouge-score
- nltk
- seaborn
- [promptfoo](https://www.promptfoo.dev/)（用于评估）

你还需要一个 Claude API 密钥。

首先，安装所需的软件包并设置环境：

```python
# install packages
%pip install anthropic pypdf pandas matplotlib numpy rouge-score nltk seaborn --quiet
```


```python
import re

import anthropic
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import seaborn as sns

# Set up Anthropic client
# You can set up a .env file with your API key to keep it private, and import it like so:
# from dotenv import load_dotenv
# load_dotenv()

# or add your key directly
api_key = "ANTHROPIC_API_KEY"  # Replace ANTHROPIC_API_KEY with your actual API key
client = anthropic.Anthropic(api_key=api_key)


def get_text(response):
    """Concatenate the text blocks of a response.

    Current models may return a leading thinking block, so don't index content[0].
    Raises if there is no text at all (e.g. the whole max_tokens budget went to thinking).
    """
    text_blocks = [block.text for block in response.content if block.type == "text"]
    if not text_blocks:
        raise ValueError(
            f"No text block in response (stop_reason={response.stop_reason}); "
            "if stop_reason is 'max_tokens', raise max_tokens."
        )
    return "".join(text_blocks)


print("Setup complete!")
```


## 数据准备 {#data-preparation}

开始概括文档之前，需要先准备数据。这包括从 PDF 中提取文本、清理文本，并确保文本已准备好输入语言模型。在本演示中，我们使用了来自 sec.gov 网站的[公开转租协议](https://www.sec.gov/Archives/edgar/data/1045425/000119312507044370/dex1032.htm)。

如果你有想要测试的 PDF，可以将其导入此目录，然后修改下面的文件路径。**如果你只想通过复制粘贴来使用一段文本，请跳过此步骤，并定义 `text = <text blob>`**。

下面是一组用于处理这一流程的函数：

```python
import re

import pypdf

pdf_path = "data/Sample Sublease Agreement.pdf"


def extract_text_from_pdf(pdf_path):
    with open(pdf_path, "rb") as file:
        reader = pypdf.PdfReader(file)
        text = ""
        for page in reader.pages:
            text += page.extract_text() + "\n"
    return text


def clean_text(text):
    # Remove extra whitespace
    text = re.sub(r"\s+", " ", text)
    # Remove page numbers
    text = re.sub(r"\n\s*\d+\s*\n", "\n", text)
    return text.strip()


def prepare_for_llm(text, max_tokens=180000):
    # Truncate text to fit within token limit (approximate)
    return text[: max_tokens * 4]  # Assuming average of 4 characters per token


def get_llm_text(path):
    extracted_text = extract_text_from_pdf(path)
    cleaned_text = clean_text(extracted_text)
    llm_ready_text = prepare_for_llm(cleaned_text)
    return llm_ready_text


# You can now use get_llm_text in your LLM prompt
text = get_llm_text(pdf_path)
print(text[:500])
```


通过这套设置，我们可以轻松处理 PDF 文档，并为摘要做好准备。下一节中，我们将从基础摘要方法开始，再逐步扩展到更高级的技巧。

## 基础摘要 {#basic-summarization}

先用 Claude 编写一个简单的摘要函数。这是一次简单尝试：使用 Claude 概括上述文档中的文本。随着本指南的深入，我们会逐步改进这种方法。

需要注意的是，虽然这看起来可能很基础，但我们实际上已经在使用 Claude 的一些重要功能。其中值得一提的是 XML 标签和停止序列的用法。提示词要求 Claude 将输出放在 `<summary></summary>` 标签中，这样我们就可以去掉开头 `<summary>` 标签之前的所有内容；而停止序列 `</summary>` 则会指示 Claude 在摘要完成后立即停止生成。我们将在本指南中继续使用这种模式。

```python
def basic_summarize(text, max_tokens=8192):
    # Prompt the model to summarize the text
    prompt = f"""Summarize the following text in bullet points. Focus on the main ideas and key details:
    {text}

    Wrap your entire summary in <summary></summary> tags.
    """

    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=max_tokens,
        system="You are a legal analyst known for highly accurate and detailed summaries of legal documents.",
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</summary>"],
    )

    # The reply is wrapped in <summary> tags (the stop sequence trims the closing one);
    # drop anything up to and including the opening tag.
    return get_text(response).split("<summary>", 1)[-1].strip()
```


```python
basic_response = basic_summarize(text, max_tokens=8192)

print(basic_response)
```


这种基础方法可以生成简单的摘要，但可能无法涵盖法律或金融文档所需的所有细微之处。你也会注意到，重新运行上面的单元格时，输出并没有统一、规范的格式。相反，我们得到的只是文档的基础摘要，没有太多结构化输出可供解析。这使得内容更难阅读，也更难以信任（我们怎么知道它没有遗漏什么？），因而也更难用于实际场景。

看看能否通过调整提示词，让摘要结构更清晰。

## 多示例基础摘要 {#multi-shot-basic-summarization}

能够如此快速地概括大型文档已经很不错了，但我们还可以做得更好。在继续探索更高级的技巧之前，先尝试在提示词中加入几个示例，看看能否改进输出，并使输出更有条理。

需要注意的是，这里我们并没有真正改变请求的格式，只是额外添加了两项内容：

1. 我们告诉模型“不要添加开场白”。在约束模型只输出我们需要的答案时，这通常很有用，可以避免它以你使用过 Claude 时可能熟悉的对话式开场白起头。在提示词中没有使用其他“指令”时（本指南后面会这样做），这一点尤其重要。
2. 我们附加了 3 个文档摘要示例。这称为少样本或多示例学习，有助于模型理解我们想要的结果。

看看输出有什么变化：

```python
# We import from our data directory to save space in our notebook
from data.multiple_subleases import document1, document2, document3, sample1, sample2, sample3


def basic_summarize_multishot(text, max_tokens=8192):
    # Prompt the model to summarize the text
    prompt = f"""Summarize the following text in bullet points. Focus on the main ideas and key details:
        {text}

    Do not preamble. Wrap your entire summary in <summary></summary> tags.

    Use these examples for guidance in summarizing:

    <example1>
        <original1>
            {document1}
        </original1>

        <summary1>
            {sample1}
        </summary1>
    </example1>

    <example2>
        <original2>
            {document2}
        </original2>

        <summary2>
            {sample2}
        </summary2>
    </example2>

    <example3>
        <original3>
            {document3}
        </original3>

        <summary3>
            {sample3}
        </summary3>
    </example3>
    """

    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=max_tokens,
        system="You are a legal analyst known for highly accurate and detailed summaries of legal documents.",
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</summary>"],
    )

    # The reply is wrapped in <summary> tags (the stop sequence trims the closing one);
    # drop anything up to and including the opening tag.
    return get_text(response).split("<summary>", 1)[-1].strip()
```


```python
basic_multishot_response = basic_summarize_multishot(text, max_tokens=8192)

print(basic_multishot_response)
```


如果查看我们提供的示例，你会发现上面的输出格式与示例相同（可前往 `data/<any of the .txt files>` 查看）。这很有意思——我们并没有明确告诉 Claude 要遵循示例格式，但它似乎还是领会了。这体现了少样本学习的强大之处，也展示了 Claude 如何从少数示例中归纳规律，并将其应用于新的输入。

## 高级摘要技巧 {#advanced-techniques}

### 引导式摘要 {#guided-summarization}

引导式摘要是指明确规定模型在摘要任务中应遵循的框架。我们可以通过提示词来完成这一切：调整提示词细节，引导 Claude 生成更详细或更简洁的内容、使用更多或更少的技术术语，或者对当前上下文提供更宏观或更深入的总结。对于法律文档，我们可以引导摘要重点关注特定方面。

需要注意的是，我们很可能也可以通过示例（如上所述）实现下面展示的相同格式输出！

```python
def guided_legal_summary(text, max_tokens=8192):
    # Prompt the model to summarize the text
    prompt = f"""Summarize the following legal document. Focus on these key aspects:

    1. Parties involved
    2. Main subject matter
    3. Key terms and conditions
    4. Important dates or deadlines
    5. Any unusual or notable clauses

    Provide the summary in bullet points under each category. Wrap your entire summary in <summary></summary> tags.

    Document text:
    {text}

    """

    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=max_tokens,
        system="You are a legal analyst known for highly accurate and detailed summaries of legal documents.",
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</summary>"],
    )

    # The reply is wrapped in <summary> tags (the stop sequence trims the closing one);
    # drop anything up to and including the opening tag.
    return get_text(response).split("<summary>", 1)[-1].strip()
```


```python
# Example usage
legal_summary = guided_legal_summary(text)
print(legal_summary)
```


这样无疑更容易从文档中提取最相关的部分，并理解具体条款和重要约定所产生的影响。

### 领域特定的引导式摘要 {#domain-specific-guided-summarization}

上面的引导式摘要提示词可以用于任何类型的文档，但如果根据特定文档类型进行定制，效果还会更好。例如，如果我们知道处理的是一份转租协议，就可以引导模型重点关注该类文档中最相关的法律条款和概念。当我们使用 Claude 处理特定用例，并且明确知道需要提取哪些最相关的信息时，这种做法尤其有用。

下面举例说明如何修改引导式摘要函数，使其适用于转租协议。请注意，我们还会将 `model` 作为额外参数添加到函数中，以便根据任务更轻松地选择不同的摘要模型：

```python
def guided_sublease_summary(text, model="claude-sonnet-5-5", max_tokens=8192):
    # Prompt the model to summarize the sublease agreement
    prompt = f"""Summarize the following sublease agreement. Focus on these key aspects:

    1. Parties involved (sublessor, sublessee, original lessor)
    2. Property details (address, description, permitted use)
    3. Term and rent (start date, end date, monthly rent, security deposit)
    4. Responsibilities (utilities, maintenance, repairs)
    5. Consent and notices (landlord's consent, notice requirements)
    6. Special provisions (furniture, parking, subletting restrictions)

    Provide the summary in bullet points nested within the XML header for each section. For example:

    <parties involved>
    - Sublessor: [Name]
    // Add more details as needed
    </parties involved>

    If any information is not explicitly stated in the document, note it as "Not specified". Do not preamble. Wrap your entire summary in <summary></summary> tags.

    Sublease agreement text:
    {text}

    """

    response = client.messages.create(
        model=model,
        max_tokens=max_tokens,
        system="You are a legal analyst specializing in real estate law, known for highly accurate and detailed summaries of sublease agreements.",
        messages=[{"role": "user", "content": prompt}],
        stop_sequences=["</summary>"],
    )

    # The reply is wrapped in <summary> tags (the stop sequence trims the closing one);
    # drop anything up to and including the opening tag.
    return get_text(response).split("<summary>", 1)[-1].strip()
```


```python
# Example usage
sublease_summary = guided_sublease_summary(text)
print(sublease_summary)
```


由于我们决定将摘要的每个部分都放在 XML 标签中，现在可以像下面这样分别解析每个部分（也可以使用 JSON 或其他任何格式）：

```python
import re


def parse_sections_regex(text):
    pattern = r"<(.*?)>(.*?)</\1>"
    matches = re.findall(pattern, text, re.DOTALL)

    parsed_sections = {}
    for tag, content in matches:
        items = [item.strip("- ").strip() for item in content.strip().split("\n") if item.strip()]
        parsed_sections[tag] = items

    return parsed_sections


# Parse the sections
parsed_sections = parse_sections_regex(sublease_summary)

# Check if parsing was successful
if isinstance(parsed_sections, dict) and "parties involved" in parsed_sections:
    print("Parties involved:")
    for item in parsed_sections["parties involved"]:
        print(f"- {item}")
else:
    print("Error: Parsing failed or 'parties involved' section not found.")
    print("Parsed result:", parsed_sections)
```


### 纳入多份文档的上下文（元摘要） {#including-the-context-of-the-entire-document-meta-summarization}

如果我们有许多与同一客户相关的文档，该怎么办？我们可以使用分块方法来处理。这种技术会将文档拆分成更小、易于管理的文本块，再分别处理每一块。随后，我们可以合并各文本块的摘要，生成涵盖整份文档的元摘要。当我们要概括大量文档，或者要概括一份篇幅特别长的文档时，这种方法尤其有用。

下面举例说明如何实现：

```python
from data.multiple_subleases import document1, document2, document3


def chunk_text(text, chunk_size=2000):
    return [text[i : i + chunk_size] for i in range(0, len(text), chunk_size)]


def summarize_long_document(text, max_tokens=8192):
    chunks = chunk_text(text)

    # Iterate over chunks and summarize each one
    # We use guided_legal_summary here, but you can use basic_summarize or any other summarization function
    # Note that we'll also use Haiku for the interim summaries, and Sonnet for the final summary
    chunk_summaries = [
        guided_sublease_summary(chunk, model="claude-haiku-5-5", max_tokens=max_tokens)
        for chunk in chunks
    ]

    final_summary_prompt = f"""

    You are looking at the chunked summaries of multiple documents that are all related. Combine the following summaries of the document from different truthful sources into a coherent overall summary:

    {"".join(chunk_summaries)}

    1. Parties involved (sublessor, sublessee, original lessor)
    2. Property details (address, description, permitted use)
    3. Term and rent (start date, end date, monthly rent, security deposit)
    4. Responsibilities (utilities, maintenance, repairs)
    5. Consent and notices (landlord's consent, notice requirements)
    6. Special provisions (furniture, parking, subletting restrictions)

    Provide the summary in bullet points nested within the XML header for each section. For example:

    <parties involved>
    - Sublessor: [Name]
    // Add more details as needed
    </parties involved>

    If any information is not explicitly stated in the document, note it as "Not specified". Wrap your entire summary in <summary></summary> tags.

    Summary:
    """

    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=max_tokens,
        system="You are a legal expert that summarizes notes on one document.",
        messages=[{"role": "user", "content": final_summary_prompt}],
        stop_sequences=["</summary>"],
    )

    # The reply is wrapped in <summary> tags (the stop sequence trims the closing one);
    # drop anything up to and including the opening tag.
    return get_text(response).split("<summary>", 1)[-1].strip()


# Example usage
# combine 3 documents (all related) together
text = document1 + document2 + document3
long_summary = summarize_long_document(text)
print(long_summary)
```


## 摘要索引文档：高级 RAG 方法 {#summary-indexed-documents-an-advanced-rag-approach}

摘要索引文档是一种高级的检索增强生成（RAG）方法，作用于文档层级。

与传统 RAG 技术相比，这种方法有多项优势，尤其适用于涉及大型文档或精确信息检索至关重要的场景。

#### 工作原理 {#how-it-works}

1. 文档摘要：为语料库中的每份文档生成简洁摘要（查询文本子集，并快速进行摘要）。
2. 优化上下文窗口：确保所有摘要都能放入语言模型的上下文窗口。
3. 相关性评分：请模型对每份摘要与当前查询的相关性进行排序。
4. 重新排序（可选）：应用重新排序技术，进一步筛选并压缩排名靠前的 K 个结果。
5. 回答当前查询。

这种方法有一些明显的优势：
- 文档排名效率更高，相较于传统 RAG 方法使用更少的上下文。
- 在特定任务上表现更优：优于其他 RAG 方法，并且总能将正确的文档排在首位。
- 优化信息检索：重新排序有助于压缩结果，确保向模型呈现最简洁、最相关的信息。

```python
class LegalSummaryIndexedDocuments:
    def __init__(self, client):
        self.client = client  # Claude client
        self.documents: list[dict[str, str]] = []  # List of docs to store
        self.summaries: list[str] = []

    def add_document(self, doc_id: str, content: str):
        # Adds a document to the index
        self.documents.append({"id": doc_id, "content": content})

    def generate_summaries(self):
        # Generates summaries for all documents in the index
        for doc in self.documents:
            summary = self._generate_legal_summary(doc["content"])
            self.summaries.append(summary)

    def _generate_legal_summary(self, content: str) -> str:
        # Note how we constrain the content to a maximum of 2000 words. We do this because we don't need that much information for the intial ranking.
        prompt = f"""
        Summarize the following sublease agreement. Focus on these key aspects:

        1. Parties involved (sublessor, sublessee, original lessor)
        2. Property details (address, description, permitted use)
        3. Term and rent (start date, end date, monthly rent, security deposit)
        4. Responsibilities (utilities, maintenance, repairs)
        5. Consent and notices (landlord's consent, notice requirements)
        6. Special provisions (furniture, parking, subletting restrictions)

        Provide the summary in bullet points nested within the XML header for each section. For example:

        <parties involved>
        - Sublessor: [Name]
        // Add more details as needed
        </parties involved>

        If any information is not explicitly stated in the document, note it as "Not specified". Wrap your entire summary in <summary></summary> tags.

        Sublease agreement text:
        {content[:2000]}...

        Summary:
        """

        response = client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=8192,
            messages=[{"role": "user", "content": prompt}],
            stop_sequences=["</summary>"],
        )
        # Drop anything up to and including the opening <summary> tag
        return get_text(response).split("<summary>", 1)[-1].strip()

    def rank_documents(self, query: str, top_k: int = 3) -> list[tuple[str, float]]:
        """
        Rank documents based on their relevance to the given query.
        We use Haiku here as a cheaper, faster model for ranking.
        """
        ranked_scores = []
        for summary in self.summaries:
            prompt = f"Legal document summary: {summary}\n\nLegal query: {query}\n\nRate the relevance of this legal document to the query on a scale of 0 to 10. Only output the numeric value:"

            response = client.messages.create(
                model="claude-haiku-5-5",
                max_tokens=1024,
                output_config={"effort": "low"},
                messages=[{"role": "user", "content": prompt}],
            )
            match = re.search(r"\d+(?:\.\d+)?", get_text(response))
            ranked_score = float(match.group()) if match else 0.0
            ranked_scores.append(ranked_score)

        ranked_indices = np.argsort(ranked_scores)[::-1][:top_k]
        return [(self.documents[i]["id"], ranked_scores[i]) for i in ranked_indices]

    def extract_relevant_clauses(self, doc_id: str, query: str) -> list[str]:
        """
        Extracts relevant clauses from a document based on a query.
        """
        doc_content = next(doc["content"] for doc in self.documents if doc["id"] == doc_id)

        prompt = f"""
        Given the following legal query and document content, extract the most relevant clauses or sections and write the answer to the query.
        Provide each relevant clause or section separately, preserving the original legal language:

        Legal query: {query}

        Document content: {doc_content}...

        Relevant clauses or sections (separated by '---'):"""

        response = client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=8192,
            messages=[{"role": "user", "content": prompt}],
        )

        clauses = re.split(r"\n\s*---\s*\n", get_text(response).strip())
        return [clause.strip() for clause in clauses if clause.strip()]
```


```python
from data.multiple_subleases import document1, document2, document3

lsid = LegalSummaryIndexedDocuments(client=client)

# Add documents
lsid.add_document("doc1", document1)
lsid.add_document("doc2", document2)
lsid.add_document("doc3", document3)

# Generate summaries - this would happen at ingestion
lsid.generate_summaries()

# Rank documents for a legal query
legal_query = "What contract is for the sublessor Apex Innovations, LLC?"
ranked_results = lsid.rank_documents(legal_query)

print("Initial ranking:", ranked_results)

# Extract relevant clauses from the top-ranked document
top_doc_id = ranked_results[0][0]
relevant_clauses = lsid.extract_relevant_clauses(top_doc_id, legal_query)

print("\nRelevant clauses from the top-ranked document:")
for i, clause in enumerate(relevant_clauses[1:], 1):
    print(f"Clause {i}: {clause}")
```


### 摘要 RAG 的最佳实践 {#best-practices-for-summarization-rag}

- 最佳摘要长度：尝试不同的摘要长度，找到简洁性与信息量之间的恰当平衡。
- 迭代重新排序：对于更精确的结果，可以考虑进行多轮重新排序，尤其是在文档集较大时。
- 缓存：为摘要和初步排名实现缓存机制，以提升重复查询时的性能。

摘要索引文档为 RAG 提供了一种强大的方法，尤其适用于涉及大型文档或精确信息检索至关重要的场景。通过利用文档摘要、对数概率评分和可选的重新排序，这种方法能够高效地检索相关信息，并将其呈现给语言模型。

## 评估 {#evaluations}

如本指南开篇所述，评估摘要质量并非易事。这是因为概括同一份文档的方式有很多种，而且不同摘要可能同样有效。根据具体用例，摘要的不同方面可能各有轻重。

你可以在[这里](https://docs.claude.com/en/docs/prompt-engineering)阅读更多关于我们提示工程实证方法的内容。使用 Jupyter Notebook 是开始提示工程的好方法，但随着数据集不断增大、提示词数量不断增加，利用能够随规模扩展的工具也很重要。

本节将介绍如何使用开源 LLM 评估工具包 [Promptfoo](https://www.promptfoo.dev/)。开始前，请前往 `./evaluation` 目录，并查看 `./evaluation/README.md`。

成功运行评估后，请回到这里查看结果。创建一些结果后，你也可以使用命令 `npx promptfoo@latest view` 以交互方式查看结果。

```python
import re

import matplotlib.pyplot as plt
import pandas as pd
import seaborn as sns

%matplotlib inline
plt.style.use("seaborn-v0_8")

# Load the data
df = pd.read_csv("data/results.csv")


# Function to extract PASS/FAIL and score
def extract_result(text):
    match = re.search(r"\[(PASS|FAIL)\]\s*\((\d+\.\d+)\)", str(text))
    if match:
        return match.group(1), float(match.group(2))
    return "UNKNOWN", 0.0


# Apply the extraction to relevant columns
for col in df.columns[2:]:
    df[f"{col}_result"], df[f"{col}_score"] = zip(*df[col].apply(extract_result), strict=False)

# Prepare data for grouped accuracy score
# These labels match the provider columns in the checked-in data/results.csv, which is a recorded
# run of Claude 3.5 Sonnet vs Claude 3 Haiku. If you re-run the promptfoo eval, change them to
# match the provider labels in evaluation/promptfooconfig.yaml ("Sonnet", "Haiku").
models = ["3.5 Sonnet", "3.0 Haiku"]
prompts = ["basic_summarize", "guided_legal_summary", "summarize_long_document"]

results = []
for model in models:
    for prompt in prompts:
        col = f"[{model}] prompts.py:{prompt}_result"
        if col in df.columns:
            pass_rate = (df[col] == "PASS").mean()
            results.append({"Model": model, "Prompt": prompt, "Pass Rate": pass_rate})

result_df = pd.DataFrame(results)

# 1. Grouped bar chart for accuracy scores
plt.figure(figsize=(12, 6))
result_pivot = result_df.pivot(index="Prompt", columns="Model", values="Pass Rate")
result_pivot.plot(kind="bar")
plt.title("Pass Rate by Model and Prompt")
plt.ylabel("Pass Rate")
plt.legend(title="Model")
plt.xticks(rotation=45, ha="right")
plt.tight_layout()
plt.show()

# 2. Box plot of scores
plt.figure(figsize=(8, 8))
score_cols = [col for col in df.columns if col.endswith("_score")]
score_data = df[score_cols].melt()
sns.boxplot(x="variable", y="value", data=score_data)
plt.title("Distribution of Scores")
plt.xticks(rotation=90)
plt.xlabel("Model and Prompt")
plt.ylabel("Score")
plt.tight_layout()
plt.show()

# Display summary statistics
summary_stats = df[[col for col in df.columns if col.endswith("_score")]].describe()
display(summary_stats)
```


查看记录并提交在 `data/results.csv` 中的运行结果（Claude 3.5 Sonnet 与 Claude 3 Haiku 的对比），表现最佳的是 3.5 Sonnet：在所有评估中通过率为 66%，45 项测试中仅有 3 项失败（对于某个提示词，只要有一项测试失败，就视为该提示词未通过）。这还只是开始——这里使用的全是虚构数据，来源要么是（a）由 Claude 生成，要么是（b）取自 SEC gov 网站。如果有真实数据，我们可以做得更好，因为我们会更了解自己正在处理的具体问题。

## 迭代改进 {#iterative-improvement}

进一步查看评估结果后，我们会发现仍有改进空间。这正是提示工程中“迭代”发挥作用的地方。以下是一些可以用来改进结果的步骤：

1. 分析 Promptfoo 结果，找出优势和不足——例如，我们的 contains 评估似乎经常失败。这可能是因为部分文档不包含 XML 标签中所要求的信息。如果要准确评估性能，我们应当改进这项评估（不过这只是一个示例！）。
2. 针对具体问题优化提示词（例如提高简洁性或完整性）——我们发现，多示例方法是一个非常不错的初步尝试。我们应该将它与一些高级技巧结合起来，进一步提升效果。
3. 针对长文档尝试不同的分块策略。
4. 调整 `max_tokens` 参数（当前 Claude 模型不支持 `temperature` 等采样参数）。
5. 实施后处理步骤，提升摘要质量。

## 结论与最佳实践 {#conclusion-and-best-practices}

本指南介绍了多种使用 Claude 概括文档的技巧，重点关注法律文档。打造完善的摘要系统和摘要评估框架是一门艺术：要取得成功，需要结合运用这些方法。正如开篇所述，摘要是一项非常主观的工作，但我们已经尽力探索可行的评估方法，并通过这些方法增强对评估结果的信心。也请始终记住，你并不是在将结果与 100% 的准确率进行比较，而是在与自己完成这项复杂任务时的表现作比较。正如本指南所示，Claude 的速度和效率能让你逐渐体会到这种系统化方法的真正价值，从而把时间投入到真正的决策工作中。

最后，我们整理了一些值得牢记的最佳实践：

1. 撰写清晰、具体的提示词。使用“不要添加开场白”等指令来约束输出。
2. 至少使用 2 个示例。
3. 对领域特定的文档使用引导式摘要。
4. 为长文档实施有效的高级策略。
5. 定期评估并改进你的方法。
6. 考虑 AI 生成摘要的伦理影响和局限性。
