---
name: Maison 自有宿主命令与 Skill 统一使用 maison- 前缀
version: 3.2.0
deferred_to: 3.2.0
overview: >-
  3.2.0 起 Maison 自有的 17 个 slash 命令与 16 个 Skill 跳板统一改为 maison- 加原名；宿主、平台和插件提供的入口保留原名。只在公开名称映射处改，内部能力 ID、workflow 阶段 ID、插件 ID 与绑定、工程命令不变。升级只清理内容能证明是 Maison 原样产物的旧裸名入口，其余保留并在回执列出。插件入口用插件原名，旧裸名不再占位；与 Maison 内置公开名重名时不再自动改名，由用户选择改名或放弃这次注册。
todos:
  - id: public-entry-rename
    content: 按 §3 重命名三处 slash 模板与共享跳板模板，修正 goal-mode 跳板的现渲染名，并让入口解析、插件冲突集和“本实例调用方式”取同一公开名。
    status: pending
  - id: visible-text
    content: 按 §4 改帮助、示例、生成模板、入口文档、确认文案和下一步提示中的可调用名；§3.4 所列 ID 与工程命令保持原义。
    status: pending
  - id: owned-legacy-cleanup
    content: 按 §5 在既有遗留跳板清理中加入旧内置入口内容指纹，只备份删除能证明归 Maison 的旧裸名入口，其余保留并写入回执。
    status: pending
  - id: plugin-entry-stability
    content: 按 §6 让插件入口使用插件原名；与 Maison 内置名重名时在注册时由用户选改名或放弃，非交互路径拒绝并说明，改名选择记入宿主清单。
    status: pending
  - id: docs-spec-migration
    content: 按 §7 同步 OpenSpec、MIGRATION.md、RELEASE-NOTES-v3.2.0.md、README.md 与 agents/README.md。
    status: pending
  - id: repository-verification
    content: 按 §8.1 完成定向反例，仓根 npm test 全量通过。
    status: pending
  - id: host-verification
    content: 按 §8.2 用受测发布件在隔离宿主验收升级、四类入口分别可调用，以及 deepseek-harness 上 maison-goal-mode 的发现、调用与启动汇报；只调平台自带目标工具不得汇报成已启动 Maison 交付。
    status: pending
isProject: false
---

# Maison 自有宿主命令与 Skill 统一使用 maison- 前缀

## 1. 来由与范围

真实运行中，宿主主会话把 Maison 的 Goal 模式当成了平台自带的目标功能；宿主也可能有自己的 `/plan`。Maison 自有的公开命令和 Skill 用裸名，主会话和用户分不清一个入口由 Maison、宿主、平台还是插件提供。用户已裁决：3.2.0 起，Maison 自有的公开命令和 Skill 统一加 `maison-` 前缀；Maison 帮插件物化到宿主的命令和 Skill 保留插件原名。

本 plan 只做公开入口改名及其直接后果。不改插件公开名，不要求插件提供方改清单、绑定点、脚本或文档；不给 3.1.0 增补改名；“主会话担任正式作者”的架构变更另案处理。

这是消费者可见的破坏性改名，适用于新版发布件的首次接入和从 3.1.x 升级。旧 Feature 与 run 的兼容不在范围（AGENTS.md「新版 Maison 的需求范围」）。按 [overview §1.2.1](../../docs/overview.md) 四条原则：只改映射处，不另建平行名称体系；旧入口靠内容证明归属，证明不了就保留并说明，不升级成人工门禁。

## 2. 命名规则（用户已定）

按“入口由谁提供”判定：

| 提供方 | 规则 | 例 |
|---|---|---|
| Maison 自有能力 | `maison-` + 原名 | `/plan` → `/maison-plan`，`/goal-mode` → `/maison-goal-mode` |
| Maison 的插件管理 | 同上，操作与插件 ID 作参数 | `/maison-extension enable <插件ID>` |
| 插件提供、Maison 物化 | 保留插件原名，不生成带 `maison-` 的副本 | 插件 Skill `sample-check` 仍是 `sample-check` |
| 宿主或平台自有 | 不碰 | 宿主自己的 `/plan`、平台自带目标功能 |

