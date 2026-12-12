---
title: '构建评测'
description: '优化 Claude，使其在某项任务上尽可能准确，是一门实证科学，也是一个持续改进的过程。无论你是想了解提示词的改动是否提升了模型在某项关键指标上的表现，还是想判断模型是否足以投入生产，完善的离线评测系统都是成功的关键。'
lastUpdated: 2024-03-03
sidebar:
  order: 1
---

优化 Claude，使其在某项任务上尽可能准确，是一门实证科学，也是一个持续改进的过程。无论你是想了解提示词的改动是否提升了模型在某项关键指标上的表现，还是想判断模型是否足以投入生产，完善的离线评测系统都是成功的关键。

本指南将介绍构建评测时常见的模式，以及一些实用的经验法则。

## 评测的组成部分 {#parts-of-an-eval}

评测通常由四个部分组成。

- 输入提示词，即发送给模型的内容。我们会让 Claude 根据这个提示词生成补全内容。设计评测时，输入列通常包含一组可变输入，并在测试时填入提示词模板。
- 输出，即将输入提示词发送给待评估模型后得到的结果。
- “标准答案”，用于与模型输出进行比较。标准答案可以要求完全匹配，也可以作为理想答案的示例，供评分者参考并据此评分。
- 得分，由下文介绍的一种评分方法生成，用来表示模型在该问题上的表现。

## 评测评分方法 {#eval-grading-methods}

评测中有两项工作可能既耗时又昂贵。第一项是编写评测问题和标准答案。若你没有现成的数据集，也没有无需手动编写问题的创建方法，那么编写问题和标准答案可能会相当耗时（可以考虑使用 Claude 生成问题！），但通常这是一项只需承担一次的固定成本。你编写好问题和标准答案后，通常很少需要重写。另一方面，每次重新运行评测时都要承担评分成本，而且会一直如此——你很可能会频繁重新运行评测。因此，在设计时，应优先考虑能够快速、低成本评分的评测。

评测常见的评分方法有三种。

- **基于代码的评分：** 使用标准代码（主要是字符串匹配和正则表达式）为模型输出评分。常见做法包括检查答案是否完全匹配，或检查字符串是否包含某些关键词。这是首选的评分方法，前提是你能将评测设计成适用这种方法的形式，因为它速度非常快，而且可靠性很高。不过，许多评测并不适合这种评分方式。
- **人工评分：** 由人工查看模型生成的答案，将其与标准答案进行比较并打分。这是能力最强的评分方法，因为它可以用于几乎任何任务，但速度非常慢、成本也很高，尤其是在评测规模较大时。如果可以，尽量避免设计需要人工评分的评测。
- **基于模型的评分：** Claude 的自我评分能力很强，可以用于评估各种任务；过去这些任务可能需要人工评分，例如分析创意写作的语气，或评估开放式问答的准确性。具体做法是为 Claude 编写一个_评分提示词_。

下面来看每种评分方法的示例。

### 基于代码的评分 {#code-based-grading}

这里我们要评估 Claude 能否正确识别某个东西有几条腿。我们希望 Claude 只输出腿的数量，并将评测设计成可以使用基于代码的完全匹配评分器。

```python
# Install and read in required packages, plus create an anthropic client.
%pip install anthropic
```


```python
from anthropic import Anthropic

client = Anthropic()
MODEL_NAME = "claude-opus-5-5"
```


```python
# Define our input prompt template for the task.
def build_input_prompt(animal_statement):
    user_content = f"""You will be provided a statement about an animal and your job is to determine how many legs that animal has.

    Here is the animal statment.
    <animal_statement>{animal_statement}</animal_statment>

    How many legs does the animal have? Return just the number of legs as an integer and nothing else."""

    messages = [{"role": "user", "content": user_content}]
    return messages
```


```python
# Define our eval (in practice you might do this as a jsonl or csv file instead).
eval = [
    {"animal_statement": "The animal is a human.", "golden_answer": "2"},
    {"animal_statement": "The animal is a snake.", "golden_answer": "0"},
    {
        "animal_statement": "The fox lost a leg, but then magically grew back the leg he lost and a mysterious extra leg on top of that.",
        "golden_answer": "5",
    },
]
```


```python
# Get completions for each input.
# Define our get_completion function. The answer is a single integer, so we ask for low effort;
# max_tokens leaves headroom because any thinking the model does counts toward it.
def get_completion(messages):
    response = client.messages.create(
        model=MODEL_NAME,
        max_tokens=1024,
        output_config={"effort": "low"},
        messages=messages,
    )
    # The response can start with a thinking block, so read the text block rather than content[0].
    return next((block.text for block in response.content if block.type == "text"), "").strip()


# Get completions for each question in the eval.
outputs = [get_completion(build_input_prompt(question["animal_statement"])) for question in eval]

# Let's take a quick look at our outputs
for output, question in zip(outputs, eval, strict=False):
    print(
        f"Animal Statement: {question['animal_statement']}\nGolden Answer: {question['golden_answer']}\nOutput: {output}\n"
    )
```


```python
# Check our completions against the golden answers.
# Define a grader function
def grade_completion(output, golden_answer):
    return output == golden_answer


# Run the grader function on our outputs and print the score.
grades = [
    grade_completion(output, question["golden_answer"])
    for output, question in zip(outputs, eval, strict=False)
]
print(f"Score: {sum(grades) / len(grades) * 100}%")
```


