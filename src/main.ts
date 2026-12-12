import './style.css';
import { CATEGORY_ZH, REPO, RECIPES, cats, esc, recipeUrl, tagsHtml } from './shared.ts';

const REPO_HOME = `${REPO}/tree/main`;
const FEATURED_COUNT = 6;
const LATEST_COUNT = 6;

/** Hand-picked recipes that best show what the project covers. */
const FEATURED_PATHS = [
  'skills/notebooks/01_skills_introduction.ipynb',
  'finetuning/finetuning_on_bedrock.ipynb',
  'multimodal/getting_started_with_vision.ipynb',
  'tool_use/programmatic_tool_calling_ptc.ipynb',
  'managed_agents/data_analyst_agent.ipynb',
  'tool_use/customer_service_agent.ipynb',
] as const;

function renderCatGrid() {
  const el = document.getElementById('cat-grid');
  if (!el) return;
  el.innerHTML = cats
    .map(
      ([c, n]) => `
<li>
  <div class="cat-card static">
    <span class="cat-card-top">
      <span class="cat-name">${esc(CATEGORY_ZH[c] ?? c)}</span>
      <span class="cat-count">${n} 篇</span>
    </span>
    <span class="cat-en">${esc(c)}</span>
    <span class="cat-desc">${esc(catDesc(c))}</span>
  </div>
</li>`,
    )
    .join('');
}

function catDesc(cat: string) {
  const descs: Record<string, string> = {
    'Agent Patterns': '多智能体协作、子智能体与工作流编排。',
    Tools: '工具调用、工具搜索、程序化工具调用。',
    'Claude Managed Agents': '托管智能体的创建、运行与评估。',
    'RAG & Retrieval': '检索增强生成、向量检索与知识库问答。',
    Integrations: '与外部服务、数据库和第三方平台集成。',
    Responses: '提示工程、结构化输出与响应生成技巧。',
    'Claude Agent SDK': '用 SDK 构建智能体应用的完整示例。',
    Evals: '自动化评估、质量度量与回归测试。',
    Multimodal: '视觉理解、文档处理与多模态生成。',
    Observability: '链路追踪、日志与可观测性实践。',
    Skills: '技能构建、复用与组合使用的指南。',
    Cybersecurity: '安全审查、威胁分析与防护实践。',
    Thinking: '扩展思考与深度推理模式。',
    'Fine-Tuning': '微调方法、数据准备与效果评估。',
  };
  return descs[cat] ?? '该主题下的实战食谱与代码示例。';
}

function renderLatest() {
  const el = document.getElementById('latest-grid');
  if (!el) return;
  const latest = [...RECIPES].sort((a, b) => b.date.localeCompare(a.date)).slice(0, LATEST_COUNT);
  el.innerHTML = latest
    .map(
      (r) => `
<li>
  <a class="latest-card" href="${esc(recipeUrl(r.path))}" target="_blank" rel="noopener">
    <span class="latest-meta">${r.date ? `<time datetime="${esc(r.date)}">${esc(r.date)}</time>` : ''}<span class="latest-tags">${tagsHtml(r)}</span></span>
    <span class="latest-title">${esc(r.title)}</span>
    <span class="latest-desc">${esc(r.description)}</span>
    <span class="latest-link">在 GitHub 打开 <span aria-hidden="true">↗</span></span>
  </a>
</li>`,
    )
    .join('');
}

function renderFeatured() {
  const el = document.getElementById('featured-grid');
  if (!el) return;
  const byPath = new Map(RECIPES.map((r) => [r.path, r]));
  const featured = FEATURED_PATHS.flatMap((p) => {
    const r = byPath.get(p);
    return r ? [r] : [];
  }).slice(0, FEATURED_COUNT);
  el.innerHTML = featured
    .map(
      (r, i) => `
<li>
  <a class="feat-card" href="${esc(recipeUrl(r.path))}" target="_blank" rel="noopener">
    <span class="feat-top">
      <span class="feat-no" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>
      <span class="feat-tags">${tagsHtml(r)}</span>
    </span>
    <span class="feat-title">${esc(r.title)}</span>
    <span class="feat-desc">${esc(r.description)}</span>
    <span class="feat-path">${esc(r.path.split('/').pop() ?? r.path)}</span>
    <span class="feat-link">在 GitHub 打开 <span aria-hidden="true">↗</span></span>
  </a>
</li>`,
    )
    .join('');
}

const statRecipes = document.getElementById('stat-recipes');
if (statRecipes) statRecipes.textContent = String(RECIPES.length);
const statCats = document.getElementById('stat-cats');
if (statCats) statCats.textContent = String(cats.length);

renderCatGrid();
renderLatest();
renderFeatured();
void REPO_HOME;

// Back-to-top button visibility, passive scroll listener
const toTop = document.getElementById('to-top');
let ticking = false;
addEventListener(
  'scroll',
  () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      toTop?.classList.toggle('show', scrollY > 600);
      ticking = false;
    });
  },
  { passive: true },
);
toTop?.addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
