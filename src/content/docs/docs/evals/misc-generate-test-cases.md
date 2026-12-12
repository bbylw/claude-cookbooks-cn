---
title: '为提示词模板生成合成测试数据'
description: '假设你有一个大致如下的提示词：'
lastUpdated: 2024-08-16
sidebar:
  order: 2
---

假设你有一个大致如下的提示词：

"""以下是我希望你分析的一些内容：

<thing>
{{thing1}}
</thing>
<thing>
{{thing2}}
</thing>

这些内容是[内容描述]。请仔细阅读，并[执行某项任务]。"""

这里我们把 thing1 和 thing2 称为“变量”——你希望提示词在 thing1 和 thing2 取许多不同值时都能正常发挥作用。

如何测试这个提示词模板？也许你有一些真实值可以代入。但也许你没有，或者出于隐私原因，不能用手头已有的值进行测试。别担心——Claude 可以编造一些！本指南将演示如何使用 Claude 和 Claude API 为提示词生成合成测试数据。其中包含用于从模板中提取变量、构建示例区块、生成测试用例以及迭代优化结果的函数。这样做有两方面的好处：

1. 提示词评估  
你可以用这些测试用例，了解 Claude 在真实场景示例中的表现。

2. 使用多样本示例改进提示词  
向 Claude 提供示例或许是提升其表现的最佳方法。本笔记本可以帮助你生成逼真的输入，而这正是获得理想输入／输出对的关键一步。

```bash
%pip install -q anthropic IPython python-dotenv
```


```python
import re

import anthropic
from dotenv import load_dotenv

load_dotenv()  # reads ANTHROPIC_API_KEY from .env if present

CLIENT = anthropic.Anthropic()
MODEL_NAME = "claude-sonnet-5-5"
```


我们先定义一些将在整个笔记本中使用的辅助函数。

```python
# First, we have the `extract_variables` function,
# It takes in a prompt template and extracts the double-mustache-bracketed "variables" contained.
def extract_variables(prompt_template):
    """Extract variables from a prompt template."""
    pattern = r"{{([^}]+)}}"
    variables = re.findall(pattern, prompt_template)
    return set(variables)


# Next, we have `construct_variables_names`, which just joins them together connected by newlines.
def construct_variables_names(prompt_template):
    """Construct a string of variable names from a prompt template."""
    variables = extract_variables(prompt_template)
    return "\n".join(variables)


# The `construct_variables_block` function takes in the list of variables, and constructs a "variables block"
# The variables block might look like this, if the variables were 'animal' and 'topic':
"""
<animal>
[a full, complete, value for the variable "animal"]
</animal>
<topic>
[a full, complete, value for the variable "topic"]
</topic>
"""


def construct_variables_block(prompt_template):
    """Construct a variables block for the synthetic test data prompt."""
    variables = extract_variables(prompt_template)
    output = ""
    for v in variables:
        output += f"<{v}>\n"
        output += f'[a full, complete, value for the variable "{v}". (You do not need to repeat the variable name inside the tags.)]\n'
        output += f"</{v}>\n"
    return output.strip()


# `construct_examples` takes a dictionary of {variable: value} and constructs an XML-formatted example.
# E.g. if the dict is
# {'animal': 'cat', 'topic': 'movement patterns'}, then the example would be
"""
<example>
<variables>
<animal>
cat
</animal>
<topic>
movement patterns
</topic>
</variables>
</example>
"""


def construct_example_block(variable_dict):
    """Construct an example block from a dictionary of variables."""
    output = "<example>\n<variables>\n"
    for k, v in variable_dict.items():
        output += f"<{k}>\n{v}\n</{k}>\n"
    output = output.strip()
    output += "\n</variables>\n</example>"
    return output
```


## 用于生成数据的提示词模板 {#prompt-template-for-generating-the-data}

这些提示词模板的总体思路是：接收用户提交的、包含变量的提示词模板，并为变量构造一些值来填充模板。

下面实际上有两个提示词模板：一个假设用户已经提供了变量值示例，另一个则不作此假设。

这两个模板的共同点是，都会先向 Claude 说明情境背景，然后要求 Claude 在输出测试用例之前，分别仔细思考每个变量的规范，以及用户提供的整个提示词模板。

