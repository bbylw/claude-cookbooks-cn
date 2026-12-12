---
title: '前端美学：提示词指南'
description: 'Claude 能够生成高质量的前端界面，但如果没有指导，它往往会倾向于通用、保守的设计。本指南将介绍如何通过提示词引导 Claude，生成更具特色、更精致的成果。'
lastUpdated: 2025-10-21
sidebar:
  order: 1
---

Claude 能够生成高质量的前端界面，但如果没有指导，它往往会倾向于通用、保守的设计。本指南将介绍如何通过提示词引导 Claude，生成更具特色、更精致的成果。

## 如何编写提示词以获得更好的输出 {#prompting-for-better-outputs}

Claude 对设计原则、排版和色彩理论有深入的了解，但除非明确鼓励，否则它通常会默认选择稳妥方案。经过反复尝试，我们发现以下三种策略能持续带来更好的结果：

1. **引导具体的设计维度**——分别引导 Claude 关注排版、色彩、动效和背景
2. **参考设计灵感来源**——推荐 IDE 主题或文化美学等灵感来源，但不要过度限定
3. **指出常见的默认选择**——明确告诉 Claude 避免采用它常见的通用设计

下面的提示词将这些策略应用于四个关键设计领域。

## 提示词 {#the-prompt}

要实现这些改动，可以将以下提示词部分附加到系统提示词或 CLAUDE.md 文件中。

```python
DISTILLED_AESTHETICS_PROMPT = """
<frontend_aesthetics>
You tend to converge toward generic, "on distribution" outputs. In frontend design, this creates what users call the "AI slop" aesthetic. Avoid this: make creative, distinctive frontends that surprise and delight. Focus on:

Typography: Choose fonts that are beautiful, unique, and interesting. Avoid generic fonts like Arial and Inter; opt instead for distinctive choices that elevate the frontend's aesthetics.

Color & Theme: Commit to a cohesive aesthetic. Use CSS variables for consistency. Dominant colors with sharp accents outperform timid, evenly-distributed palettes. Draw from IDE themes and cultural aesthetics for inspiration.

Motion: Use animations for effects and micro-interactions. Prioritize CSS-only solutions for HTML. Use Motion library for React when available. Focus on high-impact moments: one well-orchestrated page load with staggered reveals (animation-delay) creates more delight than scattered micro-interactions.

Backgrounds: Create atmosphere and depth rather than defaulting to solid colors. Layer CSS gradients, use geometric patterns, or add contextual effects that match the overall aesthetic.

Avoid generic AI-generated aesthetics:
- Overused font families (Inter, Roboto, Arial, system fonts)
- Clichéd color schemes (particularly purple gradients on white backgrounds)
- Predictable layouts and component patterns
- Cookie-cutter design that lacks context-specific character

Interpret creatively and make unexpected choices that feel genuinely designed for the context. Vary between light and dark themes, different fonts, different aesthetics. You still tend to converge on common choices (Space Grotesk, for example) across generations. Avoid this: it is critical that you think outside the box!
</frontend_aesthetics>
"""
```


## 效果 {#results}

以下是使用和未使用上述提示词部分生成的界面效果。

在没有指导的情况下，Claude 通常会默认采用白色和紫色背景的简单设计。使用美学提示词后，它会生成更多样、更具视觉吸引力的设计。

### 示例 1：SaaS 落地页 {#example-1-saas-landing-page}
**提示词：** `"为项目管理工具创建一个 SaaS 落地页"`

<table>
<tr>
<td width="50%" valign="top">

**未使用美学提示词**

