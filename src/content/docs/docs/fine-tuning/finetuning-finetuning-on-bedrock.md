---
title: '在 Bedrock 上微调 Claude 3 Haiku'
description: '在本笔记本中，我们将引导你完成在 Amazon Bedrock 上微调 Claude 3 Haiku 的过程。'
lastUpdated: 2024-08-19
sidebar:
  order: 1
---

在本笔记本中，我们将引导你完成在 Amazon Bedrock 上微调 Claude 3 Haiku 的过程。
## 所需内容 {#what-youll-need}
- 一个可访问 Bedrock 的 AWS 账户
- 一个数据集（也可以使用此处提供的示例数据集）
- [一个能够访问你保存训练数据的 S3 存储桶的服务角色](https://docs.aws.amazon.com/bedrock/latest/userguide/model-customization-iam-role.html)
## 安装依赖项 {#install-dependencies}
```python
%pip install boto3
```
```python
import boto3
```
## 准备数据集 {#prep-a-dataset}
用于 Bedrock 微调的数据集必须是 JSONL 文件（即每行包含一个 JSON 对象的文件）。
JSONL 文件中的每一行都应是具有以下结构的 JSON 对象：
```
{"system": "<optional_system_message>", "messages": [{"role": "user", "content": "user message"}, {"role": "assistant", "content": "assistant response"}]}
```
- `system` 字段是可选的。
- 至少需要两条消息。
- 第一条消息必须来自“user”。
- 最后一条消息必须来自“assistant”。
- 用户和助手消息必须交替出现。
- 不允许包含其他多余键。
## 示例数据集 - JSON 模式 {#sample-dataset---json-mode}
我们提供了一个示例数据集，用于教模型以 JSON 格式回答所有问题。该数据集如下所示：
```python
import json
sample_dataset = []
dataset_path = "datasets/json_mode_dataset.jsonl"
with open(dataset_path) as f:
    for line in f:
        sample_dataset.append(json.loads(line))
print(json.dumps(sample_dataset[0], indent=2))
```
## 将数据集上传到 S3 {#upload-your-dataset-to-s3}
用于微调的数据集应存放在 S3 上；在此演示中，我们会将示例数据集写入你所控制的 S3 存储桶。
```python
bucket_name = "YOUR_BUCKET_NAME"
s3_path = "json_mode_dataset.jsonl"
s3 = boto3.client("s3")
s3.upload_file(dataset_path, bucket_name, s3_path)
```
## 启动 Bedrock 微调作业 {#launch-bedrock-finetuning-job}
现在数据集已准备就绪，你可以使用 `boto3` 启动微调作业。首先，我们来配置作业的一些参数：
```python
job_name = "anthropic-finetuning-cookbook-training"
custom_model_name = "anthropic_finetuning_cookbook"
role = "YOUR_AWS_SERVICE_ROLE_ARN"
output_path = f"s3://{bucket_name}/finetuning_example_results/"
base_model_id = ("arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0:200k")
epoch_count = 5
batch_size = 4
learning_rate_multiplier = 1.0
```
接下来，我们可以使用 `boto3` 启动作业：
```python
bedrock = boto3.client(service_name="bedrock")
bedrock_runtime = boto3.client(service_name="bedrock-runtime")
bedrock.create_model_customization_job(customizationType="FINE_TUNING", jobName=job_name, customModelName=custom_model_name, roleArn=role, baseModelIdentifier=base_model_id, hyperParameters={"epochCount": f"{epoch_count}", "batchSize": f"{batch_size}", "learningRateMultiplier": f"{learning_rate_multiplier}"}, trainingDataConfig={"s3Uri": f"s3://{bucket_name}/{s3_path}"}, outputDataConfig={"s3Uri": output_path})
```
作业训练期间，你可以使用以下代码检查其状态：
```python
status = bedrock.get_model_customization_job(jobIdentifier=job_name)["status"]
```
## 使用微调后的模型！ {#use-your-finetuned-model}
若要使用微调后的模型，[你需要在 Amazon Bedrock 中通过 Provisioned Throughput 托管它](https://docs.aws.amazon.com/bedrock/latest/userguide/model-customization-use.html)。模型通过 Provisioned Throughput 准备就绪后，你就可以通过 Bedrock API 调用模型。
```python
provisioned_throughput_arn = "YOUR_PROVISIONED_THROUGHPUT_ARN"
```
```python
bedrock = boto3.client("bedrock-runtime", region_name="us-east-1")
body = json.dumps({"anthropic_version": "bedrock-2023-05-31", "max_tokens": 1000, "system": "JSON Mode: Enabled", "messages": [{"role": "user", "content": [{"type": "text", "text": "What is a large language model?"}]}]})
response = bedrock_runtime.invoke_model(modelId=provisioned_throughput_arn, body=body)
body = json.loads(response["body"].read().decode("utf-8"))
```
```python
print(body["content"][0]["text"])
```
