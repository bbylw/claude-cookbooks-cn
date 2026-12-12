---
title: '入门指南 - 如何将图像传入 Claude'
description: 'Claude 模型支持在 API 中输入图像。下面介绍如何将图像传给 Claude：'
lastUpdated: 2024-03-03
sidebar:
  order: 3
---

Claude 模型支持在 API 中输入图像。下面介绍如何将图像传给 Claude：

```python
%pip install anthropic httpx IPython
```

```python
from IPython.display import Image
Image(filename="../images/sunset.jpeg")
```

```python
import base64
from anthropic import Anthropic
client = Anthropic()
MODEL_NAME = "claude-opus-5-5"
with open("../images/sunset.jpeg", "rb") as image_file:
    binary_data = image_file.read()
    base_64_encoded_data = base64.b64encode(binary_data)
    base64_string = base_64_encoded_data.decode("utf-8")
message_list = [{"role": "user", "content": [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": base64_string}}, {"type": "text", "text": "Write a sonnet based on this image."}]}]
response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print("".join(block.text for block in response.content if block.type == "text"))
```

示例输出是一首题为《暮色中的灯塔》的十四行诗，描写太阳沉入海平面，在海面留下余烬般的光带；一座条纹灯塔点亮了灯火。结尾两句写道，一束微光守望着地平线。

## 通过 URL 传入图像 {#passing-an-image-through-a-url}

如果你只有图像的 URL，也可以只用几行简短的代码将图像传给 Claude。

```python
IMAGE_URL = "https://upload.wikimedia.org/wikipedia/commons/thumb/c/ca/Machu_Picchu%2C_Peru_%282018%29.jpg/1920px-Machu_Picchu%2C_Peru_%282018%29.jpg"
Image(url=IMAGE_URL)
```

```python
import httpx
image_response = httpx.get(IMAGE_URL, follow_redirects=True)
image_response.raise_for_status()  # 出错时立即报错，而不是将错误页面编码为 base64
IMAGE_DATA = base64.b64encode(image_response.content).decode("utf-8")
message_list = [{"role": "user", "content": [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": IMAGE_DATA}}, {"type": "text", "text": "Describe this image in two sentences."}]}]
response = client.messages.create(model=MODEL_NAME, max_tokens=2048, messages=message_list)
print("".join(block.text for block in response.content if block.type == "text"))
```

示例输出描述了秘鲁古老的印加城堡马丘比丘：风化的石建筑、层层梯田，以及山脊上一片鲜亮的绿色中央广场。遗址后方，陡峭的瓦伊纳比丘峰耸立在明亮的蓝天下。
