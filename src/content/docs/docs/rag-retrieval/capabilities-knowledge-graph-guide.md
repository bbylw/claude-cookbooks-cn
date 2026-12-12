---
title: '使用 Claude 构建知识图谱'
description: '你有一堆非结构化文档，需要回答跨文档的问题——“谁与曾参与项目 X 的人共事过？”“哪些供应商与这起事件有关？”没有任何一份文档单独包含答案。RAG 检索不会替你串联这些事实。你需要的是知识图谱：以实体作为节点，以有类型的关系作为边，从而通过图遍历进行多跳推理。'
lastUpdated: 2026-03-23
sidebar:
  order: 1
---

你有一堆非结构化文档，需要回答跨文档的问题——“谁与曾参与项目 X 的人共事过？”“哪些供应商与这起事件有关？”没有任何一份文档单独包含答案。RAG 检索不会替你串联这些事实。你需要的是知识图谱：以**实体**作为节点，以**有类型的关系**作为边，从而通过图遍历进行多跳推理。

过去，构建知识图谱意味着要针对你的领域训练命名实体识别器、训练关系分类器、编写实体消歧规则，并随着数据变化维护这三者。有了 Claude，这些阶段都可以通过提示词实现。

## 你将学到什么 {#what-youll-learn}

完成本指南后，你将能够：

- 使用**结构化输出**从任意文本中提取有类型的实体，以及主语–谓语–宾语三元组，无需训练数据
- 应用 **Claude 驱动的实体消歧**，将不同表面形式合并为规范节点，取代脆弱的字符串相似度规则
- 组装并查询内存中的图，并通过将子图序列化后交给 Claude 来回答**多跳问题**
- 使用**相对于黄金标准集的精确率/召回率**衡量提取质量，并分析 Haiku 与 Sonnet 在成本和质量上的权衡

所有操作都在内存中完成，无需数据库。需要扩展时，这些技术可以直接迁移到 Neo4j、Neptune 或 Postgres 邻接表。

