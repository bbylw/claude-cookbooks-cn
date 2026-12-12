---
title: '为 Claude 添加用于读取图像细节的缩放工具'
description: '当图像中的细节太小而无法辨认时，你会凑近一些仔细看。Claude 无法自行这样做：它只能以固定的有效分辨率看一次图像；如果图表标签或两条间距很近的线在该分辨率下太小，再怎么提示也无法让它看清。'
lastUpdated: 2025-11-22
sidebar:
  order: 1
---

## 引言 {#introduction}

当图像中的细节太小而无法辨认时，你会凑近一些仔细看。Claude 无法自行这样做：它只能以固定的有效分辨率看一次图像；如果图表标签或两条间距很近的线在该分辨率下太小，再怎么提示也无法让它看清。

缩放工具让 Claude 也能凑近观察。

当 Claude 请求仔细查看某个区域时，工具会从全分辨率原图中裁剪该区域并放大后返回，让微小细节变得清晰可辨。本教程将构建这个工具；在一个公开的图表阅读基准测试中，它让准确率提高了一倍以上（结果见下文）。稍后我们还会从 Claude 实际如何查看图像的角度，解释放大为何有效。

**完成本教程后，你将能够：**

- 使用公开文档中的 `resized_size()` 参考实现预先调整图像大小，使 Claude 输出的像素坐标与你持有的图像一一对应
- 定义一个自包含的缩放工具——输入绝对像素坐标，输出放大后的裁剪图像并填满图像预算——可直接用于任何项目
- 运行围绕该工具的智能体循环，包括处理停止原因，避免耗时较长、思考较多的轮次悄无声息地被截断

图表是本教程贯穿始终的示例，但同样的方法也适用于任何细节相对于图像整体较小的场景：密集文档、UI 截图、示意图、扫描表单、标签照片。

