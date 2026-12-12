---
title: '使用 ElevenLabs 和 Claude 构建低延迟语音助手'
description: '本 Notebook 演示如何使用 ElevenLabs 进行语音转文本和文本转语音，并结合 Claude 生成智能回复，从而构建低延迟语音助手。我们将测量通过流式传输回复来降低延迟所带来的性能提升。'
lastUpdated: 2025-11-24
sidebar:
  order: 1
---

本 Notebook 演示如何使用 ElevenLabs 进行语音转文本和文本转语音，并结合 Claude 生成智能回复，从而构建低延迟语音助手。我们将测量通过流式传输回复来降低延迟所带来的性能提升。

在本 Notebook 中，我们将演示如何：

1. 使用 ElevenLabs TTS 将文本转换为语音
2. 使用 ElevenLabs 语音转文本功能转录音频
3. 使用 Claude 生成回复
4. 使用 Claude 的流式 API 优化延迟

---

## 安装 {#installation}

首先，安装所需的依赖项：

```bash
%pip install --upgrade pip
```


```bash
%pip install -r requirements.txt
```


## 导入 {#imports}

导入与 ElevenLabs 集成、访问 Claude API 和播放音频所需的库：

```python
import io
import os
import time

import anthropic
import elevenlabs
from dotenv import load_dotenv
from IPython.display import Audio
```


## API 密钥 {#api-keys}

设置 ElevenLabs 和 Anthropic 的 API 密钥。

**设置说明：**

1. 将此目录中的 `.env.example` 复制为 `.env`
2. 编辑 `.env` 并添加你的实际 API 密钥：
   - 获取 ElevenLabs API 密钥：https://elevenlabs.io/app/developers/api-keys
   - 获取 Anthropic API 密钥：https://console.anthropic.com/settings/keys

系统将自动从 `.env` 文件加载密钥。

```python
# Load environment variables from .env file

load_dotenv()

ELEVENLABS_API_KEY = os.getenv("ELEVENLABS_API_KEY")
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY")
```


## 初始化客户端 {#initialize-clients}

为 ElevenLabs 和 Anthropic 服务创建客户端实例：

```python
assert ELEVENLABS_API_KEY is not None, (
    "ERROR: ELEVENLABS_API_KEY not found. Please copy .env.example to .env and add your API keys."
)
assert ANTHROPIC_API_KEY is not None, (
    "ERROR: ANTHROPIC_API_KEY not found. Please copy .env.example to .env and add your API keys."
)

elevenlabs_client = elevenlabs.ElevenLabs(
    api_key=ELEVENLABS_API_KEY, base_url="https://api.elevenlabs.io"
)

anthropic_client = anthropic.Anthropic(api_key=ANTHROPIC_API_KEY)
```


## 列出可用模型和语音 {#list-available-models-and-voices}

查看可用的 ElevenLabs 模型和语音。我们将自动选择第一个可用语音，用于生成助手的回复：

```python
print("Available Models and Voices:\n")
for model in elevenlabs_client.models.list():
    print(f"{model.name}: {model.model_id}")

print()

voices = elevenlabs_client.voices.search().voices
for voice in voices:
    print(f"{voice.name}: {voice.voice_id}")

# Select the first voice for assistant responses
selected_voice = voices[0]
VOICE_ID = selected_voice.voice_id

print(f"\nSelected voice: {selected_voice.name} with ID: {VOICE_ID}")
```


## 生成输入音频 {#generate-input-audio}

使用 ElevenLabs 文本转语音功能创建示例音频文件，模拟用户向语音助手输入内容：

```python
audio = elevenlabs_client.text_to_speech.convert(
    voice_id=VOICE_ID,  # Use the dynamically selected voice
    output_format="mp3_44100_128",
    model_id="eleven_v3",
    text="Hello, Claude. ",
)

audio_data = io.BytesIO()
for chunk in audio:
    audio_data.write(chunk)

Audio(audio_data.getvalue())
```


## 语音转录 {#speech-transcription}