17 个内置命令全部改为 `maison-` 加原名：`framework-init`、`catalog-bootstrap`、`glossary-bootstrap`、`conventions-bootstrap`、`component-catalog-bootstrap`、`code-graph`、`plan`、`code-review`、`device-testing`、`component-design`、`change-unit-progression`、`component-closure`、`goal-mode`、`extension`、`spec`、`coding`、`business-ut`。新安装只生成 `maison-` 一套，不保留裸名别名。

## 3. 现状与改动落点

### 3.1 各 adapter 实际物化什么

内置入口是模板拷贝：slash 模板“文件名去掉 `.md` 即 slash 名”，跳板“目录名即实例里跳板目录名”（[adapter-schema.yaml:76-84、:146-150](../../agents/adapter-schema.yaml)），跳板 `name` 须与目录名一致（[cursor adapter notes](../../agents/cursor/adapter.yaml)）。check-init 按 adapter 声明逐文件收集（[check-init.ts:710-781](../../harness/scripts/check-init.ts)；generic 走 `appendSharedBridgeSkillTemplates`，:889）。

| adapter | 内置 slash | 内置 Skill 跳板 | 插件入口落点 | 用户调用方式 |
|---|---|---|---|---|
| claude | `.claude/commands/<名>.md`（17） | 无 | 同 commands 目录 | `/<名>` |
| codeagent | `.cac/commands/<名>.md`（17） | 无 | 同 commands 目录 | `/<名>` |
| cursor | `.cursor/commands/<名>.md`（17） | `.cursor/skills/<名>/SKILL.md`（16） | 只写 `.cursor/skills`（只声明 `instance_skill_bridge.skill_stub_target_dir`） | slash 与 Skill 两处 |
| codex | 无 | `.codex/skills/<名>/`（16） | 同跳板目录 | Skill；原生触发写法待核实 |
| chrys | 无 | `.agents/skills/<名>/`（16） | 同跳板目录 | Skill |
| opencode | 无 | `.opencode/skill/<名>/`（16） | 同跳板目录 | Skill 按 `name` 自动注册为 `/<name>`（[adapter notes](../../agents/opencode/adapter.yaml)） |
| deepseek-harness | 无 | `.dsh/skills/<名>/`（16） | 同跳板目录 | Skill；DSH 还会扫 `.agents/skills`（[adapter notes](../../agents/deepseek-harness/adapter.yaml)） |
| generic | 无 | `<agent_bundle_root>/skills/<名>/`（16） | 同跳板目录 | 由接入方 |

已核数目：三处 `templates/commands` 各 17 个；[skills.index.yaml](../../skills/skills.index.yaml) 16 项；`agents/shared/agent-bundle/templates/skills-bridge` 受 git 跟踪的目录 16 个（本地另有未跟踪的空目录 `change-lite`，没有文件，不产生产物）。差的一个是 `glossary-bootstrap`：只有 slash，跳板类 adapter 经 `catalog-bootstrap` 的 Phase B 进入（索引中 `glossary-phase-b` 的 `command_id: glossary-bootstrap`）。

### 3.2 改法：重命名模板，文件名就是映射

- 三处 `agents/{claude,codeagent,cursor}/templates/commands/<名>.md` 改为 `maison-<名>.md`；`skills-bridge/<名>/` 改为 `maison-<名>/`，frontmatter `name: maison-<名>`。adapter.yaml 与 check-init 的拷贝逻辑不动，不在任何写文件函数里加前缀。cursor 的 slash 与跳板由同一次改名同时生效。
- 跳板与命令正文的链接仍指 `framework/skills/<scope>/<内部ID>/SKILL.md`，内部能力目录不改。
- goal-mode 跳板不是原样拷贝：[init-task-executor.ts:359-370](../../harness/scripts/utils/init-task-executor.ts) 按目标路径是否以 `goal-mode/SKILL.md` 结尾，调用 `renderBridgeSkillStubMarkdown('goal-mode', …)` 现渲染，写出 `name: goal-mode`。改名后目录变为 `maison-goal-mode/`，判断恰好仍命中，但写出的 `name` 与目录不一致。该函数的首参同时用于写 `name:`、按内部 ID 查描述（`resolveSkillDescription`）和 `component-design` 特例（[materialize-agent-bundle-skills.ts:34-57](../../harness/scripts/utils/materialize-agent-bundle-skills.ts)），不能直接换成公开名：首参仍传内部 ID（`resolveSkillPath` 同样用它），另加一个只决定 `name:` 的可选参数传公开名。

其余按公开名读取的位置：