```python
# Formatting Prompt Templates for Synthetic Evaluations

# This function prepares the prompt template for generating synthetic test data.


def format_prompt_template_for_synth_evals(prompt_template, examples=None):
    """Format a prompt template for synthetic evaluations."""
    synth_test_data_prompt_template_with_example = """<Prompt Template>
{{PROMPT_TEMPLATE}}
</Prompt Template>

Your job is to construct a test case for the prompt template above. This template contains "variables", which are placeholders to be filled in later. In this case, the variables are:

<variables>
{{CONSTRUCT_VARIABLES_NAMES}}
</variables>

Here are the example test cases provided by the user.
<examples>
{{EXAMPLES}}
</examples>

First, in <planning> tags, do the following:

1. Summarize the prompt template. What is the goal of the user who created it?
2. For each variable in <variables>, carefully consider what a paradigmatic, realistic example of that variable would look like. You'll want to note who will be responsible "in prod" for supplying values. Written by a human "end user"? Downloaded from a website? Extracted from a database? Think about things like length, format, and tone in addition to semantic content. Use the examples provided by the user to guide this exercise. The goal is to acquire a sense of the statistical distribution the examples are being drawn from. The example you write should be drawn from that same distribution, but sufficiently different from the examples that it provides additional signal. A tricky balancing act, but I have faith in you.

Once you're done, output a test case for this prompt template with a full, complete, value for each variable. The output format should consist of a tagged block for each variable, with the value inside the block, like the below:

<variables>
{{CONSTRUCT_VARIABLES_BLOCK}}
</variables>"""

    synth_test_data_prompt_template_without_example = """<Prompt Template>
{{PROMPT_TEMPLATE}}
</Prompt Template>

Your job is to construct a test case for the prompt template above. This template contains "variables", which are placeholders to be filled in later. In this case, the variables are:

<variables>
{{CONSTRUCT_VARIABLES_NAMES}}
</variables>

First, in <planning> tags, do the following:

1. Summarize the prompt template. What is the goal of the user who created it?
2. For each variable in <variables>, carefully consider what a paradigmatic, realistic example of that variable would look like. You'll want to note who will be responsible "in prod" for supplying values. Written by a human "end user"? Downloaded from a website? Extracted from a database? Think about things like length, format, and tone in addition to semantic content.

Then, output a test case for this prompt template with a full, complete, value for each variable. The output format should consist of a tagged block for each variable, with the value inside the block, like the below:
<variables>
{{CONSTRUCT_VARIABLES_BLOCK}}
</variables>"""

    if examples:
        examples_block = "\n".join([construct_example_block(example) for example in examples])
        return (
            synth_test_data_prompt_template_with_example.replace(
                "{{PROMPT_TEMPLATE}}", prompt_template
            )
            .replace("{{CONSTRUCT_VARIABLES_NAMES}}", construct_variables_names(prompt_template))
            .replace("{{CONSTRUCT_VARIABLES_BLOCK}}", construct_variables_block(prompt_template))
            .replace("{{EXAMPLES}}", examples_block)
        )
    else:
        return (
            synth_test_data_prompt_template_without_example.replace(
                "{{PROMPT_TEMPLATE}}", prompt_template
            )
            .replace("{{CONSTRUCT_VARIABLES_NAMES}}", construct_variables_names(prompt_template))
            .replace("{{CONSTRUCT_VARIABLES_BLOCK}}", construct_variables_block(prompt_template))
        )
```


接下来，再定义一个快速的辅助函数，用于填充适当的提示词模板并调用 Claude。

```python
def get_test_data(prompt_template, examples, custom_planning=None):
    """Generate test data using the Claude API."""
    synth_eval_prompt_ready = format_prompt_template_for_synth_evals(prompt_template, examples)

    if custom_planning:
        # Hand Claude an edited plan in the user turn so it follows that plan instead of writing
        # its own. (custom_planning already includes the <planning></planning> tags.)
        synth_eval_prompt_ready += (
            "\n\nUse exactly this plan instead of writing your own <planning>:\n"
            + custom_planning
            + "\n\nThen output the <variables> block."
        )

    messages = [
        {
            "role": "user",
            "content": synth_eval_prompt_ready,
        }
    ]

    response = CLIENT.messages.create(
        max_tokens=8000,
        messages=messages,
        model=MODEL_NAME,
    )
    # The response can start with a thinking block, so read the text block rather than content[0].
    message = next(block.text for block in response.content if block.type == "text")

    return message
```


```python
# We'll use this function to sample Claude's response to the filled-in template,
# once we have our example values/test case.


def call_claude_with_template(prompt_template, variables):
    """Call Claude with a filled prompt template."""
    filled_template = prompt_template
    for var, value in variables.items():
        filled_template = filled_template.replace(f"{{{{{var}}}}}", value)

    response = CLIENT.messages.create(
        max_tokens=8000,
        messages=[
            {
                "role": "user",
                "content": filled_template,
            }
        ],
        model=MODEL_NAME,
    )
    # The response can start with a thinking block, so read the text block rather than content[0].
    message = next(block.text for block in response.content if block.type == "text")

    return message
```


现在，我们可以开始把这些部分组合起来了。首先，在这里输入你的提示词模板。

```python
# Replace this with your prompt template!
# Use double-brackets to indicate variables
# Here's an example:
prompt_template = """You are a customer support bot for Acme Corporation.
Here is an FAQ with Acme's relevant policies:

<documents>
{{DOCUMENTS}}
</documents>

Please respond to this customer support question using details from the policies:

<question>
{{QUESTION}}
</question>"""

variables = extract_variables(prompt_template)
print("\nIdentified variables:")
for var in variables:
    print(f"- {var}")
```


