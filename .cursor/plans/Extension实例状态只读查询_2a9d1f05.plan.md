---
name: Extension 实例状态只读查询
version: 3.1.0
overview: >-
  给 extension inspect 增加 --readonly，让扩展开发者用公开命令取得宿主实际安装、启停、绑定、桥和异常状态。
  查询不清理、不删锁、不执行插件程序，不能无副作用确认的就绪状态单独标为未核实。
todos:
  - id: readonly-chain
    content: 核实检视调用链的全部写入和外部程序执行，确定只读查询须绕开的位置。
    status: completed
  - id: readonly-entry
    content: 在现有 inspect 上增加只读选项，复用原检查函数和 JSON 结构，未核实状态贯穿步骤、安装和相关资源行。
    status: completed
  - id: readonly-regression
    content: 用真实命令覆盖残留保留、启停及桥状态、指定插件、自定义就绪程序和失效动作锁，核对普通检视原行为。
    status: completed
  - id: readonly-docs
    content: 同步公开协议、管理 Skill、前门说明和现行规格，写明两种检视的区别及未核实的含义。
    status: completed
  - id: acceptance
    content: 完成相关套件、计划与规格校验和首次完整交回的仓根全量，记录结果及未验证范围。
    status: completed
---

# Extension 实例状态只读查询

## 1. 需求与已有事实

[Issue #7](https://github.com/sqsqsq/agent-maison/issues/7) 来自扩展的适配状态查询。它要向维护者说明安装根、插件启停、各绑定是否已调度、客户端桥和当前异常，查看时不能改变现场。现在只能直接加载框架内部的 `inspectInstanceExtensions`，随内部模块一同变动。

基线为 `Br_release_3.1.0` 的 `ec9cb354`。已在临时 Git 工程复现，宿主清单 `plugins` 为空、受管忽略段仍留有已取消登记的插件、目录内只有被忽略的本地产物时，`inspect` 会删除该目录，这是既有管理语义。

`inspect` 的调用链有三处副作用。

| 位置 | 行为 |
|---|---|
| [命令入口](../../harness/scripts/extension.ts) | 检视前调用 `cleanupDeletedExtensionPlugins`，满足条件时取锁并删除残留目录。 |
| [就绪检查](../../harness/scripts/utils/extension-activation.ts) | 步骤声明 `ready.check` 时执行插件自带的程序。程序能写工程内外的任何位置，框架只能事后发现工程内的写入。 |
| [动作占用](../../harness/scripts/utils/extension-requests.ts) | 核对停用插件的在途占用时，删除持有进程已退出的动作锁文件。 |

其余环节只读文件，Git 只调用 `rev-parse`、`ls-files` 和 `config`。

## 2. 方案

```sh
npm --prefix framework/harness run --silent extension -- inspect [插件ID] --readonly --json
```

1. `--readonly` 只用于 `inspect`，与其他操作同用时按现有的参数错误退出。可与现有的 `--request`、`--tool-visible`、`--tool-missing` 同用。
2. 沿用 `inspectInstanceExtensions` 和同一 JSON 结构，跳过上表三处副作用。`cleaned` 为空数组。失效的动作锁仍按失效处理，不计入占用，只是不删除文件。
3. 产物是否存在、`ready.version_file` 是否匹配可以直接读取，继续给出确定结论。产物齐备而就绪只能由 `ready.check` 证明的步骤不执行程序，标为 `unverified`。

| 字段 | 只读查询的取值 |
|---|---|
| `installations[].activation.steps[].status` | 该步骤为 `unverified` |
| `installations[].activation.status`、`installations[].state` | 有确定失败时仍为 `failed`；没有失败但有未核实步骤时为 `unverified` |
| `rows[].state` | 该插件原本会报 `scheduled` 的绑定、MCP 动作、能力、阶段规则和 Skill 资产改为 `unverified`；停用或无效的绑定仍为 `available` |

`unverified` 表示宿主已选择启用，就绪未核实。它不进入 `findings`，也不带 `failure`。普通检视不会产生这个取值。

不新增操作名、状态文件、注册表、协议版本或第二套解析。普通 `inspect`、`verify` 和其他管理命令的行为不变。业务渠道是否可用仍由扩展自己判断。

## 3. 验收

| 场景 | 观察结果 |
|---|---|
| Issue 原文的残留目录 | 只读查询后工程内全部文件字节、目录和修改时间不变；随后普通检视仍删除该目录并在 `cleaned` 报告 |
| 正常安装、单条绑定停用、整包停用、桥缺失和桥被改写 | 只读查询能逐项区分，且与普通检视的 `inspection` 逐字段相同 |
| 指定插件 | 只返回该插件的安装、绑定、桥和异常 |
| 自定义就绪程序 | 只读查询不启动程序，相关状态为 `unverified`，同宿主的其他插件照常为 `scheduled`；产物缺失时仍为确定失败；普通检视照常执行程序并给出结论 |
| 停用插件留有失效动作锁 | 只读查询保留锁文件且不误报占用；普通检视照旧清理 |
| `--readonly` 用于其他操作 | 命令报参数错误，工程不变 |

先跑受影响的扩展、适配器桥和文档套件，再按仓库约定在首次完整交回前跑一次仓根全量。真实宿主和配套插件的使用不在本批验证范围。

本批不改版本号，不提交、推送或打包，不操作真实宿主，不回复 Issue。
