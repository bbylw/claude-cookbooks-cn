import json, re, shutil, pathlib, unicodedata
ROOT = pathlib.Path('.')
idx = json.load(open('src/translations-index.json', encoding='utf-8'))
anchors = json.load(open('src/upstream-anchors.json', encoding='utf-8'))

data = (ROOT/'src/data.ts').read_text(encoding='utf-8')
catzh = json.loads(re.search(r'CATEGORY_ZH: Record<string, string> = (\{.*?\});', data, re.S).group(1))
recipes = []
for line in data.splitlines():
    line = line.strip()
    if line.startswith("{ title:"):
        m = re.match(r"\{ title: '(.*?)', description: '(.*?)', path: '(.*?)', categories: \[(.*?)\], date: '(.*?)' \},?$", line)
        assert m, line[:120]
        cats = [c.strip().strip('"') for c in m.group(4).split(',') if c.strip()]
        recipes.append(dict(title=m.group(1), desc=m.group(2), path=m.group(3), cats=cats, date=m.group(5)))
assert len(recipes) == 102, len(recipes)

def stemfor(p): return p[:-6].replace('/','__') if p.endswith('.ipynb') else p.replace('/','__')
def slugify(stem):
    s = stem.lower().replace('__','-').replace('_','-')
    s = re.sub(r'[^a-z0-9-]','-',s); s = re.sub(r'-+','-',s).strip('-')
    return s
def catslug(c): return slugify(c.replace(' ','-'))

UP = 'https://github.com/anthropics/claude-cookbooks'
def resolve_upstream(src, url):
    clean = url[2:] if url.startswith('./') else url
    parts = [] if not src else src.split('/')[:-1]
    for seg in clean.split('/'):
        if seg in ('','.'): continue
        if seg == '..':
            if parts: parts.pop()
        else: parts.append(seg)
    return '/'.join(parts)
def enc(p): return '/'.join(urllib.parse.quote(x) for x in p.split('/')) if False else '/'.join(p.split('/'))

# url map stem -> nimbus url
import urllib.parse
def encpath(p): return '/'.join(urllib.parse.quote(s) for s in p.split('/'))

urlmap = {}
bycat = {}
for r in recipes:
    stem = stemfor(r['path']); meta = idx[stem]
    primary = r['cats'][0]
    cs = catslug(primary)
    urlmap[stem] = f"/docs/{cs}/{meta['slug']}/"
    bycat.setdefault(primary, []).append((stem, r, meta))

# order categories by recipe count desc (matches old site sorting), tie-break stable by registry order
seen = {}
order_cats = []
for r in recipes:
    if r['cats'][0] not in seen:
        seen[r['cats'][0]] = len(order_cats); order_cats.append(r['cats'][0])
order_cats.sort(key=lambda c: (-len(bycat[c]), seen[c]))

def fmt_date(d):
    y,m,dd = d.split('-'); return f"{y} 年 {int(m)} 月 {int(dd)} 日"

def yaml_str(s):
    return "'" + s.replace("'","''") + "'"

MDLINK = re.compile(r'(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)')
# heading line
HEAD = re.compile(r'^(#{1,6})\s+(.+?)\s*$')

def rewrite_line(line, srcpath, stem):
    def rep(m):
        bang, text, url = m.group(1), m.group(2), m.group(3)
        if url.startswith(('http://','https://','mailto:','#','data:')):
            if url.startswith('https://github.com/anthropics/'):
                mm = re.match(r'https://github\.com/anthropics/(?:anthropic-cookbook|claude-cookbooks)/blob/main/(.+)$', url)
                if mm:
                    rest = mm.group(1); pathpart, _, frag = rest.partition('#')
                    try: dec = urllib.parse.unquote(pathpart)
                    except: dec = pathpart
                    tstem = stemfor(dec.rstrip('/'))
                    if tstem in urlmap and tstem != stem:
                        return f"{bang}[{text}]({urlmap[tstem]}{('#'+frag) if frag else ''})"
                    if tstem == stem and frag:
                        return f"{bang}[{text}](#{frag})"
                return m.group(0)
            return m.group(0)
        # relative
        if bang == '!':
            resolved = resolve_upstream(srcpath, url)
            return f"![{text}]({UP}/raw/main/{encpath(resolved)})"
        pathpart, _, frag = url.partition('#')
        resolved = resolve_upstream(srcpath, pathpart)
        tstem = stemfor(resolved)
        if tstem in urlmap:
            return f"[{text}]({urlmap[tstem]}{('#'+frag) if frag else ''})"
        return f"[{text}]({UP}/blob/main/{encpath(resolved)}{('#'+frag) if frag else ''})"
    return MDLINK.sub(rep, line)

