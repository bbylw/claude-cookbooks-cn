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
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.startsWith('#')) continue;
    if (raw.startsWith('- title:')) {
      cur = { title: '', description: '', path: '', categories: [], date: '' };
      items.push(cur);
      cur.title = unquote(raw.slice('- title:'.length).trim());
      inCats = false;
    } else if (!cur) continue;
    else if (/^\s+description:/.test(raw)) {
      cur.description = unquote(raw.replace(/^\s+description:\s*/, ''));
      inCats = false;
    } else if (/^\s+path:/.test(raw)) {
      cur.path = unquote(raw.replace(/^\s+path:\s*/, ''));
      inCats = false;
    } else if (/^\s+date:/.test(raw)) {
      cur.date = unquote(raw.replace(/^\s+date:\s*/, ''));
      inCats = false;
    } else if (/^\s+categories:/.test(raw)) {
      inCats = true;
    } else if (inCats && /^\s+-\s/.test(raw)) {
      cur.categories.push(unquote(raw.replace(/^\s+-\s*/, '')));
    } else if (/^\s+description:\s*$/.test(raw) || (/^\s{4,}\S/.test(raw) && cur.description && !inCats)) {
      // folded continuation lines of description
      cur.description += ' ' + raw.trim();
    }
  }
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