| 位置 | 现状 | 改后 |
|---|---|---|
| `resolveMaterializedBuiltinSkillEntryRel`（[instance-skill-bridge.ts:239](../../harness/scripts/utils/instance-skill-bridge.ts)） | 跳板路径用 skillId、命令路径用 commandId 直接拼 | 由内部 ID 求公开名后拼路径；求法只有“加 `maison-`”一条，在这里写一处，不另建映射表 |
| [init-next-steps.ts:345-366、:545-570](../../harness/scripts/utils/init-next-steps.ts) | 用上式判断入口是否存在，渲染 `/${command_id}` | 渲染当前 adapter 实际存在的公开名；跳板类仍显示跳板路径 |
| `skills.index.yaml` 的 `invoke.command_id` | 裸名 | 保持内部命令 ID，不改值；公开名由上式求出 |
| `loadReservedBridgeIds`（instance-skill-bridge.ts:41） | 读跳板目录名与 claude 命令文件名作插件命名冲突集 | 改名后自动变为 `maison-*`，旧裸名不再占位；重名处理见 §6 |
| [check-skills-confirmation-ux.ts:41-53](../../harness/scripts/check-skills-confirmation-ux.ts)、[smoke-interaction-renderer.ts:31](../../harness/scripts/smoke-interaction-renderer.ts) | 按 `commands/<名>.md` 列模板 | 改为新文件名；实施时再搜一遍其它按模板路径列名的校验和测试 |
| `materializeAgentBundleSkills`（[materialize-agent-bundle-skills.ts:175](../../harness/scripts/utils/materialize-agent-bundle-skills.ts)） | 以 skill ID 写目录和 `name` | 已核实无生产调用：check-init.ts:65 只导入未使用，其余调用都在测试里；本 plan 不改 |
| 模板正文 | 标题 `# /plan`；cursor 的 `plan.md`、`goal-mode.md` 写“勿被同名 `.claude/commands/plan.md`（或 `goal-mode.md`）误导” | 改为新公开名与新路径 |

### 3.3 公开名与内部 ID 分开

内部能力 ID 继续用于 `resolveSkillPath`、索引、阶段规则、扩展绑定和报告；公开名只出现在宿主入口文件名、跳板 `name` 和给人看的调用提示里。由内部 ID 求公开名只在 §3.2 的入口解析处做一次，其他位置不自行拼接。

### 3.4 不改的东西

- workflow 阶段 ID `spec / plan / coding / review / ut / testing`，`specs/phase-rules/*-rules.yaml` 文件名，插件 `phase_rules_overlays` 的键。
- `framework/skills/` 内部能力目录与 ID、`skills.index.yaml` 的 `id`、内部 `SKILL.md` 的 `name`。
- 插件 ID、插件 Skill ID、插件入口名、绑定点（如 `component-design.before_discovery@1`，`feature.before_phase_work@1` 配 `phase: plan`）。
- 工程接口：`goal-runner`、`goal-mode-entry`、`npm run extension -- <操作>`、`npm run check:ut`、`check-personal-setup.ts`；自动化签名身份（如 [fidelity-shared.ts:116-124](../../harness/scripts/utils/fidelity-shared.ts) 的 `goal-mode`）。
- 宿主入口文件（`AGENTS.md` / `CLAUDE.md`）文件名、rules、hooks、settings。

待核实：是否有 adapter 的平台会扫描 `framework/skills/**/SKILL.md`，并按内部 `name` 注册成裸名入口。若有，会多出第二套裸名，须在 §8.2 实测回报后再定是否处理，本 plan 不预设改法。

## 4. 用户可见文字

粗扫受跟踪的 `skills/`、`docs/`、`agents/`、`specs/`、`workflows/`、`templates/`、`profiles/`、`openspec/specs/`、`harness/scripts/`，形如 `/<内置名>` 的匹配约 140 个文件 249 处，含路径误报。逐处判断，不做全仓替换：

