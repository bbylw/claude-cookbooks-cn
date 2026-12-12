---
title: '使用图表、示意图和幻灯片'
description: 'Claude 非常擅长处理图表、示意图以及更完整的幻灯片。根据你的使用场景，你可以采用一些技巧来获得更好的效果。本指南将介绍使用 Claude 处理这些材料时的常见模式。'
lastUpdated: 2024-03-03
sidebar:
  order: 5
---

Claude 非常擅长处理图表、示意图以及更完整的幻灯片。根据你的使用场景，你可以采用一些技巧来获得更好的效果。本指南将介绍使用 Claude 处理这些材料时的常见模式。

## 图表和示意图 {#charts-and-graphs}
总体而言，使用 Claude 处理图表和示意图很简单。下面我们来看看如何将它们载入并传给 Claude，以及一些改善结果的常用技巧。

### 载入内容并调用 Claude API {#ingestion-and-calling-the-claude-api}
向 Claude 提供图表和示意图的最佳方式，是利用它的视觉能力和 PDF 支持功能。也就是说，向 Claude 提供包含图表或示意图的 PDF 文档，并附上一个与之相关的文本问题。

```python
# Install and create the Anthropic client.
%pip install anthropic
```


```python
import base64

from anthropic import Anthropic

client = Anthropic()
MODEL_NAME = "claude-sonnet-5-5"
```


```python
# Make a useful helper function.
def get_completion(messages):
    response = client.messages.create(model=MODEL_NAME, max_tokens=8192, messages=messages)
    return "".join(block.text for block in response.content if block.type == "text")
```


```python
# To start, we'll need a PDF. We will be using the .pdf document located at cvna_2021_annual_report.pdf.
# Start by reading in the PDF and encoding it as base64.
with open("./documents/cvna_2021_annual_report.pdf", "rb") as pdf_file:
    binary_data = pdf_file.read()
    base_64_encoded_data = base64.b64encode(binary_data)
    base64_string = base_64_encoded_data.decode("utf-8")
```


下面看看如何将这份文档与一个简单的问题一起传给模型。

```python
messages = [
    {
        "role": "user",
        "content": [
            {
                "type": "document",
                "source": {
                    "type": "base64",
                    "media_type": "application/pdf",
                    "data": base64_string,
                },
            },
            {"type": "text", "text": "What's in this document? Answer in a single sentence."},
        ],
    }
]

print(get_completion(messages))
```


效果不错！现在再问它一些更有用的问题。

```python
questions = [
    "What was CVNA revenue in 2020?",
    "How many additional markets has Carvana added since 2014?",
    "What was 2016 revenue per retail unit sold?",
]

for index, question in enumerate(questions):
    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "document",
                    "source": {
                        "type": "base64",
                        "media_type": "application/pdf",
                        "data": base64_string,
                    },
                },
                {"type": "text", "text": question},
            ],
        }
    ]

    print(f"\n----------Question {index + 1}----------")
    print(get_completion(messages))
```


如你所见，Claude 能够回答有关图表和示意图的相当细致的问题。不过，有一些技巧可以帮助你充分发挥它的能力。
- 有时 Claude 的算术能力反而会造成干扰。你会注意到，如果对上面第三个问题进行多次采样，它偶尔会因为算错而给出错误的最终答案。可以考虑为 Claude 提供计算器工具，确保它不会犯这类错误。
- 对于非常复杂的图表和示意图，可以要求 Claude“先描述文档中的每一个数据点”，以此获得类似于传统思维链方法所带来的改进。
- Claude 有时难以处理依赖多种颜色来传达信息的图表，例如包含许多组别的分组柱状图。先让 Claude 使用 HEX 代码识别图表中的颜色，可以提高准确性。

## 幻灯片 {#slide-decks}
既然我们知道 Claude 是处理图表和示意图的能手，那么顺理成章地，我们也应该将它用于图表和示意图真正大显身手的地方——幻灯片！

幻灯片是许多领域（包括金融服务业）的关键信息来源。虽然你可以使用 PyPDF 之类的程序包从幻灯片中提取文本，但由于幻灯片往往包含大量图表和示意图，这种方式通常并不理想，因为模型可能无法获取真正需要的信息。

因此，PDF 支持功能是一个很好的替代方案。处理 PDF 文档时，它会结合提取的文本和视觉信息。本节将介绍如何在 Claude 中使用 PDF 文档来审阅幻灯片，以及如何应对这种方法的一些常见问题。

将常见格式的幻灯片放入 Claude 的最佳方式，是先将其下载为 PDF，然后直接提供给 Claude。

