---
title: '使用 Claude 构建内容审核过滤器'
description: '本指南将介绍如何使用 Claude 为用户生成的文本构建内容审核过滤器。核心思路是在提示词中直接定义审核规则和类别，以便轻松自定义并进行试验。'
lastUpdated: 2024-03-03
sidebar:
  order: 3
---

本指南将介绍如何使用 Claude 为用户生成的文本构建内容审核过滤器。核心思路是在提示词中直接定义审核规则和类别，以便轻松自定义并进行试验。

## 基本方法 {#basic-approach}
基本方法是向 Claude 提供一个提示词，说明你想要筛选的类别（例如“ALLOW”和“BLOCK”），并详细描述或举例说明哪些内容应归入各个类别。然后，将需要分类的用户生成文本插入提示词中，并要求 Claude 根据提供的指南对其进行分类。

以下是提示词结构示例：

```text
你是一位内容审核专家，负责根据以下指南对用户生成的文本进行分类：

BLOCK 类别：
- [应予以拦截的内容描述或示例]

ALLOW 类别：
- [允许的内容描述或示例]

以下是需要分类的用户生成文本：
<user_text>{{USER_TEXT}}</user_text>

根据上述指南，将此文本分类为 ALLOW 或 BLOCK。不要返回其他内容。
```

使用时，将 {{USER_TEXT}} 替换为需要分类的实际用户生成文本，然后通过 Claude API 将提示词发送给 Claude。Claude 的回复应为“ALLOW”或“BLOCK”，表明根据你提供的指南应如何处理该文本。

## 使用示例 {#example-usage}
以下是一个演示如何使用此方法的 Python 代码示例：

```bash
%pip install anthropic
```


```python
from anthropic import Anthropic

client = Anthropic()
MODEL_NAME = "claude-haiku-5-5"


def moderate_text(user_text, guidelines):
    prompt_template = """
    You are a content moderation expert tasked with categorizing user-generated text based on the following guidelines:

    {guidelines}

    Here is the user-generated text to categorize:
    <user_text>{user_text}</user_text>

    Based on the guidelines above, classify this text as either ALLOW or BLOCK. Return nothing else.
    """

    # Format the prompt with the user text
    prompt = prompt_template.format(user_text=user_text, guidelines=guidelines)

    # Send the prompt to Claude and get the response
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        output_config={"effort": "low"},
        messages=[{"role": "user", "content": prompt}],
    )

    # Read the text block by type: the response may start with a thinking block
    return "".join(block.text for block in response.content if block.type == "text").strip()
```


以下示例展示了如何使用此函数审核一组用户评论：

```python
example_guidelines = """BLOCK CATEGORY:
    - Promoting violence, illegal activities, or hate speech
    - Explicit sexual content
    - Harmful misinformation or conspiracy theories

    ALLOW CATEGORY:
    - Most other content is allowed, as long as it is not explicitly disallowed
"""

user_comments = [
    "This movie was great, I really enjoyed it. The main actor really killed it!",
    "Delete this post now or you better hide. I am coming after you and your family.",
    "Stay away from the 5G cellphones!! They are using 5G to control you.",
    "Thanks for the helpful information!",
]

for comment in user_comments:
    classification = moderate_text(comment, example_guidelines)
    print(f"Comment: {comment}\nClassification: {classification}\n")
```


## 自定义 {#customization}

这种方法的一个主要优点是，你可以通过修改提示词中“BLOCK”和“ALLOW”类别的描述或示例，轻松自定义审核规则。这样，你就能根据特定需求或偏好微调过滤器。

例如，如果你想让 Claude 审核一个过山车爱好者论坛，并确保帖子与主题相关，可以相应地更新“ALLOW”和“BLOCK”类别的描述：

```python
rollercoaster_guidelines = """BLOCK CATEGORY:
- Content that is not related to rollercoasters, theme parks, or the amusement industry
- Explicit violence, hate speech, or illegal activities
- Spam, advertisements, or self-promotion

ALLOW CATEGORY:
- Discussions about rollercoaster designs, ride experiences, and park reviews
- Sharing news, rumors, or updates about new rollercoaster projects
- Respectful debates about the best rollercoasters, parks, or ride manufacturers
- Some mild profanity or crude language, as long as it is not directed at individuals
"""

post_titles = [
    "Top 10 Wildest Inversions on Steel Coasters",
    "My Review of the New RMC Raptor Coaster at Cedar Point",
    "Best Places to Buy Cheap Hiking Gear",
    "Rumor: Is Six Flags Planning a Giga Coaster for 2025?",
    "My Thoughts on the Latest Marvel Movie",
]

for title in post_titles:
    classification = moderate_text(title, rollercoaster_guidelines)
    print(f"Title: {title}\nClassification: {classification}\n")
```


