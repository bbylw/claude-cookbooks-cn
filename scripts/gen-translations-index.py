#!/usr/bin/env python3
"""Generate src/translations-index.json from content/zh/*.md.

For each translated file: key = file stem, title = first H1 outside code fences,
desc = first prose paragraph (markdown stripped, truncated), slug = URL-safe name.
Run after adding translations: python3 scripts/gen-translations-index.py
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZH_DIR = ROOT / "content" / "zh"
OUT = ROOT / "src" / "translations-index.json"


def slugify(stem: str) -> str:
    s = stem.lower().replace("__", "-").replace("_", "-")
    s = re.sub(r"[^a-z0-9-]", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s


def strip_md(text: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("`", "").replace("*", "").replace(">", "")
    text = re.sub(r"^#+\s*", "", text)
    return re.sub(r"\s+", " ", text).strip()


def extract(text: str):
    title = ""
    desc = ""
    para_lines = []
    in_fence = False
    title_done = False
    for line in text.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if not title_done:
            m = re.match(r"^#\s+(.+)$", line)
            if m:
                title = re.sub(r"\s*\{#[^}]+\}\s*$", "", m.group(1)).strip()
                title_done = True
            continue
        stripped = line.strip()
        if not stripped:
            if para_lines:
                break
            continue
        if stripped.startswith("#") or stripped.startswith("|") or stripped.startswith("[[CODE"):
            if para_lines:
                break
            continue
        para_lines.append(stripped)
    if para_lines:
        desc = strip_md(" ".join(para_lines))
        if len(desc) > 160:
            desc = desc[:160].rstrip() + "…"
    return title, desc


def main():
    index = {}
    slugs = {}
    for path in sorted(ZH_DIR.rglob("*.md")):
        title, desc = extract(path.read_text(encoding="utf-8"))
        slug = slugify(path.stem)
        if slug in slugs:
            raise SystemExit(f"slug collision: {slug} ({path.stem} vs {slugs[slug]})")
        slugs[slug] = path.stem
        index[path.stem] = {"title": title, "desc": desc, "slug": slug}
    OUT.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {len(index)} entries to {OUT}")
    print("no-title:", [k for k, v in index.items() if not v["title"]] or "none")


if __name__ == "__main__":
    main()