- 要改：让用户或主会话“调用某入口”的文字。包括 harness 提示与错误信息（如 `personal-setup-gate.ts`、`check-glossary.ts`、`check-catalog.ts`、`goal-preflight.ts`、`extension-inspect.ts`、`extension-runtime.ts` 中的入口提示），生成模板（[AGENTS.md.template](../../templates/AGENTS.md.template) 第 22、93 行等），确认选项文案（`skills/reference/confirmation-registry.yaml`），入口文档与示例（`/extension install` → `/maison-extension install`）。
- 不改：§3.4 所列 ID 与工程命令；历史条目（旧版 RELEASE-NOTES、MIGRATION 旧节、`openspec/changes/archive/`）；`.cursor/` 下的 plan。
- 显示规则：只写当前 adapter 能调用的形态。slash 类写 `/maison-plan`；跳板类写 Skill 名 `maison-plan`（opencode 自动注册为 `/maison-plan`）。不知道当前 adapter 时写“Maison 的 plan 入口（`maison-plan`）”，不写裸 `/plan`。
- 改完用一次性扫描核对残留，结果写进实施记录。不新增常驻文字守卫。

Goal 模式的说明：`maison-goal-mode` 的命令与跳板 description 写明这是 Maison 目标模式，经 `goal-mode-entry` 或 `goal-runner` 启动，平台自带目标功能不能代替它。goal-mode Skill 已要求“在原主会话先报告任务、回执时间与 run ID”（[goal-mode SKILL.md:79](../../skills/project/goal-mode/SKILL.md)），此处只把“已启动 Maison 交付”明确为“有该 run ID，且 `goal-status` 能查到”。事故发生在 deepseek-harness：平台可能自带与 Maison 无关的目标工具（如 `create_goal`，仓内 adapter 说明无记载，实测时确认），只调用它不产生 Maison run，不算启动。claude adapter 情形不同：它声明 `native_goal`，用平台 `/goal` 承载 Maison 条件（[claude adapter.yaml](../../agents/claude/adapter.yaml)、[goal-condition.md](../../agents/claude/templates/goal-condition.md)），该条件同样要求走 `goal-mode-entry`；单独执行平台 `/goal` 不产生 Maison run，不算启动。这里只改说明文字，不新增检查。

## 5. 升级：只清理能确认归 Maison 的旧入口

### 5.1 现在靠什么判断归属

- 内置 slash 与跳板的模板里没有归属标记（例：[claude 的 plan.md](../../agents/claude/templates/commands/plan.md)、[skills-bridge/plan/SKILL.md](../../agents/shared/agent-bundle/templates/skills-bridge/plan/SKILL.md)）。check-init 只拿目标与**当前发布件的同路径模板**比：字节相同或只差换行记 EMPTY，保留不重写；不同记 POPULATED，默认 `prompt`，只允许 `overwrite / keep`，走 S2 `init.task_decision`（[check-init.ts:184-200、:1085-1101](../../harness/scripts/check-init.ts)；[init-task-planner.ts:210-223](../../harness/scripts/utils/init-task-planner.ts)）。
- 宿主侧没有“哪些文件由 Maison 写入”的持久记录。`materialized_adapters` 只记 adapter 名；`check-init.json` 写在 `framework/harness/reports/_global/init/<时间>/`（check-init.ts:2254-2261），只是体检快照，位于发布件目录里，升级替换后是否还在待核实，不能当归属依据。
- 既有的 `LEGACY_SKILL_BRIDGE_IDS` 与 `deprecated_artifacts` 按**路径名**备份后删除，不看内容（[legacy-skill-bridge-cleanup.ts:14、:207](../../harness/scripts/utils/legacy-skill-bridge-cleanup.ts)；adapter-schema.yaml:461-470）。它适合 `1-spec` 这类不会有人另用的旧名。`plan`、`spec`、`coding`、`code-review` 这类裸名宿主很可能自有，**不能并入这张表**。
- 插件桥另有归属标记 `# agent-maison:instance-extension-bridge {…}`，并要求内容与按标记重算的结果一致（instance-skill-bridge.ts:325、:333、:530-543）。

缺口：3.2.0 发布件里没有旧名模板了，现有比对无法判断宿主里的旧 `plan.md` 是不是 Maison 写的。

### 5.2 最小补法：退役入口内容指纹

在 `legacy-skill-bridge-cleanup.ts` 现有清理里加一张数据表：17 个旧裸名，每个名字对应 Maison 曾发布过的该入口内容的 SHA-256 集合（换行统一为 LF 后计算）。

