import json, pathlib, re
ROOT = pathlib.Path(__file__).resolve().parent.parent
raw = ROOT/'content/raw'; out = ROOT/'content/zh-en'; out.mkdir(parents=True, exist_ok=True)
def slug(p): return p.replace('/','__').replace('.ipynb','').replace('.md','')
def clean_md(s: str) -> str:
    # strip html tags but keep inner text where sensible; drop pure html blocks partially
    return s
def nb_to_md(nb):
    parts=[]
    for cell in nb.get('cells',[]):
        src=''.join(cell.get('source',[]))
        t=cell.get('cell_type')
        if t=='markdown':
            parts.append(src.rstrip()+'\n')
        elif t=='code':
            if not src.strip(): continue
            parts.append('```python\n'+src.rstrip()+'\n```\n')
            outs=cell.get('outputs',[])
            for o in outs:
                if o.get('output_type')=='stream':
                    txt=''.join(o.get('text',[])).rstrip()
                    if txt: parts.append('```\n'+txt+'\n```\n')
                elif 'data' in o and 'text/plain' in o.get('data',{}):
                    txt=''.join(o['data']['text/plain']).rstrip()
                    if txt: parts.append('```\n'+txt+'\n```\n')
        # raw ignored
    return '\n'.join(parts)
items=json.loads(pathlib.Path('/tmp/recipes.json').read_text())
for it in items:
    p=it['path']; s=slug(p)
    rawp = raw/(s+('.ipynb' if p.endswith('.ipynb') else '.md'))
    text = rawp.read_text(errors='ignore')
    try:
        if p.endswith('.ipynb'):
            md = nb_to_md(json.loads(text))
        else:
            md = text
    except Exception as e:
        md = text
    (out/(s+'.md')).write_text(md, encoding='utf-8')
print('extracted', len(list(out.glob('*.md'))))
# sizes
for f in sorted(out.glob('*.md'))[:3]:
    print(f.name, f.stat().st_size)