使用 ElevenLabs 的语音转文本模型转录输入音频。我们将测量转录延迟：

```python
audio_data.seek(0)

start_time = time.time()

transcription = elevenlabs_client.speech_to_text.convert(file=audio_data, model_id="scribe_v1")

end_time = time.time()
transcription_time = end_time - start_time

print(f"Transcribed text: {transcription.text}")
print(f"Transcription time: {transcription_time:.2f} seconds")
```


## 获取 Claude 的回复 {#get-a-response-from-claude}

将转录文本发送给 Claude 并测量响应时间。我们使用 `claude-haiku-5-5`，并将 `effort: "low"` 设为低，以便快速获得高质量回复：

```python
start_time = time.time()

message = anthropic_client.messages.create(
    model="claude-haiku-5-5",
    max_tokens=1000,
    output_config={"effort": "low"},
    messages=[{"role": "user", "content": transcription.text}],
)

end_time = time.time()
non_streaming_response_time = end_time - start_time

print("".join(b.text for b in message.content if b.type == "text"))
print(f"\nResponse time: {non_streaming_response_time:.2f} seconds")
```


## 使用流式传输进行优化 {#optimize-with-streaming}

使用 Claude 的流式 API 来缩短响应延迟。这样我们可以更快地收到首批令牌，从而显著降低用户感知到的延迟：

```python
start_time = time.time()
first_token_time = None

claude_full_response = ""

with anthropic_client.messages.stream(
    model="claude-haiku-5-5",
    max_tokens=1000,
    output_config={"effort": "low"},
    messages=[{"role": "user", "content": transcription.text}],
) as stream:
    for text in stream.text_stream:
        claude_full_response += text
        print(text, end="", flush=True)
        if first_token_time is None:
            first_token_time = time.time()

streaming_time_to_first_token = first_token_time - start_time
print(
    f"\n\nStreaming time to first token: {streaming_time_to_first_token:.2f} seconds - reducing perceived latency by {(non_streaming_response_time - streaming_time_to_first_token) * 100 / non_streaming_response_time:.2f}%"
)
```


文本转语音。与上面类似，我们可以流式传输回复，以减少静音间隔。

```python
start_time = time.time()
first_audio_chunk_time = None

audio_buffer = io.BytesIO()

audio_generator = elevenlabs_client.text_to_speech.stream(
    voice_id=VOICE_ID,
    output_format="mp3_44100_128",
    text=claude_full_response,
    model_id="eleven_turbo_v2_5",
)

for chunk in audio_generator:
    if first_audio_chunk_time is None:
        first_audio_chunk_time = time.time()
    audio_buffer.write(chunk)

streaming_tts_time_to_first_chunk = first_audio_chunk_time - start_time
print(f"Streaming TTS time to first audio chunk: {streaming_tts_time_to_first_chunk:.2f} seconds")

Audio(audio_buffer.getvalue())
```


## 将 Claude 的输出直接流式传输到 TTS（逐句处理） {#streaming-claude-directly-to-tts-sentence-by-sentence}

我们已经分别优化了 Claude 的流式传输和 TTS，但能否将两者结合起来？我们可以流式传输 Claude 的回复，并在收到完整句子后立即合成音频。

这种方法会检测句子边界（使用 `.`, `!`, `?` 等标点），并立即将每个句子发送给 TTS，从而进一步降低延迟。