- slash 入口：取该名在三处 `templates/commands/` 全部 git 历史版本的并集，覆盖模板目录曾经共享或迁移的情况。
- 跳板：取 `skills-bridge/<名>/SKILL.md` 全部历史版本。goal-mode 跳板是现渲染的（§3.2），它的指纹按各 adapter 的标准跳板目录，用 `renderBridgeSkillStubMarkdown` 配合索引中 goal-mode 描述的历史值生成；历史渲染格式不同的判不出，按保留处理。generic 自定义 bundle 根的路径深度不同，同样判不出时保留。
- 仓内没有发布 tag，取全历史是已发布版本的超集。宿主自写文件与 Maison 某一历史版本逐字节相同的概率可忽略。
- 表由 `scripts/` 下的一次性 dev-only 脚本从 git 历史生成，表本身随发布件发布。

升级（UPDATE 的 `cleanup-deprecated`）时，按已物化 adapter 的声明目录（沿 `legacyTargetsForAdapter`，legacy-skill-bridge-cleanup.ts:138）检查每个旧裸名路径：

- 内容命中：沿既有 backup_delete 备份到 `.framework-backup/<时间>/` 后删除，回执记 `kind: legacy_skill_bridge`。跳板目录只含命中的 `SKILL.md` 时删整个目录；目录里还有别的文件时只删 `SKILL.md`。
- 未命中（宿主自写、插件、手改过）或路径不安全：保留，回执列出路径和“未能确认归 Maison，已保留”。不阻断初始化，由维护者自行决定是否删除。

新增机制两问：

- 改善的场景：宿主从 3.1.x 升级后，旧的裸名 `/plan`、`/goal-mode` 留在宿主里，与宿主自有 `/plan`、平台目标功能并列，主会话依旧分不清，也就是本 plan 要修的事故。按名字删又会误删宿主自有的 `/plan`。
- 实际收益：只删能证明是 Maison 原样产物的文件，宿主同名文件不会被误删；用户不必逐个确认，宿主侧也不新增记录。改动只是在既有清理模块里加一张数据表，不新增状态、协议或停机点。

不做：不给新的 `maison-*` 模板加归属标记。前缀已经避开同名冲突；以后若再改名，可沿用同一张指纹表。

### 5.3 目标名被占用

`maison-plan` 等目标路径已存在且内容不同，按既有 POPULATED 处理：默认 `prompt`，由 `overwrite / keep` 决定，不静默覆盖（init-task-planner.ts:210-223）。本改名不为此新增分支。

### 5.4 首次接入与升级怎么启动

- 首次接入：保留 [README.md「场景二」](../../README.md)（:89-100）的做法，用完整路径引导语读取 `framework/skills/project/framework-init/SKILL.md` 后启动。不要求用户先调用尚未物化的 `/maison-framework-init`。「场景一」改为 `/maison-framework-init` 或 Skill `maison-framework-init`。
- 从 3.1.x 升级：替换 `framework/` 后，宿主里旧的 `/framework-init` 仍指向 `framework/skills/project/framework-init/SKILL.md`。内部路径没变，可以继续用它或完整路径引导语启动这次升级。升级完成后旧入口按 §5.2 清理，之后改用 `/maison-framework-init`。§8 要验证这条路径：用旧入口启动升级，完成后旧入口已清理、新入口可用。

## 6. 插件入口

- 写入路径分开。内置入口由 check-init 和 init-task-executor 按模板拷贝；插件入口由 `planInstanceSkillBridgeWrites` 经 `writeExtensionFileAtomic` 写入（instance-skill-bridge.ts:586、:619）。本 plan 只改模板文件名，不在 `writeExtensionFileAtomic`、`ordinaryFile`、`renderExtensionBridge` 等共用写路径里加前缀。插件的归属标记、`unowned / drifted` 冲突保留、`--overwrite` 显式授权和孤儿清理都按原样生效。
- 插件命名冲突集由 `loadReservedBridgeIds` 从模板目录取名，改名后只含 `maison-*` 公开名，17 个旧裸名不再占位。插件 Skill 一律先按插件原名物化。
- 只改“与 Maison 内置公开名重名”这一种情形。插件与宿主自有文件相撞（`unowned / drifted` 保留、`--overwrite` 授权）、两个插件之间同名（沿用现有诊断与 `ext-` 改名，[extension-protocol-v1.md:246-248](../../docs/evolution/extension-protocol-v1.md)）、归属保护都不变。现有代码把两类重名放在同一分支里自动加 `ext-`（instance-skill-bridge.ts:76-114，冲突来源记在 `used` 的值里：“框架预留入口”或“插件 X”），实施时按来源分开处理。
- 3.1.x 中已被自动改成 `ext-<名>` 的插件入口不做升级过渡处理（用户裁决原话：“不用兜底，不存在这个情况。”）。

