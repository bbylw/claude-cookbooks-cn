---
title: '使用视觉与工具'
description: '在本示例中，我们将演示如何结合视觉功能与工具使用，分析营养成分标签图片，并通过自定义工具提取结构化营养信息。'
lastUpdated: 2024-05-15
sidebar:
  order: 6
---

在本示例中，我们将演示如何结合视觉功能与工具使用，分析营养成分标签图片，并通过自定义工具提取结构化营养信息。

## 设置 {#setup}
首先，我们来安装所需的库并设置 Claude API 客户端：


```python
%pip install anthropic IPython
```



```python
import base64

from anthropic import Anthropic
from IPython.display import Image

client = Anthropic()
MODEL_NAME = "claude-opus-5-5"
```


## 定义营养成分标签提取工具 {#defining-the-nutrition-label-extraction-tool}
接下来，我们将定义一个名为 "print_nutrition_info" 的自定义工具，用于从图片中提取结构化营养信息。该工具包含卡路里、总脂肪、胆固醇、总碳水化合物和蛋白质等属性：


```python
nutrition_tool = {
    "name": "print_nutrition_info",
    "description": "Extracts nutrition information from an image of a nutrition label",
    "input_schema": {
        "type": "object",
        "properties": {
            "calories": {"type": "integer", "description": "The number of calories per serving"},
            "total_fat": {
                "type": "integer",
                "description": "The amount of total fat in grams per serving",
            },
            "cholesterol": {
                "type": "integer",
                "description": "The amount of cholesterol in milligrams per serving",
            },
            "total_carbs": {
                "type": "integer",
                "description": "The amount of total carbohydrates in grams per serving",
            },
            "protein": {
                "type": "integer",
                "description": "The amount of protein in grams per serving",
            },
        },
        "required": ["calories", "total_fat", "cholesterol", "total_carbs", "protein"],
    },
}
```


## 分析营养成分标签图片 {#analyzing-the-nutrition-label-image}
现在，让我们把这些内容整合起来。我们将加载一张营养成分标签图片，将图片连同提示词一起传给 Claude，并让 Claude 调用 "print_nutrition_info" 工具，将结构化营养信息提取为格式整齐的 JSON 对象：


```python
Image(filename="../images/tool_use/nutrition_label.png")
```



```python
def get_base64_encoded_image(image_path):
    with open(image_path, "rb") as image_file:
        binary_data = image_file.read()
        base_64_encoded_data = base64.b64encode(binary_data)
        base64_string = base_64_encoded_data.decode("utf-8")
        return base64_string


message_list = [
    {
        "role": "user",
        "content": [
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": get_base64_encoded_image("../images/tool_use/nutrition_label.png"),
                },
            },
            {
                "type": "text",
                "text": "Please print the nutrition information from this nutrition label image.",
            },
        ],
    }
]

response = client.messages.create(
    model=MODEL_NAME, max_tokens=4096, messages=message_list, tools=[nutrition_tool]
)

if response.stop_reason == "tool_use":
    last_content_block = next(
        (b for b in response.content if b.type == "tool_use"), response.content[-1]
    )
    if last_content_block.type == "tool_use":
        tool_name = last_content_block.name
        tool_inputs = last_content_block.input
        print(f"=======Claude Wants To Call The {tool_name} Tool=======")
        print(tool_inputs)

else:
    print("No tool was called. This shouldn't happen!")
```
