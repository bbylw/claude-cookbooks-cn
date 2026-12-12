---
title: '使用 Haiku 作为子代理'
description: '在本教程中，我们将演示如何使用 Claude Haiku 5.5 子代理模型分析 Apple 2023 年财务业绩报告，从业绩公告 PDF 中提取相关信息。随后，我们将使用 Claude Opus 5.5 根据问题生成回答，并使用 matplotlib 创建图表作为辅助说明。'
lastUpdated: 2024-03-13
sidebar:
  order: 4
---

在本教程中，我们将演示如何使用 Claude Haiku 5.5 子代理模型分析 Apple 2023 年财务业绩报告，从业绩公告 PDF 中提取相关信息。随后，我们将使用 Claude Opus 5.5 根据问题生成回答，并使用 matplotlib 创建图表作为辅助说明。

## 步骤 1：设置环境 {#step-1-set-up-the-environment}
首先，安装所需的库并设置 Claude API 客户端。

```bash
%pip install anthropic IPython PyMuPDF matplotlib
```


```python
# Import the required libraries
import base64
import io
import os
from concurrent.futures import ThreadPoolExecutor

import fitz
import requests
from anthropic import Anthropic
from PIL import Image

# Set up the Claude API client
client = Anthropic()
MODEL_NAME = "claude-haiku-5-5"
```


## 步骤 2：收集文档并提出问题 {#step-2-gather-our-documents-and-ask-a-question}
在本示例中，我们将使用 Apple 2023 财年的所有财务报表，并询问该年度的净销售额。

```python
# List of Apple's earnings release PDF URLs
pdf_urls = [
    "https://www.apple.com/newsroom/pdfs/fy2023-q4/FY23_Q4_Consolidated_Financial_Statements.pdf",
    "https://www.apple.com/newsroom/pdfs/fy2023-q3/FY23_Q3_Consolidated_Financial_Statements.pdf",
    "https://www.apple.com/newsroom/pdfs/FY23_Q2_Consolidated_Financial_Statements.pdf",
    "https://www.apple.com/newsroom/pdfs/FY23_Q1_Consolidated_Financial_Statements.pdf",
]

# User's question
QUESTION = "How did Apple's net sales change quarter to quarter in the 2023 financial year and what were the key contributors to the changes?"
```


## 步骤 3：下载 PDF 并转换为图像 {#step-3-download-and-convert-pdfs-to-images}
接下来，我们将定义函数，用于下载业绩公告 PDF 并将其转换为 base64 编码的 PNG 图像。之所以要这样做，是因为这些 PDF 中包含大量表格，传统 PDF 解析器很难处理。将它们转换为图像后再传给 Haiku 会更简单。

```download_pdf``` 函数从给定 URL 下载 PDF 文件，并将其保存到指定文件夹。```pdf_to_base64_pngs``` 函数则将 PDF 转换为 base64 编码的 PNG 图像列表。

```python
## Function to download a PDF file from a URL and save it to a specified folder {#step-4-generate-a-specific-prompt-for-haiku-using-opus}
def download_pdf(url, folder):
    response = requests.get(url, timeout=60)
    if response.status_code == 200:
        file_name = os.path.join(folder, url.split("/")[-1])
        with open(file_name, "wb") as file:
            file.write(response.content)
        return file_name
    else:
        print(f"Failed to download PDF from {url}")
        return None


## Define the function to convert a PDF to a list of base64-encoded PNG images {#step-5-extract-information-from-pdfs}
def pdf_to_base64_pngs(pdf_path, quality=75, max_size=(1024, 1024)):
    # Open the PDF file
    doc = fitz.open(pdf_path)

    base64_encoded_pngs = []

    # Iterate through each page of the PDF
    for page_num in range(doc.page_count):
        # Load the page
        page = doc.load_page(page_num)

        # Render the page as a PNG image
        pix = page.get_pixmap(matrix=fitz.Matrix(300 / 72, 300 / 72))

        # Convert the pixmap to a PIL Image
        image = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)

        # Resize the image if it exceeds the maximum size
        if image.size[0] > max_size[0] or image.size[1] > max_size[1]:
            image.thumbnail(max_size, Image.Resampling.LANCZOS)

        # Convert the PIL Image to base64-encoded PNG
        image_data = io.BytesIO()
        image.save(image_data, format="PNG", optimize=True, quality=quality)
        image_data.seek(0)
        base64_encoded = base64.b64encode(image_data.getvalue()).decode("utf-8")
        base64_encoded_pngs.append(base64_encoded)

    # Close the PDF document
    doc.close()

    return base64_encoded_pngs


## Folder to save the downloaded PDFs {#step-6-pass-the-information-to-opus-to-generate-a-response}
folder = "../images/using_sub_agents"


## Create the directory if it doesn't exist {#step-7-extract-response-and-execute-matplotlib-code}
os.makedirs(folder, exist_ok=True)

## Download the PDFs concurrently
with ThreadPoolExecutor() as executor:
    pdf_paths = list(executor.map(download_pdf, pdf_urls, [folder] * len(pdf_urls)))

## Remove any None values (failed downloads) from pdf_paths
pdf_paths = [path for path in pdf_paths if path is not None]
```


