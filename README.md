# Claude 食谱

Claude 食谱提供代码和指南，旨在帮助开发者使用 Claude 进行构建，提供可复制的代码片段，您可以轻松集成到自己的项目中。

本仓库是上游 [anthropics/claude-cookbooks](https://github.com/anthropics/claude-cookbooks) 的中文导航站，跟随上游更新。站点数据来自上游 `registry.yaml`（快照：2026-12-09，上游提交 `5484c26`，共 102 篇食谱）。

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

如果您对新示例或指南有想法，请在[问题页面](https://github.com/anthropics/anthropic-cookbook/issues)上分享。贡献指南见上游 [CONTRIBUTING.md](https://github.com/anthropics/claude-cookbooks/blob/main/CONTRIBUTING.md)。

## 食谱目录（与上游同步）

完整目录见站点首页（按上游 `registry.yaml` 生成）。主要分组：

### 能力

- [分类](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/classification)
- [检索增强生成](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/retrieval_augmented_generation)
- [摘要](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/summarization)
- [上下文检索](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/contextual-embeddings)
- [知识图谱](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/knowledge_graph)
- [内容审核策略](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/content_moderation)
- [文本转 SQL](https://github.com/anthropics/claude-cookbooks/tree/main/capabilities/text_to_sql)

### 工具使用和集成

- [工具使用](https://github.com/anthropics/claude-cookbooks/tree/main/tool_use)
- [Claude Agent SDK](https://github.com/anthropics/claude-cookbooks/tree/main/claude_agent_sdk)
- [Claude Managed Agents](https://github.com/anthropics/claude-cookbooks/tree/main/managed_agents)
- [智能体模式](https://github.com/anthropics/claude-cookbooks/tree/main/patterns)
- [技能](https://github.com/anthropics/claude-cookbooks/tree/main/skills)

### 多模态能力

- [Claude 视觉能力](https://github.com/anthropics/claude-cookbooks/tree/main/multimodal)

### 高级技术

- [扩展思考](https://github.com/anthropics/claude-cookbooks/tree/main/extended_thinking)
- [成本优化](https://github.com/anthropics/claude-cookbooks/tree/main/cost_optimization/cost_optimization.ipynb)
- [延迟优化](https://github.com/anthropics/claude-cookbooks/tree/main/latency_optimization/latency_optimization.ipynb)
- [评估](https://github.com/anthropics/claude-cookbooks/tree/main/evals)
- [可观测性](https://github.com/anthropics/claude-cookbooks/tree/main/observability)
- [微调（Bedrock）](https://github.com/anthropics/claude-cookbooks/tree/main/finetuning)

## 本地开发

技术栈：Vite+（`vite-plus`，含 Vite 8 + Rolldown）+ pnpm。版本以 `package.json` 的 `devDependencies` 与 `packageManager` 字段为准（pnpm 12.29.0、vite-plus 1.10.0）。

```bash
corepack enable        # 启用 pnpm（或直接安装 pnpm）
pnpm install
pnpm dev               # vp dev，默认端口 3000
```

从上游同步最新目录（重新生成 `src/data.ts`）：

```bash
pnpm sync
```

构建：

```bash
pnpm build             # vp build，输出 dist/
pnpm preview           # 预览构建结果
```

## 其他资源

- [AWS 上的 Anthropic](https://github.com/aws-samples/anthropic-on-aws)：探索在 AWS 基础设施上使用 Claude 的示例和解决方案。
- [AWS 示例](https://github.com/aws-samples/)：来自 AWS 的代码示例集合，可以适配用于 Claude。请注意，某些示例可能需要修改才能与 Claude 最佳配合工作。
