import './style.css';
import { CATEGORY_ZH, RECIPES, UPSTREAM } from './data.ts';

const REPO = UPSTREAM;
const OLD_REPO = 'https://github.com/anthropics/anthropic-cookbook';
const url = (p: string) =>
  `${REPO}/blob/main/${p.split('/').map(encodeURIComponent).join('/')}`;

const counts = new Map<string, number>();
for (const r of RECIPES) for (const c of r.categories) counts.set(c, (counts.get(c) ?? 0) + 1);
const cats = [...counts.entries()].sort((a, b) => b[1] - a[1]);

let activeCat = '全部';
let query = '';

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

function render() {
  const q = query.trim().toLowerCase();
  const list = RECIPES.filter(
    (r) =>
      (activeCat === '全部' || r.categories.includes(activeCat)) &&
      (!q || `${r.title} ${r.description} ${r.path}`.toLowerCase().includes(q)),
  );

  const app = document.getElementById('app')!;
  app.innerHTML = `
<header class="hero">
  <div class="container">
    <div class="hero-badge">开源项目 · 跟随上游 anthropics/claude-cookbooks</div>
    <h1>Claude <span>食谱</span></h1>
    <p class="hero-desc">面向开发者的 Claude API 实战指南。提供可复制的代码片段与完整示例，助你快速将 AI 能力集成到自己的项目中。</p>
    <div class="hero-actions">
      <a href="https://www.anthropic.com" class="btn btn-primary" target="_blank" rel="noopener">获取 API 密钥</a>
      <a href="https://github.com/anthropics/courses/tree/master/anthropic_api_fundamentals" class="btn btn-secondary" target="_blank" rel="noopener">📘 基础课程</a>
      <a href="${REPO}" class="btn btn-secondary" target="_blank" rel="noopener">查看上游源码</a>
    </div>
  </div>
</header>

<div class="container">
  <div class="stats">
    <div class="stat"><div class="stat-num">${RECIPES.length}</div><div class="stat-label">食谱（与上游 registry 同步）</div></div>
    <div class="stat"><div class="stat-num">${cats.length}</div><div class="stat-label">主题分类</div></div>
    <div class="stat"><div class="stat-num">Agent SDK</div><div class="stat-label">新增：智能体与托管智能体</div></div>
    <div class="stat"><div class="stat-num">2026-12-09</div><div class="stat-label">上游快照日期</div></div>
  </div>
</div>

<div class="container">
  <div class="prereq reveal">
    <div class="prereq-content">
      <h2>开始之前</h2>
      <p>为了充分利用食谱中的示例，你需要准备以下内容。虽然代码示例主要使用 Python 编写，但概念可以适配到任何编程语言。</p>
    </div>
    <div class="prereq-steps">
      <div class="step"><div class="step-num">1</div><div class="step-text">在 <a href="https://www.anthropic.com" target="_blank" rel="noopener">Anthropic</a> 注册获取 Claude API 密钥</div></div>
      <div class="step"><div class="step-num">2</div><div class="step-text">安装 Python 环境与 anthropic SDK，按各食谱说明配置</div></div>
      <div class="step"><div class="step-num">3</div><div class="step-text">学习 <a href="https://github.com/anthropics/courses/tree/master/anthropic_api_fundamentals" target="_blank" rel="noopener">API 基础课程</a> 打好基础</div></div>
    </div>
  </div>
</div>

<section>
  <div class="container">
    <div class="reveal">
      <div class="section-label">食谱目录</div>
      <div class="section-title">全部食谱</div>
      <p class="section-desc">与上游 <a href="${REPO}" target="_blank" rel="noopener" style="color:var(--accent)">anthropics/claude-cookbooks</a> 的 registry.yaml 同步，共 ${RECIPES.length} 篇。点击卡片跳转上游查看笔记本。</p>
    </div>
    <div class="toolbar">
      <input class="search" id="search" type="search" placeholder="搜索标题、描述或路径…" value="${esc(query)}" aria-label="搜索食谱">
    </div>
    <div class="chips" id="chips">
      <button class="chip ${activeCat === '全部' ? 'active' : ''}" data-cat="全部">全部 (${RECIPES.length})</button>
      ${cats.map(([c, n]) => `<button class="chip ${activeCat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(CATEGORY_ZH[c] ?? c)} (${n})</button>`).join('')}
    </div>
    <p class="count">找到 ${list.length} 篇${activeCat !== '全部' ? ` · ${esc(CATEGORY_ZH[activeCat] ?? activeCat)}` : ''}</p>
    <div class="cards-grid">
      ${list.map((r) => `
      <div class="card">
        <div class="card-meta">${r.categories.map((c, i) => `<span class="tag ${i ? 'blue' : ''}">${esc(CATEGORY_ZH[c] ?? c)}</span>`).join('')}${r.date ? `<span class="tag blue">${esc(r.date)}</span>` : ''}</div>
        <h3>${esc(r.title)}</h3>
        <p>${esc(r.description)}</p>
        <div class="card-links"><a href="${esc(url(r.path))}" class="card-link" target="_blank" rel="noopener">${esc(r.path)}</a></div>
      </div>`).join('')}
    </div>
    ${list.length === 0 ? '<p class="section-desc">没有匹配的食谱，请换个关键词或分类。</p>' : ''}
  </div>
</section>

<section>
  <div class="container">
    <div class="reveal">
      <div class="section-label">资源</div>
      <div class="section-title">深入探索</div>
      <p class="section-desc">更多资源帮助你提升与 Claude 的开发体验。</p>
    </div>
    <div class="resources-grid">
      <a href="https://docs.claude.com/claude/docs/guide-to-anthropics-prompt-engineering-resources" class="resource-card" target="_blank" rel="noopener"><span class="resource-tag">文档</span><h3>开发者文档</h3><p>Anthropic 官方开发者文档，涵盖 API 参考、指南与最佳实践。</p></a>
      <a href="https://support.anthropic.com" class="resource-card" target="_blank" rel="noopener"><span class="resource-tag">支持</span><h3>支持中心</h3><p>获取技术支持、常见问题解答与故障排除指导。</p></a>
      <a href="https://www.anthropic.com/discord" class="resource-card" target="_blank" rel="noopener"><span class="resource-tag">社区</span><h3>Discord 社区</h3><p>加入开发者社区，交流经验、分享项目与获取灵感。</p></a>
      <a href="https://github.com/aws-samples/anthropic-on-aws" class="resource-card" target="_blank" rel="noopener"><span class="resource-tag">云服务</span><h3>AWS 上的 Anthropic</h3><p>探索在 AWS 基础设施上使用 Claude 的示例和解决方案。</p></a>
    </div>
  </div>
</section>

<section>
  <div class="container">
    <div class="prereq reveal" style="text-align:center;display:block;">
      <div class="section-label">开源协作</div>
      <h2 style="font-family:'Space Grotesk','Noto Sans SC',sans-serif;font-size:2rem;font-weight:700;letter-spacing:-0.02em;margin-bottom:1rem;">参与贡献</h2>
      <p style="color:var(--text-dim);max-width:520px;margin:0 auto 2rem;line-height:1.7;">Claude 食谱依靠开发者社区的贡献而蓬勃发展。无论是提交想法、修复拼写错误、添加新指南还是改进现有内容，你的贡献都让这个资源对每个人更有价值。</p>
      <div style="display:flex;gap:1rem;justify-content:center;flex-wrap:wrap;">
        <a href="${OLD_REPO}/issues" class="btn btn-primary" target="_blank" rel="noopener">提交想法</a>
        <a href="${REPO}" class="btn btn-secondary" target="_blank" rel="noopener">查看源码</a>
      </div>
    </div>
  </div>
</section>

<footer>
  <div class="container">
    <div class="footer-inner">
      <div class="footer-brand">Claude 食谱</div>
      <div class="footer-links">
        <a href="https://www.anthropic.com" target="_blank" rel="noopener">Anthropic</a>
        <a href="https://docs.claude.com" target="_blank" rel="noopener">文档</a>
        <a href="https://www.anthropic.com/discord" target="_blank" rel="noopener">Discord</a>
        <a href="${REPO}" target="_blank" rel="noopener">GitHub</a>
      </div>
    </div>
  </div>
</footer>`;

  document.querySelectorAll('#chips .chip').forEach((el) => {
    el.addEventListener('click', () => {
      activeCat = (el as HTMLElement).dataset.cat ?? '全部';
      render();
    });
  });
  const search = document.getElementById('search') as HTMLInputElement;
  search.addEventListener('input', () => {
    query = search.value;
    const pos = search.selectionStart ?? query.length;
    render();
    const next = document.getElementById('search') as HTMLInputElement;
    next.focus();
    next.setSelectionRange(pos, pos);
  });

  const obs = new IntersectionObserver((entries) => {
    entries.forEach((e, i) => {
      if (e.isIntersecting) {
        setTimeout(() => e.target.classList.add('visible'), i * 80);
        obs.unobserve(e.target);
      }
    });
  }, { threshold: 0.1 });
  document.querySelectorAll('.reveal:not(.visible)').forEach((el) => obs.observe(el));
}

render();
