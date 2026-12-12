---
title: '使用 Deepgram 转录音频文件，并通过 Anthropic 准备面试问题！'
description: '将此笔记本复制到你自己的云端硬盘，然后按照以下说明操作！ 🥳🥳🥳'
lastUpdated: 2024-04-10
sidebar:
  order: 2
---

**将此笔记本复制到你自己的云端硬盘，然后按照以下说明操作！** 🥳🥳🥳

----------------------------

## 开始使用： {#get-started}
运行接下来的三个单元格，即可转录任意音频。下方的注释指出了你可以调整的变量，以便按需修改输出结果。

运行此笔记本前，你需要准备几个要转录的音频 URL。你可以使用任意音频文件。

顺便说一下，如果你还没有注册 Deepgram，可以点击此处查看：https://dpgr.am/prerecorded-notebook-signup

## 步骤 1：依赖项 {#step-1-dependencies}

运行此单元格，下载所有必需的依赖项。

注意：点击左侧的播放按钮即可运行单元格；也可以点击单元格，同时按下 `shift`+`ENTER`。（Mac 上则按 `shift` + `return`）。

```bash
%pip install requests ffmpeg-python
%pip install deepgram-sdk --upgrade
%pip install requests
%pip install anthropic
```


## 步骤 2：音频 URL 文件 {#step-2-audio-url-files}

找一些托管在服务器上的音频文件，以便在此笔记本中使用。或者，也可以使用 Deepgram 提供的示例文件，代码如下。

```python
# Have you completed Step 2 above? 👀
# Do you see your audio file in the folder on the left? 📂
```


## 步骤 3：转录 {#step-3-transcription}

填写以下变量：


* `DG_KEY` = 你的个人 Deepgram API 密钥
* `AUDIO_FILE_URL` = 你想要转录的音频文件 URL。


现在运行此单元格！（`Shift` + `Enter`）

-----------



顺便说一下，如果你已经是 Deepgram 用户，但在此单元格中遇到错误，最常见的解决方法是：

1. 你可能需要更新 deepgram-sdk 的安装版本。
2. 你可能需要检查 Deepgram 账户中剩余的额度。

```python
import requests
from deepgram import DeepgramClient, FileSource, PrerecordedOptions

# Deepgram API key
DG_KEY = "🔑🔑🔑 Your API Key here! 🔑🔑🔑"

# URL of the audio file
AUDIO_FILE_URL = "https://static.deepgram.com/examples/nasa-spacewalk-interview.wav"

# Path to save the transcript JSON file
TRANSCRIPT_FILE = "transcript.json"


def main():
    try:
        # STEP 1: Create a Deepgram client using the API key
        deepgram = DeepgramClient(DG_KEY)

        # Download the audio file from the URL
        response = requests.get(AUDIO_FILE_URL, timeout=60)
        if response.status_code == 200:
            buffer_data = response.content
        else:
            print("Failed to download audio file")
            return

        payload: FileSource = {
            "buffer": buffer_data,
        }

        # STEP 2: Configure Deepgram options for audio analysis
        options = PrerecordedOptions(
            model="nova-2",
            smart_format=True,
        )

        # STEP 3: Call the transcribe_file method with the text payload and options
        response = deepgram.listen.prerecorded.v("1").transcribe_file(payload, options)

        # STEP 4: Write the response JSON to a file
        with open(TRANSCRIPT_FILE, "w") as transcript_file:
            transcript_file.write(response.to_json(indent=4))

        print("Transcript JSON file generated successfully.")

    except Exception as e:
        print(f"Exception: {e}")


if __name__ == "__main__":
    main()
```


如果上面的单元格运行成功，你应该会在 content 目录中看到 JSON 输出文件。注意：单元格运行完毕后，JSON 文件可能会稍晚才出现。这是正常的。稍等片刻，文件就会显示出来。

## 步骤 4：查看转录结果 {#step-4-check-out-your-transcription}

下面的函数会解析输出 JSON，并打印出你刚刚转录的其中一个文件的转录内容！（请确保你要查看的文件已经加载到 content 目录中。）

**将 `OUTPUT` 变量设置为你想查看转录内容的文件名。**

然后运行此单元格（`Shift`+`Enter`），即可逐句查看音频转录结果！

```python
import json

# Set this variable to the path of the output file you wish to read
OUTPUT = "transcript.json"


# The JSON is loaded with information, but if you just want to read the
# transcript, run the code below!
def print_transcript(transcription_file):
    with open(transcription_file) as file:
        data = json.load(file)
        result = data["results"]["channels"][0]["alternatives"][0]["transcript"]
        result = result.split(".")
        for sentence in result:
            print(sentence + ".")


print_transcript(OUTPUT)
```



如果上面的单元格运行成功，你应该会看到音频转录的纯文本版本。

## 步骤 5：使用 Anthropic 准备面试问题 {#step-5-prepare-interview-questions-using-anthropic}

现在，我们可以将转录文本发送给 Anthropic 进行分析，帮助我们准备一些面试问题。运行下面的单元格（`Shift`+`Enter`），Anthropic 将根据上面的音频转录内容提供一组建议的面试问题。

```python
import json

import anthropic

transcription_file = "transcript.json"


# Function to get the transcript from the JSON file
def get_transcript(transcription_file):
    with open(transcription_file) as file:
        data = json.load(file)
        result = data["results"]["channels"][0]["alternatives"][0]["transcript"]
        return result


# Load the transcript from the JSON file
message_text = get_transcript(transcription_file)

# Initialize the Claude API client
client = anthropic.Anthropic(
    # Defaults to os.environ.get("ANTHROPIC_API_KEY")
    # Claude API key
    api_key="🔑🔑🔑 Your API Key here! 🔑🔑🔑"
)

# Prepare the text for the API request
formatted_messages = [{"role": "user", "content": message_text}]

# Generate thoughtful, open-ended interview questions
response = client.messages.create(
    model="claude-opus-5-5",
    max_tokens=1000,
    system="Your task is to generate a series of thoughtful, open-ended questions for an interview based on the given context. The questions should be designed to elicit insightful and detailed responses from the interviewee, allowing them to showcase their knowledge, experience, and critical thinking skills. Avoid yes/no questions or those with obvious answers. Instead, focus on questions that encourage reflection, self-assessment, and the sharing of specific examples or anecdotes.",
    messages=formatted_messages,
)

# Print the generated questions

# Join the text of each TextBlock into a single string
content = "".join(block.text for block in response.content if block.type == "text")

# Split the content by '\n\n'
parts = content.split("\n\n")

# Print each part with an additional line break
for part in parts:
    print(part)
    print("\n")
```


如果此单元格运行成功，你应该会看到一组根据原始音频文件生成的面试问题。现在，你可以使用 Deepgram 转录音频，并使用 Anthropic 获取一组面试问题。
