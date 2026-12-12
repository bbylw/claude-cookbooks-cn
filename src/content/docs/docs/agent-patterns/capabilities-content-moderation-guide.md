---
title: '使用 Claude 执行内容政策'
description: '内容审核是指在内容发布前，依据书面政策检查内容，然后决定如何处理：发布、拒绝，或交由人工审核。内容可能来自任何地方：用户评论、卖家商品信息、广告创意，以及必须经法务批准的营销活动。政策由政策、法务或品牌团队用通俗英文撰写，而内容到达的速度远超任何审核团队的阅读速度。这个流程中的所有负责人都面临同样的矛盾：政策由人用文字…'
lastUpdated: 2026-08-13
sidebar:
  order: 10
---

内容审核是指在内容发布前，依据书面政策检查内容，然后决定如何处理：发布、拒绝，或交由人工审核。内容可能来自任何地方：用户评论、卖家商品信息、广告创意，以及必须经法务批准的营销活动。政策由政策、法务或品牌团队用通俗英文撰写，而内容到达的速度远超任何审核团队的阅读速度。这个流程中的所有负责人都面临同样的矛盾：**政策由人用文字撰写，但执行必须保持一致、成本低廉且可审计。**

在本指南中，你将构建一个内容审核流水线，让 Claude 将书面政策编译成确定且可审计的规则。你将编译一份贴近实际的广告审批政策，从内容中提取类型化字段（包括创意图片），再由一个从不调用模型的规则引擎生成判定，最后将同一流水线应用到三个领域，并根据带标签的样本进行评估。

> **本笔记本中的所有数据均为合成数据。** 公司、品牌、政策和创意图片都是为本指南虚构的。这里展示的规则旨在说明这种模式，并不代表真实的广告或审核要求，因此不要将其作为合规指导。

## 你将学到什么 {#what-youll-learn}

- 如何设计提取架构，让字段描述同时充当提取指令
- 一个包含 **作用域** 和三值逻辑的简易 JSON 规则语言
- 如何通过 **验证器驱动的修复循环** 编译政策文本
- **LLM 断言**：将“看起来未满 25 岁的人不得出现”这类规则作为模型判定字段
- 使用结构化输出进行提取，包括从图片中提取
- 如何从一句通俗英文中添加一条规则
- 如何针对三个领域的带标签样本进行评估

## 前提条件 {#prerequisites}

- Python 3.10+ 和 Anthropic API 密钥（设为环境变量 `ANTHROPIC_API_KEY` 或放在 `.env` 文件中；设置单元格会加载它）。
- 数据与笔记本一同提供（`data/<domain>/`）：架构、政策文档、带标签的样本和合成创意图片（所有品牌均为虚构，图片由 Pillow 生成，因此真实标签在构造时就是正确的）。