### 6.1 与内置名重名：注册时由用户选

用户裁决（原话）：“不用保持，理论上应该在注册时提示用户，跟maison内置名重名了。然后可以让用户选，要不要给插件改名，比如从plan改成ext-plan。不改名就不允许注册就好了”。

- 不再自动改名。插件的某个 Skill ID 等于当前 Maison 内置公开名时，安装（含 `--no-enable`）和启用在任何写入之前发现重名，提示用户：给这个插件入口改名，或者不改名、这次注册不进行。
- 3.2.0 起内置名都带 `maison-`，只有插件 Skill ID 恰好是 `maison-<内置名>` 时才会重名；裁决原话里 `plan` 的例子在新命名下已不重名，在 3.2.0 以插件原名注册。
- 新名的约束：不等于任何内置公开名，不以 `maison-` 开头（用户裁决：新名不许以 `maison-` 开头），满足现有入口名规则（`sanitizeBridgeSlug`，以及 deepseek-harness 的 `^[a-z0-9]+(?:-[a-z0-9]+)*$`）。新名若与宿主文件或其他插件相撞，按上面的既有处理走。
- 提示与选择怎么落地，沿用 `/extension` 已有的“回执列冲突 → 确认 → 带显式参数重跑”做法（`extension.overwrite_bridges`，[confirmation-registry.yaml](../../skills/reference/confirmation-registry.yaml)，[extension SKILL.md:74](../../skills/project/extension/SKILL.md)）：
  - 工程命令（`npm run extension -- install|enable`）不弹问。发现重名且没有已记录或本次传入的新名时，在写入前报错退出，写明哪个插件的哪个 Skill 与哪个内置入口重名，并给出可直接执行的改名命令，例如 `… install <来源> --entry-name maison-plan=sample-plan`。无人值守和非交互路径一律走这里。
  - 有人在场的 `/maison-extension`：读到这份回执后，按 [用户确认 UX](../../skills/reference/user-confirmation-ux.md) 用新增登记项 `extension.builtin_name_conflict`（选项：改名并继续 / 不改名、放弃这次注册）提问；选改名时请用户给新名（可建议 `ext-<原名>`），再带 `--entry-name` 重跑；选放弃就结束，不重跑。
- 新增机制两问：
  - 改善的场景：插件 Skill 与 Maison 内置入口同名时，原来静默改名，用户不知道入口变了；用户裁决要求注册时说清并由用户定。
  - 实际收益：用户明确知道入口叫什么；复用现有回执、确认登记和显式参数的模式，只多一个确认登记项和一个 CLI 参数，不新增停机点。

### 6.2 改名选择记在宿主清单里

现有宿主清单装不下这个选择：插件登记项 `additionalProperties: false`，只允许 `source / enabled / bindings / files / in_place / binding_overrides`（[instance-extension-manifest.schema.yaml:26-51](../../specs/instance-extension-manifest.schema.yaml)；加载器的键白名单在 [extension-loader.ts:220-225](../../harness/extension-loader.ts)）。

- 加一个可选字段 `entry_names: { <SkillID>: <入口名> }`，同步 schema、加载器白名单、`PluginSelection`（[extension-lifecycle.ts:33-40](../../harness/scripts/utils/extension-lifecycle.ts)）和 `writePluginSelection`（:140）。
- 升级时与 `binding_overrides` 一样保留（参照 :896）；新版本不再声明的 Skill，其记录随之删除；卸载随整条登记删除。
- 加载器把记录的入口名带到 `manualSkills` 上，`resolveBridgeTargets` 优先用它。入口文件渲染（[template-renderer.ts:150-157](../../harness/scripts/utils/template-renderer.ts)）、检视（[extension-inspect.ts:187](../../harness/scripts/utils/extension-inspect.ts)）和物化都经这一处，更新或重新物化时不再重复问。
- 新增字段两问：
  - 改善的场景：用户选过改名后，插件更新、`/maison-extension materialize` 或框架升级重新计算入口时，如果没有记录，会再次报重名、要求再选。
  - 实际收益：选一次长期有效；字段只记用户明确做出的选择，跟 `binding_overrides` 同类，不新增流程。

