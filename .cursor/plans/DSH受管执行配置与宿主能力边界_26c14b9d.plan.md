---
name: DSH 受管执行配置与宿主能力边界
version: 3.1.0
overview: >-
  在 3.1.0 发布分支修复 DSH 受管执行与宿主子代理模型选择设置的冲突，保留普通宿主操作、原生模型路由及本次角色授权。
  纠正受管启动中同源重复叠加，精确覆盖已知冲突，在模型请求前核对最终有效组合并交回可行动的脱敏诊断。
  分别验证 rc.2 与 rc.4 的完整启动和本地 Story 交付，经同包联验后按实际证据确认支持范围。
todos:
  - id: managed-composition
    content: 按 §2–3 修复受管角色公共覆盖、同源重复装载及不同前台来源重复插入的已知设置，核对全局层及原生模型和权限回放。
    status: completed
  - id: actionable-refusal
    content: 按 §4 接通实际有效组合的可行动诊断及直接、Goal 等待回传；保持启动前拒绝和原请求恢复。
    status: completed
  - id: regression
    content: 按 §5 验证受管作者和读者新建及续接、正反配置、诊断脱敏、原模型、权限、取消及直接和 Goal 消费链；完成同源开发全量验收。
    status: completed
  - id: release-candidate
    content: 按 §6 在稳定来源构建并验证新的 3.1.0 候选，记录本次真实版本实测及待联验范围，回交同批 ZIP、清单、提交和摘要。
    status: completed
  - id: paired-validation
    content: 按 §6–7 与 DevOps 按精确版本、同 ZIP、对应插件完成 D1–D7 联验并据实更新支持说明及发布条件，记录未验事项。
    status: in_progress
---

# DSH 受管执行配置与宿主能力边界

## 1. 目标、依据和范围

宿主在 DSH 的普通 headless 会话中可以继续显式选择子代理模型。Maison 在同一环境内，使用本单授权和冻结模型启动专用作者及只读独审，实际完成含图 Story、审读同版实物并按原决定交付。已签受管 Goal 的其他适用角色使用同一配置边界，普通宿主及非受管工程调用保持原行为。