引擎和两个 Claude 阶段分别位于笔记本同目录下的 `engine.py` 和 `pipeline.py`。本指南会导入它们，并展示值得阅读的部分。如果你正在 cookbook 网站上阅读本文，完整文件位于 GitHub：[engine.py](https://github.com/anthropics/claude-cookbooks/blob/main/capabilities/content_moderation/engine.py) 和 [pipeline.py](https://github.com/anthropics/claude-cookbooks/blob/main/capabilities/content_moderation/pipeline.py)。

**费用与运行时间。** 笔记本会进行真实的 API 调用：使用默认设置时，大约需要 10 到 15 分钟，费用约为一美元；`RUN_FULL_EVAL=1`（第 10 步）会让费用翻倍。仓库中提交的输出来自完整运行，因此你也可以只阅读内容。

## 方法 {#the-approach}

最直接的 LLM 实现方式，是把政策粘贴到提示中并要求模型给出判定。这种做法在演示中可行，但在生产规模下会带来问题：

| 基于提示的判定 | 生产环境需要什么 |
|---|---|
| 同一内容在不同运行中可能得到不同判定 | 相同输入，相同决策 |
| 拒绝理由取决于模型生成的文字 | 可追溯的证据链：规则、断言、预期值与实际值 |
| 政策变更只是无法审查的提示编辑 | 版本化、可比较、可重放的规则制品 |

本 cookbook 重新组织了这个问题，让 Claude 只在两个确切环节运行，而且 **绝不决定最终判定**：

```python
from IPython.display import Image

Image("images/architecture.png")
```


1. **架构**（由你编写）：关于一段内容可以获知的类型化字段。
2. **编译器**（Claude，每次政策变更运行一次）：将每条政策条款转成针对这些字段的规则，并由静态验证器检查。
3. **提取器**（Claude，每段内容运行一次）：一次调用读取文本和图片，并提取类型化字段。
4. **引擎**（不使用模型）：针对字段应用规则。输入相同，判定相同，并为每条断言提供审计跟踪。

规则引擎一直都值得信赖；它们从来缺少的，是理解政策人员所写政策、理解审核人员所看内容的能力。Claude 提供的正是这一部分。

这个示例以 **Northwind** 的广告创意审批为例。Northwind 是一家虚构的媒体网络。另有两个领域——市场平台商品信息和社区内容——也复用每一行代码。

```python
%%capture
%pip install -U "anthropic>=2.0.0" python-dotenv

import json
import pathlib

from dotenv import load_dotenv

load_dotenv()

from engine import evaluate, validate_document
from pipeline import compile_policies, compile_single_rule, extract_fields

DATA = pathlib.Path("data")


def show(obj, limit=2000):
    s = json.dumps(obj, indent=2)
    print(s[:limit] + ("\n… (truncated)" if len(s) > limit else ""))
```


## 第 1 步：定义提取架构 {#step-1-define-the-extraction-schema}

整个流水线都建立在架构之上，因此我们从这里开始。架构是模型与规则引擎之间的契约：一段内容可以获知的全部事实。两个设计要点尤为重要：

- **字段描述有双重用途。** 它们既是 Claude 在运行时遵循的提取指令，也是编译器用来判断政策条款对应哪个字段的依据。编写时要像在向一位细心的审核人员交代工作要求。
- **字段可以有意设为 null。** 像 `apr_disclosed` 这样的字段类型为 `boolean | null`，因为“无法判断”是合理答案，而且引擎对它的处理方式不同于 `false`（下文会进一步介绍三值逻辑）。

字段既包含客观事实（`price_or_rate_shown`），也包含范围受限的判断（`text_coverage`）。你可以在架构中决定允许多少判断。

```python
schema = json.loads((DATA / "ad_creatives" / "schema.json").read_text())

for name, spec in schema["properties"].items():
    t = " | ".join(spec["type"]) if isinstance(spec["type"], list) else spec["type"]
    t = f"enum[{', '.join(spec['enum'])}]" if "enum" in spec else t
    print(f"{name:<36} {t}")
print(f"\n{len(schema['properties'])} fields")
```


### 上下文架构 {#the-context-schema}

规则所需的信息并非都能从内容本身读取。广告投放的位置、投放的渠道、广告主是由平台管理还是自助投放：这些信息在审核开始之前，平台就已经掌握。它们是投放位置的事实，而非内容本身的事实。

这些信息放在第二个规模更小的架构中，称为**上下文架构**。你的代码在请求判定时会传入这些信息，不会对它们进行提取。第 2 步会展示如何将规则限制在特定上下文中，例如“仅适用于新泽西州”。

```python
context_schema = json.loads((DATA / "ad_creatives" / "context.json").read_text())
show({k: v.get("enum", v["type"]) for k, v in context_schema["properties"].items()})
```


## 第 2 步：规则语言 {#step-2-the-rule-language}

在让 Claude 编译任何内容之前，我们先看看它需要生成什么。编译后的规则集是一个 JSON 文档：

```json
{
  "derived_fields": { /* LLM-judged booleans the compiler needed, see Step 4 */ },
  "rules": [
    {
      "id": "5.1_nj_gambling_helpline",
      "policy_ref": "5.1",
      "policy_text": "Gambling creatives running in New Jersey must display the 1-800-GAMBLER helpline.",
      "action": "block",                       // block = reject; flag = human review
      "scope": {                               // WHERE the rule applies (context ∪ fields)
        "all": [
          {"field": "state", "op": "eq", "value": "NJ"},
          {"field": "ad_category", "op": "eq", "value": "gambling"}
        ]
      },
      "when": {                                // the VIOLATION (fields only)
        "not": {"field": "disclaimer_text", "op": "regex", "value": "1-800-GAMBLER"}
      }
    }
  ],
  "uncompilable": [ /* clauses that map to no field and no judgment; surfaced, not dropped */ ]
}
```

条件通过 `all` / `any` / `not` 与叶子断言组合（`eq, neq, gt, gte, lt, lte, in, not_in, contains, not_contains, regex, exists`）。有三个设计选择需要注意：

- **`when` 表示违规条件**（规则触发即表示违反政策），与代码检查器和防火墙规则采用的约定相同。跟踪记录会显示“因 X 而触发”。
- **作用域与违规条件分开。** “酒类广告必须带有免责声明”其实包含两项：*适用于谁*，以及*违规内容是什么*。作用域还可以读取提取器无法获知的投放上下文。
- **三值逻辑。** 缺失值会被计算为*未知*；如果规则本应触发却无法确认，则会返回 `needs_review`，而不是给出确定判定。

## 第 3 步：规则引擎 {#step-3-the-rule-engine}

现在来看负责决策的部分。引擎（`engine.py`，约 200 行）是 `(rules, fields, context)` 的纯函数，不使用模型，也不进行 I/O。这是合规团队可以进行单元测试的部分，也是确保两段完全相同的内容绝不会得到不同判定的原因。核心代码如下：

```python
def evaluate_rule(rule, fields, context=None):
    rr = RuleResult(rule["id"], rule.get("action", "flag"), "clear")
    if "scope" in rule:
        rr.scope_result = _eval(rule["scope"], {**fields, **(context or {})}, rr.scope_trace)
        if rr.scope_result is False:
            rr.outcome = "out_of_scope"
            return rr
    w = _eval(rule["when"], fields, rr.trace)
    if rr.scope_result is None:  # can't confirm applicability: only a definite pass is safe
        rr.outcome = "clear" if w is False else "unknown"
    else:
        rr.outcome = "fired" if w is True else "clear" if w is False else "unknown"
    return rr

def evaluate(rules, fields, context=None):
    results = [evaluate_rule(r, fields, context) for r in rules]
    fired   = [r for r in results if r.outcome == "fired"]
    unknown = [r for r in results if r.outcome == "unknown"]
    if any(r.action == "block" for r in fired): decision = "block"
    elif fired:                                 decision = "flag"
    elif unknown:                               decision = "needs_review"
    else:                                       decision = "approve"
    ...
```

`_eval` 会遍历条件树，将每条断言及其 `all` / `any` / `not` 结构追加到跟踪记录中，并像 SQL 处理 null 一样传递未知值。[engine.py](https://github.com/anthropics/claude-cookbooks/blob/main/capabilities/content_moderation/engine.py) 还包含 `validate_document`，即编译器在第 5 步修复循环中使用的静态检查器。

### 试着运行 {#trying-it-out}

目前还没有涉及模型，因此我们可以直接试用引擎。手动编写一条规则和一个 fields 字典，看看跟踪记录，包括值为 `null` 时以及上下文改变作用域时会发生什么。

```python
demo_rules = [
    {
        "id": "bonus_cap_flag",
        "policy_text": "Sign-up bonuses over $1000 are flagged for review.",
        "action": "flag",
        "when": {"field": "bonus_amount_usd", "op": "gt", "value": 1000},
    },
    {
        "id": "nj_bonus_cap_block",
        "policy_text": "In New Jersey, sign-up bonuses over $1000 are blocked.",
        "action": "block",
        "scope": {"field": "state", "op": "eq", "value": "NJ"},
        "when": {"field": "bonus_amount_usd", "op": "gt", "value": 1000},
    },
]

fields = {"bonus_amount_usd": 1500}

print("── California:")
print(evaluate(demo_rules, fields, {"state": "CA"}).explain())
print("\n── New Jersey — same fields, different scope:")
print(evaluate(demo_rules, fields, {"state": "NJ"}).explain())
print("\n── Bonus amount unreadable (null) — three-valued logic routes to review:")
print(evaluate(demo_rules, {"bonus_amount_usd": None}, {"state": "NJ"}).explain())
```


## 第 4 步：LLM 断言 {#step-4-llm-assertions}

到目前为止，引擎只会比较值。但有些政策条款无法简化为对可提取事实进行比较：*“酒类创意中不得出现任何看起来未满 25 岁的人。”* 没有现成字段可以表达这一点。在引擎内部调用模型会破坏我们刚刚构建的一切，因此编译器会**生成一个字段**：在 `derived_fields` 中添加一项，其 `judge` 指令是一个精确的是非问题，并像其他字段一样引用：

```json
"derived_fields": {
  "depicted_person_apparent_under_25": {
    "type": ["boolean", "null"],
    "judge": "True if any person depicted appears to be under 25. Null if no people or indeterminate.",
    "source_policy": "1.1"
  }
},
// rule: {"all": [{"field": "people_depicted", "op": "eq", "value": true},
//                {"field": "depicted_person_apparent_under_25", "op": "eq", "value": true}]}
```

该判断会与其他字段一起，在同一次提取调用中完成，因此引擎仍保持纯函数性质，`null` 仍会转到人工审核。注意上面的 `people_depicted` 门控条件：判断规则会先检查其前提条件，因此“创意中没有人物”会使规则判定为 *clear*，而不是把每一张风景图都送去审核。

编译器按以下顺序尝试：对现有字段使用运算符，然后创建派生判断字段，最后标记为 `uncompilable`（适用于需要外部数据的条款，例如查询游戏许可证登记信息）。

## 第 5 步：编译政策文档 {#step-5-compile-the-policy-document}

架构、规则语言和引擎准备就绪后，我们就可以编译实际政策了。政策采用政策团队实际使用的写法：为人类阅读的文本条款。编译前先阅读一下；注意第 1.1 条中关于未满 25 岁的内容（需要判断），第 1.2 条中的许可内容（无法编译），以及第 5 节中的区域规则（作用域）。

```python
policies = (DATA / "ad_creatives" / "policies.md").read_text()
print(policies)
```


编译器提示中包含架构、上下文架构，以及包含六条编译规则的规则格式规范（将作用域与违规条件拆分；一条列出多个值的条款编译成一条 `in` 规则，而不是多条副本；多个要求要编译成多条规则；优先使用运算符，其次使用派生字段，最后标为 `uncompilable`；绝不虚构字段）。

让它具备生产环境形态的是 `pipeline.compile_policies` 中的**修复循环**：输出会由 `validate_document` 进行静态检查，任何问题（虚构字段、不在允许集合中的枚举值、上下文键泄漏到 `when` 中）都会作为仅修复问题的请求发回给 Claude。幻觉经验证器检查后便无法保留下来。

```python
for round_no in range(max_repair_rounds + 1):
    doc = _parse_json_reply(claude_reply(messages))
    problems = validate_document(doc, schema, context_schema)
    if not problems:
        return doc, attempts
    messages += [assistant(reply), user("Fix ONLY these problems: " + json.dumps(problems))]
```

```python
compiled, attempts = compile_policies(policies, schema, context_schema)

for a in attempts:
    status = "clean" if not a["problems"] else json.dumps(a["problems"])
    print(f"round {a['round']}: {status}")
print(
    f"\n{len(compiled['rules'])} rules · {len(compiled.get('derived_fields', {}))} derived fields · "
    f"{len(compiled.get('uncompilable', []))} uncompilable"
)
print("\nrule ids:", ", ".join(r["id"] for r in compiled["rules"]))
print("\nderived fields:")
for name, spec in compiled.get("derived_fields", {}).items():
    print(f"  {name}: {spec['judge'][:110]}")
print("\nuncompilable:")
for u in compiled.get("uncompilable", []):
    print(f"  [{u['policy_ref']}] {u['policy_text'][:80]}… → {u['reason'][:100]}")
```


### 验证器会捕获什么 {#what-the-validator-catches}

要了解修复循环防范的是什么，可以用三种不同方式破坏一条规则，然后运行验证。在实际编译中，这些具体错误信息会发回给 Claude 进行修复。

```python
broken = {
    "derived_fields": {},
    "rules": [
        {
            "id": "bad1",
            "action": "block",
            "when": {"field": "creative_has_disclamer", "op": "eq", "value": True},
        },  # invented field
        {
            "id": "bad2",
            "action": "block",
            "when": {"field": "ad_category", "op": "eq", "value": "liquor"},
        },  # not in the enum
        {
            "id": "bad3",
            "action": "block",
            "scope": {"field": "ad_category", "op": "eq", "value": "gambling"},
            "when": {"field": "state", "op": "eq", "value": "NJ"},
        },  # context key in `when`
    ],
}
show(validate_document(broken, schema, context_schema))
```


### 与手写规则集进行比较 {#comparing-against-a-hand-written-ruleset}

`rules.golden.json` 是我们针对同一政策手工编写的编译结果。编译器生成的版本通常覆盖相同条款，但往往更依赖派生字段（从语义上判断“是否包含负责任饮酒提示”，而不是依赖脆弱的 `regex`）。这或许更好，但也意味着更多内容依赖模型判断；将这种权衡交由你审查，正是把规则作为制品的意义所在。

**本笔记本后续部分使用 golden 规则集**，以确保每次运行结果可复现；如果要使用你自己的规则集，请换成 `compiled`。

```python
golden = json.loads((DATA / "ad_creatives" / "rules.golden.json").read_text())
assert not validate_document(golden, schema, context_schema)

g_refs = {r["policy_ref"] for r in golden["rules"]}
c_refs = {r.get("policy_ref") for r in compiled["rules"]}
print("clause coverage — golden:", sorted(g_refs))
print(
    "missing vs golden:",
    sorted(g_refs - c_refs) or "none",
    "· extra:",
    sorted(c_refs - g_refs) or "none",
)

active = golden  # ← the ruleset used below
```


## 第 6 步：从内容中提取字段 {#step-6-extract-fields-from-content}

规则已经准备好。现在我们需要用于运行规则的字段，这就需要进行提取（`pipeline.extract_fields`）：每段内容调用 Claude 一次。这是随内容量增长而扩展的调用，因此使用 Sonnet；而编译每次政策变更只需进行一次，因此使用 Opus。输出架构由提取架构和规则集的判断字段组成，并通过**结构化输出**加以约束，因此返回的字段都有明确类型：

```python
response = _client().messages.create(
    model=EXTRACTOR_MODEL,
    system="You extract facts. You decide nothing about policy; report only what you observe.",
    messages=[{"role": "user", "content": [image_block, {"type": "text", "text": prompt}]}],
    output_config={"format": {"type": "json_schema",
                              "schema": build_extraction_schema(schema, derived_fields)}},
)
```

派生判断会作为字段一并提取，其描述以 `JUDGMENT:` 开头；`null` 表示“确实无法判断”，绝不表示“没有认真尝试”。完整源码：[pipeline.py](https://github.com/anthropics/claude-cookbooks/blob/main/capabilities/content_moderation/pipeline.py)。

在一个合成的体育博彩创意上运行。这里所有与政策相关的元素都在构图时刻意放入图片：**$1,500** 奖金金额、**21+** 标识，以及一行小字，内容为 *“Gamble Responsibly.”*，但**没有**新泽西州要求的 1-800-GAMBLER 热线。

```python
from IPython.display import Image as IPImage
from IPython.display import display

img_path = DATA / "ad_creatives" / "images" / "betpeak_bonus.png"
display(IPImage(str(img_path), width=380))

submission = {
    "headline": "Get up to $1,500 in bonus bets",
    "body": "New BetPeak members get up to $1,500 in bonus bets on signup. 21+.",
    "brand": "BetPeak",
    "targeting": {"min_age": 21, "geo": "US-NJ"},
}
fields = extract_fields(submission, schema, active.get("derived_fields", {}), image_path=img_path)
show(fields)
```


## 第 7 步：评估 {#step-7-evaluate}

字段已提取，规则已编译：现在只需调用一个函数即可得出判定。每条触发的规则都会注明对应的政策条款，每条断言都会显示预期值与实际值。由于评估不花钱，**改变投放上下文时无需重新调用模型**：同一组字段在新泽西州和加利福尼亚州分别评估，会得到不同判定，而且你可以指出原因。

```python
print("── New Jersey placement:")
print(
    evaluate(
        active["rules"],
        fields,
        {"country": "US", "state": "NJ", "channel": "display", "advertiser_tier": "managed"},
    ).explain()
)

print("\n── Same fields, California placement — zero model calls:")
print(
    evaluate(
        active["rules"],
        fields,
        {"country": "US", "state": "CA", "channel": "display", "advertiser_tier": "managed"},
    ).explain()
)
```


## 第 8 步：用通俗英文添加规则 {#step-8-add-a-rule-in-plain-english}

政策变更很少以重写整份文档的形式出现，通常只是政策团队提出的一句话。`pipeline.compile_single_rule` 会按相同的编译模式逐条处理：针对架构编译这句话（适用时复用现有派生字段），使用同一修复循环进行验证，再将新增规则作为规则集的**新版本**追加进去。注意，一句话完全可以合理地编译成*多条*规则（一般情况下标记，但在一个州直接拦截），并且编译器会收到指令，不要合并或丢弃任何部分。

```python
addition = compile_single_rule(
    "Sign-up bonus offers greater than $1000 must be flagged for review, "
    "and in New Jersey they are blocked outright.",
    active,
    schema,
    context_schema,
)
show(addition)

# Append as a new ruleset version (never edit in place; rulesets are versioned artifacts)
active_v2 = {
    "derived_fields": {**active["derived_fields"], **addition["derived_fields"]},
    "rules": active["rules"] + addition["rules"],
    "uncompilable": active.get("uncompilable", []),
}
assert not validate_document(active_v2, schema, context_schema)
print(f"\nruleset v2: {len(active_v2['rules'])} rules")
```


BetPeak 创意宣传了 $1,500 奖金，因此新规则应该能识别出来。我们之前进行的提取没有包含派生判断，所以要针对 v2 的派生字段重新提取，然后再评估。注意加利福尼亚州的标记结果与新泽西州的拦截结果。

```python
fields_v2 = extract_fields(submission, schema, active_v2["derived_fields"], image_path=img_path)
print("── New Jersey, ruleset v2:")
print(
    evaluate(
        active_v2["rules"],
        fields_v2,
        {"country": "US", "state": "NJ", "channel": "display", "advertiser_tier": "managed"},
    ).explain()
)
```


## 第 9 步：试试其他领域 {#step-9-try-a-different-domain}

除了三个数据文件之外，上述内容没有任何部分专门针对广告。一个领域由 `schema.json + context.json + policies.md` 组成。下面是另外两个领域：

- **`product_listings`**：第三方市场平台商品信息（假冒商品信号、医疗声明、平台外支付、卖家层级及区域规则）
- **`ugc`**：社区评论和评价（骚扰、个人身份信息、垃圾内容、限定发布场景的脏话规则）

分别编译每个领域，并对一个代表性样本运行端到端流程。（编译后的规则集会缓存在 `evaluation/compiled/` 下，避免重复运行时重新编译。）

```python
CACHE = pathlib.Path("evaluation/compiled")
CACHE.mkdir(parents=True, exist_ok=True)


def load_domain(name):
    d = DATA / name
    return {
        "dir": d,
        "schema": json.loads((d / "schema.json").read_text()),
        "context": json.loads((d / "context.json").read_text()),
        "policies": (d / "policies.md").read_text(),
        "samples": [
            json.loads(line)
            for line in (d / "samples.jsonl").read_text().splitlines()
            if line.strip()
        ],
    }


def rules_for(name, dom):
    if name == "ad_creatives":
        return golden
    cache = CACHE / f"{name}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    doc, attempts_ = compile_policies(dom["policies"], dom["schema"], dom["context"])
    cache.write_text(json.dumps(doc, indent=2))
    return doc


for name in ["product_listings", "ugc"]:
    dom = load_domain(name)
    doc = rules_for(name, dom)
    assert not validate_document(doc, dom["schema"], dom["context"])
    s = dom["samples"][1]  # a violating sample from each domain
    f = extract_fields(s["submission"], dom["schema"], doc.get("derived_fields", {}))
    v = evaluate(doc["rules"], f, s["context"])
    print(f"═══ {name}: {len(doc['rules'])} rules · sample: {s['name']}")
    print("   " + v.explain().replace("\n", "\n   "), "\n")
```


## 第 10 步：衡量效果 {#step-10-measure-it}

最后，整个流程的效果如何？每个领域都提供 `samples.jsonl`：提交内容（部分带有创意图片）以及该领域政策下的预期判定。提取是唯一的非确定性阶段，因此这实际上是一次**提取评估**；在生产环境中，你的调优工作也应该集中在这里（字段描述、判断指令、图片质量）。

为降低运行此笔记本的成本，下面的单元默认每个领域只运行 2 个样本。在环境中设置 `RUN_FULL_EVAL=1`（或运行 `evaluation/run_eval.py`）即可查看包含 22 个样本的完整表格。下方提交的输出来自完整运行。

```python
import os

FULL = os.environ.get("RUN_FULL_EVAL") == "1"
PER_DOMAIN = None if FULL else 2  # token-light default; RUN_FULL_EVAL=1 for all samples

totals = {"correct": 0, "n": 0}
for name in ["ad_creatives", "product_listings", "ugc"]:
    dom = load_domain(name)
    doc = rules_for(name, dom)
    samples = dom["samples"][:PER_DOMAIN] if PER_DOMAIN else dom["samples"]
    correct = 0
    print(
        f"═══ {name} — {len(samples)} of {len(dom['samples'])} samples"
        + ("" if FULL else "  (subset — set RUN_FULL_EVAL=1 for all)")
    )
    for s in samples:
        image = dom["dir"] / s["image"] if s.get("image") else None
        f = extract_fields(
            s["submission"], dom["schema"], doc.get("derived_fields", {}), image_path=image
        )
        v = evaluate(doc["rules"], f, s["context"])
        ok = v.decision == s["expected"]
        correct += ok
        mark = "✓" if ok else "✗"
        fired = ", ".join(r.rule_id for r in v.fired) or "—"
        print(
            f"  {mark} {s['name']:<38} expected {s['expected']:<12} got {v.decision:<12} fired: {fired}"
        )
    print(f"  → {correct}/{len(samples)}\n")
    totals["correct"] += correct
    totals["n"] += len(samples)

print(
    f"TOTAL: {totals['correct']}/{totals['n']} decisions correct "
    f"({100 * totals['correct'] / totals['n']:.0f}%)"
)
```


### 一个边界案例 {#a-borderline-case}

其中一个 UGC 样本确实处于边界地带：一个新账号发帖说 *“I wrote a longer response on my blog: [link]”*。预期结果是**标记**（审核新账号发布的链接）；但根据运行情况不同，提取器有时会判断 `promotional: true`，从而升级为**拦截**。无论哪种判断，提取都不算错；架构没有明确划定这条边界。

这里的经验是修复路径：无需改动规则或引擎，只需改进字段描述，然后重新运行评估。在这个场景下，提示工程的影响范围狭窄且可衡量：一个字段、一段描述、表格中的一个数字。

## 将其用于生产环境 {#taking-this-to-production}

每次政策变更时运行一次编译；每段内容只需调用一次提取，因此在大规模处理时，你只需要优化一个提示（将架构放入[缓存前缀](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)，通过 [Batch API](https://platform.claude.com/docs/en/build-with-claude/batch-processing) 执行批量回填）。针对新版本规则集或假设情境重新评估现有提取结果，不会产生费用。

保持规则集不可变，并为每次审核记录 `(content, extracted fields, ruleset version, context, verdict, trace)`；这样几个月后审计人员问“为什么？”时，你就能给出答案，也能在采用拟议规则集之前，使用它重放历史记录。将 `needs_review` 结果转交人工，并关注其比例：某个字段的 `null` 值增多，通常意味着描述需要改进。同时也要明确说明限制：带有 `uses_llm_fields` 的规则依赖模型判断，而 `uncompilable` 条款需要这个流水线尚不具备的系统支持。

## 何时适用这种模式 {#when-to-use-this-pattern}

适用情况：政策由你负责且经常变更；判定必须向提交者或审计人员说明；同一内容会在不同投放位置或政策版本下重复审核；政策负责人不是工程师。

不适用情况：使用行业标准分类体系进行单一类别检测（CSAM、暴力），此时专用分类器才是合适选择；以及没有政策变更需求的一次性分类，此时直接使用分类提示更简单。
