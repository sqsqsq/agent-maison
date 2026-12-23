# AGENTS.md — AgentMaison 开发指令

> 品牌：**AgentMaison**；消费者将 Maison **发布件**集成到宿主的 **framework/** 目录。

## 消费者交付拓扑（BLOCKER）

- AgentMaison 只通过 Maison 构建并校验的**发布件**交给宿主集成；宿主中的 `framework/` 是发布件落盘目录，**不是 Git submodule**。
- 不得从目录名 `framework/`、Git 工作树形态或历史文档推断 submodule 支持；历史 README、MIGRATION、plan、spec、测试或注释中的 submodule 说法均视为过期残留，不能作为当前设计、实现、验收或 review 依据。
- 除非用户今后明确重新开放该拓扑，任何新方案不得声称或实现 “submodule/vendor 双布局”；消费者边界、写保护、dirty check、updater 与发布验证一律按**发布件集成**模型设计。

## 目录分层（BLOCKER）

**发布内容**：`skills/` `specs/` `harness/` `profiles/` `agents/` `workflows/` `templates/` `docs/`、`README.md`、`MIGRATION.md`、根 `package.json`（经 sanitize 后）

**可独立分发的可选实例扩展（不进主包）**：仓根 `extensions/<插件ID>/` 按提供方插件组织，与宿主的 `doc/extensions/<插件ID>/` 同形。每个包的清单和资源一起发布，完整 Skill 子目录也可单独分发。宿主以 `/extension install` 选装。

**下游开发包（官方的另一份产物）**：`framework-devkit-<semver>.zip`，从已提交的开发输入正向选取，选材 SSOT 是 [`scripts/pack-devkit.mjs`](scripts/pack-devkit.mjs)，用法见 [`DEVKIT.md`](DEVKIT.md)。两者的说明和身份清单不进消费者包。

**开发工具（不进发布件）**：`.cursor/` `.claude/` `.codex/` `openspec/`、根 `scripts/`、`AGENTS.md`、`RELEASE-NOTES-v*.md`、`.gitignore`、`.npmignore`

**排除规则 SSOT**：[`scripts/release-excludes.json`](scripts/release-excludes.json)

### `.cursor` 目录创建限制（用户裁决，2026-10-20）

未经用户明确同意，不得在 `.cursor/` 下新建目录（含多级子目录）。调查、review 或起草计划的任务本身不构成创建新目录的授权；优先使用既有目录及用户指定的文件位置。

## 总设计原则（BLOCKER）

AgentMaison 的“效率优先”“简单优先”“回退重签”“协作可恢复”四条总原则以 [`docs/overview.md §1.2.1`](docs/overview.md#121-四条总设计原则) 为 SSOT。框架设计、plan 与 review 必须同时遵守；不得为追求过程证据完美或理论最优牺牲交付效率，不得另建平行版本、用局部便利绕过权责阶段，或以防篡改之名把可恢复的协作失误升级为常态钥匙/人工门禁。

<a id="核心目标与两层用户裁决2026-12-11"></a>

### 核心目标与两层（2026-12-11 确立，2026-12-16 裁决更新）

每次开始第一层 RSI 工作前，先读[当前阶段、核心问题与下一步](.cursor/verification/RSI第一层_现场探索与下一步_20261217.md)页首，再按需读[3.2.0 目标架构](.cursor/goals/RSI第一层_以探索为中心的交付架构_3.2.0.md)。讨论、运行和交接时回看。每次确定下一步，先在接续页写清核心诉求、目的和什么证据会改变决定，取得结果后接着记取舍。阶段以接续页为准，不能把实验结束当成架构已经实现。此约定仅用于开发侧研究接续。

**实现递归自我改进（RSI）是 Maison 的首要目标。** 谈自我改进，先说清是哪一层。按最新用户裁决，3.1.0 以选定的主干 `1b3522ce` 代码内容结项，经真实发布验证产出可用发布件，原第一层未达及其它未验事实照实保留。3.2.0 聚焦宿主一个需求内的第一层最终结果，沿用三项验收条件。旧待办大部分按取消收口，未验范围不再作为下版欠验。相关问题有实际需要时再处理。3.3.0 是本轮讨论形成的架构规划目标，建议以前一层实证及可信评分和回放为前提，验证第二层的一次自身改进闭环。具体排期和方案尚非用户硬裁决。第一层承接以该目标及 [`e769581c`](.cursor/plans/第一层_RSI_真实自主纠错与版本验收承接_e769581c.plan.md) 为准。验收、现状和后续接续见 [`递归自我改进目标`](.cursor/goals/递归自我改进目标_宿主侧做好需求与开发仓自我迭代两层_e4663087.goal.md)。

- 保留 Agent 的原生能力，让它在授权内利用真实反馈自主发现差距、调整做法并复验结果。优先消除已有障碍，让架构自然受益于模型升级。模型能力不足不能无限转化为框架复杂度。第一层的版本能力验收须有真实运行中的自主发现、纠正、复验和实际改善依据。
- 宿主实测使用既定弱模型。换更强的模型不算解决办法，强模型只作归因对照。判卷失准或取不到证据时，先由独立检视归因，再决定 Maison 有什么值得改。缺乏依据时保留未证实的结论。
- 用户原文、参考图和有效裁决决定应当做到什么，当前候选的源码、UT 和真机原件用于核实实际结果。框架验收、具体产品交付、最终发布分别判断，具体承诺沿用原有证据要求。
- 场外答案由独立检视侧保管，不进本仓，开发侧不读。只有 A/B 类回传脱敏技术依据，C/D 仅计数。改动不得触及用于给自身打分的材料。分类见 [目标文档 §3.6](.cursor/goals/递归自我改进目标_宿主侧做好需求与开发仓自我迭代两层_e4663087.goal.md#36-归因与取舍)。
- 宿主可用有出处、适用且经当前核实的工程事实。运行中不自动积累做法，临时调整可作开发侧验证的线索。模型自行选择当前已接通的受管检查。批量与现场观察共用真实原件与正式交付口径，正式在场延续及只读原图局部仍是待验证方向。能力、证据及归属边界随实现核对。现状与实证记在目标文档，发布文档只写已有能力，不写 RSI。

### 可靠性验收口径（用户裁决，2026-09-28）

可靠性指：框架能基于一套统一指引原则，充分发挥 AI 自身能力，在用户目标、授权、真实质量证据与硬预算边界内尽最大可能完成任务；不应频繁因不重要事项、描述冲突等可恢复的小问题中断执行、无法自动继续，把恢复工作交回用户。

这是上述总设计原则的验收口径：优先衡量真实任务完成、自动恢复、非必要人工介入和无效重跑。正确检测并停止错误只证明防护生效，不单独证明可靠性提高；同时不得以忽略真实失败或扩大授权换取表面完成。演进应按故障类别完善既有恢复闭环，避免只增加孤立门禁或围绕单次事故堆补丁。

### 交付判定口径（2026-12-06，依据单作者场外实验与同模型盲测）

Maison 管结果，不管过程。框架的价值在三件事：把用户原话变成具体到能分出对错的可观察结果；在最终候选上独立验这些结果；把差距连同证据和关闭条件自动送回作者。替模型安排步骤、冻结输入、逐轮签发、登记意见这类过程管理，在单单元需求上实测是净负担；新增同类机制前按「新增机制的准入」回答两问。

- 完成只看结果：每条用户承诺在当前候选上是"满足／有可核对的反例／缺必需证据"。阶段走完、报告齐全、检视轮数都不是完成依据。
- 判据只从用户来源出：原文、参考图、真实裁决。独立方直接读来源，不读作者的转述；作者自己和作者派出的复核都不算独立。
- 判据要具体到动作和所见：写明哪个动作之后看到什么。只复述原文的判据分不出对错。
- 发现要送达才算数：差距自动回到原作者手里，不靠人转发。
- 设计文档给人看：走设计的需求都有蓝图和人读稿；独立方对照设计一次，意见带关闭条件，没有否决权。
- 保留的硬约束只有三条：原始承诺不由作者改写；验过的东西就是交付的东西；动作之前先有授权。

证据边界：以上来自两个单单元需求、一个模型。独立方能否自己写出足够具体的判据尚未证实；新链路在宿主上跑通、多单元组合均未验证。未证实处不得写成既成能力。

### 新版 Maison 的需求范围（用户裁决，2026-11-28）

新版 Maison 只考虑在新版上新建的需求。宿主升级后，旧版需求如需继续，由用户删除对应的旧 Feature 目录，用原始需求在新版重新发起。旧 Feature 和 run 的兼容、迁移、续跑均不列入设计、开发或验收。

## Review 要求（简单、高效、可靠）

- 首轮冻结本批范围、责任归属、最小修复与验收标准，一次性报告可发现的阻断问题；不把后续 plan 的未实施内容算作本批缺陷。
- 沿实际消费链判断缺陷，区分输入可解析、能力可用与业务验收通过。现有责任方已充分检查时，不为“接口更严格”前移或重复校验；假设性风险与可选加固不得升级为阻断。
- 每条意见给出严重级别、文件定位、具体触发与影响、最小修复边界及必要反例。优先复用既有解析、真源与恢复机制，完整解决根因，不借 review 增加无必要的状态、协议、门禁或框架。
- 返修后只核既有意见和直接回归；新增阻断须有具体新证据并说明此前为何无法合理发现。判断过重时明确撤回，完整更新“必须修复 / 非阻断建议 / 撤回意见”，不让实施方继续执行旧意见。
- 验证与实际改动风险相称，复用仍有效结果，不因 review 轮次增加而重复全测；仓库明确要求的门禁仍须满足。既有问题修复且无直接回归时明确通过、及时收口。
- 除非用户明确要求，review 只在回复正文输出普通文件链接，不写行内评论、不直接修改被审实现。
- 阻断只留给放过就有实际后果的四类，每条阻断写明属于哪一类、放过的后果是什么：①确定性正确性：用户拿到坏产品，或"通过"失去依据（含数据完整性、事务一致性、发布件完整性、兼容契约）；②真实授权：越权写入或扩大范围、绕过需人确认的决定、读取或披露秘密、不可逆操作；③硬预算：被绕过、被重置或无界消耗；④已承诺的完成与自动恢复出现确定性失败，例如恢复分支永远唤不醒、确定性异常让任务必停。
- 以下只作非阻断建议：只提高过程文件防篡改能力、出了问题可由丢弃重建或回责任阶段重跑吸收的过程证据加固；只让记录更好看、不影响产品与结论的意见。一条意见两边都沾时，看放过它的实际后果：落在四类之内就可以阻断，不因反例的构造方式像"伪造"而降级。

## 新增机制的准入

说不清收益的机制只会多出停机点和维护面。新增会阻断阶段通过的检查、停机原因、登记字段、注册表条目、路由、状态或协议之前，plan 先回答两问：它改善哪个场景；实际收益是什么。场景可以是可靠性基线（plan 1dbe4fa4）登记的场景、有记录的真实事故、已批准需求里的具体场景、评审中已证实的反例，不要求事故已经发生。

这条靠 plan 评审执行，不另建检查。机器只兜住两处，其余全靠评审：

- 阻断检查：开发期静态守卫（`harness/tests/unit/check-disposition.unit.test.ts`）在三种情况变红：字面写出 `severity: 'BLOCKER'` 且带 `status` 键的构造里，id 为字面量且不在基线与去向表里；同类构造里 id 非字面量的个数超过该文件的基线；谓词模块外"失败且阻断"的字面判断超过该文件的显式豁免数。严重级别由变量、辅助函数给出的构造看不到；前两种重新生成基线就会放行。
- 停机原因：元门禁（`harness/tests/unit/adjudication.unit.test.ts`）要求 `harness/scripts/` 下 `haltReason =`、`halt_reason:`、`concludeStartupBlocker(` 后用单引号字面写出的原因都已在 `INCIDENT_REGISTRY` 登记，并禁止前两种写法用模板串拼原因。其它写法、其它目录的原因看不到；也不检查已登记的条目是否还有产出点。
- 登记字段、注册表条目、路由、状态、协议：机器不问场景与收益；已有的形状、键集与兼容断言照常生效。

## 行尾（LF，BLOCKER）

文本文件统一 **LF**（与历史 framework 发布件一致）。SSOT：根 [`.gitattributes`](.gitattributes) + [`.editorconfig`](.editorconfig)。

克隆或拉取后在本仓执行一次（仅影响本仓库 local config）：

```bash
git config --local core.autocrlf false
git config --local core.eol lf
```

若工作区行尾与索引不一致（例如从 Windows `autocrlf=true` 环境迁入），一次性归一化：

```bash
git config --local core.autocrlf false
git config --local core.eol lf
node scripts/normalize-repo-eol.mjs
git add --renormalize .
git status   # 确认 diff 仅为 CRLF→LF 时可提交
```

发版打包脚本仍会强制 staging 文本为 LF（`release:verify` 含 LF 断言），与上述策略双保险。

## 发版打包

**推荐：单命令前台跑完整链路**（typecheck 只跑一次、zip 只打一次、失败不留残留产物）：

```bash
npm install              # 根目录，拉取 archiver / extract-zip
npm run release:all      # check-plans → npm test（完整全量）→ pack(staging) → verify(--zip) → smoke → DevKit 打包与独立验证 → 两件一起 promote 到 dist/
```

> ⚠️ 请**前台**跑 `release:all`。耗时以当前机器与完整测试范围实测为准；测试与打包、校验、consumer smoke 分项报告。发布链已执行一次完整全量，无需人为预跑 `npm test`；DevKit 验证在独立目录另跑一次，证明包本身能独立开发和构建。任一步失败即中止、不产出 dist 产物。

分步命令（调试/单跑时用）：

```bash
npm run release:verify   # 规则 + 临时 zip 断言（无参=自 pack；--skip-typecheck 跳重复 typecheck；--zip <path> --manifest <path> 校验已 pack 产物）
npm run release:pack     # 产出 dist/framework-<semver>.zip
```

staging 时会对 zip 内 `package.json` **sanitize**：移除 `release:*` scripts 与根级 `devDependencies`。

## 开发验收（BLOCKER）

每轮开发和 plan 收口在仓根执行 `npm test`，一次 typecheck 后并行执行全部 unit、profile、有效 fixture 与根 `scripts/tests/*.unit.mjs`，逐例核对登记和实跑。单例 30 秒到期失败，整轮上限 30 分钟。本地排错可用 `npm test -- --filter <套件名>`，只跑一个平台用 `npm test -- --profile <平台>`，筛选不写全量证明。纯计划和文字改动按验证比例处理。

`candidate:build` 要求来源已全部提交，运行一次根全量，随后打包、同 zip 校验与消费者 lifecycle smoke，再从同一提交打 DevKit 并独立验证，将受测输入、全量证明和 DevKit 摘要绑定到该候选。两件一起晋升。`candidate:promote` 核对构建时的全量通过、zip 与包内 manifest 身份、consumer golden 和发布 plan 门禁。旧候选缺少同源全量证明时重新构建。主干进入下一版本后可用 `--source-root <保留来源>` 选择候选版本及其发布门禁。只有全量、同 zip smoke、包身份和 golden 均通过，且仅 plan 门禁未过时才标记 eligible。`release:all` 也从仓根运行一次全量。

maison 自身不走 feature phase skill 管线；`harness-runner` 在消费者实例工程内跑 phase 集成测试。

**依赖安装契约**：standalone 开发在仓根 `npm run harness:install` 或 `cd harness && npm install`；consumer 仅在 `cd framework/harness && npm install`，禁止在宿主工程根安装 framework runtime。

**隔离宿主真机验收**：启动新 Feature 前，先在该隔离副本装好真机验证所需环境，确认 Hylyre 虚拟环境及其依赖可用、`hdc` 能连接目标测试设备，再启动宿主 run。

**场外状态红线（plan b7e4d2a9）**：`~/.maison/goal-checkpoints` 是活跃/可恢复 run 的临时恢复区、不是档案库——新增任何场外状态类型须先证明「in-repo 产物 + 签名/哈希绑定」做不到，默认不允许（路径入口：pass-snapshot.ts `goalTrustRootDir()` / goal-runner.ts `visionTrustDir()`）。

发版前见 [`docs/operations/release-checklist.md`](docs/operations/release-checklist.md)。

## OpenSpec（框架自身演进）

`openspec/` 管理 AgentMaison **自身**变更提案与行为说明（非运行时 SSOT，非消费者工程）。

**CLI（BLOCKER）**：使用仓内固定版本，勿依赖全局 `openspec`：

```bash
npm install                    # 安装 @fission-ai/openspec@1.3.1（devDependency）
npm run openspec -- --help
npm run openspec:validate      # openspec validate --all --strict
```

Cursor 命令：`/opsx-propose` `/opsx-apply` `/opsx-archive` `/opsx-explore`（连字符，与 `.cursor/commands/opsx-*.md` 一致）。

## Plan 执行（开发仓，非发布件）

本仓用 [`.cursor/plans/`](.cursor/plans/) 记录大型重构/演进蓝本；与 OpenSpec 提案可并存（plan 偏实施清单，OpenSpec 偏规格归档）。

**按用户已定稿 plan 实施时**（含 Cursor Plan 模式「Do NOT edit the plan file」类系统提示）：

| 允许 | 禁止（除非用户明确要求改 plan 本身） |
|------|--------------------------------------|
| 更新 plan frontmatter 中 todo 的 `status`（`completed` / `in_progress` / `cancelled`） | 改写目标、背景、设计、改造点、验收标准等**正文** |
| 用户要求时，在文末追加 **「实施记录」**（日期、验收命令、偏离说明） | 用实施中新发现**替换**原 scope（应新开变更或先与用户确认） |

细则见 Cursor 规则 [`.cursor/rules/plan-execution.mdc`](.cursor/rules/plan-execution.mdc)（`alwaysApply: true`）。

**含义澄清**：「不要改 plan 文件」= **不要改计划内容**；勾选 todo 完成状态**不算**改 plan。

**待办唯一真源（BLOCKER）**：在窗 plan 的未完成待办必须登记在 frontmatter `todos:`；正文不得使用未完成的 `- [ ]` 承载待办。历史 `- [x]` 可保留但不作为机器状态；重新打开任务必须先在 frontmatter 登记。

## 父目标对齐声明（复杂能力总纲，机器校验）

总纲：[`.cursor/goals/复杂能力建设目标_能力架构蓝图到部件演进与变更单元闭环_75411223.goal.md`](.cursor/goals/复杂能力建设目标_能力架构蓝图到部件演进与变更单元闭环_75411223.goal.md)

声称服务总纲的 plan 按总纲 §12 携带父目标对齐声明（`parent_goal` / `advances` / `relation` / `layer` 等）。该声明已并入现有 `check-plan-version` 扫描器：

- 运行 `node scripts/check-plan-version.mjs` 做默认模式校验；发布门禁运行 `npm run release:check-plans`（`--release`）。两种模式均校验父目标声明；
- 机器声明必须位于 frontmatter，正文提及不构成声明；声明了 `parent_goal` 即要求八字段齐全，数组字段支持显式行内 `[]` 或非空 block-list，块文本按实际缩进正文判空；
- `parent_goal` 指向的 goal 文件必须按 frontmatter `id` 唯一匹配；`advances` 目标 id 只取该 goal §0.1 目标表首列；枚举、格式、`parallel_authority_added: false` 均由扫描器 fail-closed 校验；
- 校验位于 future/deferred 与 legacy allowlist 提前返回之前，顺延或 allowlist plan 的非法声明不得假绿；
- 未声明 `parent_goal` 的 plan 跳过该校验，不新增告警，不强制所有 plan 挂靠总纲；
- 完整字段契约与失败语义见 [OpenSpec capability spec](openspec/specs/complex-capability-meta-model/spec.md)。


## 回复语言（BLOCKER）

面向用户的自然语言回复默认使用 **中文**。

代码、命令、文件路径、配置键、API 名称、错误码、包名、英文专有名词、日志/diff/终端原文可保留英文；解释、结论、review、计划、状态更新仍用中文。

## 版本演进策略（dev-only）

当前在研版本 SSOT = 根 `package.json` 的 `version`（打包产出 `framework-<semver>.zip`）。`.cursor/plans/*.plan.md` 用 frontmatter `version` 绑定窗口；可选 `deferred_to`（**必须等于** `version`）表示顺延到未来窗口。

### Semver 语义（窗口级）

| 级别 | 典型内容 | 示例 |
|------|----------|------|
| **patch** | 小 bugfix、小型 plan 修补；多项可合并 | `2.1.0` → `2.1.1` |
| **minor** | 中/大型 plan 及后续小演进、bugfix | `2.1.0` → `2.2.0` |
| **major** | 超大型框架重构、架构变更 | `2.1.0` → `3.0.0` |

### Release branch 并行窗口

当前版本因宿主回归或发布验收尚未闭环、但已形成可提交的稳定切点时，可以显式切出
release branch，让主干提前进入下一开发窗口；不得靠未提交工作区或隐藏状态完成交接：

1. release branch 必须从已提交的 cutoff 创建，保留版本 `N`，并成为 `N` 的 plan/OpenSpec、
   回归、发布说明、打包与 tag 唯一责任分支；
2. main 中仍属 `N` 的未完成 plan todo 必须按事实 `completed/cancelled`；责任转交使用
   `cancelled` 并在原 todo 写明 release branch，取消只表示 main 不再拥有任务，不代表验收完成；
3. main 通过既有 `release:version -- bump` 进入 `N+1`，不新增窗口 manifest 或平行版本真源；
4. `N` 的通用修复以 `git cherry-pick -x` 逐提交前向传播到 main，禁止整体 merge release
   branch 把旧 `package.json`、plan 状态和发布专用改动带回；规范归档等需保留的开发资产单独提交、
   单独前向传播；
5. `N+1` 的正式发布仍须晚于 `N`，且各分支分别通过自身版本的既有发布门禁。

### 窗口生命周期

1. **打开**：`package.json.version` = N；新建 plan 写 `version: N`。
2. **开发**：多个 plan 可共享 N；未完成且不进本版发布 → `version` + `deferred_to` 置未来目标（如 `2.2.0`），立即移出当前窗口。
3. **发布**：`npm run release:changelog`（生成维护者 changelog）后跑 `npm run release:all`（前台，内部串联 check-plans→typecheck→test→pack→verify→promote，见「发版打包」）。
4. **归档**：撰写 `RELEASE-NOTES-vN.md`（消费者向）。
5. **切换**：`npm run release:version -- bump --patch|--minor|--major`（先过 release 门禁，再改 `package.json.version`）。

### 文档分工

| 文档 | 受众 | 说明 |
|------|------|------|
| `RELEASE-NOTES-vN.md` | 消费者 | 人工撰写；`MIGRATION.md` 所称「framework 的 CHANGELOG / 发布说明」指此类 |
| `MIGRATION.md` | 消费者（发布件） | 破坏性变更与迁移步骤 |
| `MAINTAINER-CHANGELOG.md` | 维护者（dev-only） | 由 plan 自动生成，速查与 RELEASE-NOTES 草稿来源 |

### 命令

| 命令 | 说明 |
|------|------|
| `node scripts/check-plan-version.mjs` | 开发期轻量校验（默认模式） |
| `npm run release:check-plans` | 发布门禁（`--release`） |
| `npm run release:changelog` | 生成 `MAINTAINER-CHANGELOG.md` |
| `npm run release:changelog -- --from A --to B` | 两版本间 plan 变更摘要 |
| `npm run release:version -- status` | 当前窗口与 plan 统计 |
| `npm run release:version -- bump --patch` | 推进 patch（`--minor` / `--major` 同理） |

legacy 历史 plan（**有 frontmatter**、todos 非空且全 completed/cancelled、**且无** `version`/`deferred_to`）列入 `scripts/plan-version-legacy-allowlist.json`。无 frontmatter 的史前 plan 列入 `scripts/plan-version-pre-frontmatter-allowlist.json`（显式登记，避免空 todos 误判）。已打版本或顺延的 plan **不得**在 legacy allowlist 中。在研 plan 数量以脚本扫描为准，不写死。
