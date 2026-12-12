import './style.css';
import { CATEGORY_ZH, RECIPES, cats, catHref, esc, recipeUrl, tagsHtml } from './shared.ts';

const LATEST_COUNT = 6;

function renderCatGrid() {
  const el = document.getElementById('cat-grid');
  if (!el) return;
  el.innerHTML = cats
    .map(
      ([c, n]) => `
<li>
  <a class="cat-card" href="${esc(catHref(c))}">
    <span class="cat-card-top">
      <span class="cat-name">${esc(CATEGORY_ZH[c] ?? c)}</span>
      <span class="cat-count">${n} 篇</span>
    </span>
    <span class="cat-en">${esc(c)}</span>
    <span class="cat-arrow" aria-hidden="true">在文档中查看 →</span>
  </a>
</li>`,
    )
    .join('');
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
    <span class="latest-link">打开食谱 <span aria-hidden="true">↗</span></span>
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
