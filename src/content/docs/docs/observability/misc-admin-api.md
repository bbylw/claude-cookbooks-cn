---
title: '使用 Admin API 管理组织'
description: '将团队接入 Claude API 时，每次都要在 Console 中重复点击相同的操作：邀请每位成员、创建工作区、添加成员、检查现有 API 密钥，并为 CI 设置身份。手动操作既不会留下记录，也无法扩展到多个团队。'
lastUpdated: 2026-08-26
sidebar:
  order: 1
---

将团队接入 Claude API 时，每次都要在 Console 中重复点击相同的操作：邀请每位成员、创建工作区、添加成员、检查现有 API 密钥，并为 CI 设置身份。手动操作既不会留下记录，也无法扩展到多个团队。

Admin API 将这些控制封装为 `/v1/organizations` 下的 REST 端点，Python SDK 则将其封装为 `client.beta.organization`。本笔记本将端到端地为团队完成接入，在此过程中审计组织的 API 密钥，然后清理创建的所有内容。

**完成本笔记本后，你将能够：**

- 使用 OAuth 登录或 Console Admin API 密钥，以组织管理员身份进行身份验证
- 邀请用户、设置组织角色，并创建包含成员的工作区
- 审计组织的 API 密钥并读取其速率限制
- 创建自动化服务账户并授予其工作区访问权限

这些调用也可以直接用于配置脚本或定期审计任务。

## 前提条件 {#prerequisites}

- 具备 Python 基础知识，并熟悉 Claude Console 组织、工作区和 API 密钥
- Python 3.11+ 和 `anthropic>=1.1.0`；这是首个包含 `client.beta.organization` 的版本
- 一个 Claude Console **组织**，且你在其中拥有 `admin`、`owner` 或 `primary_owner` 角色。个人账户无法使用 Admin API。
- 可选：使用 [`ant` CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/authentication) 进行 OAuth 登录

## 以管理员身份进行身份验证 {#authenticate-as-an-admin}

限定为单个工作区的 API 密钥无法调用 Admin API。Admin API 接受三种凭据：`org:admin` OAuth 令牌、Admin API 密钥，以及未限定为单个工作区的个人或服务账户密钥。本笔记本使用前两种，且只有组织管理员可以创建这两种凭据：