![缩放工具的工作流程：一条用户消息将问题和图表图像发送给 Claude；Claude 以 28×28 像素的图像块查看图像，细节太小时便以像素坐标调用 zoom(x1, y1, x2, y2)；你的 handle_zoom() 实现从全分辨率原图中裁剪该区域并放大后返回；交互持续进行，直到 Claude 作答——此处的答案是 Widget-E 线更高。](https://github.com/anthropics/claude-cookbooks/raw/main/images/crop_tool/architecture_diagram.png)

## 先看结果 {#the-results-up-front}

### 示例问题 {#an-example-problem}

![一张密集的六系列折线图，展示各产品线的月度产量，图中有一个很小的峰值标注，且有多处线条紧密交叉。](https://github.com/anthropics/claude-cookbooks/raw/main/images/crop_tool/example_problem.png)

**在第 48 个月，哪条产品线的数值更高：Widget-A 还是 Widget-E？** 在该月份，两条线相差约 26 个单位——在这张图中约为 8 个像素——旁边还有一个真实的交叉点。（这是本教程自行生成的演示问题，其风格与下文基准测试所用的密集真实图表相同；基准测试的问题属于保留的评估集，此处不予复现。）

### 使用和不使用工具 {#with-and-without-the-tool}

直接提问时，模型会回答 **Widget-A**——而且很有把握，通常还会把附近的交叉点描述成已经发生——但记录的 40 次尝试中有 36 次答错（90%）。提供缩放工具后，它会反复放大交叉区域，每次裁剪都比上次更紧凑，从放大视图中辨别线条的高低顺序，然后回答 **Widget-E**——使用本教程构建的代码，记录的 40 次尝试全部答对（100%）。（这些是同一个演示问题的重复运行；下文的基准测试数据则是另一次独立的单轮测量。）稍后你将在本教程中亲自运行完全相同的交互。

### 数据 {#the-numbers}

我们在 [Chartography](https://huggingface.co/datasets/surgeai/chartography) 上测量了同样的方法。Chartography 是 Surge AI 提供的公开基准测试，包含 100 个关于密集真实图表的阅读问题。我们让每个模型对每个问题分别作答两次（一次使用工具，一次不使用），并按照数据集卡片的说明使用模型裁判对自由格式答案评分。下图中的每个柱形代表一个模型在一种条件下对全部 100 个问题的准确率；箭头标示添加工具后准确率的变化；每题平均成本见图注。工具通过额外的 token 提高准确率：每次缩放调用都会重新发送对话内容以及放大后的裁剪图像。

![Chartography 准确率分组柱状图：每个模型均以半透明柱表示不使用工具的情况，以实心柱表示使用缩放工具的情况，并用箭头标示提升幅度。claude-fable-5 从 29% 升至 73%（提高 44 个百分点）；claude-sonnet-5 从 13% 升至 44%（提高 31 个百分点）。图注列出了每题平均成本：claude-fable-5 不使用工具时为 $0.08，使用工具时为 $0.95；claude-sonnet-5 分别为 $0.02 和 $0.64。](https://github.com/anthropics/claude-cookbooks/raw/main/images/crop_tool/results_accuracy.png)

这些数据来自使用图表中所列模型，通过公开 Claude API 运行基准测试所得：每个模型、每种条件下的 100 个问题准确率（2026-07-18）；成本则是 30 个问题用量样本的平均值（2026-07-19），按公开 API 价格计算（Sonnet 5 按其入门价格计），不含裁判模型费用。使用缩放工具的测试组启用了提示缓存；不使用工具的测试组则使用单次未缓存调用，因为缓存不适用于一次性请求。循环的收尾调用无法命中缓存，因此经过优化的客户端成本会略低。

> **注意：** Chartography 是保留的评估集——请勿将其用于训练（[数据集卡片](https://huggingface.co/datasets/surgeai/chartography)中附带了专门用于此目的的金丝雀字符串）。提示词、标准答案和元数据 © Surge AI，采用 CC BY 4.0 许可。来自网络的图表图像仍归其原始权利持有人所有；本教程不会重新分发数据集中的任何内容。

## 前置条件 {#prerequisites}

**所需知识：**

- Python 基础
- 熟悉 Messages API 中的[工具使用](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview)

**所需工具：**

- Python 3.11 或更高版本
- Anthropic API 密钥（[在此获取](https://console.anthropic.com)）

## 设置 {#setup}

```bash
%pip install -q anthropic pillow matplotlib
```


```python
import base64
from collections.abc import Iterable, Mapping
from io import BytesIO
from typing import Any, cast

from anthropic import Anthropic
from IPython.display import Image, display
from PIL import Image as PILImage

client = Anthropic()
MODEL = "claude-fable-5"
```


## 创建演示图表 {#create-a-demo-chart}

我们将绘制缩放工具旨在处理的那类图表：六条系列、密集网格，以及用刻意设置得非常小的字体印出的答案。自行生成图表意味着我们确切知道真实答案，也能确保完整视图中的标注确实小到无法读取。

```python
import matplotlib.pyplot as plt
import numpy as np

rng = np.random.default_rng(12)
months = np.arange(60)
fig, ax = plt.subplots(figsize=(16, 9), dpi=100)
series = {}
for name, base, amp in [
    ("Widget-A", 5200, 420),
    ("Widget-B", 4800, 380),
    ("Widget-C", 5600, 450),
    ("Widget-D", 4400, 300),
    ("Widget-E", 5014, 340),
    ("Widget-F", 4600, 410),
]:
    y = base + amp * np.sin(months / 7 + base % 7) + rng.normal(0, 90, months.size).cumsum() / 4
    series[name] = y
    ax.plot(months, y, lw=1.0, label=name)

# The detail our question hinges on: a tiny annotation at Widget-C's peak
peak_x = int(np.argmax(series["Widget-C"]))
peak_y = float(series["Widget-C"][peak_x])
ax.scatter([peak_x], [peak_y], s=12, color="crimson", zorder=3)
ax.annotate(
    f"peak: {peak_y:,.0f} units",
    (peak_x, peak_y),
    textcoords="offset points",
    xytext=(5, 4),
    fontsize=5,
)

ax.set_title("Monthly production by product line")
ax.set_xlabel("Month")
ax.set_ylabel("Units")
ax.grid(True, lw=0.3, alpha=0.6)
ax.legend(fontsize=7, ncols=3)

# Hand the figure to the rest of the notebook as a PIL image
buffer = BytesIO()
fig.savefig(buffer, format="PNG", bbox_inches="tight")
plt.close(fig)
buffer.seek(0)
chart_image = PILImage.open(buffer)

question = "What exact value is annotated at the peak of the Widget-C line?"
answer = f"peak: {peak_y:,.0f} units"

print(f"Chart size: {chart_image.size}")
print(f"Question: {question}")
_buf = BytesIO()
chart_image.save(_buf, format="PNG")
display(Image(data=_buf.getvalue(), width=560))
```


## Claude 如何查看图像——以及为何使用像素坐标 {#how-claude-sees-images-and-why-pixel-coordinates}

关于 [Claude 如何处理图像](https://platform.claude.com/docs/en/build-with-claude/vision#evaluate-image-size)的两点事实决定了工具的设计：

1. **图像以视觉 token 衡量。** 每个 28×28 像素的图像块消耗一个视觉 token，而且每个模型都有图像预算：在标准分辨率档位下，任何一边都不得超过 1568 像素，图像最多消耗 1568 个视觉 token；高分辨率档位的模型（例如 `claude-fable-5` 和 `claude-sonnet-5`）允许 2576 像素和 4784 个视觉 token。超过限制的图像会在 Claude 查看之前自动缩小——其中的小细节也会随之缩小。

2. **Claude 最适合使用绝对像素坐标。** [视觉坐标指南](https://platform.claude.com/docs/en/build-with-claude/vision-coordinates)建议明确要求提供像素坐标，并不建议使用归一化坐标（0–1）。但有一点需要注意：Claude 使用的坐标是它所看到图像中的像素位置——也就是任何自动缩小之后的坐标。解决办法是在上传前自行调整图像大小，让你持有的图像与 Claude 看到的图像完全一致，这样每个坐标都能一一对应。

坐标指南提供了一个参考实现 `resized_size()`，用于计算 Claude 会将图像调整到的准确尺寸。我们在下方复制该实现并使用两次：

- **上传前：** 调整发送给 Claude 的图像大小，使它传回的缩放坐标与你持有的图像一一对应。
- **缩放时：** 将裁剪区域放大到预算允许的最大尺寸，让其中每个元素都能获得尽可能多的图像块。

## 定义缩放工具 {#define-the-zoom-tool}

每次缩放调用的流程如下：

1. Claude 以像素坐标 `(x1, y1)`–`(x2, y2)` 请求一个区域，原点 `(0, 0)` 位于左上角（x 向右递增，y 向下递增）。
2. 我们将这些坐标映射到全分辨率原图上（原图可能比 Claude 看到的副本更大），并从中裁剪该区域。
3. 我们将裁剪区域放大到图像预算允许的最大尺寸并返回。

从原图而不是缩小后的副本中裁剪，意味着缩放操作能够利用源图像中的每个像素。

还有一个实际细节：缩放后的裁剪图像以 JPEG 而不是 PNG 格式返回。工具结果会不断累积在对话中，几张占满预算的详细图表 PNG 裁剪图就可能超过 API 的[32 MB 请求大小限制](https://platform.claude.com/docs/en/api/overview#request-size-limits)。（对于会累积许多大型图像的对话，[Files API](https://platform.claude.com/docs/en/build-with-claude/files) 无论历史记录长度如何，都能保持较小的请求载荷。）

接下来的代码单元是自包含的——包含架构定义和实现，不依赖其他代码单元——因此你可以直接复制到自己的项目中。

```python
# The zoom tool: schema + implementation. This cell is self-contained (it needs
# only Pillow, plus the anthropic SDK for its type annotations), so you can copy it
# straight into your own project.
import base64
import math
from io import BytesIO

from anthropic.types import ImageBlockParam, TextBlockParam, ToolParam
from PIL import Image as PILImage

# Image limits for the model you're using — see "Resolution and token cost":
# https://platform.claude.com/docs/en/build-with-claude/vision#evaluate-image-size
MAX_EDGE = 2576  # high-resolution tier; use 1568 for standard-tier models
MAX_TOKENS = 4784  # high-resolution tier; use 1568 for standard-tier models


def count_image_tokens(width: int, height: int) -> int:
    """Visual tokens consumed by an image: one token per 28x28 pixel patch."""
    return math.ceil(width / 28) * math.ceil(height / 28)


# Reference implementation from the vision coordinates guide ("Resize your image
# before uploading"):
# https://platform.claude.com/docs/en/build-with-claude/vision-coordinates#resize-your-image-before-uploading
def resized_size(
    width: int,
    height: int,
    max_edge: int = MAX_EDGE,
    max_tokens: int = MAX_TOKENS,
) -> tuple[int, int]:
    """The size Claude resizes an image to before padding.

    Images that already fit within the limits are returned unchanged.
    """

    def fits(w: int, h: int) -> bool:
        return (
            math.ceil(w / 28) * 28 <= max_edge
            and math.ceil(h / 28) * 28 <= max_edge
            and count_image_tokens(w, h) <= max_tokens
        )

    if fits(width, height):
        return (width, height)
    if height > width:
        resized_h, resized_w = resized_size(height, width, max_edge, max_tokens)
        return (resized_w, resized_h)

    # Binary search along the long edge for the largest aspect-preserving
    # size that fits.
    aspect_ratio = width / height
    lo, hi = 1, width  # lo always fits; hi never fits
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if fits(mid, max(round(mid / aspect_ratio), 1)):
            lo = mid
        else:
            hi = mid
    return (lo, max(round(lo / aspect_ratio), 1))


def prepare_image(image: PILImage.Image) -> PILImage.Image:
    """Resize an image to exactly the size Claude will see.

    The pixel coordinates Claude uses refer to the image it saw — after any
    automatic server-side downscaling. Doing the same resize client-side first
    means Claude's coordinates map 1:1 onto the image we hold.
    """
    target = resized_size(image.width, image.height)
    if (image.width, image.height) == target:
        return image
    return image.resize(target, PILImage.Resampling.LANCZOS)


def zoom_size(width: int, height: int) -> tuple[int, int]:
    """The largest aspect-preserving size within the image limits.

    This is the upscale target for a zoomed crop: the larger the crop is drawn,
    the more 28x28 patches each element inside it covers. resized_size() finds
    the largest size that fits whenever its input is over the limits, so we
    scale the crop's size far past the limits and let the search come back down.
    """
    return resized_size(width * 10_000, height * 10_000)


def pil_to_base64(image: PILImage.Image, format: str = "PNG") -> str:
    """Convert PIL Image to base64 string.

    Transparency is composited onto white: a bare .convert("RGB") would
    flatten transparent backgrounds (common in web charts) to black.
    """
    if image.mode != "RGB":
        rgba = image.convert("RGBA")
        background = PILImage.new("RGB", rgba.size, "white")
        background.paste(rgba, mask=rgba.getchannel("A"))
        image = background
    buffer = BytesIO()
    # subsampling=0 keeps full chroma resolution: 4:2:0 subsampling halves color
    # detail, which can smear 1-2px colored chart lines in a magnified crop.
    image.save(
        buffer, format=format, **({"quality": 92, "subsampling": 0} if format == "JPEG" else {})
    )
    return base64.standard_b64encode(buffer.getvalue()).decode("utf-8")


# Tool definition for the Anthropic API
ZOOM_TOOL: ToolParam = {
    "name": "zoom",
    "description": (
        "Zoom into a rectangular region of an image. Returns the region cropped "
        "from the full-resolution original and magnified, so that small details "
        "become legible."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "x1": {
                "type": "integer",
                "description": "Left edge of the region, in pixels (the origin is the image's top-left corner)",
            },
            "y1": {
                "type": "integer",
                "description": "Top edge of the region, in pixels",
            },
            "x2": {
                "type": "integer",
                "description": "Right edge of the region, in pixels (must be greater than x1)",
            },
            "y2": {
                "type": "integer",
                "description": "Bottom edge of the region, in pixels (must be greater than y1)",
            },
            "image_index": {
                "type": "integer",
                "description": "Which image to zoom into, counting images in the conversation from 0. Omit when there is only one image.",
            },
        },
        "required": ["x1", "y1", "x2", "y2"],
    },
}


def handle_zoom(
    original: PILImage.Image, view_size: tuple[int, int], x1: int, y1: int, x2: int, y2: int
) -> list[TextBlockParam | ImageBlockParam]:
    """Execute a zoom call and return the tool result content for Claude.

    original is the full-resolution image; view_size is the size of the copy
    Claude saw (the output of prepare_image()), which is the coordinate space
    of x1/y1/x2/y2.
    """
    view_w, view_h = view_size
    x1, x2 = max(0, min(x1, view_w)), max(0, min(x2, view_w))
    y1, y2 = max(0, min(y1, view_h)), max(0, min(y2, view_h))
    if x1 >= x2 or y1 >= y2:
        return [
            {
                "type": "text",
                "text": "Error: invalid region (need x1 < x2 and y1 < y2, within the image)",
            }
        ]

    # Map view coordinates onto the original. The resize preserved the aspect
    # ratio, so one scale factor covers both axes.
    scale = original.width / view_w
    box = (round(x1 * scale), round(y1 * scale), round(x2 * scale), round(y2 * scale))
    cropped = original.crop(box)
    zoomed = cropped.resize(zoom_size(cropped.width, cropped.height), PILImage.Resampling.LANCZOS)

    # Zoomed crops go back as JPEG: every tool result stays in the conversation,
    # and a few full-budget PNGs of detailed charts can exceed the API's 32 MB
    # request size limit. JPEG keeps each zoom to a fraction of that.
    return [
        {
            "type": "text",
            "text": (
                f"Zoomed into ({x1},{y1})-({x2},{y2}) of the image you see at "
                f"{view_w}x{view_h}px: a {cropped.width}x{cropped.height}px region "
                f"of the original, returned magnified to {zoomed.width}x{zoomed.height}px."
            ),
        },
        {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": "image/jpeg",
                "data": pil_to_base64(zoomed, "JPEG"),
            },
        },
    ]
```


在交给 Claude 使用之前，我们先手动测试缩放工具——放大图表上方有峰值标注的区域：

```python
def show_tool_result(blocks: Iterable[Mapping[str, Any]], show_text: bool = True) -> None:
    """Print the text and display the images among a tool result's content blocks.

    A notebook convenience for inspecting what a zoom call returns. It reads the
    blocks loosely (they are plain dicts on their way to the API), so it is not
    part of the tool itself.
    """
    for block in blocks:
        if block.get("type") == "text" and show_text:
            print(block["text"])
        elif block.get("type") == "image":
            display(Image(data=base64.b64decode(block["source"]["data"]), width=400))


view = prepare_image(chart_image)
print(f"Original size: {chart_image.size}, size Claude sees: {view.size}")

# Zoom into the upper-middle band of the chart
result = handle_zoom(chart_image, view.size, x1=0, y1=0, x2=view.width, y2=int(view.height * 0.3))
show_tool_result(result)
```


## 智能体循环 {#the-agentic-loop}

现在我们把所有部分连接起来：将图像发送给 Claude，并提供缩放工具，让 Claude 持续调用工具，直到得出答案。SDK 的 `tool_runner` 会驱动整个交互——模型每次请求时，它都会调用我们的 `zoom` 函数，将放大后的裁剪图像传回，并在模型作答时停止（或在达到 `max_iterations` 后停止，以防止循环失控）。

这里有三点需要注意：

- 我们同时保留**全分辨率原图**（供工具裁剪）和 Claude 实际看到的预先调整尺寸的副本（其尺寸定义了坐标空间）。`zoom` 函数会同时使用这两者。
- 提示词会**说明每张图像的尺寸和坐标约定**，让 Claude 确切知道自己使用的是哪个像素坐标空间。
- `@beta_tool` 会根据函数签名和文档字符串生成工具架构——若要添加第二个工具，只需装饰另一个函数并将其加入 `tools` 列表；运行器会按名称分派。

有一个细节需要处理：对于特别长的轮次，API 可能会在服务端暂停（`stop_reason == "pause_turn"`），而运行器目前不会自行恢复这种情况——下面的小循环会重新提交交互记录，并在发生暂停时继续执行。

```python
from anthropic import beta_tool
from anthropic.types.beta import BetaContentBlockParam, BetaMessageParam


def ask_with_zoom_tool(images, question: str, verbose: bool = True, model: str = MODEL):
    """Ask Claude a question about one or more images, with the zoom tool available."""
    if not isinstance(images, list):
        images = [images]
    originals = images
    views = [prepare_image(image) for image in originals]

    @beta_tool
    def zoom(x1: int, y1: int, x2: int, y2: int, image_index: int = 0) -> list:
        """Zoom into a rectangular region of an image to see it magnified.

        Use this whenever text, numbers, lines, or details are too small to read
        confidently in the full view. The region is cropped from the image's
        full-resolution original and scaled up to fill the image budget, so
        small elements become much easier to read. Coordinates are absolute
        pixels in the image as you see it, origin at the top-left corner.
        Zoom again on the result for even finer detail.

        Args:
            x1: Left edge of the region in pixels (origin is the image's top-left corner).
            y1: Top edge of the region in pixels.
            x2: Right edge of the region in pixels (must be greater than x1).
            y2: Bottom edge of the region in pixels (must be greater than y1).
            image_index: Which image to zoom into (0 for the first image, 1 for the second).
        """
        if not 0 <= image_index < len(originals):
            return [{"type": "text", "text": f"Error: image_index {image_index} is out of range"}]
        return handle_zoom(originals[image_index], views[image_index].size, x1, y1, x2, y2)

    content: list[BetaContentBlockParam] = []
    for i, view in enumerate(views):
        content.append({"type": "text", "text": f"Image {i} ({view.width}x{view.height} pixels):"})
        content.append(
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": pil_to_base64(view),
                },
            }
        )
    content.append(
        {
            "type": "text",
            "text": (
                f"Answer the following question about the image{'s' if len(views) > 1 else ''} "
                f"above. Coordinates are absolute pixels with the origin at the top-left corner. "
                f"Use the zoom tool to examine any detail that is too small to read confidently."
                f"\n\nThe question is: {question}"
            ),
        }
    )
    messages: list[BetaMessageParam] = [{"role": "user", "content": content}]

    runner = final = None  # bound before the loop for the type checker; the body always runs
    for _reentry in range(5):  # pause_turn re-entries are bounded, like the tool loop itself
        runner = client.beta.messages.tool_runner(
            model=model,
            max_tokens=8192,
            tools=[zoom],
            messages=messages,
            max_iterations=20,
        )
        for message in runner:
            called = [block for block in message.content if block.type == "tool_use"]
            if verbose:
                for block in called:
                    print(f"[Tool] {block.name}({block.input})")
                if called:
                    # The runner caches this response and reuses it internally, so
                    # peeking at it here does not re-run the tool. It is the
                    # tool_result message the runner sends next; its blocks are the
                    # plain dicts handle_zoom() built, so read them as such.
                    peek = cast(Any, runner.generate_tool_call_response())
                    for tool_result in peek["content"] if peek else []:
                        # An errored tool call carries a plain string instead
                        # of blocks; only successful zooms have images to show.
                        if isinstance(tool_result["content"], list):
                            show_tool_result(tool_result["content"], show_text=False)
        final = runner.until_done()
        if final.stop_reason != "pause_turn":
            break
        # The server paused a long turn; the runner doesn't resume these itself,
        # so replay the transcript so far and continue where it left off. The
        # counter records how often that happened.
        globals().setdefault("PAUSE_TURN_RESUMES", []).append(_reentry + 1)
        snapshot = {}
        runner.set_messages_params(lambda params, _out=snapshot: (_out.update(params), params)[1])
        messages = [*snapshot["messages"], {"role": "assistant", "content": final.content}]
    assert runner is not None and final is not None  # the loop ran at least once

    answer = "\n".join(block.text for block in final.content if block.type == "text")
    if not answer.strip():
        # The run ended without a text answer - usually the iteration budget ran
        # out mid-zoom. Give the model one plain turn to answer from what it has
        # (the same wrap-up the hand-written loop in the appendix uses). When the
        # budget ran out, the runner has already appended the final assistant
        # message and its tool results to the transcript, so we only append the
        # wrap-up request itself (appending the final message again would
        # duplicate its tool calls and the API would reject the transcript).
        snapshot = {}
        runner.set_messages_params(lambda params, _out=snapshot: (_out.update(params), params)[1])
        transcript = list(snapshot["messages"])
        if not (transcript and transcript[-1]["role"] == "user"):
            transcript.append({"role": "assistant", "content": final.content})
        transcript.append(
            {
                "role": "user",
                "content": (
                    "You have used your zoom budget. Answer the original question now, "
                    "based on everything you have seen."
                ),
            }
        )
        wrap_up = client.beta.messages.create(model=model, max_tokens=8192, messages=transcript)
        final = wrap_up
        answer = "\n".join(block.text for block in final.content if block.type == "text")
    if verbose:
        for block in final.content:
            if block.type == "text":
                print(f"[Assistant] {block.text}")
    # Join every text block: long answers can arrive in several, and the
    # answer is not always in the last one.
    return answer
```


## 演示：图表分析 {#demo-chart-analysis}

让我们请 Claude 分析图表。看看它如何使用缩放工具检查特定区域。

```python
print(f"Question: {question}\n")

print("Claude's analysis:\n")
final_answer = ask_with_zoom_tool(chart_image, question)

print(f"\nGround truth (we drew it): {answer}")
```


## 完整视图会骗人 {#when-the-full-view-lies}

读取小字只是失败模式的一半——另一半是*几何关系*。在同一张图表的第 48 个月，Widget-A 和 Widget-E 两条线相差约 26 个单位：在这张图中约为 8 个像素，不到一个 28×28 图像块的范围，而且附近还有一个真实的交叉点，进一步增加了判断难度。对于这样的间距，单凭图像块的粒度，根本无法判断线条的高低顺序。

不使用工具提问时，Claude 会很有把握地选错线——记录的 40 次运行中有 36 次答错。使用缩放工具后，它会放大交叉区域（反复缩放，每次裁剪都比上次更紧凑），并得出正确答案——40 次中全部答对。

> **注意：** 这组近乎并列的对比是针对上文基准测试中图表阅读能力最强的模型 `claude-fable-5` 调整的。即使使用工具，较小的模型也更容易判断错误——在我们的测试中，即使有工具可用，`claude-sonnet-5` 在 10 次尝试中也只有 1 次正确判断了这处交叉。缩放可以找回像素，但要判断几乎相触的线条交叉，仍需要模型发挥最佳的视觉推理能力。

```python
question_2 = "At month 48, which product line has the higher value: Widget-A or Widget-E?"

# Without the tool: one plain Messages call, same image
view = prepare_image(chart_image)
response = client.messages.create(
    model=MODEL,
    max_tokens=8192,
    messages=[
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": f"Answer the following question about the image below.\n\nThe question is: {question_2}",
                },
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/png",
                        "data": pil_to_base64(view),
                    },
                },
            ],
        }
    ],
)
print("WITHOUT the tool:")
print("".join(block.text for block in response.content if block.type == "text"))

print("\nWITH the zoom tool:")
ask_with_zoom_tool(chart_image, question_2)

higher = "Widget-E" if series["Widget-E"][48] > series["Widget-A"][48] else "Widget-A"
gap = abs(series["Widget-E"][48] - series["Widget-A"][48])
print(f"\nGround truth (from the data): {higher} is higher at month 48, by about {gap:.0f} units.")
```


下面展示了整个交互过程——完整视图、模型的缩放调用，以及两条线终于分开的放大裁剪图：

![缩放交互的动画演示：先显示包含问题的完整图表；不使用工具时，模型回答 Widget-A，并标记为错误；随后视图连续放大两次，每次裁剪都比上次更紧凑，直到放大的交叉区域显示第 48 个月时 Widget-E 线仍高于 Widget-A；使用工具后，模型回答 Widget-E，并标记为正确。](https://github.com/anthropics/claude-cookbooks/raw/main/images/crop_tool/zoom_demo.gif)

## 多图像对话 {#multi-image-conversations}

当对话中包含多张图像时，工具需要知道要放大*哪一张*。上面的架构定义已经包含可选的 `image_index` 参数（第一张图为 0，第二张为 1，以此类推），而 `ask_with_zoom_tool()` 接受一个列表：

```python
ask_with_zoom_tool([chart_image, other_chart], "Which of the two charts has more categories?")
```

提示词会标注每张图像的索引和像素尺寸，因此 Claude 可以指出想查看哪张图，并使用对应的坐标空间。

## 总结 {#summary}

缩放工具的模式如下：

1. **预先调整**发送给 Claude 的图像尺寸，使用 `resized_size()`，使 Claude 的像素坐标与你持有的图像一一对应——并在提示词中说明图像尺寸和左上角原点。
2. **定义缩放工具**，使其接受绝对像素坐标。
3. **从全分辨率原图裁剪**，而不是从缩小后的副本裁剪；并将裁剪区域**放大**到模型的图像预算，让小元素获得足够的视觉 token 以便读取。
4. **让 Claude 自行决定**何时以及在哪里缩放。

这种方法之所以有效，是因为 Claude 可以先查看完整图像，找出需要仔细检查的区域，再将其放大后重新读取。需要权衡的是：每次缩放调用都会增加一次模型往返，缩放后的图像也会消耗视觉 token，因此细节相关问题的准确率会提高，但延迟和 token 用量也会增加。（如果你在带有代码执行功能的智能体框架中运行 Claude，或许无需自己构建这些功能：能够运行代码的智能体通常会按需编写裁剪并放大的脚本——这就是同一种模式，只不过由智能体自行完成。）

## 附录：手动实现循环 {#appendix-the-loop-by-hand}

`tool_runner` 只是一个便捷工具；它所做的一切都可以通过普通的 `client.messages.create` 调用逐步实现。亲自了解一次其工作机制很有价值——这样也能由你自行处理每一种边界情况：无论何时出现工具调用都执行（即使轮次受 token 限制），恢复服务端暂停的轮次，当受 token 限制的轮次既没有产生工具调用也没有生成文本时，再给模型一个普通轮次来作答，并明确分派工具名称（未知名称会收到错误结果，这样即使模型编造了一个工具名称也能恢复）。

以下版本在常见情况下与运行器版本等效，但有两处刻意不同：运行器将迭代次数限制为 20 次、暂停轮次重新进入次数限制为 5 次；而此版本会一直运行到模型停止——用于生产环境时请自行添加限制。

```python
from anthropic.types import (
    ContentBlockParam,
    ImageBlockParam,
    MessageParam,
    TextBlockParam,
    ToolResultBlockParam,
)


def ask_with_zoom_tool_manual(
    images, question: str, verbose: bool = True, model: str = MODEL
) -> str:
    """Ask Claude a question about one or more images, with the zoom tool available.

    Accepts a single PIL image or a list of them. Returns Claude's final text.
    """
    originals = images if isinstance(images, list) else [images]
    views = [prepare_image(image) for image in originals]

    content: list[ContentBlockParam] = [
        {
            "type": "text",
            "text": f"Answer the following question about the image below.\n\nThe question is: {question}",
        }
    ]
    for i, view in enumerate(views):
        label = f"Image {i}" if len(views) > 1 else "The image"
        content.append({"type": "text", "text": f"\n{label} is {view.width}x{view.height} pixels:"})
        content.append(
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": pil_to_base64(view),
                },
            }
        )
    content.append(
        {
            "type": "text",
            "text": (
                "\nPixel coordinates start at (0, 0) in the top-left corner, with x increasing "
                "to the right and y increasing downward. Use the zoom tool to examine small "
                "details like legends, axis labels, and closely spaced values."
            ),
        }
    )

    messages: list[MessageParam] = [{"role": "user", "content": content}]
    nudged = False

    while True:
        response = client.messages.create(
            model=model, max_tokens=8192, tools=[ZOOM_TOOL], messages=messages
        )

        if verbose:
            for block in response.content:
                if block.type == "text":
                    print(f"[Assistant] {block.text}")
                elif block.type == "tool_use":
                    print(f"[Tool] zoom({block.input})")

        if response.stop_reason == "pause_turn":
            # The model paused a long turn; hand it back as-is and let it continue.
            messages.append({"role": "assistant", "content": response.content})
            continue

        tool_calls = [block for block in response.content if block.type == "tool_use"]

        if tool_calls:
            # Execute the tool calls and continue — keyed on the presence of the
            # calls rather than on stop_reason, so a turn that emitted a complete
            # call and then hit the token cap still gets its tool result.
            messages.append({"role": "assistant", "content": response.content})

            tool_results: list[ToolResultBlockParam] = []
            for block in tool_calls:
                if block.name != "zoom":
                    # Dispatch by name: when you add more tools, route each name
                    # to its handler here. Unknown names get an error result.
                    tool_results.append(
                        {
                            "type": "tool_result",
                            "tool_use_id": block.id,
                            "content": f"Unknown tool: {block.name}",
                            "is_error": True,
                        }
                    )
                    continue
                # block.input is typed loosely; the tool call's arguments arrive as a dict.
                inputs = dict(cast(Mapping[str, Any], block.input))
                image_index = inputs.pop("image_index", 0)
                if not 0 <= image_index < len(originals):
                    result: list[TextBlockParam | ImageBlockParam] = [
                        {
                            "type": "text",
                            "text": f"Error: image_index {image_index} is out of range",
                        }
                    ]
                else:
                    try:
                        result = handle_zoom(
                            originals[image_index], views[image_index].size, **inputs
                        )
                    except TypeError as e:
                        # A malformed call (e.g. a missing coordinate, possible when a
                        # turn is cut off mid-call) gets an error result back, so the
                        # model can correct itself instead of crashing the loop.
                        result = [{"type": "text", "text": f"Error: invalid zoom arguments ({e})"}]
                if verbose:
                    show_tool_result(result, show_text=False)
                tool_results.append(
                    {"type": "tool_result", "tool_use_id": block.id, "content": result}
                )

            messages.append({"role": "user", "content": tool_results})
            continue

        if (
            response.stop_reason == "max_tokens"
            and not any(block.type == "text" for block in response.content)
            and response.content
            and not nudged
        ):
            # The turn hit the token cap mid-thought: no answer text, no tool call.
            # Hand the partial turn back and ask for a concise wrap-up (once).
            nudged = True
            messages.append({"role": "assistant", "content": response.content})
            messages.append(
                {
                    "role": "user",
                    "content": "You ran out of output tokens. State your final answer concisely now.",
                }
            )
            continue

        # Join every text block of the final turn: models that think can emit
        # several, and the answer is not always in the last one.
        return "\n".join(block.text for block in response.content if block.type == "text")
```