接下来，如果你有任何“金标准示例”，即理想的输入和输出，可以在这里输入。目前代码已注释掉。

```python
planning_text = None
USER_EXAMPLES = []

# if input("\nDo you want to provide an example value for your variables? (y/n): ").lower() == 'y':
#     example = {}
#     for var in variables:
#         example[var] = input(f"Enter an example value for {var}: ")
#     USER_EXAMPLES.append(example)
```


然后，我们可以用这些信息填充测试用例生成提示词模板，并生成一个测试用例！

```python
result = get_test_data(prompt_template, USER_EXAMPLES, planning_text)
```


现在，让我们看看这个测试用例，以及 Claude 用来生成它的规划。

```python
planning_match = re.search(r"<planning>(.*?)</planning>", result, re.DOTALL)
if planning_match and not planning_text:
    planning_text = "<planning>\n" + planning_match.group(1).strip() + "\n</planning>"

extracted_variables = {}
for var in variables:
    var_match = re.search(f"<{var}>(.*?)</{var}>", result[result.index("<variables>") :], re.DOTALL)
    if var_match:
        extracted_variables[var] = var_match.group(1).strip()

USER_EXAMPLES.append(extracted_variables)

print("~~~~~~~~~~~\nGenerated test case:\n~~~~~~~~~~~")
for var, value in extracted_variables.items():
    print(f"{var}:\n{value}\n")

print("~~~~~~~~~~~\nPlanning:\n~~~~~~~~~~~")
print(planning_text)
```


接下来有几种做法。我们可以生成更多测试用例，也可以编辑 Claude 的规划逻辑。我们来稍微编辑一下 Claude 的规划逻辑。也许我们知道 ACME 的文档使用了编号行。其他一些贴近现实的修改方式包括：

- 让 Claude 提醒自己生成更长、更详细的文档。
- 让 Claude 提醒自己将客户支持查询的语气调整得更正式或更随意。

```python
planning_text = planning_text.replace(
    "each with a question and answer format",
    "each with a question and answer format and associated number.",
)
# You might have slightly different planning text and therefore need to rewrite the replace.
```


现在重置示例，但把编辑后的规划文本传回给 Claude。`get_test_data` 会将其附加到提示词中，并告诉 Claude 遵循该规划，而不是重新编写一份规划。

```python
USER_EXAMPLES = []
result = get_test_data(prompt_template, USER_EXAMPLES, planning_text)
```


现在来看看新的结果。

```python
# Copied and pasted from a cell above.
planning_match = re.search(r"<planning>(.*?)</planning>", result, re.DOTALL)
if planning_match and not planning_text:
    planning_text = "<planning>\n" + planning_match.group(1).strip() + "\n</planning>"

extracted_variables = {}
for var in variables:
    var_match = re.search(f"<{var}>(.*?)</{var}>", result[result.index("<variables>") :], re.DOTALL)
    if var_match:
        extracted_variables[var] = var_match.group(1).strip()

USER_EXAMPLES.append(extracted_variables)

print("~~~~~~~~~~~\nGenerated test case:\n~~~~~~~~~~~")
for var, value in extracted_variables.items():
    print(f"{var}:\n{value}\n")

print("~~~~~~~~~~~\nPlanning:\n~~~~~~~~~~~")
print(planning_text)
```


很好，它生成了编号的问答！

我们再生成一个示例。这次会用到已有的示例，所以希望结果能有所不同，并且足够有趣。

```python
result = get_test_data(prompt_template, USER_EXAMPLES, planning_text)
```


```python
# Copied and pasted from a cell above.
planning_match = re.search(r"<planning>(.*?)</planning>", result, re.DOTALL)
if planning_match and not planning_text:
    planning_text = "<planning>\n" + planning_match.group(1).strip() + "\n</planning>"

extracted_variables = {}
for var in variables:
    var_match = re.search(f"<{var}>(.*?)</{var}>", result[result.index("<variables>") :], re.DOTALL)
    if var_match:
        extracted_variables[var] = var_match.group(1).strip()

USER_EXAMPLES.append(extracted_variables)

print("~~~~~~~~~~~\nGenerated test case:\n~~~~~~~~~~~")
for var, value in extracted_variables.items():
    print(f"{var}:\n{value}\n")

print("~~~~~~~~~~~\nPlanning:\n~~~~~~~~~~~")
print(planning_text)
```


内容仍然围绕 ACME 公司，但问题不同，知识库也不同。

接下来就任你发挥了——你可以通过循环运行代码来生成更多测试用例，进一步编辑规划，用这些测试用例评估 Claude，并将创建的测试用例及其金标准答案作为多样本示例加入提示词。

要获得金标准答案，你可以从头自行编写，也可以让 Claude 先写出答案，再按自己的需要进行编辑。随着提示词缓存的出现，现在正是往提示词中添加大量示例以提升表现的好时机。
