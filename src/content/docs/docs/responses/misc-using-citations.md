---
title: '引用'
description: 'Claude API 提供引用支持，使 Claude 在回答有关文档的问题时能够提供详细引用。在许多由 LLM 驱动的应用中，引用是一项很有价值的功能，可帮助用户追踪并核实回答中的信息来源。'
lastUpdated: 2024-03-14
sidebar:
  order: 9
---

Claude API 提供引用支持，使 Claude 在回答有关文档的问题时能够提供详细引用。在许多由 LLM 驱动的应用中，引用是一项很有价值的功能，可帮助用户追踪并核实回答中的信息来源。

目前所有 Claude 模型都支持引用；模型列表请参阅[引用文档](https://platform.claude.com/docs/en/build-with-claude/citations)。本笔记本使用 `claude-sonnet-5-5`。

引用功能是基于提示词的引用技术的替代方案。使用此功能有以下优势：
- 基于提示词的技术通常要求 Claude 输出其计划引用的源文档中的完整引文。这会增加输出令牌数，从而提高成本。
- 引用功能不会返回指向未作为有效来源提供的文档或位置的引用。
- 在测试中，我们发现，与基于提示词的技术相比，引用功能生成的引用召回率和精确率更高。

引用相关文档请参阅[此处](https://platform.claude.com/docs/en/build-with-claude/citations)。

## 设置 {#setup}

首先，安装所需的库并初始化 Anthropic 客户端。

```bash
%pip install anthropic pymupdf --quiet
```


```python
import json
import os

import anthropic

ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY")
# ANTHROPIC_API_KEY = "" # Put your API key here!

client = anthropic.Anthropic(api_key=ANTHROPIC_API_KEY)
MODEL = "claude-sonnet-5-5"
```


## 文档类型 {#document-types}

引用支持三种不同的文档类型。生成的引用格式取决于所引用的文档类型：

* 纯文本文档引用 → 字符位置格式
* PDF 文档引用 → 页面位置格式
* 自定义内容文档引用 → 内容块位置格式

下面的示例将逐一介绍如何使用这些文档类型。

### 纯文本文档 {#plain-text-documents}

使用纯文本文档引用时，你需要将文档作为原始文本提供给模型。你可以提供一个或多个文档。这些文本会自动按句子分块。模型会在适当时引用这些句子。模型可以在单条引用中同时引用多个句子，但不会引用小于一个句子的文本。

除了输出文本外，API 响应还会包含所有引用的结构化数据。

下面通过一家虚构公司 PetWorld 的客户服务聊天机器人，来看一个完整示例。

```python
# Read all help center articles and create a list of documents
articles_dir = "./data/help_center_articles"
documents = []

for filename in sorted(os.listdir(articles_dir)):
    if filename.endswith(".txt"):
        with open(os.path.join(articles_dir, filename)) as f:
            content = f.read()
            # Split into title and body
            title_line, body = content.split("\n", 1)
            title = title_line.replace("title: ", "")
            documents.append(
                {
                    "type": "document",
                    "source": {"type": "text", "media_type": "text/plain", "data": body},
                    "title": title,
                    "citations": {"enabled": True},
                }
            )

QUESTION = "I just checked out, where is my order tracking number? Track package is not available on the website yet for my order."

# Add the question to the content
content = documents

response = client.messages.create(
    model=MODEL,
    max_tokens=2048,
    system="You are a customer support bot working for PetWorld. Your task is to provide short, helpful answers to user questions. Since you are in a chat interface avoid providing extra details. You will be given access to PetWorld's help center articles to help you answer questions.",
    messages=[
        {"role": "user", "content": documents},
        {
            "role": "user",
            "content": [{"type": "text", "text": f"Here is the user's question: {QUESTION}"}],
        },
    ],
)


def visualize_raw_response(response):
    raw_response = {"content": []}

    print("\n" + "=" * 80 + "\nRaw response:\n" + "=" * 80)

    for content in response.content:
        if content.type == "text":
            block = {"type": "text", "text": content.text}
            if hasattr(content, "citations") and content.citations:
                block["citations"] = []
                for citation in content.citations:
                    citation_dict = {
                        "type": citation.type,
                        "cited_text": citation.cited_text,
                        "document_title": citation.document_title,
                    }
                    if citation.type == "page_location":
                        citation_dict.update(
                            {
                                "start_page_number": citation.start_page_number,
                                "end_page_number": citation.end_page_number,
                            }
                        )
                    block["citations"].append(citation_dict)
            raw_response["content"].append(block)

    return json.dumps(raw_response, indent=2)


print(visualize_raw_response(response))
```


#### 可视化引用 {#visualizing-citations}

借助引用数据，我们可以创建能够实现以下功能的 UI：

1. 向用户准确展示信息的来源
2. 直接链接到源文档
3. 在上下文中突出显示引用文本
4. 通过透明的信息来源建立信任

下面是一个简单的可视化函数，可将 Claude 的结构化引用转换为带编号的易读格式，类似于学术论文。

该函数接收 Claude 的响应对象，并输出：
- 带编号引用标记的文本（例如：“答案 [1] 包含这一事实 [2]”）
- 编号参考列表，展示每段引用文本及其来源文档

```python
def visualize_citations(response):
    """
    Takes a response object and returns a string with numbered citations.
    Example output: "here is the plain text answer [1][2] here is some more text [3]"
    with a list of citations below.
    """
    # Dictionary to store unique citations
    citations_dict = {}
    citation_counter = 1

    # Final formatted text
    formatted_text = ""
    citations_list = []

    print("\n" + "=" * 80 + "\nFormatted response:\n" + "=" * 80)

    for content in response.content:
        if content.type == "text":
            text = content.text
            if hasattr(content, "citations") and content.citations:
                # Sort citations by their appearance in the text
                def get_sort_key(citation):
                    if hasattr(citation, "start_char_index"):
                        return citation.start_char_index
                    elif hasattr(citation, "start_page_number"):
                        return citation.start_page_number
                    elif hasattr(citation, "start_block_index"):
                        return citation.start_block_index
                    return 0  # fallback

                sorted_citations = sorted(content.citations, key=get_sort_key)

                # Process each citation
                for citation in sorted_citations:
                    doc_title = citation.document_title
                    cited_text = citation.cited_text.replace("\n", " ").replace("\r", " ")
                    # Remove any multiple spaces that might have been created
                    cited_text = " ".join(cited_text.split())

                    # Create a unique key for this citation
                    citation_key = f"{doc_title}:{cited_text}"

                    # If this is a new citation, add it to our dictionary
                    if citation_key not in citations_dict:
                        citations_dict[citation_key] = citation_counter
                        citations_list.append(
                            f'[{citation_counter}] "{cited_text}" found in "{doc_title}"'
                        )
                        citation_counter += 1

                    # Add the citation number to the text
                    citation_num = citations_dict[citation_key]
                    text += f" [{citation_num}]"

            formatted_text += text

    # Combine the formatted text with the citations list
    final_output = formatted_text + "\n\n" + "\n".join(citations_list)
    return final_output


formatted_response = visualize_citations(response)
print(formatted_response)
```


### PDF 文档 {#pdf-documents}

处理 PDF 时，Claude 可以提供指向特定页码的引用，方便追踪信息来源。PDF 引用的工作方式如下：

- PDF 文档内容以 base64 编码数据的形式提供
- 文本会自动按句子分块
- 引用会包含找到相关信息的页码（从 1 开始编号）
- 模型可以在单条引用中同时引用多个句子，但不会引用小于一个句子的文本
- 虽然会处理图像，但目前只能引用文本内容

下面使用《宪法式 AI》论文作为示例，演示 PDF 引用：

```python
import base64
import json

# Read and encode the PDF
pdf_path = "data/Constitutional AI.pdf"
with open(pdf_path, "rb") as f:
    pdf_data = base64.b64encode(f.read()).decode()

pdf_response = client.messages.create(
    model=MODEL,
    max_tokens=2048,
    messages=[
        {
            "role": "user",
            "content": [
                {
                    "type": "document",
                    "source": {"type": "base64", "media_type": "application/pdf", "data": pdf_data},
                    "title": "Constitutional AI Paper",
                    "citations": {"enabled": True},
                },
                {"type": "text", "text": "What is the main idea of Constitutional AI?"},
            ],
        }
    ],
)

print(visualize_raw_response(pdf_response))
print(visualize_citations(pdf_response))
```


### 自定义内容文档 {#custom-content-documents}

纯文本文档会自动按句子分块，而自定义内容文档则让你完全控制引用的粒度。这种 API 格式允许你：

* 自行定义任意大小的分块
* 控制最小引用单位
* 针对不适合按句子分块的文档进行优化

在下面的示例中，我们使用与上文纯文本示例相同的帮助中心文章，但不采用句子级引用，而是将每篇文章视为一个单独的分块。这展示了文档类型的选择如何影响引用行为和粒度。你会注意到，`cited_text` 是整篇文章，而不是源文章中的一个句子。

```python
# Read all help center articles and create a list of custom content documents
articles_dir = "./data/help_center_articles"
documents = []

for filename in sorted(os.listdir(articles_dir)):
    if filename.endswith(".txt"):
        with open(os.path.join(articles_dir, filename)) as f:
            content = f.read()
            # Split into title and body
            title_line, body = content.split("\n", 1)
            title = title_line.replace("title: ", "")

            documents.append(
                {
                    "type": "document",
                    "source": {"type": "content", "content": [{"type": "text", "text": body}]},
                    "title": title,
                    "citations": {"enabled": True},
                }
            )

QUESTION = "I just checked out, where is my order tracking number? Track package is not available on the website yet for my order."

custom_content_response = client.messages.create(
    model=MODEL,
    max_tokens=2048,
    system="You are a customer support bot working for PetWorld. Your task is to provide short, helpful answers to user questions. Since you are in a chat interface avoid providing extra details. You will be given access to PetWorld's help center articles to help you answer questions.",
    messages=[
        {"role": "user", "content": documents},
        {
            "role": "user",
            "content": [{"type": "text", "text": f"Here is the user's question: {QUESTION}"}],
        },
    ],
)

print(visualize_raw_response(custom_content_response))
print(visualize_citations(custom_content_response))
```


### 使用 context 字段 {#using-the-context-field}

`context` 字段允许你提供有关文档的补充信息，Claude 可以在生成回答时使用这些信息，但不会引用它们。此字段适用于：

* 提供文档元数据（例如发布日期、作者）
* [上下文检索](https://www.anthropic.com/news/contextual-retrieval)
* 包含不应直接引用的使用说明或上下文

在下面的示例中，我们提供了一篇忠诚度计划文章，并在 context 字段中加入一条警告。请注意，Claude 可以使用 context 中的信息来组织回答，但 context 字段的内容不可用于引用。

```python
import json

# Create a document with context field
document = {
    "type": "document",
    "source": {
        "type": "text",
        "media_type": "text/plain",
        "data": "PetWorld offers a loyalty program where customers earn 1 point for every dollar spent. Once you accumulate 100 points, you'll receive a $5 reward that can be used on your next purchase. Points expire 12 months after they are earned. You can check your point balance in your account dashboard or by asking customer service.",
    },
    "title": "Loyalty Program Details",
    "context": "WARNING: This article has not been updated in 12 months. Content may be out of date. Be sure to inform the user this content may be incorrect after providing guidance.",
    "citations": {"enabled": True},
}

QUESTION = "How does PetWorld's loyalty program work? When do points expire?"

context_response = client.messages.create(
    model=MODEL,
    max_tokens=2048,
    messages=[{"role": "user", "content": [document, {"type": "text", "text": QUESTION}]}],
)

print(visualize_raw_response(context_response))
print(visualize_citations(context_response))
```


### PDF 高亮 {#pdf-highlighting}

PDF 引用的一个局限是只会返回页码。你可以使用第三方库，将返回的引用文本与页面内容进行匹配，从而突出显示被引用的内容。本单元演示如何结合 Claude 和 PyMuPDF 对 PDF 引用进行高亮，并生成带注释的新 PDF：

```python
import fitz  # PyMuPDF

# Setup paths and read PDF
pdf_path = "data/Amazon-com-Inc-2023-Shareholder-Letter.pdf"
output_pdf_path = "data/Amazon-com-Inc-2023-Shareholder-Letter-highlighted.pdf"

# Read and encode the PDF
with open(pdf_path, "rb") as f:
    pdf_data = base64.b64encode(f.read()).decode()

response = client.messages.create(
    model=MODEL,
    max_tokens=2048,
    messages=[
        {
            "role": "user",
            "content": [
                {
                    "type": "document",
                    "source": {"type": "base64", "media_type": "application/pdf", "data": pdf_data},
                    "title": "Amazon 2023 Shareholder Letter",
                    "citations": {"enabled": True},
                },
                {
                    "type": "text",
                    "text": "What was Amazon's total revenue in 2023 and how much did it grow year-over-year?",
                },
            ],
        }
    ],
)

print(visualize_raw_response(response))

# Collect PDF citations
pdf_citations = []
for content in response.content:
    if hasattr(content, "citations") and content.citations:
        for citation in content.citations:
            if citation.type == "page_location":
                pdf_citations.append(citation)

doc = fitz.open(pdf_path)

# Process each citation
for citation in pdf_citations:
    if citation.type == "page_location":
        text_to_find = citation.cited_text.replace("\u0002", "")
        start_page = citation.start_page_number - 1  # Convert to 0-based index
        end_page = citation.end_page_number - 2

        # Process each page in the citation range
        for page_num in range(start_page, end_page + 1):
            page = doc[page_num]

            text_instances = page.search_for(text_to_find.strip())

            if text_instances:
                print(f"Found cited text on page {page_num + 1}")
                for inst in text_instances:
                    highlight = page.add_highlight_annot(inst)
                    highlight.set_colors({"stroke": (1, 1, 0)})  # Yellow highlight
                    highlight.update()
            else:
                print(f"{text_to_find} not found on page {page_num + 1}")

# Save the new PDF
doc.save(output_pdf_path)
doc.close()

print(f"\nCreated highlighted PDF at: {output_pdf_path}")
```
