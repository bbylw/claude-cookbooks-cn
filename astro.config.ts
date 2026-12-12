import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import nimbus, {
  defineConfig as defineNimbusConfig,
} from "@cloudflare/nimbus-docs";
import { tableScroll } from "@cloudflare/nimbus-docs/markdown";

const nimbusConfig = defineNimbusConfig({
  // CHANGE_ME: your site's canonical origin (no trailing slash). Drives
  // canonical URLs, absolute OG image URLs, robots.txt, sitemap, and the
  // links in /llms.txt — leaving the placeholder breaks all of them.
  site: "https://w404.nyc.mn/claude-cookbooks-cn",
  // CHANGE_ME: your project's name — used for <title>, the home H1, and OG.
  title: "Claude 食谱",
  // CHANGE_ME: a one-line description of your docs — used for meta + OG.
  description: "跟随上游 anthropics/claude-cookbooks 的中文导航站，共 102 篇中文全文食谱。",
  locale: "zh-CN",
  // CHANGE_ME: your repository — shown as the GitHub link in the header.
  github: "https://github.com/anthropics/claude-cookbooks",
  socialImageAlt: "Claude 食谱中文站预览",
  // The home page leads the sidebar; every other page joins it automatically.
  sidebar: {
    items: [
      "index",
      { label: "文档", link: "/docs/" },
      { label: "托管智能体", autogenerate: { directory: "docs/claude-managed-agents" }, collapsed: true },
      { label: "集成", autogenerate: { directory: "docs/integrations" }, collapsed: true },
      { label: "工具", autogenerate: { directory: "docs/tools" }, collapsed: true },
      { label: "响应生成", autogenerate: { directory: "docs/responses" }, collapsed: true },
      { label: "Claude Agent SDK", autogenerate: { directory: "docs/claude-agent-sdk" }, collapsed: true },
      { label: "智能体模式", autogenerate: { directory: "docs/agent-patterns" }, collapsed: true },
      { label: "检索增强", autogenerate: { directory: "docs/rag-retrieval" }, collapsed: true },
      { label: "多模态", autogenerate: { directory: "docs/multimodal" }, collapsed: true },
      { label: "评估", autogenerate: { directory: "docs/evals" }, collapsed: true },
      { label: "可观测性", autogenerate: { directory: "docs/observability" }, collapsed: true },
      { label: "技能", autogenerate: { directory: "docs/skills" }, collapsed: true },
      { label: "扩展思考", autogenerate: { directory: "docs/thinking" }, collapsed: true },
      { label: "微调", autogenerate: { directory: "docs/fine-tuning" }, collapsed: true },
    ],
  },
  editPattern: "https://github.com/bbylw/claude-cookbooks-cn/edit/main/src/content/docs/{path}",
});

export default defineConfig({
  // nimbus:adapter
  output: "static",
  base: process.env.ASTRO_BASE ?? "/",
  // Tailwind v4 via its Vite plugin (the integration Astro recommends for
  // Tailwind v4 — replaces the PostCSS plugin, which doesn't build under
  // Astro 7's Vite 8 bundler).
  vite: {
    plugins: [tailwindcss()],
  },
  // Hover-prefetch link targets so full-page navigations feel instant without
  // a client-side router.
  prefetch: {
    prefetchAll: true,
    defaultStrategy: "hover",
  },
  integrations: [
    nimbus(nimbusConfig, {
      // Authoring rules are opt-in by design — your repo, your taste. The
      // two below are the load-bearing pair: frontmatter has to validate
      // against the content schema for the page to render properly, and
      // broken internal links are 404s for your readers. Add the others
      // (heading hierarchy, code-block language, style, etc.) when you're
      // ready to enforce them — see `nimbus-docs lint --help`.
      rules: {
        "nimbus/frontmatter-shape": "error",
        "nimbus/internal-link": "error",
      },
      markdown: {
        // Wrap wide tables so they scroll instead of overflowing the page
        // (styled by `.nb-table-scroll` in src/styles/prose.css).
        hastPlugins: [tableScroll()],
        // `## Install {#install}` gives a heading a fixed id. A heading that
        // ends in other `{…}` text, such as `{account_id}` in a .md file, is
        // read as attributes too; remove this to keep it as text.
        features: { headingAttributes: true },
      },
    }),
  ],
});