| 凭据 | 获取方式 | 覆盖范围 |
|---|---|---|
| 带有 `org:admin` 范围的 OAuth 令牌 | `ant auth login --profile admin --scope org:admin` | 本笔记本中的所有端点 |
| Admin API 密钥（`sk-ant-admin01-...`） | Claude Console → Settings → [Admin keys](https://platform.claude.com/settings/admin-keys) | 除服务账户和工作负载身份联合之外的所有功能 |

OAuth 登录会打开浏览器，要求你选择组织，并将可刷新的令牌存储在 `~/.config/anthropic/` 下。使用 `profile="admin"` 构造客户端时，SDK 会加载该令牌。

若要改用 Admin API 密钥，请在本笔记本旁边的 `.env` 文件中添加 `ANTHROPIC_ADMIN_API_KEY=sk-ant-admin01-...`。设置单元格会在该密钥已设置时使用它，否则回退到 OAuth 配置。

```python
%%capture
%pip install -U "anthropic>=1.1.0" python-dotenv
```


```python
import os
import time
from datetime import UTC, datetime
from itertools import islice

import anthropic
from dotenv import load_dotenv

load_dotenv()

ADMIN_KEY = os.getenv("ANTHROPIC_ADMIN_API_KEY")
# The profile name you passed to `ant auth login --profile`.
PROFILE = os.getenv("ANTHROPIC_PROFILE", "admin")
# Only used to pick which rate limit group to print.
MODEL = "claude-sonnet-5-5"

if ADMIN_KEY:
    client = anthropic.Anthropic(api_key=ADMIN_KEY)
else:
    client = anthropic.Anthropic(profile=PROFILE)

org = client.beta.organization.retrieve()
auth = "an Admin API key" if ADMIN_KEY else f"OAuth profile {PROFILE!r}"
print(f"Connected to {org.name} ({org.id}) with {auth}")
```


`organization.retrieve()` 会调用 `GET /v1/organizations/me`。继续之前，请检查组织名称：管理员凭据绑定到一个组织，之后的每次调用都会读取或修改该组织。

本笔记本其余部分会以一个团队的名称标记创建的内容，方便你在 Console 中识别。

```python
RUN_ID = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
TEAM = f"research-{RUN_ID}"
print(TEAM)
```


## 邀请队友并设置角色 {#invite-teammates-and-set-roles}

邀请会向接收者发送注册链接，并记录其接受邀请后获得的角色。对于 Console 组织，API 接受 `user`、`developer`、`billing` 和 `claude_code_user` 角色。`admin` 角色只能在 Console 中授予。

新成员可先设为 `user`，这会授予 Console 和 playground 访问权限，但不授予 API 密钥；等他们需要更多权限时再提升角色。

邀请会发送真实邮件。有些组织只接受来自自身电子邮件域名的邀请，邀请其他域名的地址会返回 `400`。下一个单元格默认使用现有管理员域名下的占位地址，因此可以在任何组织中运行。将 `INVITE_EMAIL` 设置为队友的地址，即可尝试完整流程。

```python
INVITE_EMAIL = os.getenv("INVITE_EMAIL")
if not INVITE_EMAIL:
    # Invites to other domains return a 400 in organizations that restrict invite domains.
    users = client.beta.organization.users.list(limit=100)
    admin = next((u for u in users if u.role in {"admin", "owner", "primary_owner"}), None)
    if admin is None:
        raise RuntimeError("No admin user to borrow an email domain from. Set INVITE_EMAIL.")
    INVITE_EMAIL = f"new.teammate+{RUN_ID}@{admin.email.split('@', 1)[1]}"

invite = client.beta.organization.invites.create(email=INVITE_EMAIL, role="user")
print(f"{invite.id}  {invite.email}  role={invite.role}  status={invite.status}")
print(f"expires {invite.expires_at:%Y-%m-%d}")
```


邀请会在 21 天后过期。`invites.list()` 会返回组织中的所有邀请及其状态，`invites.delete()` 可撤销待处理的邀请。

```python
for inv in client.beta.organization.invites.list(limit=100):
    print(f"{inv.email:<45} {inv.role:<16} {inv.status:<9} sent {inv.invited_at:%Y-%m-%d}")
```


有人接受邀请后，就会出现在 `users.list()` 中。下一个单元格会打印前 10 个用户。按 `email` 筛选即可找到某个人，然后使用 `users.update()` 更改其角色，或使用 `users.remove()` 将其移出组织。不能通过 API 移除管理员。

邀请仍待接受时，下一个单元格找不到对应用户，因此会跳过角色提升；之后的成员添加单元格也会跳过添加。邀请被接受后，这两项操作都会执行。

```python
# Iterating a list call fetches every page, so cap what gets printed.
for user in islice(client.beta.organization.users.list(limit=100), 10):
    print(f"{user.email:<45} {user.role:<16} joined {user.added_at:%Y-%m-%d}")

teammate = next(iter(client.beta.organization.users.list(email=INVITE_EMAIL)), None)
if teammate is None:
    print(f"\n{INVITE_EMAIL} hasn't accepted yet, nothing to promote")
else:
    teammate = client.beta.organization.users.update(teammate.id, role="developer")
    print(f"\n{teammate.email} is now {teammate.role}")
```


## 为团队创建工作区 {#create-a-workspace-for-the-team}

工作区用于在一个组织内隔离 API 密钥、支出限额、速率限制和用量报告。通常会为每个团队或环境创建一个工作区。`tags` 用于保存你自己的元数据，例如成本中心，并会在每次读取时一并返回。

```python
workspace = client.beta.organization.workspaces.create(
    name=TEAM,
    tags={"team": "research", "cost-center": "4711"},
)
print(workspace.id, workspace.name, workspace.tags)
```


`workspaces.update()` 可更改名称、显示颜色或标签。标签会与现有标签合并，将某个标签设为 `None` 则会移除该标签。

```python
workspace = client.beta.organization.workspaces.update(
    workspace.id, tags={"env": "sandbox", "cost-center": None}
)
print(workspace.tags)
```


组织管理员和计费用户会隐式成为每个工作区的成员，不会显示在 `members.list()` 中。其他人则需要显式授予工作区角色，例如 `workspace_user`、`workspace_developer` 或 `workspace_admin`。

`members.update()` 可更改角色，`members.remove()` 可将成员移出工作区，但不会影响其组织成员身份。

```python
if teammate:
    client.beta.organization.workspaces.members.add(
        workspace.id, user_id=teammate.id, workspace_role="workspace_developer"
    )

members = list(client.beta.organization.workspaces.members.list(workspace.id))
print(f"{workspace.name}: {len(members)} explicit member(s)")
for m in members:
    print(f"  {m.user_id} {m.workspace_role}")
```


## 审计 API 密钥 {#audit-api-keys}

Admin API 可以列出、重命名、停用和归档 API 密钥，但不能创建密钥：新密钥只能在 Console 中创建。应将它用于定期审计，而不是资源配置。

下一个单元格会遍历组织中的所有有效密钥，并标记早于 `MAX_KEY_AGE_DAYS` 的密钥以及没有过期时间的密钥。

```python
MAX_KEY_AGE_DAYS = 90
now = datetime.now(UTC)

# The default workspace isn't returned by workspaces.list(), so any ID missing here is it.
workspace_names = {w.id: w.name for w in client.beta.organization.workspaces.list(limit=1000)}

flagged = []
for key in client.beta.organization.api_keys.list(status="active", limit=1000):
    if key.scope.type == "workspace":
        where = workspace_names.get(key.scope.workspace_id, "Default")
    else:
        where = "(organization)"
    age = (now - key.created_at).days
    expires = f"{key.expires_at:%Y-%m-%d}" if key.expires_at else "never"
    flags = []
    if age > MAX_KEY_AGE_DAYS:
        flags.append("old")
    if key.expires_at is None:
        flags.append("no-expiry")
    if flags:
        flagged.append(key)
    hint = key.partial_key_hint or "-"
    print(f"{key.name:<28} {where:<18} {hint:<24}", end=" ")
    print(f"{age:>4}d  expires {expires:<10} {' '.join(flags)}")

print(f"\n{len(flagged)} key(s) flagged")
```


停用密钥是可撤销的（将 `status="active"` 可重新启用）。归档则不可撤销。若要进行试运行，请保留 `APPLY = False`；若要停用被标记的密钥，则将其设为 `True`。

请先查看被标记的列表。没有过期时间的密钥即使正在处理生产流量也会被标记，而停用密钥会立即导致请求失败。

```python
APPLY = False

if not flagged:
    print("no flagged keys, nothing to do")
for key in flagged:
    if APPLY:
        key = client.beta.organization.api_keys.update(key.id, status="inactive")
    print(f"{key.name:<28} -> {key.status}{'' if APPLY else '  (dry run, unchanged)'}")
```


## 为自动化创建服务账户 {#create-a-service-account-for-automation}

服务账户是组织中的非人类成员，供 CI 作业和后端服务使用。它和个人一样拥有组织角色及工作区角色，因此发放给它的凭据不依赖某位员工的账户。服务账户端点只接受 `org:admin` OAuth 凭据，在此处使用 Admin API 密钥会被拒绝。

`name` 必须由小写字母、数字和连字符组成，且在组织内必须唯一。服务账户端点可能会有延迟。刚创建几秒的对象可能会在这些端点上短暂返回 `404`，或暂时不会出现在列表中。如果调用引用了刚创建的对象时遇到 `404`，请重试；下一个单元格中的辅助函数就是这样处理的。

```python
# New objects can briefly 404 on the service account endpoints.
def retry_on_not_found(call, attempts: int = 6, delay: float = 5.0):
    for attempt in range(attempts):
        try:
            return call()
        except anthropic.NotFoundError:
            if attempt == attempts - 1:
                raise
            time.sleep(delay)


service_account = None
if ADMIN_KEY:
    print("Skipped: service account endpoints need the org:admin OAuth credential")
else:
    service_account = client.beta.organization.service_accounts.create(
        name=f"ci-{TEAM}",
        description="Deploy pipeline for the research team",
    )
    print(service_account.id, service_account.name, service_account.organization_role)
```


为服务账户授予团队工作区中的角色，然后列出其成员关系。每个服务账户也会隐式成为默认工作区中的 `workspace_user`，而刚授予的权限可能需要片刻才会出现在列表中。

```python
if service_account:
    grant = retry_on_not_found(
        lambda: client.beta.organization.service_accounts.workspaces.add(
            service_account.id, workspace_id=workspace.id, workspace_role="workspace_developer"
        )
    )
    print(f"granted {grant.workspace_role} in {workspace.name}\n")
    for m in client.beta.organization.service_accounts.workspaces.list(service_account.id):
        name = workspace.name if m.workspace_id == workspace.id else "Default"
        print(f"{name:<28} {m.workspace_role:<22} {'implicit' if m.implicit else 'explicit'}")
```


若要让流水线以此服务账户身份进行身份验证而无需存储密钥，请将 CI 提供商注册为联合身份提供者，并添加一条规则，将其 OIDC 令牌映射到该账户。[工作负载身份联合](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation)介绍了相关设置。

## 检查速率限制 {#check-rate-limits}

速率限制按组织设置。每个组对应一个模型系列或 API 的其他部分，例如 `batch`、`files` 或 `web_search`。`rate_limits.list()` 会返回所有组。下一个单元格会打印涵盖 `MODEL` 的组（该变量由设置单元格定义），以及不绑定到特定模型的组。

```python
for rl in client.beta.organization.rate_limits.list():
    if rl.group.type == "model_group" and MODEL not in (rl.models or []):
        continue
    label = MODEL if rl.group.type == "model_group" else rl.group.type
    limits = ", ".join(f"{limit.type}={limit.value:,}" for limit in rl.limits)
    print(f"{label:<18} {limits}")
```


工作区会继承这些值。管理员可以在 Console 中为工作区设置更低的上限，而 `workspaces.rate_limits.list()` 只会返回被覆盖的值。

```python
overrides = list(client.beta.organization.workspaces.rate_limits.list(workspace.id))
if not overrides:
    print(f"{workspace.name} has no overrides and inherits the organization limits")
for rl in overrides:
    print(rl.group.type, rl.models, [(limit.type, limit.value) for limit in rl.limits])
```


## 清理 {#clean-up}

移除本笔记本创建的内容。**归档工作区是永久操作，并会撤销其中的所有 API 密钥**，因此在真实组织中运行前，请仔细检查 `workspace.name`。已归档的工作区不计入 100 个工作区的限额。

如果之前的单元格引发了异常，请手动运行此单元格。它需要从内核中获取 `workspace`、`service_account` 和 `invite`。

```python
archived = client.beta.organization.workspaces.archive(workspace.id)
print(f"archived workspace {archived.name} at {archived.archived_at:%Y-%m-%d %H:%M}")

if service_account:
    retry_on_not_found(
        lambda: client.beta.organization.service_accounts.archive(service_account.id)
    )
    print(f"archived service account {service_account.name}")

# Deleting an accepted invite returns a 400, because that person is a member now.
if client.beta.organization.invites.retrieve(invite.id).status == "pending":
    client.beta.organization.invites.delete(invite.id)
    print(f"deleted invite for {invite.email}")
else:
    print(f"{invite.email} joined the organization, offboard them with users.remove()")
```


## 后续步骤 {#next-steps}

你已通过 `client.beta.organization` 以管理员身份完成身份验证、邀请用户、创建工作区、授予服务账户访问权限、审计组织的 API 密钥并读取其速率限制。

本文未涉及的相关管理功能：

- [用量与成本指南](/docs/observability/observability-usage-cost-api/)和[用量与成本 API](https://platform.claude.com/docs/en/manage-claude/usage-cost-api)：按工作区、密钥和模型统计令牌用量与费用
- [Claude Code Analytics API](https://platform.claude.com/docs/en/manage-claude/claude-code-analytics-api)：组织内按用户统计的 Claude Code 活动
- [工作负载身份联合](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation)：通过 `client.beta.organization.federation` 为你创建的服务账户实现无密钥身份验证
- [Admin API 参考](https://platform.claude.com/docs/en/api/admin)：所有端点，包括 SDK 通过 `external_keys` 和 `federation` 暴露的端点
