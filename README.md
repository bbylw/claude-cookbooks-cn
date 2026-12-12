# Claude 食谱

Claude 食谱提供代码和指南，旨在帮助开发者使用 Claude 进行构建，提供可复制的代码片段，您可以轻松集成到自己的项目中。

## 前置条件

为了充分利用本食谱中的示例，您需要一个 Claude API 密钥（[在此免费注册](https://www.anthropic.com)）。

虽然代码示例主要使用 Python 编写，但这些概念可以适配到任何支持与 Claude API 交互的编程语言。

如果您是初次使用 Claude API，我们建议从我们的 [Claude API 基础课程](https://github.com/anthropics/courses/tree/master/anthropic_api_fundamentals)开始，以获得扎实的基础。

## 深入探索

想要更多资源来提升您与 Claude 和 AI 助手的体验？查看这些有用的链接：

- [Anthropic 开发者文档](https://docs.claude.com/claude/docs/guide-to-anthropics-prompt-engineering-resources)
- [Anthropic 支持文档](https://support.anthropic.com)
- [Anthropic Discord 社区](https://www.anthropic.com/discord)

## 贡献

Claude 食谱依靠开发者社区的贡献而蓬勃发展。我们重视您的意见，无论是提交想法、修复拼写错误、添加新指南还是改进现有指南。通过贡献，您帮助使这个资源对每个人都更有价值。

为了避免重复劳动，请在贡献之前查看现有的问题和拉取请求。

如果您对新示例或指南有想法，请在[问题页面](https://github.com/anthropics/anthropic-cookbook/issues)上分享。

## 食谱目录

### 能力

- [分类](https://github.com/anthropics/anthropic-cookbook/tree/main/capabilities/classification)：探索使用 Claude 进行文本和数据分类的技术。
- [检索增强生成](https://github.com/anthropics/anthropic-cookbook/tree/main/capabilities/retrieval_augmented_generation)：学习如何利用外部知识增强 Claude 的响应。
- [摘要](https://github.com/anthropics/anthropic-cookbook/tree/main/capabilities/summarization)：发现使用 Claude 进行有效文本摘要的技术。

### 工具使用和集成

- [工具使用](https://github.com/anthropics/anthropic-cookbook/tree/main/tool_use)：学习如何将 Claude 与外部工具和函数集成以扩展其能力。
  - [客户服务代理](https://github.com/anthropics/anthropic-cookbook/blob/main/tool_use/customer_service_agent.ipynb)
  - [计算器集成](https://github.com/anthropics/anthropic-cookbook/blob/main/tool_use/calculator_tool.ipynb)
  - [SQL 查询](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/how_to_make_sql_queries.ipynb)

### 第三方集成

- [检索增强生成](https://github.com/anthropics/anthropic-cookbook/tree/main/third_party)：使用外部数据源补充 Claude 的知识。
  - [向量数据库（Pinecone）](https://github.com/anthropics/anthropic-cookbook/blob/main/third_party/Pinecone/rag_using_pinecone.ipynb)
  - [网页](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/read_web_pages_with_haiku.ipynb)
- [使用 Voyage AI 进行嵌入](https://github.com/anthropics/anthropic-cookbook/blob/main/third_party/VoyageAI/how_to_create_embeddings.md)

### 多模态能力

- [Claude 视觉能力](https://github.com/anthropics/anthropic-cookbook/tree/main/multimodal)：
  - [图像入门](https://github.com/anthropics/anthropic-cookbook/blob/main/multimodal/getting_started_with_vision.ipynb)
  - [视觉最佳实践](https://github.com/anthropics/anthropic-cookbook/blob/main/multimodal/best_practices_for_vision.ipynb)
  - [解读图表和图形](https://github.com/anthropics/anthropic-cookbook/blob/main/multimodal/reading_charts_graphs_powerpoints.ipynb)
  - [从表单中提取内容](https://github.com/anthropics/anthropic-cookbook/blob/main/multimodal/how_to_transcribe_text.ipynb)
- [使用 Claude 生成图像](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/illustrated_responses.ipynb)：将 Claude 与 Stable Diffusion 结合使用进行图像生成。

### 高级技术

- [子智能体](https://github.com/anthropics/anthropic-cookbook/blob/main/multimodal/using_sub_agents.ipynb)：学习如何将 Haiku 作为子智能体与 Opus 结合使用。
- [上传 PDF 到 Claude](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/pdf_upload_summarization.ipynb)：解析 PDF 并将其作为文本传递给 Claude。
- [自动化评估](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/building_evals.ipynb)：使用 Claude 自动化提示评估过程。
- [启用 JSON 模式](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/how_to_enable_json_mode.ipynb)：确保 Claude 输出一致的 JSON。
- [创建审核过滤器](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/building_moderation_filter.ipynb)：使用 Claude 为您的应用程序创建内容审核过滤器。
- [提示缓存](https://github.com/anthropics/anthropic-cookbook/blob/main/misc/prompt_caching.ipynb)：学习使用 Claude 进行高效提示缓存的技术。
- [成本优化](https://github.com/anthropics/anthropic-cookbook/blob/main/cost_optimization/cost_optimization.ipynb)：通过一个智能体的成本优化清单进行实践，测量通过率和每个任务的成本，找到帕累托最优配置。
- [延迟优化](https://github.com/anthropics/anthropic-cookbook/blob/main/latency_optimization/latency_optimization.ipynb)：通过一个智能体的延迟优化手段进行实践，测量首 token 时间、任务耗时和准确率，找到满足质量要求的最快配置。

## 其他资源

- [AWS 上的 Anthropic](https://github.com/aws-samples/anthropic-on-aws)：探索在 AWS 基础设施上使用 Claude 的示例和解决方案。
- [AWS 示例](https://github.com/aws-samples/)：来自 AWS 的代码示例集合，可以适配用于 Claude。请注意，某些示例可能需要修改才能与 Claude 最佳配合工作。