### 6.3 不改名就整个插件拒绝

用户裁决：整个插件拒绝。重名检查放在 `changeExtension` 算出来源（extension-lifecycle.ts:848）之后、第一次写入（:853 的已删插件清理）之前；启用路径在 :997 分支的整包启用处（:1012 的 `else`）一进入就检查，早于 :1013 的 `maintainExtensionIgnore`（它会改宿主 ignore 区块）和 :1014 的 `start`。抛错即整次操作不落盘，不留半装状态，不需要新状态。

已登记插件因 Maison 新增内置名而变成重名的情况不做处理（用户裁决：不存在这个情况，当前插件很少，都不以 `maison` 开头）。

## 7. 文档、规格与迁移

OpenSpec（实施后 `npm run openspec:validate`）：

- [agent-adapters](../../openspec/specs/agent-adapters/spec.md)：slash 模板与跳板以 `maison-` 公开名物化，cursor 两处一致；补“旧内置入口按内容指纹清理，不能确认就保留”的场景。现有“Claude adapter MUST ship nine slash routing templates”（:243-249）与 17 个的现状不符，同一 Requirement 改到时按现状对齐。
- [goal-mode-skill](../../openspec/specs/goal-mode-skill/spec.md)：`/goal-mode` 改为 `/maison-goal-mode`，跳板名 `maison-goal-mode`，内部 skill id 仍为 `goal-mode`；写明“已启动”以 run ID 为准。
- [instance-extension-management](../../openspec/specs/instance-extension-management/spec.md)：管理入口改为 `/maison-extension`（:140 等）；插件入口保留插件原名；“Materialization uses registered packages and protects owned derivatives”（:28-43）补两点：与内置公开名重名不自动改名，注册时由用户改名或放弃（非交互路径写入前拒绝并给出改名命令）；改名选择记入宿主清单 `entry_names` 并在更新、重新物化时沿用。
- [init-orchestration](../../openspec/specs/init-orchestration/spec.md)：下一步提示显示当前 adapter 可调用的公开名；升级清理的指纹判定和保留回执。
- 非 OpenSpec 的契约同步：宿主清单 schema 与 [extension-protocol-v1.md](../../docs/evolution/extension-protocol-v1.md)（宿主清单字段表、:246-248「按文件处理同名入口」）加 `entry_names` 与内置名重名规则；[adapter-schema.yaml:246](../../agents/adapter-schema.yaml) 的“与内置 Skill 跳板或 slash 同名时自动加 ext- 前缀”改为新规则；confirmation-registry 加 `extension.builtin_name_conflict`，extension Skill 写入对应步骤。
- [framework-local-config](../../openspec/specs/framework-local-config/spec.md)：:39 的 `/framework-init` 提示。

迁移与发布说明：

- `MIGRATION.md` 新增「3.2.0 Maison 自有入口统一使用 maison- 前缀」：改名对照表；升级后哪些旧入口会被清理、哪些保留、如何对照回执；目标名被占用时怎么处理；插件入口用插件原名；插件 Skill 与内置公开名重名时，安装或启用会要求改名或放弃；宿主自写的提示词、脚本和文档里引用旧裸名的，由维护者自行修改；首次接入使用完整路径引导语。
- `RELEASE-NOTES-v3.2.0.md`（消费者向，3.2.0 发版时撰写）：破坏性改名条目和上述要点摘要。
- 同步 README.md「初始化入口」两个场景、[agents/README.md](../../agents/README.md) 产物速查表（:122-130）与各 adapter notes 中的入口名、`docs/operations/project-entry.md`、`templates/AGENTS.md.template`。

## 8. 验收

### 8.1 仓内