```python
import re

sentence_pattern = re.compile(r"[.!?]+")
sentence_buffer = ""
audio_chunks = []

start_time = time.time()
first_audio_time = None

with anthropic_client.messages.stream(
    model="claude-haiku-5-5",
    max_tokens=1000,
    output_config={"effort": "low"},
    messages=[{"role": "user", "content": transcription.text}],
) as stream:
    for text in stream.text_stream:
        print(text, end="", flush=True)
        sentence_buffer += text

        if sentence_pattern.search(sentence_buffer):
            sentences = sentence_pattern.split(sentence_buffer)

            # Process all complete sentences (all but the last element)
            for i in range(len(sentences) - 1):
                complete_sentence = sentences[i].strip()
                if complete_sentence:
                    audio_gen = elevenlabs_client.text_to_speech.stream(
                        voice_id=VOICE_ID,
                        output_format="mp3_44100_128",  # Free tier format
                        text=complete_sentence,
                        model_id="eleven_turbo_v2_5",
                    )

                    sentence_audio = io.BytesIO()
                    for chunk in audio_gen:
                        if first_audio_time is None:
                            first_audio_time = time.time()
                        sentence_audio.write(chunk)

                    audio_chunks.append(sentence_audio.getvalue())

            sentence_buffer = sentences[-1]

if sentence_buffer.strip():
    audio_gen = elevenlabs_client.text_to_speech.stream(
        voice_id=VOICE_ID,
        output_format="mp3_44100_128",
        text=sentence_buffer.strip(),
        model_id="eleven_turbo_v2_5",
    )
    sentence_audio = io.BytesIO()
    for chunk in audio_gen:
        sentence_audio.write(chunk)
    audio_chunks.append(sentence_audio.getvalue())

sentence_streaming_time_to_first_audio = first_audio_time - start_time
print(f"\n\nTime to first audio: {sentence_streaming_time_to_first_audio:.2f} seconds")

combined_pcm = b"".join(audio_chunks)
Audio(combined_pcm)
```


### 问题：音频衔接不连贯 {#the-problem-disconnected-audio}

虽然这种方法能实现极低延迟，但也存在音质问题。每个句子都是独立合成的，因此音频听起来衔接不连贯、不自然。不同句子之间的韵律（节奏、重音、语调）无法流畅衔接。

这是因为 TTS 模型无法获知后续内容，因此会将每个句子视为独立的语音片段。

## WebSocket 流式传输：两全其美 {#websocket-streaming-the-best-of-both-worlds}

ElevenLabs 提供了 WebSocket API，可以很好地解决这个问题。我们无需等待完整句子，而是可以在从 Claude 收到文本片段时，直接将其流式传输到 TTS 引擎。

WebSocket API：
- 接受流式文本输入（无需缓冲完整句子）
- 在不同文本片段之间保持上下文，使韵律自然
- 在音频片段准备就绪后立即返回
- 在保证最佳音质的同时实现尽可能低的延迟

让我们实现这一终极优化：

## 构建生产级语音助手 {#building-a-production-voice-assistant}

本 Notebook 展示的技术为构建实时语音助手奠定了基础。WebSocket 流式传输方案能够在保持自然音质的同时最大限度地降低延迟。

### 关键实现挑战 {#key-implementation-challenges}

构建生产级系统时，除了基本的流式传输之外，你还需要解决一些额外挑战：

1. **连续音频播放**：音频片段必须无缝播放，不能出现间隙或爆音。这需要谨慎管理缓冲区并采用预缓冲策略。

2. **麦克风输入**：实时录制麦克风音频，并妥善处理音频格式和采样率。

3. **对话状态**：在多轮对话中保留对话历史记录，以便 Claude 能够参考之前的上下文。

4. **音频质量**：在不同音频格式（PCM、WAV）之间转换，并避免编码产生的失真。

### 完整实现 {#complete-implementation}

我们构建了一个完整的语音助手脚本，演示了以上所有技术：

**`stream_voice_assistant_websocket.py`** —— 一个可用于生产环境的对话式语音助手，具有以下功能：
- 通过麦克风录音，并可按 Enter 停止
- 使用 ElevenLabs 进行语音转文本
- 使用 Claude 进行流式传输并保留对话历史
- 通过 WebSocket 实现低延迟 TTS
- 使用自定义音频队列实现无间隙播放
- 支持连续对话

运行脚本即可体验功能完整的语音助手：

```bash
python stream_voice_assistant_websocket.py
```

这展示了如何将本 Notebook 中的流式优化应用于实际场景，并实现生产级音频处理。