def process_body(text, srcpath, stem):
    lines = text.splitlines()
    # find first # heading (title) outside fences -> drop; later # -> ##
    out = []
    inf = False; title_done = False
    alist = anchors.get(stem, [])
    seen = {}
    hidx = -1
    for ln in lines:
        if ln.lstrip().startswith('```'):
            inf = not inf; out.append(ln); continue
        if inf:
            out.append(ln); continue
        hm = HEAD.match(ln)
        if hm:
            lvl = len(hm.group(1)); title = hm.group(2).strip()
            hidx += 1
            if lvl == 1 and not title_done:
                title_done = True; continue
            title_done = True
            if lvl == 1: lvl = 2
            # explicit {#id}?
            em = re.search(r'\s*\{#([^}]+)\}\s*$', title)
            if em:
                base_id = em.group(1); clean = title[:em.start()].rstrip()
                # sanitize id to ascii
                ascii_id = re.sub(r'[^A-Za-z0-9_-]+','-', base_id).strip('-')
                if not ascii_id: ascii_id = None
                if ascii_id:
                    cnt = seen.get(ascii_id, 0); seen[ascii_id] = cnt+1
                    uid = ascii_id if cnt == 0 else f"{ascii_id}-{cnt}"
                    out.append('#'*lvl + ' ' + clean + ' {#' + uid + '}')
                else:
                    out.append('#'*lvl + ' ' + clean)
                continue
            # upstream anchor by index
            base = alist[hidx] if hidx < len(alist) else None
            if base:
                cnt = seen.get(base, 0); seen[base] = cnt+1
                uid = base if cnt == 0 else f"{base}-{cnt}"
                out.append('#'*lvl + ' ' + title + ' {#' + uid + '}')
            else:
                out.append('#'*lvl + ' ' + title)
            continue
        out.append(rewrite_line(ln, srcpath, stem))
    return '\n'.join(out).strip() + '\n'

# clean sample
p = ROOT/'content/zh/multimodal__using_sub_agents.md'
t = p.read_text(encoding='utf-8')
t = t.replace('\n\n# Function to download a PDF', '\n\n```python\n# Function to download a PDF', 1)
# close fence before Step 4 heading: find its index
lines = t.splitlines()
for i,l in enumerate(lines):
    if l.startswith('## 步骤 4'): 
        if lines[i-1].strip() != '```': lines.insert(i, '```')
        break
p.write_text('\n'.join(lines), encoding='utf-8')

docs_root = ROOT/'src/content/docs'
# remove old docs content (index.mdx + category dirs) but keep dir
if docs_root.exists(): shutil.rmtree(docs_root)
docs_root.mkdir(parents=True)

total = 0
for cat in order_cats:
    cs = catslug(cat)
    cdir = docs_root/cs; cdir.mkdir(parents=True)
    items = bycat[cat]
    # category index
    desc = f"共 {len(items)} 篇。按难度从基础到高级排列，点开任意一篇直接看中文全文。"
    cardlines = []
    for stem, r, meta in items:
        cardlines.append(f'<Card title="{meta["title"]}" href="{urlmap[stem]}">{meta["desc"]}</Card>')
    idxmdx = f"""---
title: {catzh.get(cat,cat)}
description: {yaml_str(desc)}
sidebar:
  order: {order_cats.index(cat)+1}
---

{desc}

<CardGrid>
{chr(10).join(cardlines)}
</CardGrid>
"""
    (cdir/'index.mdx').write_text(idxmdx, encoding='utf-8')
    for n,(stem, r, meta) in enumerate(items, 1):
        body = (ROOT/'content/zh'/f'{stem}.md').read_text(encoding='utf-8')
        processed = process_body(body, r['path'], stem)
        fm = f"""---
title: {yaml_str(meta['title'])}
description: {yaml_str(meta['desc'])}
lastUpdated: {r['date']}
sidebar:
  order: {n}
---

"""
        out = fm + processed
        (cdir/f"{meta['slug']}.md").write_text(out, encoding='utf-8')
        total += 1
print('written', total, 'categories', len(order_cats))
for c in order_cats: print(len(bycat[c]), c, '->', catslug(c), catzh.get(c))
