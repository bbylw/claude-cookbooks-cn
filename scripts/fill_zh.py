import json,sys,os
name=sys.argv[1]
text=open(f"content/zh/{name}.md",encoding="utf-8").read()
codes=json.load(open(f"content/code-store2/{name}.md",encoding="utf-8"))
for i,c in enumerate(codes):
    ph=f"[[CODE{i}]]"
    assert ph in text, f"{name} missing {ph} ({len(codes)} codes)"
    text=text.replace(ph,c+"\n")
assert "[[CODE" not in text, name+" leftover"
open(f"content/zh/{name}.md","w",encoding="utf-8").write(text.rstrip()+"\n")
print("filled",name,len(codes))