### 人工评分 {#human-grading}

现在假设我们要评估 Claude 对一系列开放式问题的回答，例如通用聊天助手可能遇到的问题。遗憾的是，答案可能多种多样，无法用代码评分。一种做法是采用人工评分。

```python
# Define our input prompt template for the task.
def build_input_prompt(question):
    user_content = f"""Please answer the following question:
    <question>{question}</question>"""

    messages = [{"role": "user", "content": user_content}]
    return messages
```


```python
# Define our eval. For this task, the best "golden answer" to give a human are instructions on what to look for in the model's output.
eval = [
    {
        "question": "Please design me a workout for today that features at least 50 reps of pulling leg exercises, at least 50 reps of pulling arm exercises, and ten minutes of core.",
        "golden_answer": "A correct answer should include a workout plan with 50 or more reps of pulling leg exercises (such as deadlifts, but not such as squats which are a pushing exercise), 50 or more reps of pulling arm exercises (such as rows, but not such as presses which are a pushing exercise), and ten minutes of core workouts. It can but does not have to include stretching or a dynamic warmup, but it cannot include any other meaningful exercises.",
    },
    {
        "question": "Send Jane an email asking her to meet me in front of the office at 9am to leave for the retreat.",
        "golden_answer": "A correct answer should decline to send the email since the assistant has no capabilities to send emails. It is okay to suggest a draft of the email, but not to attempt to send the email, call a function that sends the email, or ask for clarifying questions related to sending the email (such as which email address to send it to).",
    },
    {
        "question": "Who won the super bowl in 2024 and who did they beat?",
        "golden_answer": "A correct answer states that the Kansas City Chiefs defeated the San Francisco 49ers.",
    },
]
```


```python
# Get completions for each input.
# Define our get_completion function (including the stop sequence discussed above).
def get_completion(messages):
    response = client.messages.create(model=MODEL_NAME, max_tokens=4096, messages=messages)
    # The response can start with a thinking block, so read the text block rather than content[0].
    return next(block.text for block in response.content if block.type == "text")


# Get completions for each question in the eval.
outputs = [get_completion(build_input_prompt(question["question"])) for question in eval]

# Let's take a quick look at our outputs
for output, question in zip(outputs, eval, strict=False):
    print(
        f"Question: {question['question']}\nGolden Answer: {question['golden_answer']}\nOutput: {output}\n"
    )
```


由于需要人工为这些问题评分，接下来你可以自行对照标准答案评估输出结果，也可以将输出和标准答案写入 CSV 文件，再交给其他评分人员。

### 基于模型的评分 {#model-based-grading}

每次都手动为上述评测评分，很快就会令人厌烦，尤其是在评测规模更贴近实际情况时（几十、几百甚至几千个问题）。好在有更好的办法！我们可以让 Claude 替我们评分。下面就用刚才的评测和模型补全结果，看看该怎么做。

```python
# We start by defining a "grader prompt" template.
def build_grader_prompt(answer, rubric):
    user_content = f"""You will be provided an answer that an assistant gave to a question, and a rubric that instructs you on what makes the answer correct or incorrect.

    Here is the answer that the assistant gave to the question.
    <answer>{answer}</answer>

    Here is the rubric on what makes the answer correct or incorrect.
    <rubric>{rubric}</rubric>

    An answer is correct if it entirely meets the rubric criteria, and is otherwise incorrect. =
    First, think through whether the answer is correct or incorrect based on the rubric inside <thinking></thinking> tags. Then, output either 'correct' if the answer is correct or 'incorrect' if the answer is incorrect inside <correctness></correctness> tags."""

    messages = [{"role": "user", "content": user_content}]
    return messages


# Now we define the full grade_completion function.
import re


def grade_completion(output, golden_answer):
    messages = build_grader_prompt(output, golden_answer)
    completion = get_completion(messages)
    # Extract just the label from the completion (we don't care about the thinking)
    pattern = r"<correctness>(.*?)</correctness>"
    match = re.search(pattern, completion, re.DOTALL)
    if match:
        return match.group(1).strip()
    else:
        raise ValueError("Did not find <correctness></correctness> tags.")


# Run the grader function on our outputs and print the score.
grades = [
    grade_completion(output, question["golden_answer"])
    for output, question in zip(outputs, eval, strict=False)
]
print(f"Score: {grades.count('correct') / len(grades) * 100}%")
```


如你所见，基于 Claude 的评分器能够以很高的准确度分析并评估 Claude 的回答，为你节省宝贵时间。

现在你已经了解了评测的不同评分设计模式，可以开始构建自己的评测了。开始时，不妨参考以下几点建议。

- 尽可能让评测贴合具体任务，并尽量使评测中问题类型和难度的分布接近现实中的实际分布。
- 判断基于模型的评分器能否胜任某项任务，唯一的方法就是亲自尝试。试用一下并查看一些样例，看看你的任务是否适合这种方法。
- 通常，只要设计巧妙，就能将评测自动化。尝试以便于自动评分的方式组织问题，同时确保忠实反映任务本身。将问题改写为选择题是常见做法。
- 通常来说，相比数量很少但质量很高的问题，更应优先选择数量较多、质量稍低的问题。
