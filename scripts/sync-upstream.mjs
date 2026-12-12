// Sync src/data.ts from upstream registry.yaml.
// Usage: pnpm sync
// Fetches https://raw.githubusercontent.com/anthropics/claude-cookbooks/main/registry.yaml
import { readFileSync, writeFileSync } from 'node:fs';

const URL =
  'https://raw.githubusercontent.com/anthropics/claude-cookbooks/main/registry.yaml';
const CATEGORY_ZH = {
  'Agent Patterns': '智能体模式',
  Tools: '工具',
  'Claude Managed Agents': '托管智能体',
  'RAG & Retrieval': '检索增强',
  Integrations: '集成',
  Responses: '响应生成',
  'Claude Agent SDK': 'Claude Agent SDK',
  Evals: '评估',
  Multimodal: '多模态',
  Observability: '可观测性',
  Skills: '技能',
  Cybersecurity: '网络安全',
  Thinking: '扩展思考',
  'Fine-Tuning': '微调',
};

/** Minimal parser for the registry shape: list of maps with title/description/path/date/categories. */
function parseRegistry(text) {
  const items = [];
  let cur = null;
  let inCats = false;
  let field = null; // 'title' | 'description' while accumulating a scalar
  let quote = null; // opening quote char of the current scalar, if any
  const flush = () => {
    if (!cur || !field) return;
    cur[field] = unquote(cur[field]);
    field = null; quote = null;
  };
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.startsWith('#')) continue;
    if (raw.startsWith('- title:')) {
      flush();
      cur = { title: '', description: '', path: '', categories: [], date: '' };
      items.push(cur);
      inCats = false;
      const rest = raw.slice('- title:'.length).trim();
      field = 'title';
      quote = rest.startsWith("'") || rest.startsWith('"') ? rest[0] : null;
      cur.title = rest;
      if (quote && rest.length > 1 && rest.endsWith(quote) && !rest.endsWith("\\" + quote)) flush();
    } else if (!cur) continue;
    else if (/^\s+description:/.test(raw)) {
      flush();
      inCats = false;
      const rest = raw.replace(/^\s+description:\s*/, '').trim();
      field = 'description';
      quote = rest.startsWith("'") || rest.startsWith('"') ? rest[0] : null;
      cur.description = rest;
      if (quote && rest.length > 1 && rest.endsWith(quote) && !rest.endsWith("\\" + quote)) flush();
    } else if (/^\s+path:/.test(raw)) {
      flush(); inCats = false;
      cur.path = unquote(raw.replace(/^\s+path:\s*/, '').trim());
    } else if (/^\s+date:/.test(raw)) {
      flush(); inCats = false;
      cur.date = unquote(raw.replace(/^\s+date:\s*/, '').trim());
    } else if (/^\s+categories:/.test(raw)) {
      flush(); inCats = true;
    } else if (/^\s+-\s/.test(raw)) {
      flush();
      if (inCats) cur.categories.push(unquote(raw.replace(/^\s+-\s*/, '').trim()));
    } else if (field && /^\s+\S/.test(raw)) {
      const cont = raw.trim();
      cur[field] += (cur[field] ? ' ' : '') + cont;
      if (quote && cont.endsWith(quote)) flush();
    }
  }
  flush();
  return items.filter((i) => i.path);
}

function unquote(s) {
  s = s.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function esc(s) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, ' ');
}

const res = await fetch(URL);
if (!res.ok) throw new Error(`fetch registry failed: ${res.status}`);
const text = await res.text();
const items = parseRegistry(text);
console.log(`parsed ${items.length} recipes`);

const out = [
  '// Snapshot of upstream registry.yaml — anthropics/claude-cookbooks (see scripts/sync-upstream.mjs).',
  '// Regenerate with: pnpm sync',
  "export type Recipe = { title: string; description: string; path: string; categories: string[]; date: string };",
  "export const UPSTREAM = 'https://github.com/anthropics/claude-cookbooks';",
  `export const CATEGORY_ZH: Record<string, string> = ${JSON.stringify(CATEGORY_ZH)};`,
  'export const RECIPES: Recipe[] = [',
];
for (const it of items) {
  const desc = it.description.split(/\s+/).join(' ');
  out.push(
    `  { title: '${esc(it.title)}', description: '${esc(desc)}', path: '${esc(it.path)}', categories: ${JSON.stringify(it.categories)}, date: '${esc(it.date)}' },`,
  );
}
out.push('];');
writeFileSync('src/data.ts', out.join('\n') + '\n');
console.log('wrote src/data.ts');
