---
title: 'Claude 的“JSON 模式”提示词编写'
description: '模型说明：本笔记使用 claude-haiku-4-5 这一旧版模型，因为只有 Claude Haiku 4.5 接受下文展示的 assistant-message prefill 技术。所有当前模型（Claude Opus 5.5、Claude Sonnet 5.5、Claude Fable 5.1 和 Claude…'
lastUpdated: 2024-03-03
sidebar:
  order: 4
---

> **模型说明：**本笔记使用 `claude-haiku-4-5` 这一旧版模型，因为只有 Claude Haiku 4.5 接受下文展示的 assistant-message prefill 技术。所有当前模型（Claude Opus 5.5、Claude Sonnet 5.5、Claude Fable 5.1 和 Claude Haiku 5.5）在请求以 assistant 消息结尾时都会返回 400 错误。若要确保当前模型输出 JSON，请改用 [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)（通过 JSON schema 设置 `output_config.format`）；本笔记后面介绍的标签和停止序列技术也适用于所有模型。

本教程介绍一些提示词编写技巧，帮助 Claude 在不使用受限采样的情况下可靠地输出 JSON。如果你需要输出保证符合 JSON schema，当前的 Claude 模型也支持 [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)（通过 `output_config.format` 设置）；当你希望在 JSON 周围保留自由形式的推理，或只通过提示词来完成任务时，这里的技巧仍然很有用。

首先，来看看 Claude 的默认行为。

```bash
%pip install anthropic
```


```python
import json
import re
from pprint import pprint

from anthropic import Anthropic
```


```python
client = Anthropic()
# See the model note at the top: prefill (used below) is only accepted on the legacy
# Claude Haiku 4.5; current models, including Claude Haiku 5.5, return a 400 for it.
MODEL_NAME = "claude-haiku-4-5"
```


```python
message = (
    client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        messages=[
            {
                "role": "user",
                "content": "Give me a JSON dict with names of famous athletes & their sports.",
            },
        ],
    )
    .content[0]
    .text
)
print(message)
```


Claude 遵循了指令，并输出了一个不错的字典，我们可以用代码提取它：

```python
def extract_json(response):
    json_start = response.index("{")
    json_end = response.rfind("}")
    return json.loads(response[json_start : json_end + 1])


extract_json(message)
```


但如果我们希望 Claude 跳过开场白，直接输出 JSON 呢？一个简单的方法是在 Claude 的回复前预填充一个“{”字符。

```python
message = (
    client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        messages=[
            {
                "role": "user",
                "content": "Give me a JSON dict with names of famous athletes & their sports.",
            },
            {"role": "assistant", "content": "Here is the JSON requested:\n{"},
        ],
    )
    .content[0]
    .text
)
print(message)
```


现在只需把预填充的“{”补回去，就可以提取 JSON 了。

```python
output_json = json.loads("{" + message[: message.rfind("}") + 1])
output_json
```


对于包含多个 JSON 输出的超长复杂提示词，搜索“{”和“}”可能无法奏效；这时也可以让 Claude 将每个 JSON 条目放在指定标签中，以便之后提取。

```python
message = (
    client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        messages=[
            {
                "role": "user",
                "content": """Give me a JSON dict with the names of 5 famous athletes & their sports.
Put this dictionary in <athlete_sports> tags.

Then, for each athlete, output an additional JSON dictionary. In each of these additional dictionaries:
- Include two keys: the athlete's first name and last name.
- For the values, list three words that start with the same letter as that name.
Put each of these additional dictionaries in separate <athlete_name> tags.""",
            },
            {"role": "assistant", "content": "Here is the JSON requested:"},
        ],
    )
    .content[0]
    .text
)
print(message)
```


现在，我们可以使用提取用的正则表达式来获取所有字典。

```python
import re


def extract_between_tags(tag: str, string: str, strip: bool = False) -> list[str]:
    ext_list = re.findall(f"<{tag}>(.+?)</{tag}>", string, re.DOTALL)
    if strip:
        ext_list = [e.strip() for e in ext_list]
    return ext_list


athlete_sports_dict = json.loads(extract_between_tags("athlete_sports", message)[0])
athlete_name_dicts = [json.loads(d) for d in extract_between_tags("athlete_name", message)]
```


```python
pprint(athlete_sports_dict)
```


```python
pprint(athlete_name_dicts, width=1)
```


总结一下：

- 可以通过字符串解析提取“```json”和“```”之间的文本，从而获得 JSON。
- 可以通过部分 Assistant 消息，在 JSON 之前移除开场白。（不过，这样一来，Claude 就无法在开始输出 JSON 之前进行“思维链”推理来提高智能程度。）
- 可以使用停止序列，去除 JSON 之后的文本。
- 可以指示 Claude 将 JSON 放在 XML 标签中，便于之后从更复杂的提示词中提取。