## 前提条件 {#prerequisites}
- Python 3.11+
- Anthropic API key（[在此获取](https://console.anthropic.com)）
- 熟悉图的基本概念（节点、边、遍历）

## 设置 {#setup}

```python
%%capture
%pip install anthropic requests networkx matplotlib python-dotenv pydantic
```


```python
import json
from collections import defaultdict
from pathlib import Path
from typing import Literal
from urllib.parse import quote

import anthropic
import matplotlib.pyplot as plt
import networkx as nx
import requests
from dotenv import load_dotenv
from pydantic import BaseModel

load_dotenv()
client = anthropic.Anthropic()

EXTRACTION_MODEL = "claude-haiku-5-5"
SYNTHESIS_MODEL = "claude-sonnet-5-5"
```


我们使用两个模型。Haiku 负责高吞吐量、受 schema 约束的提取工作，在这些工作中，速度和成本比细微差异更重要。Sonnet 负责实体消歧和摘要，这些工作需要模型权衡不同文档中的相互矛盾的证据。

## 构建语料库 {#building-a-corpus}

我们需要一些提及了重叠实体的文档，让实体消歧发挥实际作用。阿波罗计划是一个很好的测试案例：六篇简短的 Wikipedia 摘要都提到了 NASA、月球、几位宇航员和一种运载火箭，但每篇文章对它们的称呼略有不同。

我们从 Wikipedia REST API 获取摘要，而不是完整文章，以降低 token 成本。在生产流程中，你会对完整文档进行分块；提取逻辑完全相同。

```python
ARTICLE_TITLES = [
    "Apollo program",
    "Apollo 11",
    "Neil Armstrong",
    "Saturn V",
    "Buzz Aldrin",
    "Kennedy Space Center",
]

WIKI_API = "https://en.wikipedia.org/api/rest_v1/page/summary/"
HEADERS = {"User-Agent": "claude-cookbooks/1.0 (https://github.com/anthropics/claude-cookbooks)"}


def fetch_summary(title: str) -> str:
    slug = quote(title.replace(" ", "_"), safe="")
    r = requests.get(WIKI_API + slug, headers=HEADERS, timeout=10)
    r.raise_for_status()
    return r.json()["extract"]


documents = []
for i, title in enumerate(ARTICLE_TITLES):
    try:
        documents.append({"id": i, "title": title, "text": fetch_summary(title)})
    except requests.RequestException as e:
        print(f"Skipping {title}: {e}")

if not documents:
    raise RuntimeError("No documents loaded — check network and Wikipedia API availability")
print(f"Loaded {len(documents)} documents\n")
print(f"Sample — {documents[0]['title']}:\n{documents[0]['text'][:300]}...")
```


## 实体与关系提取 {#entity-and-relation-extraction}

传统的 NER 会为文本片段标注类别（PERSON、ORG、LOC）。随后，传统的关系提取会将文本片段对分类为关系类型。过去，这两个步骤通常都需要针对每个领域准备带标签的训练数据。

我们将这两个步骤合并为对每篇文档调用一次 Claude。关键在于**结构化输出**：我们用 Pydantic 模型定义输出格式，并将其传给 `client.messages.parse()`。Claude 的响应保证符合该 schema，并以有类型的 Python 对象形式返回——无需正则表达式解析，不会出现 JSON 解码错误，也不必做防御性的 `isinstance` 检查。

```python
EntityType = Literal["PERSON", "ORGANIZATION", "LOCATION", "EVENT", "ARTIFACT"]
ENTITY_TYPES = ["PERSON", "ORGANIZATION", "LOCATION", "EVENT", "ARTIFACT"]


class Entity(BaseModel):
    name: str
    type: EntityType
    description: str


class Relation(BaseModel):
    source: str
    predicate: str
    target: str


class ExtractedGraph(BaseModel):
    entities: list[Entity]
    relations: list[Relation]


EXTRACTION_PROMPT = """Extract a knowledge graph from the document below.

<document>
{text}
</document>

Guidelines:
- Extract only entities that are central to what this document is about — skip incidental mentions.
- For each entity, write a one-sentence description grounded in this document. These descriptions are used later to disambiguate entities with similar names.
- Predicates should be short verb phrases ("commanded", "launched from", "part of").
- Every relation must connect two entities you extracted."""


def extract(text: str) -> ExtractedGraph:
    response = client.messages.parse(
        model=EXTRACTION_MODEL,
        max_tokens=4096,
        messages=[{"role": "user", "content": EXTRACTION_PROMPT.format(text=text)}],
        output_format=ExtractedGraph,
    )
    return response.parsed_output
```


```python
raw_entities = []
raw_relations = []

for doc in documents:
    try:
        result = extract(doc["text"])
    except anthropic.APIError as e:
        print(f"Skipping {doc['title']}: {e}")
        continue
    for ent in result.entities:
        raw_entities.append({**ent.model_dump(), "source_doc": doc["title"]})
    for rel in result.relations:
        raw_relations.append({**rel.model_dump(), "source_doc": doc["title"]})
    print(
        f"{doc['title']:<25} {len(result.entities):>3} entities  {len(result.relations):>3} relations"
    )

print(f"\nTotal: {len(raw_entities)} raw entities, {len(raw_relations)} raw relations")
```


来看看提取结果。注意，同一个现实世界中的实体在不同文档里会以不同的表面形式出现——这正是我们接下来要解决的实体消歧问题。

```python
by_type = defaultdict(list)
for e in raw_entities:
    by_type[e["type"]].append(e["name"])

for etype, names in sorted(by_type.items()):
    print(f"{etype} ({len(names)}):")
    for name in sorted(set(names)):
        print(f"  {name}")
    print()
```


## 实体消歧 {#entity-resolution}

原始提取结果中有许多重叠提及：“NASA”和“National Aeronautics and Space Administration”、“Neil Armstrong”和“Armstrong”，以及可能出现的“the Moon”和“Moon”。如果直接用这些结果构建图谱，就会得到一团支离破碎的结构：同一个概念被拆分到了互不相连的节点中。

传统方法会使用字符串相似度（编辑距离、token 的 Jaccard 相似度）以及阻塞规则。这些方法能处理拼写错误，却无法处理“Edwin Aldrin”和“Buzz Aldrin”这种字符完全不重合、但指向同一个人的情况。

我们改为让 Claude 按实体类型对实体进行聚类，并使用提取时生成的单行描述作为消歧上下文。描述很重要：“Armstrong — 首位在月球上行走的人”和“Armstrong — 爵士小号手”名称相同，但不应合并。

```python
class Cluster(BaseModel):
    canonical: str
    aliases: list[str]


class ResolvedClusters(BaseModel):
    clusters: list[Cluster]


RESOLVE_PROMPT = """Below are {entity_type} entities extracted from several documents. Some are different surface forms of the same real-world entity.

<entities>
{entity_list}
</entities>

Cluster them. Each input name must appear in exactly one cluster's aliases list. Entities that are genuinely distinct get their own single-element cluster. Use the descriptions to avoid merging entities that merely share a name. The canonical name should be the most complete, unambiguous form."""


def resolve(entity_type: str, entities: list[dict]) -> list[Cluster]:
    unique = {}
    for e in entities:
        unique.setdefault(e["name"], e["description"])
    entity_list = "\n".join(f"- {name}: {desc}" for name, desc in unique.items())

    response = client.messages.parse(
        model=SYNTHESIS_MODEL,
        max_tokens=4096,
        messages=[
            {
                "role": "user",
                "content": RESOLVE_PROMPT.format(entity_type=entity_type, entity_list=entity_list),
            }
        ],
        output_format=ResolvedClusters,
    )
    return response.parsed_output.clusters
```


需要留意两种失败模式。第一，Claude 若将某个原始名称遗漏在所有聚类之外，它就会悄无声息地从图谱中消失，因为 `alias_to_canonical` 中没有对应条目——生产环境中的消歧器应为未匹配的名称创建只包含该名称的单元素聚类，以免丢失信息。第二，消歧器可能会**过度合并**：像“Gemini 12”这样的具体任务可能因为描述相似而被合并到更宽泛的“Project Gemini”之下。前者会丢失节点，后者会降低精确性。建议对下面的输出抽样检查这两种情况。

```python
alias_to_canonical = {}
canonical_info = {}

for etype in ENTITY_TYPES:
    entities_of_type = [e for e in raw_entities if e["type"] == etype]
    if not entities_of_type:
        continue
    try:
        clusters = resolve(etype, entities_of_type)
    except anthropic.APIError as e:
        print(f"Resolve failed for {etype}: {e}; treating each name as its own cluster")
        clusters = [
            Cluster(canonical=n, aliases=[n]) for n in {x["name"] for x in entities_of_type}
        ]
    for cluster in clusters:
        canonical_info[cluster.canonical] = {"type": etype, "aliases": cluster.aliases}
        for alias in cluster.aliases:
            alias_to_canonical[alias] = cluster.canonical

before = len({e["name"] for e in raw_entities})
after = len(canonical_info)
print(f"Entity resolution: {before} unique names → {after} canonical entities\n")

for canonical, info in sorted(canonical_info.items()):
    aliases = [a for a in info["aliases"] if a != canonical]
    alias_str = f"  (also: {', '.join(aliases)})" if aliases else ""
    print(f"{info['type']:<14} {canonical}{alias_str}")
```


## 组装图谱 {#assembling-the-graph}

有了干净的别名映射后，我们将每条关系的端点改写为规范形式，再将结果载入 NetworkX。我们使用 `MultiDiGraph`，因为两个实体之间可能存在多种不同谓词（“从……发射”和“由……运营”），而且方向很重要（“Armstrong 指挥 Apollo 11”与“Apollo 11 指挥 Armstrong”不是同一条边）。

每个节点都带有实体类型、提及它的文档集合以及提及次数。每条边都带有谓词和来源文档。

```python
G = nx.MultiDiGraph()

for e in raw_entities:
    canonical = alias_to_canonical.get(e["name"])
    if canonical is None:
        continue
    if canonical not in G:
        G.add_node(
            canonical,
            type=canonical_info[canonical]["type"],
            description=e["description"],
            source_docs=[],
            mentions=0,
        )
    G.nodes[canonical]["source_docs"].append(e["source_doc"])
    G.nodes[canonical]["mentions"] += 1

for r in raw_relations:
    src = alias_to_canonical.get(r["source"])
    tgt = alias_to_canonical.get(r["target"])
    if src and tgt and src != tgt:
        G.add_edge(src, tgt, predicate=r["predicate"], source_doc=r["source_doc"])

for n in G.nodes:
    G.nodes[n]["source_docs"] = sorted(set(G.nodes[n]["source_docs"]))

print(f"Graph: {G.number_of_nodes()} nodes, {G.number_of_edges()} edges")
print(f"Connected components: {nx.number_weakly_connected_components(G)}")
print("\nMost connected entities:")
for node, deg in sorted(G.degree(), key=lambda x: -x[1])[:5]:
    print(f"  {node:<35} degree {deg:>2}  ({G.nodes[node]['type']})")
```


```python
COLOR = {
    "PERSON": "#4e79a7",
    "ORGANIZATION": "#f28e2c",
    "LOCATION": "#76b7b2",
    "EVENT": "#e15759",
    "ARTIFACT": "#af7aa1",
}

plt.figure(figsize=(14, 10))
pos = nx.spring_layout(G, k=1.5, seed=42)
node_colors = [COLOR[G.nodes[n]["type"]] for n in G.nodes]
node_sizes = [300 + 200 * G.degree(n) for n in G.nodes]

nx.draw_networkx_nodes(G, pos, node_color=node_colors, node_size=node_sizes, alpha=0.9)
nx.draw_networkx_labels(G, pos, font_size=8)
nx.draw_networkx_edges(G, pos, alpha=0.3, arrows=True, arrowsize=10)

handles = [
    plt.Line2D([0], [0], marker="o", color="w", markerfacecolor=c, markersize=10, label=t)
    for t, c in COLOR.items()
    if any(G.nodes[n]["type"] == t for n in G.nodes)
]
plt.legend(handles=handles, loc="upper left")
plt.title("Apollo Program Knowledge Graph")
plt.axis("off")
plt.tight_layout()
plt.show()
```


节点大小随度数变化——枢纽节点是将语料库联系在一起的实体。颜色表示类型：如果图谱几乎只有一种颜色，说明语料库范围较窄；颜色类型丰富则表明提取器找到了完整的人物、地点和事物。如果只有一个连通分量，说明实体消歧发挥了作用——零散的孤岛则表明有些本应合并的变体仍未合并。

## 实体摘要 {#entity-summarization}

目前，每个节点只包含最先提及它的那份文档中的单行描述。对于枢纽节点——也就是出现在多份文档中的节点——我们可以做得更好：汇总所有提及内容，将图谱邻域作为上下文，再让 Claude 综合生成一份完整档案。

这一步将由标签组成的图谱转变为承载知识的图谱。生成的摘要将成为节点内容，可在搜索结果中展示，也可提供给下游问答系统。

```python
class TimeRange(BaseModel):
    start: str  # YYYY or YYYY-MM, or "unknown"
    end: str  # YYYY or YYYY-MM, or "ongoing"


class EntityProfile(BaseModel):
    summary: str
    key_facts: list[str]
    time_range: TimeRange


SUMMARIZE_PROMPT = """Generate a knowledge-graph profile for this entity.

Entity: {name} ({etype})

Source excerpts mentioning this entity:
{excerpts}

Known relations in the graph:
{relations}

Write a 2-3 paragraph factual summary synthesized from the excerpts, resolving any contradictions by preferring the most specific claim. Include 3-5 atomic key facts, each traceable to the sources. For the time range, use YYYY or YYYY-MM format, or "unknown"/"ongoing" where appropriate. Do not invent facts not supported by the excerpts."""


def summarize_entity(name: str) -> EntityProfile:
    # Reads module-level G and documents built earlier in the notebook.
    docs_with_entity = G.nodes[name]["source_docs"]
    excerpts = "\n\n".join(
        f"[{d['title']}]\n{d['text']}" for d in documents if d["title"] in docs_with_entity
    )
    relations = (
        "\n".join(
            f"- {name} --{d['predicate']}--> {tgt}" for _, tgt, d in G.out_edges(name, data=True)
        )
        + "\n"
        + "\n".join(
            f"- {src} --{d['predicate']}--> {name}" for src, _, d in G.in_edges(name, data=True)
        )
    )

    response = client.messages.parse(
        model=SYNTHESIS_MODEL,
        max_tokens=4096,
        messages=[
            {
                "role": "user",
                "content": SUMMARIZE_PROMPT.format(
                    name=name, etype=G.nodes[name]["type"], excerpts=excerpts, relations=relations
                ),
            }
        ],
        output_format=EntityProfile,
    )
    return response.parsed_output
```


```python
hub_nodes = [n for n, _ in sorted(G.degree(), key=lambda x: -x[1])[:3]]

for node in hub_nodes:
    profile = summarize_entity(node)
    G.nodes[node]["profile"] = profile.model_dump()
    print(f"═══ {node} ═══")
    print(profile.summary)
    print(f"\nTime range: {profile.time_range.start} – {profile.time_range.end}")
    print("Key facts:")
    for fact in profile.key_facts:
        print(f"  • {fact}")
    print()
```


## 查询图谱 {#querying-the-graph}

构建知识图谱的价值在于多跳推理：回答那些需要串联多个事实、而这些事实从未同时出现在同一份文档中的问题。“哪些地点与乘坐 Apollo 11 飞行的人员有关？”这个问题要求提取器在一份文档中找到人物→任务的边，在另一份文档中找到人物→地点的边，然后由消歧器统一人物节点，这样这些边才能连接起来。

我们将相关子图序列化为三元组，再让 Claude 基于它进行推理。作为对比，我们先在不提供图谱上下文的情况下提出同一个问题。

```python
def serialize_subgraph(center: str, hops: int = 2) -> str:
    nodes = {center}
    frontier = {center}
    for _ in range(hops):
        nxt = set()
        for n in frontier:
            nxt |= set(G.successors(n)) | set(G.predecessors(n))
        frontier = nxt - nodes
        nodes |= frontier
    sub = G.subgraph(nodes)
    lines = [f"({s}) --[{d['predicate']}]--> ({t})" for s, t, d in sub.edges(data=True)]
    return "\n".join(sorted(set(lines)))


def ask(question: str, graph_context: str | None = None) -> str:
    if graph_context is not None:
        prompt = f"""Answer using only the knowledge graph below. Cite the specific edges that support your answer.

<graph>
{graph_context}
</graph>

Question: {question}"""
    else:
        prompt = question
    response = client.messages.create(
        model=SYNTHESIS_MODEL,
        max_tokens=4096,  # leaves room for adaptive thinking before the answer
        messages=[{"role": "user", "content": prompt}],
    )
    text_block = next((b for b in response.content if b.type == "text"), None)
    if text_block is None:
        raise ValueError(f"No text block in response (stop_reason={response.stop_reason})")
    return text_block.text
```


```python
center = next((n for n in G.nodes if "Apollo" in n), hub_nodes[0])
print(f"Querying 2-hop neighborhood of: {center}\n")
subgraph = serialize_subgraph(center, hops=2)

question = "Which locations are connected to people who were part of Apollo 11, and how?"

print("WITHOUT graph context:")
print(ask(question))
print("\n" + "─" * 60 + "\n")
print("WITH graph context:")
print(ask(question, subgraph))
```


没有依据支撑的回答依赖 Claude 的预训练知识，可能是正确的——Apollo 11 很有名。但基于图谱的回答是**可追溯的**：每条陈述都引用了我们从特定文档中提取的一条边。在 Claude 并不了解的私有语料库中，只有基于图谱的回答才能奏效。

## 评估 {#evaluation}

知识图谱质量通过相对于黄金标准集的精确率和召回率来衡量。我们提供了一个小型人工标注集 `data/sample_triples.json`，涵盖两篇文章；还提供了 `data/alias_map.json`，用于将表面形式变体规范化为黄金标准名称，因此“the Moon”和“Moon”会被视为同一个命中。

下面的检查会并排评估两项内容：提取器的原始输出，以及经过消歧步骤中的 `alias_to_canonical` 处理后的相同实体。如果消歧器选出的规范形式是别名映射中已有的形式（或与黄金标准名称完全一致），消歧后的召回率就会提高。如果它选出的形式过于冗长，且别名映射中未涵盖——例如“Neil Alden Armstrong”——消歧后的召回率就可能*下降*，因为原本匹配黄金标准的名称在消歧后不再匹配。这不是消歧器的错误，而是评分造成的偏差。解决方法是：每当发现评分器无法识别的规范形式时，就扩展 `alias_map.json`。

这个单元格只评估实体。独立脚本也会评估关系，匹配时只比较（source、target）对，而忽略谓词的措辞——因此它得到的关系召回率是上限。请在仓库根目录运行：

```bash
uv run python capabilities/knowledge_graph/evaluation/eval_extraction.py
```

```python
# Expects the kernel launched from this notebook's directory
# (capabilities/knowledge_graph/). Falls back to repo root.
data_dir = Path("data")
if not data_dir.exists():
    data_dir = Path("capabilities/knowledge_graph/data")

with open(data_dir / "sample_triples.json", encoding="utf-8") as f:
    gold = json.load(f)
with open(data_dir / "alias_map.json", encoding="utf-8") as f:
    ALIASES = json.load(f)


def norm(name: str) -> str:
    lower = name.lower().strip()
    return ALIASES.get(lower, lower)


def prf(predicted: set, gold: set) -> tuple[float, float, float]:
    tp = len(predicted & gold)
    p = tp / len(predicted) if predicted else 0.0
    r = tp / len(gold) if gold else 0.0
    f1 = 2 * p * r / (p + r) if (p + r) else 0.0
    return p, r, f1


print("Raw extraction vs resolved-graph recall against gold:\n")
for doc_title, labels in gold.items():
    gold_names = {norm(e["name"]) for e in labels["entities"]}

    raw = {norm(e["name"]) for e in raw_entities if e["source_doc"] == doc_title}
    rp, rr, rf = prf(raw, gold_names)

    resolved = {
        norm(alias_to_canonical.get(e["name"], e["name"]))
        for e in raw_entities
        if e["source_doc"] == doc_title
    }
    _, resolved_r, _ = prf(resolved, gold_names)

    print(f"{doc_title:<20}  raw F1={rf:.2f} (P={rp:.2f} R={rr:.2f})  resolved R={resolved_r:.2f}")
    missed = gold_names - resolved
    if missed:
        print(f"  still missed after resolution: {', '.join(sorted(missed))}")
```


## 扩展规模 {#scaling-up}

本笔记本在内存中处理了六份文档。生产环境中的知识图谱则由数千份文档构建而成。以下是一些扩展方面的注意事项：

**提取成本。** Haiku 的成本足够低，适合处理大型语料库；当提取 schema 和指令保持不变时，[提示词缓存](https://docs.claude.com/en/docs/build-with-claude/prompt-caching)还能进一步降低成本——缓存系统提示词和 schema，只为文档文本支付全价。[Message Batches API](https://docs.claude.com/en/docs/build-with-claude/batch-processing) 为最多可等待 24 小时的任务提供 50% 折扣。

**大规模实体消歧。** 把一万个 PERSON 实体一次性放进 Claude 的一个提示词中行不通。应先进行阻塞：依据廉价信号（相同姓氏、token 重叠、嵌入相似度）对候选实体分组，让 Claude 只在小组内做判断。上面的消歧提示词可以直接用于包含 50–100 个实体的分组。

**增量更新。** 有新文档到达时，提取其中的实体，并与现有规范实体集合进行消歧（而不是彼此之间进行消歧），然后只添加新的边。只有当实体的来源文档集合发生显著变化时，才重新生成摘要。

**存储。** NetworkX 适用于几十万条边以内的规模。超过这一规模后，schema 可以直接映射到属性图（Neo4j、Neptune），或映射到 Postgres 中的三张表：`entities(id, name, type, summary)`、`relations(source_id, target_id, predicate)`、`aliases(entity_id, alias)`。提取和消歧代码无需改变，只需更换持久化层。

## 总结 {#summary}

你仅靠提示词就构建了一套完整的知识图谱流程：

- **提取**——每份文档只需调用一次结构化输出，就取代了过去需要训练 NER 模型和关系分类器的工作。Pydantic schema 是唯一需要的“训练”。
- **消歧**——Claude 利用提取出的描述作为上下文对表面形式进行聚类，能够识别“Edwin Aldrin”→“Buzz Aldrin”这类字符串相似度完全无法发现的情况。
- **摘要**——对枢纽节点综合提及它的所有文档，生成丰富的档案，其中包含结构化时间范围和可追溯的关键信息。
- **查询**——序列化后的子图让 Claude 能够回答带有边级引用的多跳问题，使答案以你构建的图谱为依据，而不是依赖预训练知识。

`evaluation/` 中的评估工具为你提供了反馈循环：修改提取提示词，重新运行评分器，观察 F1 的变化。正是这个循环，才能将演示转化为生产系统。

## 相关指南 {#related-cookbooks}

- [提取结构化 JSON](/docs/responses/tool-use-extracting-structured-json/) — 使用工具调用方式实现相同的提取模式；如果你已经在使用智能体式工具调用流程，这种方式会很有用
- [检索增强生成](/docs/rag-retrieval/capabilities-retrieval-augmented-generation-guide/) — 当你需要检索文档而非遍历事实时，可采用这种互补方法
- [上下文嵌入](/docs/rag-retrieval/capabilities-contextual-embeddings-guide/) — 在嵌入前丰富文本块，将同样的“索引前添加上下文”思路应用于向量搜索