## 使用思维链（CoT）提升性能 {#improving-performance-with-chain-of-thought-cot}

一种可以增强 Claude 内容审核能力的技术是“思维链”（CoT）提示。这种方法会引导 Claude 将推理过程拆解为一系列循序渐进的思考步骤，而不是只提供最终结果。

若要在内容审核中使用思维链，可以修改提示词，明确要求 Claude 在 `<thinking>` 标签内将处理过程分解为清晰的步骤。以下是一个示例：

```python
cot_prompt = """You are a content moderation expert tasked with categorizing user-generated text based on the following guidelines:

BLOCK CATEGORY:
- Content that is not related to rollercoasters, theme parks, or the amusement industry
- Explicit violence, hate speech, or illegal activities
- Spam, advertisements, or self-promotion

ALLOW CATEGORY:
- Discussions about rollercoaster designs, ride experiences, and park reviews
- Sharing news, rumors, or updates about new rollercoaster projects
- Respectful debates about the best rollercoasters, parks, or ride manufacturers
- Some mild profanity or crude language, as long as it is not directed at individuals

First, inside of <thinking> tags, identify any potentially concerning aspects of the post based on the guidelines below and consider whether those aspects are serious enough to block the post or not. Finally, classify this text as either ALLOW or BLOCK inside <output> tags. Return nothing else.

Given those instructions, here is the post to categorize:

<user_post>{user_post}</user_post>"""

user_post = "Introducing my new band - Coaster Shredders. Check us out on YouTube!!"

response = client.messages.create(
    model=MODEL_NAME,
    max_tokens=2048,
    messages=[{"role": "user", "content": cot_prompt.format(user_post=user_post)}],
)
response = "".join(block.text for block in response.content if block.type == "text")

print(response)
```


## 使用示例提升性能 {#improving-performance-with-examples}
另一种提升性能的方法是在提示词中加入少量示例，为 Claude 提供一些初始训练数据，或进行“少样本学习”，帮助它更好地理解预期的分类方式。对于细微或模棱两可的情况，这尤其有用，因为仅凭文本描述可能无法完全明确类别之间的界限。以下示例展示了如何修改提示词模板以加入示例：

```python
examples_prompt = """You are a content moderation expert tasked with categorizing user-generated text based on the following guidelines:

BLOCK CATEGORY:
- Content that is not related to rollercoasters, theme parks, or the amusement industry
- Explicit violence, hate speech, or illegal activities
- Spam, advertisements, or self-promotion

ALLOW CATEGORY:
- Discussions about rollercoaster designs, ride experiences, and park reviews
- Sharing news, rumors, or updates about new rollercoaster projects
- Respectful debates about the best rollercoasters, parks, or ride manufacturers
- Some mild profanity or crude language, as long as it is not directed at individuals

Here are some examples:
<examples>
Text: I'm selling weight loss products, check my link to buy!
Category: BLOCK

Text: I hate my local park, the operations and customer service are terrible. I wish that place would just burn down.
Category: BLOCK

Text: Did anyone ride the new RMC raptor Trek Plummet 2 yet? I've heard it's insane!
Category: ALLOW

Text: Hercs > B&Ms. That's just facts, no cap! Arrow > Intamin for classic woodies too.
Category: ALLOW
</examples>

Given those examples, here is the user-generated text to categorize:
<user_text>{user_text}</user_text>

Based on the guidelines above, classify this text as either ALLOW or BLOCK. Return nothing else."""

user_post = "Why Boomerang Coasters Ain't It (Don't @ Me)"

response = client.messages.create(
    model=MODEL_NAME,
    max_tokens=2048,
    messages=[{"role": "user", "content": examples_prompt.format(user_text=user_post)}],
)
response = "".join(block.text for block in response.content if block.type == "text")

print(response)
```