- 上位裁决为 [Extension 3.1.0 交付范围 §2.6](../goals/Extension_3.1.0_交付范围与演进边界.md#dsh-managed)、[现状与联验依据 §2.3 D1–D7](../verification/Extension_3.1.0_现状与联验依据.md#dsh-check)。本轮保持 `Br_release_3.1.0`、`package.json.version=3.1.0`。与 [原请求 Story 交付](Story扩展原请求交付与专业成果闭环_3f8a6c21.plan.md) 和 [受管 DSH 读取边界](受管DSH读取边界与原生能力_fe0348d5.plan.md) 共用现有签发、授权、工具、校验和恢复机制。
- DevOps 来源为 [1221 受管执行配置问题](<D:/1.code/maison问题反馈/3.1.0/1221-给Maison作者的受管执行配置问题.md>) 与 [Maison 1221 回复](<D:/1.code/maison问题反馈/3.1.0/1221-Maison回复_DSH受管执行配置与联验方案.md>)。原候选 candidate-05（`dd32b9a0`）在 DSH `0.3.0-rc.2` 的实际作者启动前拒绝，返回 `provider_authorization_unsupported`。宿主对简化的生效配置复算，已知 settings 禁用前有一项未获准，禁用后为零项。未重新运行该作者，独审也未运行。既有 `0.3.0-rc.4` 隔离成文及独审实证只覆盖当时配置，不能移用于新组合。[既有实证](../verification/Extension_3.1.0_实施与验收_3f8a6c21.md)
- 这次改善两个具体场景。宿主的子代理模型选择不应妨碍本单受管写作和独审。遇到真正不能安全执行的配置时，宿主应一次看清所属角色和具体差距，能够在不影响其日常能力的前提下处理并续办，避免无依据的重复尝试。
- 范围为 DSH Adapter 的实际受管启动、最终配置检查、失败消费和相应实证、公开运行说明。本轮既有原生运行时负责 provider、凭据、配置继承及进程内协作，Maison 继续固定标准 headless 入口。无需专用 profile、通配符禁用、整份发行配置副本、新授权或新机制。未知组件继续按现有许可判断。企业规则、插件接口、Story 交付和归档协议、其它客户端及原有业务 01–20 验收口径均沿用。

## 2. 当前实际消费链与已定位的问题

以下为当前 `7a7708f7` 代码及本机安装件的静态核对结果。rc.2 具体实现和修复后的实际启动仍须实测。

### 2.1 同一套调用装配

| 入口 | 现有构造及授权来源 | 实际消费 |
|---|---|---|
| 普通 DSH 后台 | `resolveHeadlessInvokePlan` → `defaultHeadlessInvokePlan`，pin 有值时追加 `dshModelSource(pin)`，再追加基础 `headless-patch.yaml` | 原非受管权限及模型检查。宿主自行运行 `dsh --profile headless` 则完全由宿主原生配置决定 |
| 受管作者 | 以上基础计划，`withInvocationAuthorization` 根据 `authorization.managed_execution_only` 插入 `managed-author-patch.yaml` 与 `managed-read-patch.yaml` | `--json --permission-mode workspace-write --approval-policy never`，公共读取守卫及本次写域 |
| 受管读者 | `withNativeReadonlyPlan` 先插入 `visual-readonly-patch.yaml`，`withInvocationAuthorization` 再插入 `managed-read-patch.yaml` | `--json --permission-mode read-only --approval-policy never`，公共读取守卫，独立身份及当前实物证据 |
| 续接 | 上述角色装配后执行 `withProviderSession`，精确追加 `--session-id <本角色原 SID>` | 仍走本次角色补丁、环境、模型验证和权限参数。普通视觉只读续接另有原逻辑，不新增第二种受管续接 |

定位：[agent-invoke.ts：withNativeReadonlyPlan、withInvocationAuthorization、withProviderSession、defaultHeadlessInvokePlan、invokeAgentHeadless](../../harness/scripts/utils/agent-invoke.ts)。两份角色补丁已经分别为 `tool-subagent` 和 `tool-subagent-fork` 选择 `spawn` / `fork`，关闭 `modelSelection` 与 `modelDiscovery`。只读补丁还禁用写、编辑、补丁操作。公共 `managed-read-patch.yaml` 接入发布件的 `managed-read-scope.cjs` 及项目技能范围。目前公共补丁没有禁用单独插入的 settings entry。

- **直接专业交付。** [check-component-blueprint.ts](../../harness/scripts/check-component-blueprint.ts) `--deliver-publication` → [direct-design-publication.ts](../../harness/scripts/utils/direct-design-publication.ts) `deliverDirectDesignPublication`。若请求已有原 Goal，先返回原 Goal 的接续入口。否则 `executor(phase)` 从准确原请求取作者绑定，读者用 `independentVerifierSelection`（已有本角色绑定优先，首次默认沿用作者绑定，有效独立授权按现行规则），DSH 强制专业受管授权，签发本次角色请求、工作材料及写域，走上述装配和 `invokeAgentHeadless`。同角色续接要求同 adapter、同模型及兼容授权，不能采用对方 SID。
- **Goal。** [goal-phase-runtime.ts](../../harness/scripts/goal-phase-runtime.ts) 的 `publicationExecutor` / `invokeDesignOwner` 根据本单阶段在原 Goal 下选择作者或读者，DSH Story 的 `storyAuthority` 设 `managed_execution_only: true`。一般受管工作从 [goal-phase-executor.ts](../../harness/scripts/utils/goal-phase-executor.ts) `workUnitExecutionInputs` 读取原请求的受管位及截止。`DetachedGoalPhaseExecutor` 核准原签发、生成角色调用并执行同一个 `invokeAgentHeadless`。`AttendedGoalPhaseExecutor` 对受管请求已有专用后台要求，不能借前台代办获得全权能力。[session-execution-handoff.ts](../../harness/scripts/utils/session-execution-handoff.ts) 继续核对签发与交回。
- **模型与来源。** [adapter-model.ts](../../harness/scripts/utils/adapter-model.ts) `dshModelSource` 从 pin 的 `config_source` 或准确前台 `DSH_PROFILE_DIR` 定位原生 `cordis.patch.yml`；`dshModelHome` 从其 `profiles/<profile>/cordis.patch.yml` 推导同一 `DSH_HOME`；`freezeModelPin` 及 `assertModelReplay` 校验 provider、完整模型 ID、来源及冻结 `route_identity`。自定义路由核对 `api/baseURL/apiKeyEnv`、`contextWindow/input`，内置路由绑定实际 CLI 版本和 endpoint 的身份；原生凭据由 DSH 自身读取。`headless-patch.yaml` 以 `MAISON_GOAL_MODEL_PIN` 绑定 provider/model/推理设置，受管调用另以已签材料装配 `MAISON_DSH_OPAQUE_INPUTS`。运行时仍核实际主会话模型事件及准确原生会话记录。这些契约继续有效。
- **启动前检查。** `invokeAgentHeadless` 先装配角色权限和续接，再用实际解析的 binary、项目 cwd、经过 `buildAgentSpawnEnv` 的本次环境调用 `verifyDshModelConfig`。该函数取首个 `--json`/`--session-id` 前的启动参数，加 `--dump-config`；受管及只读模式只检查有效（启用的）组件，包括活动 group 子项。先核最终模型配置与原 pin，再核角色组合。失败返回已有 `AgentInvokeResult.skipped=true`、非零退出及安全 `stderr`；模型进程未启动，无正式角色结果。随后才经 `spawnHeadlessAsync` 执行模型请求。

### 2.2 确认的配置叠加原因

本机 DSH 安装件 `app.asar` 中 `dsh/package.json` 与 CLI 包 `package.json` 均为 `0.3.0-rc.4`。静态读取 `@deepseek-ai/dsh-app-boot/lib/index.js` 的 `readProfilePatches`、`applyPatches`、`resolveProfileDir` 及 `@deepseek-ai/dsh/lib/dump-config-*.js` 的 `collectConfigDumpLayers`、`profile-boot-*.js` 的 `composeProfile`，可确认 native profile 由其 DSH home 解析，实际叠加顺序为 bundle → profile 自身 `cordis.patch.yml` → home 级 `cordis.patch.yml` → 命令行覆盖（正式启动再处理 telemetry）。相同配置路径重复传入时该实现没有跳过第二份；`insert` 是追加数组，索引以最后挂载的同 ID 项为目标，早先同 ID entry 仍可在最终树中。精确 ID 的覆盖以可选 `name` 核对目标，名称不符时提示并跳过；没有通配或名称前缀匹配。

因此当前当 pin 的 `config_source` 恰为本次 `--profile headless` 自动加载的文件时，Maison 还将它作为 `--patch` 追加。宿主的插入项可出现两份，只在角色公共补丁追加 `disabled: true` 仍可能留下较早的一份。原反馈的简化 dump 命令省略了此模型来源和基础补丁，未覆盖这个组合。若 pin 来自 `desktop` 或另一前台 profile，显式叠加其实是不同来源；home 级层也可能贡献另一项。二者都需要核最终有效配置，不能以目录名、相同内容或已知补丁存在推断通过。

### 2.3 已有拒绝与诊断缺口

`adapter-model.ts` 的 `verifyDshManagedConfig` 核七个指定必需组件唯一 ID 与名称、权限预设/工作区/审批、原生文件操作位、发布件读取守卫与 runner 注入、项目技能来源、原生工具许可及委派 provider 等。`DSH_MANAGED_NATIVE_TOOLS` 是十种原生工具插件名的允许上限。当前每类采用 `find`/`some` 或早返回，未知组件只交回笼统的“包含未获准的原生或外部工具组件”，委派不指出所在 entry，角色权限及绑定失败也欠缺具体恢复条件。

`direct-design-publication.ts` 当前仅在 `result.stderr` 以 `provider_authorization_unsupported:` 开头时原样交回该原因；其他启动前模型前提失败可能退化为固定写作/独审提示。`DetachedGoalPhaseExecutor` 已把 skipped 非零转为 `waiting` 且 `details=stderr`，`invokeDesignOwner` 通常用 `result.details`，仍会随后计算实际写界及只读交回并可能替换原因。`design-publication.ts` 的 `waiting`、`checkHandback`、作者/独审出口最终生成 `reason/unlock_condition/wait_kind/next_command`，Goal 又把它消费进 `executor_waiting` 等正式状态。修复后的诊断须沿这条实际链到用户可见结果，保留真实写界冲突和缺证判定，同时使未启动的配置失败不被误描述成未完成内容或独审判词。

## 3. 最小改造：角色公共覆盖、来源和最终有效边界

### 3.1 已知 settings 冲突

新增发布件 `agents/deepseek-harness/managed-subagent-model-patch.yaml`，作为作者与读者共用的精确覆盖的唯一真源。文件只含下面这一条，无 `insert`，不修改模型或凭据配置。按 §3.2 叠加一次或两次；最后一次总在全部宿主来源及相应角色补丁之后。[managed-read-patch.yaml](../../agents/deepseek-harness/managed-read-patch.yaml) 含读取守卫的 `insert`，继续仅加载一次。author/visual-readonly 仍显式设两种委派的模型选择、发现为 `false`，不去掉相关校验。

```yaml
- id: subagent-model-selection-settings
  name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
  disabled: true
```

该补丁只作用于已授权受管 DSH 的本次调用。没有目标 entry 时允许既有 DSH 找不到 ID 的提示，以最后的有效组合判定是否可启动。目标同 ID 异名时不得误关，应按其实际组件名称及现有许可判断；若它自身满足全部许可条件，可继续，若违规则明确定位并拒绝。已禁用的项不独立触发停机。同名异 ID 若启用，沿现有工具许可拒绝并定位实际 ID。相同 ID 的多份 entry 不能只检查最后一份。既有白名单兼容范围不扩大，不把设置组件名称加入原生工具许可。

### 3.2 同源去重及不同前台来源的精确覆盖

在 `agent-invoke.ts` 现有 DSH 受管装配中收口一次。以当前冻结 pin 的 `dshModelSource(pin)`、`dshModelHome(pin)` 及固定 `--profile headless` 为依据，确定原生自动加载的 `<DSH_HOME>/profiles/headless/cordis.patch.yml`。当显式模型来源是同一物理文件时，移除这个重复的 CLI `--patch <source>` 对；按既有路径比较及真实路径解析处理绝对路径、Windows 大小写及文件链接/别名，只有能确认同源时才去重。不按文件 basename 或内容相等去掉不同来源，不把 pin 的 `config_source` 改写成另一个文件，不删减签发绑定。普通 DSH 调用、非受管视觉调用不改变 argv。

| 输入 | 受管 launcher 预期顺序（其后再加原角色 app 参数） |
|---|---|
| pin 指向所选 headless 自动加载文件 | `--profile headless --patch headless-patch.yaml --patch <角色补丁> --patch managed-subagent-model-patch.yaml --patch managed-read-patch.yaml --json` |
| pin 指向同 home 的另一个真实前台 profile 文件 | `--profile headless --patch managed-subagent-model-patch.yaml --patch <准确前台来源> --patch headless-patch.yaml --patch <角色补丁> --patch managed-subagent-model-patch.yaml --patch managed-read-patch.yaml --json` |

`<角色补丁>` 在作者为 `managed-author-patch.yaml`，在读者为 `visual-readonly-patch.yaml`。各框架 `--patch` 参数使用发布件绝对路径。保留原生启动和角色参数的现有校验，只在 `withInvocationAuthorization` 已确认受管标准 DSH 组合后，在该受管分支或其共用的最终装配点完成上述顺序；不能对非受管计划插入覆盖或删减模型来源。装配以后 `--dump-config` 与实际执行使用同一份 launcher 参数、同一 cwd/binary/原生 home、模型环境和角色边界；新会话与续接只在现有 app 参数及 SID 处有相应差别。

不同前台来源可能插入已知 settings、重新设置 `tool-subagent`、引入其它工具或改变路由。rc.4 按最后挂载的同 ID 项覆盖，故对 headless 和另一前台 profile 都各自插入反馈设置的组合，在显式加载前台文件之前先精确关闭 headless 已有的 settings，后一次精确关闭前台新插入的 settings，或再次关闭被前台重新启用的同一项。两份设置最终活动项均须为零，作者、读者均能启动，原冻结模型路由和两个宿主配置文件的字节不变。两次复用同一个不插入 entry 的覆盖文件，读取守卫与角色补丁仍各自仅加载一次，无需扫描宿主配置或另建配置副本。单份已知冲突也沿这套顺序处理。若原生已自动叠加的 headless 与 home 两层本身各自插入同一 ID，或单个来源内已有多份同 ID 插入，CLI 无法在该来源内部插入覆盖；剩余活动违规项仍沿 §4 拒绝并指明相应事实，不能以只检查最后一项误判通过。这类真实差异与普通 headless、另一前台 profile 两份设置的必过场景分开。若 rc.2 或 rc.4 的真实运行表明上述覆盖顺序仍无法让必过场景两份都失活，先取具体证据，在本次精确覆盖范围内解决；确需改变已确认范围时由用户裁决，保留未通过状态。未知组件继续按现有许可拒绝，不能删整个前台层、复制或投影可能含凭据的前台配置。假如去掉同源重复后 home 级覆盖改变了最终模型路由或声明，诊断应指出原生 `headless`/home 级覆盖与冻结来源的声明不一致并请宿主核实、对齐声明；`config_source` 仍为原生 `profiles/<profile>/cordis.patch.yml`，不改指 home 级文件，不靠再次重复整层或静默换模型制造通过。

部署沿现有发布文件收集机制。[release-excludes.json](../../scripts/release-excludes.json) 无 `agents/` 排除，[pack-release.mjs](../../scripts/pack-release.mjs) 将收集到的发布文件写入 staging 和包内 `RELEASE-MANIFEST.json`，因此新增 YAML 放在上述 `agents/deepseek-harness/` 原生位置并随修复源提交即可，无须新增清单或改宿主 profile。构建后核新文件确在同一 ZIP 的相对路径及清单中，作者与读者实际启动均从该发布件路径读取。

### 3.3 保持受管能力、授权及运行期约束

- 维持七个唯一必需原生组件、选中且唯一的 `workspace-write` / `read-only` 预设、`never` 审批、实际项目 cwd、无额外可写根、文件读/读图及适配角色的写操作、发布件读取守卫及 headless 注入、项目技能根、受管私密输入限制的检查；维护 `DSH_MANAGED_NATIVE_TOOLS` 集合及其已有禁止入口判据。有合法 DSH 版本差异时先取有效组件及行为证据，按受管契约处理当前差异，不能以兼容为名放宽这些条件。
- 原生工具许可上限仍为 `tool-fs`、`tool-fs-search`、`tool-registry-native`、`tool-executor-native`、`tool-subagent`、`tool-subagent-control`、`tool-agent-team`、`tool-todo`、`tool-skill`、`tool-call-timeout-policy`。按角色核实际注册、可用的必要工具及其限制；不以静态组件数恰好为十替代验证。存在按本次被签 `story_tool` 绑定和角色接入的具名专业工具时，沿现有 [managed-read-scope.cjs](../../agents/deepseek-harness/managed-read-scope.cjs)、[story-tool.cjs](../../agents/deepseek-harness/story-tool.cjs) 关闭条件核实际调用。作者可在本单写域/临时域编辑、渲染和观察，独审可读当前实物而无作者写工具。两者均无通用 Shell、MCP 或外部动作入口，无其他本单未授权的写入。
- 实际 `spawn` / `fork` 必须匹配原生 `subagent-spawn-in-process` / `subagent-fork-in-process`，provider 唯一且按原判据禁止额外 agent preset、agent options、另选模型或发现模型。子代理继承本角色的资料、受管模型绑定和权能，采用本次预算、原截止和取消链；独审是独立原生会话，无权借作者或其子代理替签。继续用现有模型绑定/权限变更时的准确续接及重建条件。
- 保持原生 `DSH_HOME`、保存凭据优先级、冻结 `provider/value/reasoning_effort/config_source/route_identity` 及真实主会话模型观察，不向运行时额外注入凭据或改写 profile/home/.env。不得将无法核实的模型来源、实际工具组合或版本误报为已支持，也不得改走普通全权入口。

## 4. 可行动诊断与恢复

### 4.1 具体输出契约

改在现有 `verifyDshManagedConfig` 及 `verifyDshModelConfig` 的受管分支。继续使用现有字符串错误和 `provider_authorization_unsupported:` 前缀，无需新增状态、注册表、协议或用户开关。受管最终组合拒绝应表明 `作者（workspace-write）` 或 `只读独审（read-only）`、具体检查类别、能安全披露的 entry ID/组件名、违反条件、未启动模型请求、可行的处置及沿原请求继续的条件。模型绑定、源/路由身份无法核复时也给对应角色和明确的核对条件，沿用现有模型选择等待语义及源身份检查；对普通非受管模式保持现行行为。

| 检查类别 | 应指出的问题与安全处置 |
|---|---|
| 未获准活动组件 | 沿原许可谓词列出同一份有效配置中全部可识别的违规 entry，而非只报第一项。给出实际 ID、名称与不允许的类别；未知组件需宿主核实用途，保留启动前拒绝 |
| 缺失/错名/重复的必需项、同 ID 冲突 | 指明预期组件身份及发现的安全身份、缺失或重复事实。恢复原生必需项、解除相冲声明或校正来源，不能建议禁用必需组件 |
| 权限/读取/技能范围不符 | 指明确切组件及字段类别，如 `permission.defaultPreset`、`sandbox-policy.workspaceRoot`/`additionalWritableRoots`、`approval.policy`、`tool-fs.write`、`headless-runner.inject`、`skill-filesystem` 来源，说明当前角色要求和恢复该约束的办法，不回显任意字段原值或路径 |
| 非法委派 | 列出受影响的 `tool-subagent` entry 与 provider 配对/数量、preset、options 或模型选择/发现条件；恢复原进程内继承，未核实配置不得启动 |
| 模型/来源/原生版本或读取前提不符 | 点出 provider/model/推理设置、源的有效路由声明或 CLI 身份/配置读取未能匹配等具体条件；若 home 级声明与 profile 冻结路由发生冲突，核实这两层并按现有来源契约对齐；按原授权入口核对准确版本和来源，不建议关闭该必需组件、调整 pin 或权限直接试投模型 |

相同类别的可独立检查项在本次 dump 尽量一次列清。仍可对无法可靠解析或缺少检查前提的配置停止相应依赖检查，保留真实前提错误并给解除条件。以有效 entry 为准，跳过禁用项和已有允许的结构性容器。对名称不符或重复 ID 给实际可定位的事实，不按名单中的期望 ID 代替真实项。输出使用既有 `stderr`、`details`、`reason` 路径，不直接转发完整 DSH stdout/stderr、YAML 或任意配置对象。只展示受限长度且可安全确认的常规 ID/组件标识，路径、URI、带控制字符、可疑 token 或无法确定可披露的值用脱敏标记，说明宿主可在本地配置核对；禁止回显服务端点、环境变量值、内嵌凭据、路由来源绝对路径或原始异常中的秘密。

对实际已确认、唯一且适合单独隔离的目标，给可复制的 DSH 精确覆盖 YAML 示例。例如该有效配置仅有另一个 ID 的已知子代理 settings entry：

```text
provider_authorization_unsupported: DSH 受管执行（只读独审/read-only）包含未获准的活动组件：
  id: extra-subagent-model-settings
  name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
  原因：受管子会话必须继承本次冻结模型，当前 settings 组件不在许可范围。
  处置：如该项确为子代理模型选择设置，检查其引用及 ID 是否可恢复为
  subagent-model-selection-settings；确认目标 ID 无冲突且可保留普通会话功能后，
  经宿主授权修正 ID 或请 Maison 适配实际已知项，保留原 config 和允许模型。
  若已有适用的本次受管专用覆盖入口，定向覆盖为：
  - id: extra-subagent-model-settings
    name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
    disabled: true
  再沿本单原交付入口续办。未启动模型请求。
```

示例为建议的诊断内容，字段文字可以调整。只有目标名和 ID 可安全披露、唯一匹配并已确认适合禁用时才给示例；还可以对确定禁止的具体动作类组件（如另一个 ID 的 shell 工具）给相同格式。未知外部组件、错名/缺失必需项、同 ID 多份活动项、绑定或权限错误不能用此类补丁冒充可行修复。不自动生成或加载未知项禁用 patch。不要求宿主手改已安装发布件，也不把示例贴到普通 headless 或 home 全局配置；正名的反馈配置由本包精确覆盖解决，宿主无需改动。对同名异 ID 的设置，只有已有可核的引用并证明可正名、无同层 ID 冲突且不损害原能力时，才由宿主选择按上述办法纠正，校验普通模型选择实际可用。其他不兼容先核实对应来源，再由有权方确定适用的来源或定向覆盖办法。现有正式入口若未开放单次自定义覆盖，应明确该 YAML 供宿主本地核实或反馈 Maison；恢复条件以可用的已签来源、对应配置纠正或修复发布件为准，不让用户照用不存在的 Maison 参数。

### 4.2 从预检到用户的可恢复结果

- `invokeAgentHeadless` 维持前置角色校验、`--dump-config` 及冻结模型检查，拒绝时模型启动次数为零。保留真实非零、skipped 及已有错误类别，确保 managed 角色在模型 pin 校验、配置解析与装配失败中有足够的安全说明。早于此函数的专业执行源/pin 校验如失败，沿同样原则把角色和可行动原因带到直接或 Goal 出口；无需把普通客户端的模型错误统一改名。
- `direct-design-publication.ts` 的 `executor`、`design-publication.ts` 的作者与读者失败出口，应沿 existing waiting 生成 `status=waiting`、`wait_kind=external`、保留原诊断的 `reason`、实际恢复条件及原 `request_file` 的 `next_command`，模型来源不足仍要提示核正绑定。不把前置配置拒绝改成“写作已交回”“独审未给判词”或缺少独立结果的笼统原因。保持该次失败的真实 `outcome.ok=false`，已有实际写入冲突/材料泄露证据仍按原规则优先处理。
- `DetachedGoalPhaseExecutor` 的 skipped 早返回及 `goal-phase-runtime.ts` 的 `invokeDesignOwner`、`publicationExecutor`、`runPublication` 应把同一脱敏原因送达现有 `WAITING/external`、`executor_waiting` 与正式结果，注意新建和恢复时均不得被“缺少有效只读交回”的后置检查覆盖。前置失败没有可据此采信的角色输出，不能被写为审读成功；若发现真正的写界冲突仍按原有违规/恢复处理。复用 `invocationWaitingDetail`、现有 result/report/事件及原接续入口，必要时以已有 skipped、状态和 `stderr/details` 传递该事实，避免新增持久状态。发布前置归档可等待而工程可继续的既有裁决照常，最终 Story 义务仍须真实完成。
- 配置解除可以按原 `request_file` 或原 Goal 的返回命令继续。同角色原 SID 可用且权限/模型兼容时使用原 SID，否则按既有明确可恢复会话条件重建。直接侧 `directInvocations` 已在无新 SID 观察且无冲突时回退到签发 SID；Goal 的 `publicationExecutor` 从 `agent_invoke_end` 取 SID，`observeWorkUnitProviderSession` 也可能因为该次配置拒绝、没有原生流而重建。在本次受管恢复路径复用准确原签发 SID，限确为模型请求前的 skipped 配置拒绝、已有本角色签发 SID、无新冲突或失配、同请求/同角色/同模型及授权仍兼容，继续受原独立身份及恢复检查。以已有原请求和 skipped 事实取回，不能把任意缺原生流的失败视为可续接，且不得把回退 SID 当作本次模型已启动的证据。配置拒绝不是 session-not-found 或 context-overflow，不消耗新的重试授权，不自动重开更宽权限会话。保留合法稿件及资源和对账，独审未通过时保持待验，已验事项只按当前版本与原有凭证复用；取消、原截止、源材料或授权变化仍由原入口处理，绝不为解除配置冲突重置截止或重复平台写入。

## 5. 实施顺序与自动回归

先完成 §3 装配与精确覆盖，再按 §4 改进预检和必要的正式消费链接线，最后基于这些正常入口验证。只处理本次证实的装配、失败消费或边界回归。测试复用 [deepseek-harness-adapter.unit.test.ts](../../harness/tests/unit/deepseek-harness-adapter.unit.test.ts) 的 `fixtureBinary`、现有启动计数、真实发布补丁内容和合成 DSH home；其当前 fixture 按文件名构造 dump，并不实际解析补丁插入与重叠。应补有判别力的输入/输出断言，不以 fixture 按文件名直接认定真实 DSH 合并通过；原生行为由 §6 真机验证。沿现有 [design-publication.unit.test.ts](../../harness/tests/unit/design-publication.unit.test.ts)、[goal-phase-runtime.unit.test.ts](../../harness/tests/unit/goal-phase-runtime.unit.test.ts) 的正式调用及恢复场景，仅补受影响的覆盖。

| 编号 | 输入或动作 | 必须看到的结果 |
|---|---|---|
| T1 | 反馈原两段内容（见下方），同源 headless pin，分别新建/续接作者、读者，再取无新增 settings 的默认对照 | 新公共精确覆盖只加载一次且为 ID+name，前台同源 overlay 不重复，角色补丁和读取守卫仅各加载一次；各角色最终 launcher 与 dump 相同，实际 argv 角色/审批正确。不存在该 ID 时仍能通过有效配置检查。非受管计划、普通只读及普通宿主的 argv/环境和模型选择不受影响 |
| T2 | headless 与另一前台 profile（如 desktop）各含反馈两段，pin 来自后者，分别跑作者、读者并加未知组件负对照；仅一个 profile 含该设置的对照；自动加载的 home 与 headless 都插入同 ID 的独立重叠；同源真实路径别名 | 不同 profile 组合按 §3.2 前后两次加载同一精确覆盖，两份已知设置均失活，活动 settings 为零，作者与读者启动成功；前台冻结路由和两份配置原件字节保持，读取守卫不重复插入。新增未知组件时仍拒。headless 与 home 的原生层内重复若剩活动违规项则拒并定位，区分与必过的两 profile 组合。真同源只加载一次，Windows 大小写、含空格/非 ASCII 路径及可支持的别名走同一契约 |
| T3 | 同名异 ID 的 settings、同 ID 但名称分别为现有许可和未知组件、未知外部组件、多个禁用或启用项、允许的 group 容器、另一 ID 的已知 shell/MCP、违规委派 | 不误关异名，原许可内且各检查通过的异名项仍可用；未获准的活动项均定位且启动前拒绝，一次给同类差距。明确安全且唯一的例子给实际 ID/name；同名异 ID 指出可核实的正名或框架适配办法，实测可正名时普通宿主模型选择仍有效。未知、错名或重复项无自动关闭。禁用项、缺已知可选 ID 的普通提示不独立触发停机 |
| T4 | 删除/重复必需组件或篡改角色预设、workspace、审批、文件写位、读取守卫/runner、技能根、委派 provider/preset/modelSelection/modelDiscovery；造成最终 provider、model、推理设置或路由来源与 pin 不同 | 原校验仍有效；安全诊断点明对应条件，必要能力错误无禁用建议。原生启动自定义 provider 与内置 route identity 校验保持有效，模型绑定不一致或版本身份变化不能发起试投。保留准确原会话检查、运行时模型观察 |
| T5 | 有效 dump 内包含合成的凭据/endpoint/不安全 ID 及名称/任意大段 config 标记，产生 T3/T4 类拒绝或解析异常 | 普通安全组件身份可定位；任何敏感标记、完整配置、控制字符或原始异常中的私密值都不会出现在前置结果、持久报告及 CLI/Goal 用户输出。诊断例子可安全复制匹配目标 |
| T6 | 真实前门的直接 Story 与 Goal 分别受管作者拒绝、独审拒绝，随后在隔离配置解除问题，沿原请求/Goal 接续。另以作者已有准确 SID 尚无成稿、本次续接在配置预检前置拒绝且无新 SID 观察为例；补无原 SID、冲突 SID 或模型/权限变更反例 | 两入口用户可见 `waiting/external` 及实际角色、组件、解除条件，原 `request_file`/run ID、授权、模型和截止不漂移。失败无模型请求、无内容通过、无额外平台动作；解除问题后准确可续的原签发 SID 继续使用，无原 SID 或有实际冲突/失配则沿原有恢复条件处理，不能伪造 SID 或借作者签独审。合法成果保留，读者单独取得当前正式结论后才完成，真实越界仍按原判定 |
| T7 | 同一受管调用取消/到期前、配置核验过程中及实际启动后的取消；新建、精确 SID 续接以及权限或模型被有效改选/失效 | 原有 pre-spawn 及 spawn 的原截止、`signal` 检查、进程树取消与收束继续有效，无取消或超期后的新模型请求，无因诊断误转成自动重试。Goal 和直接入口分别核真实信号传递与等待/中断结果，若发现本次路径遗漏则复用已有执行 controls/信号链最小接线，不扩建取消机制 |

T1 反馈合成配置（使用合成路由和非秘密值，其它正常原生组件从隔离环境提供）：

```yaml
- id: tool-subagent
  name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: spawn
    toolName: subagent
    modelSelection: true
- insert:
    - id: subagent-model-selection-settings
      name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
      config:
        enabled: true
        allowedModels:
          - provider: bailian
            model: deepseek-v4.1-flash-1017
          - provider: volcengine
            model: deepseek-v4.1-flash
```

从发布分支仓根用 `npm test -- --filter deepseek-harness-adapter`、`npm test -- --filter design-publication`、`npm test -- --filter goal-phase-runtime` 进行受影响套件排错，确保与现有注册名称匹配；如果具体改动落到已有其它相关 suite，则按改动增补筛选范围。开发收口须一次仓根 `npm test` 全量（含 typecheck、unit/profile/fixtures/根脚本测试），逐例核登记与实跑，按仓规保留有效最近结果并避免无信息重复。最终可用发布候选构建链中的同源全量证明覆盖该稳定源。纯说明或状态修改仅作相应 diff/plan 校验。

## 6. 原生分版验收及同 ZIP 联验

### 6.1 准备与记录口径

用隔离消费工程和隔离原生配置、已授权测试凭据或可控 provider，准备完整且正常的 `headless` profile 和准确的前台 pin。宿主仍保留反馈中的设置，不用真实单据、不直接改用户现有 home/profile/凭据。不把旧候选的已通过结果覆盖或复用为新结果。对 rc.2 和 rc.4 分开记录 `dsh --version` 精确版本、平台、测试环境及办理方式、新候选源 commit、ZIP SHA-256/同批 manifest、对应 Story 插件版本、角色、真实有效组件和权限、实际模型启动及最终交付。配置层说明使用相对用途与脱敏标识，原生 dump 和敏感资料留在获准宿主侧。

每版至少做默认、反馈两段（pin 来自 headless）、headless 与另一真实前台 profile 均含反馈两段（pin 来自后一文件）、单份设置对照及非法组件/权限负向的实际 launcher 配置检查。以实际生产装配导出，不能将原反馈的简化两份补丁命令作最终证明。对不同 profile 来源的必过场景分别实际启动作者和读者，验证有效 settings 活动项为零、原冻结模型路由及两份 profile 原件字节不变。区分 DSH 自身的可选 ID 未找到提示、同 ID 异名提示与有效未获准项；记前后来源数量、具体有效项和实际模型/角色。只有实际受验配置、实际作者和独立读者启动、实际有效交付分别有证据时才将对应范围记为已通过。单纯 dump 或替身进程测试只能证明配置或运输，不能证明真实模型调用、委派或交付。

| 实验组 | rc.2 | rc.4 |
|---|---|---|
| 原候选证据 | 原环境作者请求前拒绝；禁用后的简化复算通过、读者未跑 | 既有隔离环境真实成文和独审，未加此次两段冲突配置 |
| 本次开发候选 | 使用可得的原生 rc.2 隔离环境实际核配置；执行 D1–D7。若本地暂缺该版，交由 DevOps 在原 rc.2 环境用同 ZIP 补核，保留未验 | 使用 rc.4 隔离环境实际核配置并执行 D1–D7，不沿用既有候选结论 |
| 最终声明 | 只声明该实际核过的版本、组合及可用范围，未验/失败明示 | 同左，分别记证据，不以该版代替 rc.2 |

### 6.2 D1–D7 闭环验收

使用公开 `extensions/design-story-example` 的 [DEMO-43 与含图能力](../../extensions/design-story-example/README.md) 或相同约束的脱敏单据，新建独立的请求及 Goal，不依赖旧 Feature 的升级迁移。消费工程只安装本次 Maison 生成的 `framework/` 发布件，依赖在 `framework/harness` 安装，扩展单独按授权安装、启用本单规则和含图工具及独审。关闭归档动作并明确只办理本地稿；联验不发起真实平台写。真实提供方调用、权限、委派均在已授权的测试环境执行。

| D | 操作及实际可观察结果 |
|---|---|
| D1 | rc.2 与 rc.4 各自对照默认、反馈两段及 headless 与另一前台 profile（如 desktop）各含原反馈两段的组合，以后一文件作为冻结模型来源，实际启动作者、读者。沿真实生产 launcher 验证补丁顺序、同源无重复和不同前台来源前后精确覆盖、角色/读取守卫仅一次、活动 ID/名称及实际 pin、角色权限。已知 settings 活动项为零，前台路由和两份原 profile 字节不变，子代理模型选择与发现均关闭；新增未知组件的对照仍拒绝。home 与 headless 原生层内重复若剩活动项沿 D6 说明，与该必过组合分开。不能只核补丁静态存在 |
| D2 | DevOps 联验前后在其普通 headless 会话实际使用原设定选择两个允许模型中的获准模型启动子代理，确认功能真实可用、原两段和普通 profile 内容未被框架改写。核合成配置也可在 Maison 隔离副本进行，但普通宿主实际对照不能由它代签 |
| D3 | 采用真实用户消息的新请求启动专用作者，实际发起原 pin 模型请求，在本单写域编辑业务稿、使用本单签发 `story_tool` 渲染图形、读取真实输出 PNG/查看图并能修正实际稿件。取合成跨单、来源写入和通用 Shell 反例确认被拒，无平台写入 |
| D4 | 同一有效请求独立读者实际读取末版正文、必要原图或真实显示及签发证据，原生 SID 与作者不同，写稿、调用作者写工具、改来源/核验对象被拒。正式同版适用 `status/findings` 判词决定签收，缺必需实物时确实报告缺证；作者自报不算独立通过 |
| D5 | 分角色记录真实注册工具与实际调用，核十项原生许可上限及必要能力（搜索、读图、项目技能、上下文、协作）。用获准的实际 `spawn`、`fork` 核子会话为对应原生进程内 provider、无模型重新选择或发现、实际沿用被冻结绑定、角色资料和操作权限，并继承原截止/取消。具名 Story 工具另核本单已签绑定和实际输出。核运行时实际工具及会话原件，不能以最终配置恰有十项作通过依据 |
| D6 | 在隔离配置启用另名未知/未获准组件、同 ID 异名或错误角色权限，真实 Maison 生产预检仍拒、模型请求为零，有 §4 诊断及实际恢复办法。解除已知冲突或纠正配置后经同一个有效请求续办。诊断无秘密，宿主原有设置未被静默改写；验证直接及 Goal 独审失败路径同样可恢复 |
| D7 | 双方用同一个受验 ZIP 及对应插件，走直接和 Goal 的真实前门、作者和独审、最终本地文件及引用图回读。直接模式观察 `status=local`；Goal 观察原 run 在其目标内完成且 publication 为本地结果（原本还应做的工程事项仍按原要求完成）。按需独审必须有同版独立通过依据，无平台写入、无重复写入；原有普通宿主能力依 D2 可用 |

直接入口在准确真实用户消息的工具上下文中，从 `framework/harness` 运行：

```bash
npm run check:component-blueprint -- --project-root <工程根> --blueprint <需求编号> --prepare-source --json
npm run check:component-blueprint -- --project-root <工程根> --blueprint <需求编号> --request-file <本次返回的 request_file> --deliver-publication --json
```

Goal 模式先由正常 Goal 入口受理另一个符合本地 Story 和独审要求的真实新请求，再用已签发原 Goal 的 `next_command` / 原 feature/run ID 接续。已有 Goal 归属的 `--deliver-publication` 返回原 Goal 接续命令，须验证没有并行开启直接作者。遇到配置等待时先解除条件，再使用同一上述 request/Goal；不能用改写用户原话、去掉独审要求或换更强/其它模型证明修复。

### 6.3 构建、交付与验证边界

实现和相关回归通过后，根据现有 [发布检查清单](../../docs/operations/release-checklist.md)、仓根 `candidate:build` 从稳定且可追溯的 3.1.0 修复源运行含全量测试、staging 打包、同 ZIP `release:verify`、consumer lifecycle smoke 的链路。包内 DSH 公共补丁（含新增 `agents/deepseek-harness/managed-subagent-model-patch.yaml`）、相关工具/适配器、文档必须与通过全量的候选同源，新文件的 ZIP 路径和清单按 §3.2 核实，使用现有发布清单与排除规则，所有文本 LF。将本批 `framework-3.1.0.zip`、同批 manifest、实际源 commit、ZIP SHA-256 及对应公开样例/插件版本交给联验；同号新旧 ZIP 不混用。执行中不得将打包临时 worktree 改挂主开发目录，不手改已安装 framework 作为受验件。

同批证据记录每版实际通过、失败、未验及原件位置；可控模型或合成配置检查仅作相应能力证据。DevOps 原环境 rc.2 如是唯一可用验证环境，回交该版明确未验状态和 D1–D7 清单，其宿主在原 profile 与正常前端使用习惯下补核。要求的宿主联验和适用发布门禁按事实收口前，不将新候选等同正式发布。`candidate:promote` 仍严格沿用既有同源全量、同 ZIP、consumer golden 及 plan 门禁；通用适配层修复从已提交 release branch 逐提交 `git cherry-pick -x` 前向传播到主干，发布专用状态留在本分支。版本仍为 3.1.0。

## 7. 文档与完成判定

更新现有 `agents/deepseek-harness/adapter.yaml`、[Goal 运行手册的 DSH 段](../../docs/operations/goal-mode-runbook.md) 中本轮实际改变的受管装配、冲突处理和版本证据；必要时更新已有发布说明与联验记录，不另建发布件状态清单。对外说明继续固定标准 headless 以复用原生路由凭据和续接，但对本次角色叠加做有效配置检查；同源只生效一次。列出实际已验 DSH 版本与组合、当前不兼容时的实际组件诊断及续办方式。只有一版成功时只声明那版和相应范围，rc.2、rc.4 都验证后仍不外推完整 RC 区间；无需新增无证据的版本硬停止规则。未验、失败和已有通过证据保持真实归属。

完成条件为 §3–4 实现正式入口的确定性正确性和 §5 自动回归全量通过、§6 的新候选同源构建可交付，以及 rc.2/rc.4 对应版本的真实 D1–D7 结果。配置已通过但真实模型或最终交付未验/失败的项目必须分项记账；尚无证据的联验 todo 保持待办。正式验收在当次候选与同批插件、用户原话和授权下核最终实际业务稿/图、独立审读和普通宿主能力，不能以完成步骤、静态复算或自报独审代替。