- 每个 adapter 物化后只有 `maison-` 一套内置入口：跳板目录名与 `name` 一致（含 goal-mode 现渲染），cursor 的 slash 名与跳板名一致，跳板链接仍指内部正文，不生成裸名别名。
- “本实例调用方式”对 claude、codeagent 显示 `/maison-<名>`，对跳板类显示 `maison-<名>` 路径；`glossary-bootstrap` 在 slash 类显示 `/maison-glossary-bootstrap`。
- 升级清理反例（同一夹具宿主）：(a) 与某历史版本逐字节相同的旧 `plan.md` 被备份删除；(b) 只差 CRLF 的同样删除；(c) 宿主自写的 `plan.md`、改过一行的旧模板、带插件归属标记的 `plan.md` 保留并写入回执；(d) 旧 goal-mode 跳板按渲染指纹命中后删除；(e) `maison-plan.md` 已被宿主占用时进入 S2 决策，不被覆盖；(f) 越界路径和 junction 按既有规则拒绝。
- 插件（中性夹具：插件 `sample-tools` 提供 Skill `sample-check` 与 `plan`）在 3.2.0 以原名注册：入口为 `sample-check` 与 `plan`，不提示重名、不出现 `ext-` 或 `maison-` 副本；插件安装、更新、卸载之后入口名不变；卸载只删自己的桥，不碰内置入口和宿主文件；内置旧入口清理不碰插件桥。
- 与内置名真重名（中性夹具：插件 `sample-dup` 提供 Skill `maison-plan`）：(a) 用户选改名，带 `--entry-name maison-plan=sample-plan` 安装后入口为 `sample-plan`，选择记入宿主清单，之后更新、重新物化都不再询问；(b) 用户不改名，整个插件的这次注册被拒，宿主清单、插件目录、入口文件都不变；(c) 非交互工程命令不带 `--entry-name` 时，写入前报错退出，输出重名说明与可执行的改名命令；(d) 新名等于内置公开名或以 `maison-` 开头时被拒。
- 仓根 `npm test` 全量通过。

### 8.2 隔离宿主（受测发布件）

用真实在用的插件作为插件场景即可，仓内不记宿主信息。

- 场景一（slash 类 adapter）：宿主自带 `/plan`，并装有一个提供命令的插件，从 3.1.x 升级到受测 3.2.0。宿主 `/plan` 内容未变、进入宿主能力；`/maison-plan` 进入 Maison plan；插件命令以原名进入原插件；`/maison-extension` 能列出、停用、启用该插件；回执列出的已清理和保留项与实际文件一致；用旧 `/framework-init` 启动升级可以走完。
- 场景二（deepseek-harness，即事故所在 adapter）：跳板落在 `.dsh/skills/maison-goal-mode/SKILL.md`，注册名为 `maison-goal-mode`，能被发现和调用；启动汇报包含 `goal-mode-entry` 返回的 run ID，且 `goal-status` 能查到。平台是否自带与 Maison 无关的目标工具（如 `create_goal`）及其名称，实测时确认；若有，只调用它、不经 Maison 入口时没有 Maison run，主会话不得汇报已启动 Maison 交付。若仍这样汇报，本项记为未达成，回到 §4 修订文字。
- 场景三（至少一个跳板类 adapter，例如自动注册 slash 的 opencode）：`maison-plan` 能被发现和调用，旧 `plan` 跳板已清理。
- 场景四（claude adapter，补充，不代替场景二）：平台 `/goal` 在这里被 Maison 用来承载条件（`native_goal`）。验证经 `maison-goal-mode` 启动时有 run ID；单独执行平台 `/goal`、不带 Maison 条件时没有 Maison run，主会话不汇报已启动。
- §3.4 和 §9 的待核实项在这里实测并回报；未跑到的如实记缺口。

## 9. 待裁决与待核实

- 已裁决：插件入口重名不再保持 `ext-` 名，改为注册时提示、由用户选改名或放弃，用户原话见 §6.1；3.1.x 已被自动改成 `ext-` 的插件入口不做升级兜底，原话见 §6 开头。
- 已裁决：不改名时整个插件拒绝；已登记插件因新增内置名变成重名的情况不存在、不处理（§6.3）；用户自选的新名不许以 `maison-` 开头（§6.1）。
- 已核实：`materializeAgentBundleSkills` 无生产调用（§3.2）。
- 待核实：`check-init.json` 升级后是否保留（只影响 §5.1 的说明，不作依据）；codex 等跳板类 adapter 的原生触发写法；是否有平台扫描 `framework/skills` 后注册裸名；deepseek-harness 平台自带目标工具（如 `create_goal`）的存在与名称（仓内 adapter 说明与 runbook 无记载）。
- 发现但不在本批：agent-adapters 规格 :478-486 仍要求 `feature/change-lite` 登记并物化跳板，与现状不符。

## 10. 结束条件

frontmatter `todos` 全部 completed 或 cancelled；§8.1 全部通过；§8.2 四个场景都有现场证据，未取得的写明缺口及原因。