我们使用 ThreadPoolExecutor 并发下载 PDF，并将文件路径存储在 pdf_paths 中。

```
## 步骤 4：使用 Opus 为 Haiku 生成具体提示
我们来使用 Opus 作为协调器，让它根据用户提出的问题，为每个 Haiku 子代理编写具体的提示。

```python
def generate_haiku_prompt(question):
    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": f"Based on the following question, please generate a specific prompt for an LLM sub-agent to extract relevant information from an earning's report PDF. Each sub-agent only has access to a single quarter's earnings report. Output only the prompt and nothing else.\n\nQuestion: {question}",
                }
            ],
        }
    ]

    response = client.messages.create(model="claude-opus-5-5", max_tokens=2048, messages=messages)

    return "".join(block.text for block in response.content if block.type == "text")


haiku_prompt = generate_haiku_prompt(QUESTION)
print(haiku_prompt)
```


## 步骤 5：从 PDF 中提取信息
现在，我们来定义问题，并使用 Haiku 子代理模型从 PDF 中提取信息。我们会将每个模型提取的信息整理到一组结构清晰的 XML 标签中。

```python
def extract_info(pdf_path, haiku_prompt):
    base64_encoded_pngs = pdf_to_base64_pngs(pdf_path)

    messages = [
        {
            "role": "user",
            "content": [
                *[
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/png",
                            "data": base64_encoded_png,
                        },
                    }
                    for base64_encoded_png in base64_encoded_pngs
                ],
                {"type": "text", "text": haiku_prompt},
            ],
        }
    ]

    response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=messages)

    return "".join(block.text for block in response.content if block.type == "text"), pdf_path


def process_pdf(pdf_path):
    return extract_info(pdf_path, haiku_prompt)


# Process the PDFs concurrently with Haiku sub-agent models
with ThreadPoolExecutor() as executor:
    extracted_info_list = list(executor.map(process_pdf, pdf_paths))

extracted_info = ""
# Display the extracted information from each model call
for info in extracted_info_list:
    extracted_info += (
        '<info quarter="' + info[1].split("/")[-1].split("_")[1] + '">' + info[0] + "</info>\n"
    )
print(extracted_info)
```


我们使用子代理模型并发从 PDF 中提取信息，然后合并提取结果。接着，我们准备好要发送给强大模型的消息，其中包括问题和提取的信息，并请它生成回答和 matplotlib 代码。

## 步骤 6：将信息传给 Opus 以生成回答
现在，我们已经使用子代理从每份 PDF 中获取了信息，接下来调用 Opus 来回答问题，并编写代码创建图表作为回答的辅助说明。

```python
# Prepare the messages for the powerful model
messages = [
    {
        "role": "user",
        "content": [
            {
                "type": "text",
                "text": f"Based on the following extracted information from Apple's earnings releases, please provide a response to the question: {QUESTION}\n\nAlso, please generate Python code using the matplotlib library to accompany your response. Enclose the code within <code> tags.\n\nExtracted Information:\n{extracted_info}",
            }
        ],
    }
]

# Generate the matplotlib code using the powerful model
response = client.messages.create(model="claude-opus-5-5", max_tokens=4096, messages=messages)

generated_response = "".join(block.text for block in response.content if block.type == "text")
print("Generated Response:")
print(generated_response)
```


## 步骤 7：提取回答并执行 Matplotlib 代码
最后，我们从生成的回答中提取 matplotlib 代码并执行，以便直观呈现收入增长趋势。

我们定义 ```extract_code_and_response``` 函数，从生成的回答中提取 matplotlib 代码和非代码内容。我们会打印非代码回答；如果找到了 matplotlib 代码，就执行它。

请注意，在沙箱之外对模型编写的代码使用 ```exec``` 并不是良好的做法，但为了本演示的目的，我们会这样做 :)

```python
# Extract the matplotlib code from the response
# Function to extract the code and non-code parts from the response
def extract_code_and_response(response):
    start_tag = "<code>"
    end_tag = "</code>"
    start_index = response.find(start_tag)
    end_index = response.find(end_tag)
    if start_index != -1 and end_index != -1:
        code = response[start_index + len(start_tag) : end_index].strip()
        non_code_response = response[:start_index].strip()
        return code, non_code_response
    else:
        return None, response.strip()


matplotlib_code, non_code_response = extract_code_and_response(generated_response)

print(non_code_response)
if matplotlib_code:
    # Execute the extracted matplotlib code
    # Note: exec is used here for demonstration purposes to run model-generated visualization code.
    # In production, use a sandboxed environment for executing untrusted code.
    exec(matplotlib_code)  # noqa: S102
else:
    print("No matplotlib code found in the response.")
```