![未提供美学指导时的基准输出](https://github.com/anthropics/claude-cookbooks/raw/main/images/frontend_aesthetics/baseline_saas.png)

</td>
<td width="50%" valign="top">

**使用美学提示词**

![使用提炼后的美学提示词生成的增强输出](https://github.com/anthropics/claude-cookbooks/raw/main/images/frontend_aesthetics/distilled_saas.png)

</td>
</tr>
</table>

### 示例 2：博客文章 {#example-2-blog-post}
**提示词：** `"构建一个博客文章布局，包含作者简介、阅读时长和相关文章"`

<table>
<tr>
<td width="50%" valign="top">

**未使用美学提示词**

![未提供美学指导时的基准作品集](https://github.com/anthropics/claude-cookbooks/raw/main/images/frontend_aesthetics/baseline_portfolio.png)

</td>
<td width="50%" valign="top">

**使用美学提示词**

![使用提炼后的美学提示词生成的增强作品集](https://github.com/anthropics/claude-cookbooks/raw/main/images/frontend_aesthetics/distilled_portfolio.png)

</td>
</tr>
</table>

### 示例 3：管理表格 {#example-3-admin-table}
**提示词：** `"创建一个管理面板，其中包含显示用户、用户角色和操作按钮的数据表格"`

<table>
<tr>
<td width="50%" valign="top">

**未使用美学提示词**

![未提供美学指导时的基准仪表板](https://github.com/anthropics/claude-cookbooks/raw/main/images/frontend_aesthetics/baseline_dashboard.png)

</td>
<td width="50%" valign="top">

**使用美学提示词**

![使用提炼后的美学提示词生成的增强仪表板](https://github.com/anthropics/claude-cookbooks/raw/main/images/frontend_aesthetics/distilled_dashboard.png)

</td>
</tr>
</table>

## 亲自试试 {#try-it-yourself}

首先，设置辅助函数：

```python
import html
import os
import re
import time
import webbrowser
from datetime import datetime
from pathlib import Path

from anthropic import Anthropic
from IPython.display import HTML as DisplayHTML
from IPython.display import display

client = Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))


def save_html(html_content):
    os.makedirs("html_outputs", exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    filepath = f"html_outputs/{timestamp}.html"
    with open(filepath, "w") as f:
        f.write(html_content)
    return filepath


def extract_html(text):
    pattern = r"```(?:html)?\s*(.*?)\s*```"
    matches = re.findall(pattern, text, re.DOTALL)
    return matches[0] if matches else None


def open_in_browser(filepath):
    abs_path = Path(filepath).resolve()
    webbrowser.open(f"file://{abs_path}")
    print(f"🌐 Opened in browser: {filepath}")


def generate_html_with_claude(system_prompt, user_prompt):
    print("🚀 Generating HTML...\n")

    full_response = ""
    start_time = time.time()
    display_id = display(DisplayHTML(""), display_id=True)

    with client.messages.stream(
        model="claude-sonnet-5-5",
        max_tokens=64000,
        system=system_prompt,
        messages=[{"role": "user", "content": user_prompt}],
    ) as stream:
        for text in stream.text_stream:
            full_response += text
            escaped_text = html.escape(full_response)
            display_html = f"""
            <div id="stream-container" style="border: 2px solid #667eea; border-radius: 8px; padding: 16px; background: #f8f9fa; max-height: 500px; overflow-y: auto;">
                <pre style="margin: 0; font-family: monospace; font-size: 12px; color: #2d2d2d; white-space: pre-wrap; word-wrap: break-word;">{escaped_text}</pre>
            </div>
            <script>
                requestAnimationFrame(() => {{
                    const container = document.getElementById('stream-container');
                    if (container) {{
                        container.scrollTop = container.scrollHeight;
                    }}
                }});
            </script>
            """
            display_id.update(DisplayHTML(display_html))

    elapsed = time.time() - start_time
    escaped_text = html.escape(full_response)
    final_html = f"""
    <div style="border: 2px solid #28a745; border-radius: 8px; padding: 16px; background: #f8f9fa; max-height: 500px; overflow-y: auto;">
        <pre style="margin: 0; font-family: monospace; font-size: 12px; color: #2d2d2d; white-space: pre-wrap; word-wrap: break-word;">{escaped_text}</pre>
    </div>
    """
    display_id.update(DisplayHTML(final_html))

    print(f"\n✅ Complete in {elapsed:.1f}s\n")

    html_content = extract_html(full_response)
    if html_content is None:
        print("❌ Error: Could not extract HTML from response.")
        raise ValueError("Failed to extract HTML from Claude's response.")

    filepath = save_html(html_content)
    print(f"💾 HTML saved to: {filepath}")
    open_in_browser(filepath)

    return filepath
```


使用美学提示词生成：

```python
BASE_SYSTEM_PROMPT = """
You are an expert frontend engineer skilled at crafting beautiful, performant frontend applications.

<tech_stack>
Use vanilla HTML, CSS, & Javascript. Use Tailwind CSS for your CSS variables.
</tech_stack>

<output>
Generate complete, self-contained HTML code for the requested frontend application. Include all CSS and JavaScript inline.

CRITICAL: You must wrap your HTML code in triple backticks with html language identifier like this:
```html
<!DOCTYPE html>
<html>
...
</html>
```

Our parser depends on this format - do not deviate from it!
</output>
"""

USER_PROMPT = "Create a SaaS landing page for a project management tool"

# Generate with distilled aesthetics prompt
generate_html_with_claude(BASE_SYSTEM_PROMPT + "\n\n" + DISTILLED_AESTHETICS_PROMPT, USER_PROMPT)
```


## 单独提示 {#isolated-prompting}

完整的美学提示词适用于一般场景，但有时你可能希望针对特定方面进行控制。你可以单独指定某个维度（排版、色彩、动效），也可以锁定特定主题。这样可以缩短生成时间，并让结果更可预测。

### 示例 1：仅调整排版 {#example-1-typography-only}

如果你只想改进某个方面，而不改变其他方面，可以单独指定一个设计维度：

```python
TYPOGRAPHY_PROMPT = """
<use_interesting_fonts>
Typography instantly signals quality. Avoid using boring, generic fonts.

**Never use:** Inter, Roboto, Open Sans, Lato, default system fonts

**Impact choices:**
- Code aesthetic: JetBrains Mono, Fira Code, Space Grotesk
- Editorial: Playfair Display, Crimson Pro, Fraunces
- Startup: Clash Display, Satoshi, Cabinet Grotesk
- Technical: IBM Plex family, Source Sans 3
- Distinctive: Bricolage Grotesque, Obviously, Newsreader

**Pairing principle:** High contrast = interesting. Display + monospace, serif + geometric sans, variable font across weights.

**Use extremes:** 100/200 weight vs 800/900, not 400 vs 600. Size jumps of 3x+, not 1.5x.

Pick one distinctive font, use it decisively. Load from Google Fonts. State your choice before coding.
</use_interesting_fonts>
"""

# Generate with typography-only guidance
generate_html_with_claude(BASE_SYSTEM_PROMPT + "\n\n" + TYPOGRAPHY_PROMPT, USER_PROMPT)
```


### 示例 2：限定主题 {#example-2-theme-constraint}

如果你希望多次生成的结果保持一致的主题风格，可以锁定特定的美学风格：

```python
SOLARPUNK_THEME_PROMPT = """
<always_use_solarpunk_theme>
Always design with Solarpunk aesthetic:
- Warm, optimistic color palettes (greens, golds, earth tones)
- Organic shapes mixed with technical elements
- Nature-inspired patterns and textures
- Bright, hopeful atmosphere
- Retro-futuristic typography
</always_use_solarpunk_theme>
"""

# Generate with theme constraint
generate_html_with_claude(
    BASE_SYSTEM_PROMPT + "\n\n" + SOLARPUNK_THEME_PROMPT,
    "Create a dashboard for renewable energy monitoring",
)
```


## 总结 {#summary}

Claude 具备出色的设计能力，但默认情况下会选择稳妥、通用的方案。本指南中的方法——指定具体的设计维度、参考明确的灵感来源，以及明确要求避开常见的默认选择——能够稳定地生成更具特色的成果。完整的美学提示词适合作为基础方案。若需要更精细的控制，可以使用单独提示来聚焦特定方面，或让多次生成的结果保持特定主题。
