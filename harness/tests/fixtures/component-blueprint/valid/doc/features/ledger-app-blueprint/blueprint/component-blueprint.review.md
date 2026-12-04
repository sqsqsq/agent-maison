---
derived_from:
  artifact: component-blueprint@1
  component_id: ledger
  blueprint_id: ledger-app-blueprint
  revision: 2
  source_fingerprint: sha256:bfba35cbc995231dbe5c27c8813887fd2281c4be9a23fa49f9fa6d6eb78367e3
  artifact_sha256: sha256:e5a4e51381243371f7e6423c5b1eadd464d5379fb7397b693a7bdc8db492a96a
  change_units:
    - change_unit_id: ledger-consumer
      binding: bound
      identity_neutral_digest: 2cf14fdd2b4d09f8c41ab4aacc58bd8449b5cf2a07c2d3165756c48fab7efb3a
    - change_unit_id: ledger-recovery
      binding: bound
      identity_neutral_digest: 49f8c0a6a18f3ed094566134ece9f4013224db6826983876c7241a5ea25086d7
    - change_unit_id: ledger-refresh
      binding: bound
      identity_neutral_digest: 9da07240098d994f5b7198a19db507f7a48e8162803536f967a28255549d1fd4
    - change_unit_id: ledger-summary
      binding: bound
      identity_neutral_digest: d9c391859bb9d10dcbcd61d82aa05ae4f43573f67c07c664262f9aacc7e1ed3d
projection: component-blueprint-review@14
---

# Ledger App component blueprint

## 1 一页看懂

Ledger data is persisted by the repository and projected through a replaying store to the UI.

### 需要决定

- [Approved cloud sync contract becomes accessible.](./component-blueprint.yaml#L408 "cloud-sync-future") · 待决 · cu-cloud-sync-future

## 2 用户怎么走（场景）

### Add entry and refresh other consumers

All consumers see a fresh snapshot

## 3 谁负责什么（逻辑）

Explicit ledger projection contract.

| 能力或对象 | 责任方 | 职责与边界 |
| --- | --- | --- |
| [Ledger domain](./component-blueprint.yaml#L37) | ledger-team | Stable ledger domain projection |

| 起点 | 关系 | 终点 |
| --- | --- | --- |
| LedgerRepository | [publishes\_snapshot](./component-blueprint.yaml#L257) | LedgerStore |
| Ledger domain | [implemented\_by](./component-blueprint.yaml#L265) | Ledger module |

### 契约边界

| 契约 | 责任方 | 操作与方向 |
| --- | --- | --- |
| [契约明细 · create-entry-v1](./component-blueprint.yaml#L274) | ledger-contract-owner | createEntry；app-to-ledger-service |

## 4 跑起来是什么顺序（运行）

#### 看LedgerRepository、LedgerStore、repository-publishes-store的关系与去向。

```mermaid
flowchart TD
  n1["LedgerRepository"]
  n2["LedgerStore"]
  n1 -->|publishes_snapshot| n2

```

[图源 · graph:runtime](./component-blueprint.yaml#L599)

### 关键交互

| 流程与依据 | 顺序或参与方 | 动作与结果 |
| --- | --- | --- |
| ledger-refresh-flow | 初次读取 | app-state-team · repository snapshot before subscription attach · active account ledger |
| ledger-refresh-flow | 发布 | full-current-ledger |
| ledger-refresh-flow | ledger-page | publication:ledger-changed · page mount after snapshot · latest ledger snapshot · remove observer token |

### 状态归属

| 流程 | 持有方 | 状态 | 持久化、缓存与调和 |
| --- | --- | --- | --- |
| ledger-refresh-flow | LedgerRepository | durable-ledger | sqlite:ledger-entry · LedgerStore · Repository revision wins; pending UI writes are retried idempotently. |

### 结果与恢复

| 触发情形 | 用户看到什么 | 依据 |
| --- | --- | --- |
| ledger-refresh-flow · 写入失败 | keep prior snapshot and expose retry | [恢复 · ledger-refresh-flow / reload-ledger](./component-blueprint.yaml#L146) |
| ledger-refresh-flow · 订阅失败 | reload repository snapshot | [恢复 · ledger-refresh-flow / reload-ledger](./component-blueprint.yaml#L146) |
| ledger-refresh-flow · 进程重建 | rebuild store from repository | [恢复 · ledger-refresh-flow / reload-ledger](./component-blueprint.yaml#L146) |

## 5 代码落在哪（开发）

## 6 装在哪、跑在哪（部署）

No deployment delta for this slice.

## 7 怎么拆着做

### ledger-consumer

Deliver the ledger-consumer vertical slice from the admitted ledger blueprint.

- 交付 · ledger-consumer vertical output is complete.
- 依赖 · ledger-refresh
- 安全中间态 · The slice builds and recovers independently.
- [CU 明细 · ledger-consumer](../ledger-consumer/change-unit.yaml)

### ledger-recovery

Deliver the ledger-recovery vertical slice from the admitted ledger blueprint.

- 交付 · ledger-recovery vertical output is complete.
- 依赖 · ledger-consumer
- 安全中间态 · The slice builds and recovers independently.
- [CU 明细 · ledger-recovery](../ledger-recovery/change-unit.yaml)

### ledger-refresh

Land the approved ledger refresh vertical slice without creating a second runtime authority.

- 交付 · Ledger mutation, publication, consumer refresh, recovery and host seam are constructable.
- 安全中间态 · The vertical slice builds and recovers independently while preserving standalone Feature compatibility.
- [CU 明细 · ledger-refresh](../ledger-refresh/change-unit.yaml)

### ledger-summary

Deliver the ledger-summary vertical slice from the admitted ledger blueprint.

- 交付 · ledger-summary vertical output is complete.
- 依赖 · ledger-refresh
- 安全中间态 · The slice builds and recovers independently.
- [CU 明细 · ledger-summary](../ledger-summary/change-unit.yaml)

## 8 怎么算做完

### 待定问题及解锁条件

| 问题 | 状态 | 适用时点 | 责任方 | 解锁条件 |
| --- | --- | --- | --- | --- |
| [待决定事项](./component-blueprint.yaml#L408 "cloud-sync-future") | 待决 | cu-cloud-sync-future | cloud-contract-owner | Approved cloud sync contract becomes accessible. |

- [打开设计原件](./component-blueprint.yaml)
- [独立质询原件](../../../../doc/reports/request/ledger-design/component-design/questioning-output.d3986c2b6e94462c90fb98575eace6de261337172e98f808adef45f80ee13aca.json)