```python
# Open the multi-page PDF document the same way we did earlier.
with open("./documents/twilio_q4_2023.pdf", "rb") as pdf_file:
    binary_data = pdf_file.read()
    base_64_encoded_data = base64.b64encode(binary_data)
    base64_string = base_64_encoded_data.decode("utf-8")
```


```python
# Now let's pass the document directly to Claude. Note that Claude will process both the text and visual elements of the document.
question = "What was Twilio y/y revenue growth for fiscal year 2023?"
content = [
    {
        "type": "document",
        "source": {"type": "base64", "media_type": "application/pdf", "data": base64_string},
    },
    {"type": "text", "text": question},
]

messages = [{"role": "user", "content": content}]

print(get_completion(messages))
```


这是一个很好的入门方法，而且在某些使用场景中效果最佳。不过，它也有一些限制。
- 一次请求中提供的所有文档总页数最多为 100 页（我们计划逐步提高此上限）。
- 如果你将幻灯片内容用于 RAG，将多模态 PDF 加入嵌入数据可能会带来问题。

幸运的是，我们可以利用 Claude 的视觉能力，以**文本形式**生成质量远高于常规 PDF 文本提取结果的幻灯片内容描述。

我们发现，最佳方法是让 Claude 按顺序从头到尾讲述整套幻灯片，并向它提供当前幻灯片及此前的讲述内容。下面来看看具体做法。

```python
# Define a prompt for narrating our slide deck. We would adjut this prompt based on the nature of the deck, but keep the structure largely the same.
prompt = """
You are the Twilio CFO, narrating your Q4 2023 earnings presentation.

The entire earnings presentation document is provided to you.
Please narrate this presentation from Twilio's Q4 2023 Earnings as if you were the presenter. Do not talk about any things, especially acronyms, if you are not exactly sure you know what they mean.

Do not leave any details un-narrated as some of your viewers are vision-impaired, so if you don't narrate every number they won't know the number.

Structure your response like this:
<narration>
    <page_narration id=1>
    [Your narration for page 1]
    </page_narration>

    <page_narration id=2>
    [Your narration for page 2]
    </page_narration>

    ... and so on for each page
</narration>

Use excruciating detail for each page, ensuring you describe every visual element and number present. Show the full response in a single message.
"""
messages = [
    {
        "role": "user",
        "content": [
            {
                "type": "document",
                "source": {
                    "type": "base64",
                    "media_type": "application/pdf",
                    "data": base64_string,
                },
            },
            {"type": "text", "text": prompt},
        ],
    }
]

# Now we use our prompt to narrate the entire deck. A full narration of this 27-page deck runs well
# past 20K output tokens, so this call gets a much larger max_tokens budget than our helper and
# streams the response (the SDK requires streaming for requests this long). We keep the final
# message so we can check stop_reason below. Note that this may take a few minutes to run.
with client.messages.stream(model=MODEL_NAME, max_tokens=32000, messages=messages) as stream:
    narration_response = stream.get_final_message()
completion = "".join(block.text for block in narration_response.content if block.type == "text")
```


```python
import re

# Next we'll parse the response from Claude using regex
pattern = r"<narration>(.*?)</narration>"
match = re.search(pattern, completion.strip(), re.DOTALL)
if match:
    narration = match.group(1)
else:
    raise ValueError(
        f"No complete <narration> block found (stop_reason={narration_response.stop_reason!r}). "
        "If stop_reason is 'max_tokens', the response was truncated: raise max_tokens above."
    )
```


现在我们已经有了基于文本的讲述内容（虽然远不完美，但效果相当不错），就可以在任何纯文本工作流中使用这套幻灯片内容了，包括向量搜索！

最后，我们来对仅使用讲述文本的方案做个简单验证，问几个问题！

```python
questions = [
    "What percentage of q4 total revenue was the Segment business line?",
    "Has the rate of growth of quarterly revenue been increasing or decreasing? Give just an answer.",
    "What was acquisition revenue for the year ended december 31, 2023 (including negative revenues)?",
]

for index, question in enumerate(questions):
    prompt = f"""You are an expert financial analyst analyzing a transcript of Twilio's earnings call.
Here is the transcript:
<transcript>
{narration}
</transcript>

Please answer the following question:
<question>
{question}
</question>"""
    messages = [{"role": "user", "content": [{"type": "text", "text": prompt}]}]

    print(f"\n----------Question {index + 1}----------")
    print(get_completion(messages))
```


看起来不错！掌握这些技巧后，你就可以开始将模型应用于幻灯片等包含大量图表和示意图的内容了。
