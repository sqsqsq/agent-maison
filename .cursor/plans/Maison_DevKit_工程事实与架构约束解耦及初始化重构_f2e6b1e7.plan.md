---
name: Maison DevKit、工程事实与架构约束解耦及初始化重构
version: 3.1.0
overview: >-
  官方交付独立可测、可构建的 DevKit。宿主首次接入无需先定义完整架构。
  从真实工程发现模块和源码，保持请求授权、测试归属、候选复验及显式架构约束。
  内网同仓开发 Profile 和 Extension，使用同一份已验发布件首装与升级。
todos:
  - id: A-baseline
    content: 按 §2、§9 分离产品回归与官方研发治理，在独立 Git 目录验证开发基线和测试发现。
    status: completed
  - id: B-facts
    content: 按 §3 复用模块解析接口，接入 Profile 工程识别、构建模块与真实路径，补齐扁平、嵌套、重名及新建样例。
    status: completed
  - id: C-execution
    content: 按 §4 将入口、施工范围、责任分配、候选与复验改用同源工程事实，分清观察、授权和构建输入。
    status: completed
  - id: D-policy
    content: 按 §5、§6 解耦可选架构、目录、术语、部件、蓝图、CU 与平台检查，覆盖缺省、显式、错误和设计修订。
    status: completed
  - id: E-init
    content: 按 §7 改造首次接入、更新和个人环境准备，收敛配置读写、模板、Skill 和决策入口。
    status: completed
  - id: F-deploy
    content: 按 §7.3 为目标版 framework-init 补本地发布件部署，覆盖原包接管、同版本更新、保全及恢复。
    status: completed
  - id: G-devkit
    content: 按 §8 交付 DevKit 和可复用构建链，在两个独立下游基线完成第三方 Profile 开发、替换升级及同包消费验证。
    status: completed
  - id: H-accept
    content: 按 §9、§10 逐项核对正反例、文档、正式构建与交接，区分官方通用能力和内网实际验证。
    status: completed
---

# Maison DevKit、工程事实与架构约束解耦及初始化重构

## 1. 交付决定

一个下游团队取得一个版本的 DevKit，在 `devkit/profiles/<id>/` 增加平台实现和测试，在同仓的 `extensions/` 开发插件。无需修改官方文件，即可打出包含新平台的 Framework。业务维护者把本地发布件交给目标版本的 `framework-init`，首次接入无需先给工程设计一套分层体系。其他成员从业务 Git 拉取，按需准备个人环境。

**核心判据**。一个模块可以叫 `Pay`，位于 `packages/checkout`，入口在 `packages/checkout/src/index.ets`，逻辑层可以叫 `domain`，也可以没有层。四个值分别表示身份、物理位置、入口和约束归属。任何一项都不能替代其余三项。

**本版窗口**。按 2026-12-22 用户决定，全部公共实现和验证在 `Br_release_3.1.0` 同号完成，是 3.1.0 交付条件。调查基线 `cd0dc4d2`，以当前分支实际代码实施。旧候选仅作回归输入，不能证明本批变更。以新的正式来源一次构建并验证两种交付物，保持已承诺的 Extension、DevOps 和其他本版范围。通用变更按仓库规则逐提交前向承接，发行资料与版本状态留在本分支。

**边界**。官方负责可本地运行的开发环境、平台契约、构建校验、发布件部署和初始化。内网负责 Git 来源、Tag/Release、Bootstrap、版本比较、发行组合、真实 Web/Android 和插件、业务代表工程。公共仓从零建立，不导入个人仓历史、不开发首轮冲突合并器。已有个人仓只在内网提取平台实现及测试，公共改动按能力缺口归纳，内网代码、日志、资料不外传。宿主 `framework/` 始终只落盘经验证的消费者发布件。旧 Feature 和旧 run 的迁移、跨平台工作区重构、通用包管理器、独立 Installer 和新的架构配置文件均不在范围内。

**拆分顺序**。A 可先独立落地。B 先在旧配置仍可读时提供查询。C、D 用同一组样例接线，旧显式 DSL 一直可用。所有会读取配置的路径能处理缺省后，E 才让 CREATE 默认省略 DSL。F 在 E 上衔接，G 从 A 起可先做验证包，最终以 B–F 完整结果出包。H 只验实际承诺。拆分提交时不得在中间版本开放一个仍会被运行时偷偷补成五层的 CREATE。

## 2. 先整理可分发的开发环境

### 2.1 第一个可交付切片

1. 在现有根 `scripts/tests/` 中分离仅验证上游计划、父目标、OpenSpec、官方晋升策略的测试及其工具依赖。利用现有根测试自动发现，让官方仓仍跑完整集合，DevKit 按文件职责只带共同集合。混合文件按用例拆分，不按文件名或关键词屏蔽产品回归。
2. [component-blueprint 的发布委托用例](../../harness/tests/unit/component-blueprint.unit.test.ts#L1926)直接读取计划和归档任务。把仍要维护的历史治理断言挪到官方专用根套件，蓝图运行行为继续在公共套件验证。临时消费者里的 Cursor 规则、入口、Hook 和路径隔离用例照常运行。禁止用空目录、补造计划、文件不存在即跳测来制造通过。
3. 按真实导入闭包拆分打包和校验。把公共构建过程从 [release-all](../../scripts/release-all.mjs#L117)、[candidate-release](../../scripts/candidate-release.mjs#L118)、[verify-release-pack](../../scripts/verify-release-pack.mjs#L439) 提取到原有工具链。官方专用检查由上游入口明确调用，公共模块加载时不能静态依赖未发出的计划工具。官方原有全量、发布检查、候选晋升和 golden 条件不降级。
4. 先在新建的临时普通 Git 仓中把开发树置于 `devkit/`，仓根另放一个内网示例文件并提交。只从这里装依赖、运行测试、构建和消费。记录实际失败的相邻目录依赖、修在原责任点，不把整个官方仓塞回开发包。

### 2.2 保留与移出

| DevKit 携带 | 官方单独维护 |
|---|---|
| 未经消费者裁剪的 Harness 源码、测试运行器、TS 配置、运行与开发依赖声明、产品单测、fixtures、工具测试及资源 | 官方工作区配置、计划和目标、OpenSpec 工程与历史、维护日志、版本推进、一次性迁移工具 |
| agents、skills、specs、templates、workflows、公共文档、Profile 契约、generic 和 hmos-app 的实现与测试、打包所需原始 vendor 材料 | 构建产物、node_modules、临时状态、真实业务工程和内网资源 |
| 产品回归实际读取的官方 Extension 示例，如 design-story-example、ux-behavior-spec，共同的 pack、verify、smoke、格式与入口校验工具 | 官方研发治理套件及其专用依赖、候选正式晋升决策及场外材料 |

根 package 保留开发测试脚本和 archiver、extract-zip 等实际依赖。DevKit 不暴露指向缺失脚本的 npm 命令。保留 LF 属性、开发忽略规则与使用说明，不照搬官方根的个人指令。DevKit 的说明、身份及专用命令不得泄漏进消费者包，消费者 README 和 package 的运行含义保持不变。

## 3. 把工程事实收回现有解析链

### 3.1 调查得到的直接反例

- 内存模拟宿主声明 `Pay → ./packages/checkout`，目录卡的入口是 `packages/checkout/src/index.ets`。在本分支调用现有代码，`listBuildProfileModules` 与 `requestBuildInputRoots` 找到模块根，`projectImplementationModules` 没找到模块，`resolveImplementationScope` 无候选前缀，`resolveModulePathPrefixes` 给出 `packages/checkout/src/`。换成 `entry` 结果同样分裂。单独去掉卡片的 `layer` 后，`loadCatalog` 报 `missing name or layer`。这说明不同功能读到了不同的物理位置。
- 模拟只有平台声明、无架构默认值的 `web-app`。现有 `prepareConfigWriteForTask` 写出鸿蒙五层，`requestBuildInputRoots` 没有 `src`，用层前缀调用 `classifyChangedFiles` 将 `src/feature/index.ts` 归入 neutral。完整运行还会参考实际变更等来源，这一结果只证明该读取路径不可靠。
- 同一 Web 配置在下一轮命中 `default_sub_variant_app`。另一个个人计划样例使用 `generic`，仍出现探测和记录 DevEco 的任务。初次创建、再次探测和实际运行要采用同一平台语义。

### 3.2 哪些让 Agent 做，哪些由机器决定

| 对象 | Agent 在授权内可以完成 | 程序负责复核和执行 | 需要人的条件 |
|---|---|---|---|
| 工程识别 | 查看构建文件、目录、仓内指引，提出平台、工程名和路径 | 枚举真实 Profile、核对配置与落点、应用模板 | 多个互斥目标且上下文不能消歧 |
| 模块与源码 | 查别名、入口、依赖、测试位置，解释差异并修正候选 | 调用平台解析、规范化路径、验证存在性与唯一归属，按真实文件检查 | 只有扩大原请求或改变业务归属才需新决定 |
| 架构 | 理解文档和实际依赖，选择符合已有约束的设计；对未形式化的规则给出具体审查依据 | 校验已生效 DSL、构建规则、实际边和权限；区分未配置、未覆盖与已通过 | 要求新增团队长期规则、放宽现行约束且未获授权 |
| 施工与核验 | 自主找证据、补测、调整方案，修复失败 | 保留原请求、显式范围、禁写、角色、预算、同一候选与独立复验 | 真实授权缺口、不可逆操作或无法替代的产品决定 |

工程事实随工程变化重读。工程中已经有的 import 可以证明存在依赖，不能推出团队批准该依赖。Agent 不得把推断写成长期规则以消除本次失败。

### 3.3 最小代码接缝

以 [diff-scope](../../harness/scripts/utils/diff-scope.ts#L89) 的 `projectImplementationModules`、`resolveModulePathPrefixes` 为现有调用面。把共享的只读发现逻辑收在 [product-source-files](../../harness/scripts/utils/product-source-files.ts#L56) 或其同目录独立纯函数中，保持依赖方向单向。配置解析、Profile 读取和原始 catalog 解析不得反向调用发现器。既有函数转调同一实现，删除原先各自猜根的分支。

在 [profile-host-loader](../../harness/profile-host-loader.ts#L122) 既有按需加载机制上提供一个可选的 Profile 入口 `harness/project-structure.ts`，导出 `discoverProjectStructure(projectRoot)`。这是本轮唯一新增的工程结构提供方约定。复用现有 `name/package_path` 形状，不持久化第二套目录或模块表。实现时保留下列语义，名称与既有类型冲突时复用原类型。

```ts
type ProjectStructure = {
  modules: Array<{ name: string, package_path: string }>
  sourceRoots: string[]
}
```

- 输出路径为工程内 POSIX 相对路径。`modules` 表示有正式身份的包，`sourceRoots` 是适合观察产品变化的目录，可以与包根不同。两者均不表达写权限。平铺工程可以只有 `src`，不创造名为 src 的模块。单文件工程用原请求精确文件和现有候选文件集合，不把仓根 `.` 当通用可写前缀。
- 鸿蒙调用 [listBuildProfileModules](../../profiles/hmos-app/harness/hvigor-runner.ts#L1311) 的同一解析实现，保留声明名和真实 srcPath。为需要区分“无声明”和“文件坏了”的调用提取已有解析内核，不能把异常吞成发现成功。保留已见 `entry`、`src/main` 等实物的补充扫描用于覆盖扫描盲点。平台的实际构建范围仍由 [request-build-inputs](../../profiles/hmos-app/harness/request-build-inputs.ts#L13) 负责。Web 样例用 `package.json`、工作区声明与 `src/`；Android 真实解析留给内网 Profile。公共实现不写死这些平台名。
- 新接口缺省允许使用已核实的模块卡片、现有兼容目录、普通源码目录及请求中明确的路径。已声明的提供方实际运行失败须保留诊断，不能偷换平台。只读查询、文档任务和有独立证据的操作仍可继续。需要完整构建范围才能判定通过时，交回具体缺项。
- 复用 `validateProjectRelativePath`、`realProjectPath` 及现有真实路径/链接保护。拒绝越界、宿主 `framework/`、工具控制目录、非产品运行产物和其他需求现场作为产品根。依赖、生成物和测试按既有平台规则分类。源码参与构建的事实不授予改构建文件、依赖目录或凭据的权限。
- 一次操作中只解析一次，可传入已有上下文。不在仓外缓存，不依据上一次初始化结论认定当前路径。调用前后比较用原有基线与当前重查结果，删除、重命名、增加模块都须可见。

### 3.4 归属、冲突与缺失

1. 已有模块优先采用平台构建声明中的真实名和根。可在现有模块卡增加可选 `package_path`，仅在缺少可用声明或必须消歧时写，沿用 contracts 同名语义。没有路径时，将 `entry_file` 匹配到已识别的最深所属包，或向上寻找该 Profile 可证实的包边界。仅在旧布局下存在且能验证归属时兼容 `<layer>/<name>`。不再默认用入口父目录当包根。
2. 候选 `contracts.modules`、作者预测和 Agent 推断仅提供线索。与已核实的同名包冲突时，相关契约交原作者纠正，不覆盖平台事实。两个包同名时优先用明确路径消歧；只有名称的原始 Scope 不能自动选两个包。调用方未能唯一解析时返回现有 unmapped/定位诊断，避免 Map 最后一次写入获胜。
3. 目录存在不等于模块存在。嵌套目录按最长真实包边界归属，明确排除另一个包时父目录授权不能把它带回来。没有模块契约的扁平任务保留按文件施工能力。新增文件或模块可尚不存在，按已授权目标、设计决定、受控父路径和原契约写入；落盘后按实物复核。
4. 根或模块没有查清时，Agent 先沿构建文件、目录、已有卡片或用户点名继续调查，能补证就重试。只有要依赖该结论的动作不能作无依据通过。不得将未知写成 `allowed`、`violated` 或空集验证成功。

## 4. 逐项迁移物理范围的消费者

下表中的短文件名默认在 `harness/scripts/utils/`，平台文件在 `profiles/<id>/harness/`。先替换来源，再移除旧推断。每一行都须有正、反两个方向的验证。

| 消费者 | 改造后的具体行为 |
|---|---|
| [原生入口](../../agents/shared/native-request.cjs#L289)、request-intake.isProductTarget | 去掉 JS 里二次读取 `architecture.outer_layers` 的行为。TS 用 §3 提供已核目录，保留显式目标、原生文件特征及禁止路径判定。检查所有直接入口，原生独立调用只用本地已有事实，不能通过一个猜测授予写权限。 |
| diff-scope 的 `layerDirPrefixes / resolveModulePathPrefixes / projectImplementationModules / resolveImplementationScope` | 分别返回观察目录、模块实际位置、真实模块和原请求许可的子集。`package_path` 与物理模块解析冲突不自动放宽；无模块平铺工程单独使用已核源码根或明确文件。原请求明确限定模块却未解析到时不能回退全工程。保留原请求无额外限制时既有的任务自主权。 |
| [goal-run-creation](../../harness/scripts/utils/goal-run-creation.ts#L961)、capability-resolution-entry-input、repair-responsibility、[goal-phase-runtime](../../harness/scripts/goal-phase-runtime.ts#L4260) | 共用事实，替换 `productLayerDirsOf` 和散落的直接取层。区分目录前缀与精确文件。生成可写域仍执行原始 only/排除、授权动作、角色、当前 CU、测试域和禁止写入边界。平台新增构建输入不能自动进入 author 的可写集合。保留原有未限制单结果授权和 verify-only 语义。 |
| repair-responsibility 的 `partitionConstructionFiles`、UT root resolver、ut-business-src-scope、testing-write-boundary、correction-commands | 用真实模块派生 UT 目录和产品代码范围。coding 排除 UT，UT 不取得业务源写权。阶段提示读同一结果。旧三前缀不作为新工程的证据。返修沿原归属执行，不能通过改层名扩大范围。 |
| [request-execution-inputs](../../harness/scripts/utils/request-execution-inputs.ts#L45)、Profile 的 request-build-inputs、[work-unit-completion](../../harness/scripts/utils/work-unit-completion.ts#L276) | 源码根与有效构建输入取并集，保留平台实际选中模块、配置、相对导入、依赖和已绑定输入。单结果与 CU 延续各自候选范围。修改相关源码、构建描述、实际外部依赖或授权边界后不得复用旧通过；无关日志和可重建产物不引发无效重跑。 |
| 鸿蒙 device-test-build-reuse、product-source-files、behavior-switch-scan | 替换 `outerLayerRoots`，保留模块闭包、构建模式、product、真实 HAP 与复用判据。原 `src/main` 约定仅属于适用平台。平台不提供某种扫描时不要输出空集通过。 |
| [product-source-snapshot](../../harness/scripts/utils/product-source-snapshot.ts#L179) 与当前实际快照 | 原精确快照函数在调查版本中未发现生产主链直接调用，不为它另接门禁。保留仍有调用的目录摘要、排除集和真实调用处。若保留旧 API，入参和原因改为真实受保护目录，区分空集、读失败、无此义务。当前主链沿原 `capturePhaseInvocationSnapshot` 与候选逻辑验证。 |
| fan-out-scanner、exploration-strategy、knowledge-context | 使用已核包路径与适用的语言提取器。没有层时不虚构跨层信号，模块数和层数保持不同含义。无法估算的启发式项仅作未知线索，不单独阻断。 |
| component-selection-check、component-assets、鸿蒙 component-extractor / catalog-entry-file-har / ast-analyzer | 移除直接拼接 `layer/name`、取首段当层及入口父目录当包根。文件必须位于真实包内，组件 ID 仍按包内相对位置与符号生成，保持已有格式、导出和指纹核对。平台专属 HAR/HSP 规则按真实支持范围执行。 |

**关键反例**。两个模块共享 `packages/`，只允许修改 `Pay`，另一个包参与构建。改另一个包能使相关旧证据失效，不允许作者修改它。一个模块目录下有 `src/main` 和 `src/ohosTest`，编译观察两者也不得互换写入者。初始范围不清时沿现有责任路径补足并重新派发，不能靠新增卡片、改 DSL、重写合同或把仓根加入列表自我授权。

## 5. 架构规则可选，显式承诺保持有效

### 5.1 配置读写契约

- `framework.config.json` 的 `architecture` 改为可选。**键缺失**表示没有启用 Maison 的显式 DSL。**键存在**则仍是一套完整、有效、已采纳的约束，保留现有版本支持的明确格式归一；不引入第二个开关。首版不另设半套 DSL。空对象、null、错误类型、非法引用、空层、循环或不完整子层均不得悄悄解释为未启用。工程自有构建规则、用户原始限制和真实已采纳规则独立有效。
- [config.ts](../../harness/config.ts#L800) 的 `FrameworkConfig.architecture`、`loadArchitectureDsl` 和读写相关类型显式表达缺省。先检查 raw，再做有效值归一。无键时不从 `LEGACY_DEFAULT_DSL`、Profile 的 `config-defaults.json` 或示例补出架构。保留已有明确配置，不按内容猜它是否曾经由模板生成。仅依靠旧的隐式默认值的项目，更新预览说明变化，有依据再显式采用，不能假称已沿用约束。已识别的真实错误交回相关修复，不靠清空配置续跑。
- 同步 `config-builder.ts` 的 CREATE、UPDATE、校验、差量写入，`config-field-merger.ts`、`check-init.ts`、配置 schema、模板、项目说明和两个官方 Profile 的默认值。五层/三层从强制默认改为按需可选示例。保持现有用户配置、未知扩展字段、项目与个人分离。模板在无约束时仅展示真实结构和已知规则，无来源不渲染鸿蒙层或出口。
- 鸿蒙真实模块入口由平台读清单、卡片和已核路径，保留现有有效出口覆盖；平台缺省约定如 `index.ets` 留在该平台。普通依赖扫描需要识别包和导出时，不要求预先启用 DSL。

### 5.2 分类判定

| 条件 | 处理 |
|---|---|
| 无显式 DSL，普通任务 | 继续运行授权、构建、真实依赖、目录与业务验证。仅依赖 DSL 的检查沿已有 SKIP 结果说明未配置，不能计为架构合规通过。 |
| 用户明确要求核验一条架构规则 | 优先读适用规则、工程 lint/构建及可复核源码。Agent 可用文件、符号、引用和实际结果独立给出判断。确需规则却缺少、检查未覆盖或证据不足时，只把对应义务列为缺证，自动补证或说明必须裁决的点。 |
| 已启用 DSL | `outer_layers` 只提供合法层集合与层间授权；`can_depend_on`、同层 forbid/dag/sublayer、成员和子层方向、内层方向按实际作用域继续核对。逻辑层来自已核模块的归属。沿旧布局可用经核实的层目录；同一首段下跨多个逻辑层时不能用首段代替卡片。 |
| 已启用规则但端点不清、分析器缺失、解析失败 | 对需要此判定的选型、设计或检查返回具体未知原因，回模块解析或原责任方补证。不得当成允许或禁用成功，尤其不能由 `false` 推断删除已生效。 |
| 架构改变 | 仍由已授权的设计修订或明确项目配置路径办理。保留 `architecture_impact` 的裁决、影响范围、回退与独立复核。普通实现和自动初始化不得替团队签发新规则。 |

将 `componentDependencyAllowed` 的布尔裁决收回到一个共用函数，区分 `allowed / forbidden / unconfigured / unresolved`，仅作内存判断，投影到既有结果与诊断，不建新台账。场景是旧 `false` 无法区分“找不到模块”和“已禁止依赖”，会使 remove 的负向验证失真。所有调用方显式分支，不允许按字符串真值判断。无 DSL 也先核实端点是合法模块，再报告未配置。

## 6. 目录、蓝图与检查如何消费约束

### 6.1 模块和术语

- 无 DSL 时 `ModuleCard.layer`、`owner_layer`、合同模块的 `layer` 不强制。保留非空的现有描述作归属信息。无值用缺省表达，不能用 `unknown`、虚拟层、空串退役占位或目录名凑合法性。已提供且相互矛盾的归属仍指出不一致。已有 DSL 适用时，相关模块层及术语 owner 必须可解析，校验层集合和一致性。
- 修改 `catalog-parser / glossary-parser / types`、`check-catalog / check-glossary`、phase-rules、应用侧模板和相关类型检查。无层不影响 name、唯一性、format、真实入口、模块引用、canonical_module、来源和术语消歧校验。`layer_matches_path` 只在有明确物理布局规则时比较，通用检查验证入口属于实际包。目录和术语空骨架沿现有 WARN 语义；坏文件、引用错误不当空骨架。
- `resolveAdmittedModules` 分开判断“已准入模块”“可选层归属”“已退役”。沿用 catalog 和经批准的蓝图决定，工程发现仅作核实。不得因发现目录就免除既有 changed development、术语或组件选型所需的模块准入。确需卡片才补当前模块，避免要求首次安装时制作全工程画像。
- `cu-construction-modules.ts` 由已授权文件反查唯一模块；保留 `name/format/change_type/package_path`、合同闭合和冲突校验。只在规则要求时补层，删除 `package_path.startsWith(card.layer + '/')` 假设。继续支持平铺输入不生成模块合同。同步 `contract-reference-closure`、类型、文档、生成器、锚点和 fixture。

### 6.2 设计及施工

| 场景 | 执行规则 |
|---|---|
| 普通复用组件 | 在 `blueprint-evolution-decisions` 和 `component-selection-check` 共用 §5.2。端点已准入且无 DSL 时仅免去层许可，不放宽资产真实性、模块归属、可见性、真实引用及其他限制。明确禁止仍需替换候选或经原有权限修订。 |
| `add_module` | 无 DSL 可只声明名字和既有决策依据，目标物理路径由该决策关联的节点、CU write_refs 和合同明确。给出授权路径后才可新增，落地后核实。启用 DSL 时继续要求合法 layer。 |
| `move_module` | 正式层调整保留 `from_layer/to_layer`，须有可验证规则。无 DSL 的物理迁移由已有明确源/目标引用与修改范围表达，并核对迁前、迁后和引用变化。切勿自动把目录迁移解释为层规则变更；若确实承诺更改逻辑层，先由原设计责任方明确并采纳规则。 |
| `dependency_edge` | 沿用当前“改变许可”含义。add 只有明确允许才算许可生效，remove 只有明确禁止才算许可撤销。无规则或端点未知都不能通过该项。仅增加或删除实际 import 的任务按源码、声明和构建验证，不要求用户先改变全局政策。 |
| `retire_module / responsibility_rewrite / dsl_other` | 保留现有退役、责任、授权和证据要求。未知层不得伪装退役，其他变化不因 DSL 可选而取得施工授权。 |
| 无人值守设计修订 | `design-repair-unattended.ts` 当前按“有 config”写 `architecture.json`，缺键时会写出不可解析的文本。改为确有现行 DSL 或具备原请求内启动修订的真实依据才加入候选集合。草稿创建、列出、解析、差异、复原、重试及发布共用同一存在条件。需首次启用时用有依据的完整候选，沿用授权及回退路径；取消或失败恢复原来的缺省。 |

同步 `change-unit-feature-projection.architectureImpactIssues`、`relevantArchitectureImpactDecisions`、`identity-neutral-digest`、`blueprint-discovery`、`component-blueprint-validator`、`blueprint-skill-projection`、`initial-design-delivery` 与 `init-task-executor.publishArchitectureRevision`。相关性、签入和执行共用同一决定；候选优先使用同份候选输入，无键时不回退另一份历史规则。保留对未裁决影响项的限制和返修通道。

### 6.3 平台边界

[公共 AST 入口](../../harness/scripts/utils/ast-analyzer.ts#L1) 当前直接转发鸿蒙，`compile.ts` 会同时跑公共和宿主检查。将语言相关的分析、导入解析、模块出口、同层与跨层实际引用提取交现有 Profile coding host，公共层保留与语言无关的规则判定与汇总。一个检查只执行一次。检查实际 import 时先解析包身份再查逻辑层，不能只看路径首段。`dag` 的单边可用不证明整图无环，只有取得适用图并完成判定才宣称无环。同步检查 `correction-commands` 的复验路径。

沿用 `profile.yaml` 的 capability、overlay、host 模块和技能资产。平台自带测试可以复用官方类型与运行器。构建、UT、真机能力按实际调用链收编，公共入口不要求 Web 实现 Hvigor 或给 Android 写 Hylyre 配置。仅由鸿蒙 host 使用的私有函数名不因名称统一而重写。平台专有依赖优先使用已有 Harness 依赖和工程工具链；新增第三方依赖须在消费者仅安装 `framework/harness` 依赖的条件下实证可运行，不允许依赖开发仓根 node_modules 偶然可见。

## 7. 重构 framework-init

### 7.1 输入及分工

| 时间 | 应做的事情 |
|---|---|
| 首次接入 | 从目标包的 `profiles/*/profile.yaml` 动态枚举合法目录、name、display_name、detect 和可用子型，参照现有 adapter_catalog 在 `InitTaskPlan` 输出选项。明确有效的用户指定优先，其次用工程唯一匹配。若不能唯一判定再问。读取现有工程名、平台元数据或根目录名。先确定实际要生成的团队入口，确认写入范围后执行。 |
| 普通更新 | 保留有效 Profile、子型、架构、项目客户端清单、自定义路径及既有资料。先算差量，完全相同的不写。只问真实冲突或超出原授权的改变。可明确增减客户端；不从本机已安装客户端推断要删团队入口。 |
| 团队成员拉取 | 沿用现有个人 setup，准备当前本地依赖和客户端，个人字段写 `framework.local.json`。不改团队配置或刷新团队入口。DevEco 只对实际要求的平台和能力探测。 |
| 首次依赖具体能力 | 按既有 `phase-personal-prerequisites`、`personal-setup-gate` 和平台实际需要处理 Product、编译工具、设备。多 Product 未获确认时沿用专用确认和写入口，不绕开双写核实。纯个人操作不顺带改团队默认 Product，涉及项目写入另核权限。 |
| 后续使用工程知识 | 新工程只建必要目录及最小骨架，已有资料默认保留。架构文档、模块卡、术语、业务知识按实际任务补。`project_scale`、`phases_disabled` 沿用已有明确值，不能因初始目录为空自动降级或关阶段。 |

### 7.2 收编现有流程

- [framework-init](../../skills/project/framework-init/SKILL.md)、registry、交互指引、扫描提示和所有客户端模板一起修改。取消固定两个 Profile、按三层五层预设强制选择、逐层矩阵、常规 CREATE 降级问答、每轮模式和客户端重选、遇自定义目录一律停机手改等约束。保留主动要求的预览、逐项控制与新增规则确认。同步 `check-skills-confirmation-ux`、`check-skills-index-init-steps`、入口契约测试与文档。
- 继续使用 `init-readiness.mjs → probeInitTaskPlan → preflightExecute → executeInitPlan → run-log/summary`。只读探测不先写依赖。需要安装依赖时明示为授权内的写动作，只在目标 `framework/harness` 安装。不要同时让 readiness 和 S3 重装。探测、准备和执行都指向目标版本；切换目录后再运行新进程。
- 简化交互不等于不经判定使用 `--smart-auto`。当前 [drift 规则](../../harness/scripts/init-orchestrate.ts#L150) 可能优先覆盖。先比较真实差异，框架独占文件按原政策更新，混合入口只更新受管部分，保留自定义文本与 Hook。无法安全合并时给出具体文件及差异，不把浏览计划当授权。既有 JSON 解析失败进入定点修复，禁止走新建覆盖。去掉 `default_sub_variant_app` 的跨平台补写。显式 Profile 丢失、重名或解析失败均指出具体原因，不回退鸿蒙。仅既有历史项目未声明时保留有依据的兼容行为。
- `framework.config.json` 的写入继续由 builder 和已授权路径完成；项目与个人配置、未知字段和用户自定义内容保持不变。全局 catalog/glossary/docs 检查仍跑，失败不能报成功。复用现有日志提示已部署、已初始化、待处理冲突和恢复位置，避免新增状态文件。

### 7.3 目标版本部署入口

1. Bootstrap 由发行方维护，负责可信来源、当前与目标发行身份、下载和执行前的包校验。外网只约定调用目标解压目录中 `skills/project/framework-init/SKILL.md`，提供本地发布件、同批清单和目标工程。查询更新不能进入写路径。
2. 本地入口补一个不依赖 node_modules 的 `harness/scripts/init-deploy.mjs`。默认探测，显式执行才写。输入包括目标工程根、本地源路径及对应清单；源根从目标版脚本位置取得，若提供 ZIP 则核同批摘要。打印动作、来源和目标身份、拟替换目录、保留内容和冲突。校验逐文件覆盖、包内外摘要与目标真实路径，禁止未验证的内容进入执行。已落盘原地初始化不自我替换。源码树或 DevKit 不能当消费者包。
3. 整体替换前确认目标 Profile 可继续使用、在途任务已按既有边界处理，保全旧目录和受影响宿主文件。区分运行产物、换行差异与真实自改。用目标同卷暂存再切换，防止旧文件混入；旧目录占用或替换失败时保留或恢复原件。旧框架已手工更新时只做工程刷新。相同版本不同构建按清单和实际内容处理，不凭 semver 跳过。
4. 已换包但后续初始化失败时说明真实状态，修复后重入现有流程，不重复覆盖或承诺全工程原子回滚。旧 Feature/run 不续跑、不自动删除。插件由内网按选择调用原生安装入口，保留业务知识、插件开关和配置。只更新插件时无需触发 Framework 部署。

## 8. 构建、共建与升级

**官方产物**。同一干净来源按现有发布链生成 `framework-3.1.0.zip`、`framework-devkit-3.1.0.zip` 及各自同批外侧清单。两者目录根分别为 `framework/` 与 `devkit/`，复用现有构建身份、文件哈希、LF 和 ZIP 校验工具，区分产物类型。记录上游源码提交，DevKit 内部身份文件置于消费者排除范围。禁止对消费者 ZIP 追加文件后沿用旧清单。根 `scripts/release-excludes.json` 继续负责消费者排除，DevKit 从受版本管理的开发输入正向选择，不能简单反转消费者排除表。

**命令边界**。保持已有消费者接口。官方 `npm run release:all` 完成官方测试和共同构建后，在晋升前连同 DevKit 完成独立验证；`candidate:build / candidate:promote` 同步携带、核对并晋升同源的两份已验产物。开发时可独立构建验证包。下游在 `devkit/` 内沿用 `npm install`、`npm run harness:install`、`npm test` 和 `npm run release:all`，其发布入口只调用公共部分，产出内网定制 Framework 和同批清单，不递归构建 DevKit。保留 `release:pack / release:verify / release:smoke-consumer` 分步能力。复用同一 ZIP，路径按脚本所在开发树解析，实际 `source_commit` 指向内网共建提交，不能冒称上游构建。既有未改消费者包的全量证明不能覆盖新增 Profile 后的构建。

**验证工作量**。官方源码仓按规定执行完整回归。独立 DevKit 在干净 Git 目录跑一次包含下游样例的产品回归与公共打包链，验证真实缺失依赖和同包可用性；不在该目录预跑相同全量。`npm test -- --profile <id>` 复用测试发现器按物理归属选中该平台单测与 fixtures，保持现有 `--filter` 语义、重复逻辑路径检测和筛选不出全量证明。已观察到 `--filter hmos-app` 只选中 37 个单测套件、零个 fixture，不能用其证明平台覆盖。

**内网第一次建仓**。上游包直接展开为 `devkit/`，新增 `devkit/profiles/web-app/`、`devkit/profiles/android-app/`。仓根分别维护 `extensions/`、`bootstrap/`、`distribution/`、`tests/` 和说明。开发树名不能叫 `framework`，否则 [repo-layout](../../harness/repo-layout.ts#L69) 会识别为业务工程。内网插件按各自测试体系验证，使用实际入选的 Framework 做安装联验。消费端不在业务仓根装框架依赖。

**后续换基线**。在干净升级分支上，用内网已维护的自有 Profile ID 集合，从当前提交取出对应目录。先核对新版身份，在工程外临时展开，检查同名冲突后带回自有 Profile，整体替换 `devkit/`。旧官方删除项自然消失。内网插件、Bootstrap、文档和组合配置全在外侧，不参与替换。命中未保存工作、误改的上游文件或同名冲突时先保全和归属处理，冲突不静默覆盖。复用 Git 与已有基线记录审查差异，不建文件级合并器、升级台账或常驻服务。重装依赖、跑产品回归和代表工程后再采用。稳定线补丁只替换影响项，单改插件复用原 Framework 字节；同版本插件内容变化须按现有安装契约升号。

## 9. 验收表

所有行均以实际行为断言，路径和名称仅用于测试。样例作为开发测试输入，不能发布为官方支持的第三个平台。下列各组附在对应既有套件，功能测试使用真实调用入口，避免仅检索文档。

| 编号 | 输入与操作 | 通过条件 |
|---|---|---|
| A1 | 无官方计划、无 OpenSpec、无上级依赖的临时下游 Git 仓 | 共同测试、构建、校验可执行；官方仓仍发现所有官方专用测试。刻意破坏一个共同用例会真实失败。 |
| B1 | `Pay` 位于 `entry` 或 `packages/checkout`，入口在 `src/index.ets`，逻辑层缺省或为 `domain` | 构建、模块解析、组件、施工与只读查询命中同一个真实根，无重复套层。 |
| B2 | 平铺 `src/feature/index.ts`、根单文件、同名包、嵌套包、外部链接、移除或重命名模块 | 正常文件可定位；歧义不扩权，外部链接不越界，删除和改名可观察。 |
| C1 | 原文只允许 Pay，兄弟包影响构建；另测仅验证、UT、跨 CU、原请求未限目录 | 保留原授权和各阶段归属，兄弟包不获写权。相关输入变化令旧证据失效，生成日志不触发多余重验。 |
| C2 | 真实入口新建无 DSL 需求，在普通、单元组合和返修中切换 | author 可处理获准源，verifier 不能改产品。只改层名不能取得新路径授权，原字节未变的历史行为保持。 |
| D1 | 无架构、显式旧五层、层名与路径不同、循环、规则缺失和无检测器 | 无 DSL 可使用并如实显示检查范围；有效约束继续拦住真实违规；坏规则不可静默跳过。 |
| D2 | 目录、术语和组件按真实模块引用，构造错误 owner、错误 entry、重复模块、未知端点 | 无层正常，其他错误仍由原责任点报出。add/remove 不会因未知端点或无 DSL 被假判通过。 |
| D3 | 无架构的设计修订、显式规则修订、失败重试及复原 | 不生成非法草稿；未授权变更不写，已授权修订能回放并重验。原缺省可恢复。 |
| E1 | 新增测试 Profile 只改其目录；首次接入并原样再执行 | 可选到新增平台，实际调用它的编译及 UT 样例；不出现鸿蒙五层、DevEco、无关 Product 和自动 app 子型，不重复改项目文件。 |
| E2 | 已配置多客户端、个人设置、宿主自定义入口、旧 DSL、扩展和自定义资料 | 普通更新沿用有效值，不重复逐项提问；改动冲突先保留。新成员拉取后只准备本地环境。 |
| F1 | 无旧目录、已装外网原件、同号异件、原地刷新、被占用、校验失败、中断续办 | 新装和更新走目标版本；身份正确，旧文件不残留，失败保全可恢复，未完成不报成功。 |
| G1 | 两次 DevKit 输入有新增、删除和冲突，内网自有 Profile 与插件已存在 | 旧官方文件移除，自有内容完整，同名冲突不覆盖；按平台筛选含 fixture，测试文件、插件和开发工具不进 Framework。 |
| G2 | 真实下游构建 ZIP → 安装 → 克隆 → 更新 → 全局检查 → 插件安装与单独升级 | 交付字节与受测字节相同，用户资料、其他插件及开关保留。单改插件无需重打 Framework。 |

## 10. 交付及核验顺序

- A 先交可隔离的公共测试与构建入口；B+C 交模块解析、授权及复验；D 交约束和消费者一致性；E+F 交接入体验；G+H 交双产物、同包验证和完整文档。每批交代实际改动、可复现反例、命令结果、未完成项，按开发仓验收要求运行根全量。窄返修只核对应问题和直接回归，避免同一来源重复全测。
- 用 [plan 校验](../../scripts/check-plan-version.mjs) 核对待办。维护相关规范、模板、Skill、测试、Profile 开发指南、README、MIGRATION、发布检查表及本版说明。示例写清官方使用、下游开发、消费者接入各自的工作目录和依赖边界。文档不能提前宣称实际平台已通过。
- 开发收口与正式发布分开。用隔离开发验证包或候选满足上述技术验收；计划完成后再经官方发布门禁，避免未完计划要求自己提前正式发布。正式交付按[既有发布清单](../../docs/operations/release-checklist.md)完成新候选全量、同包 smoke、适用消费者验证和正式晋升。已发布声明须指向本次获准两件及其清单。
- 公共能力须在 3.1.0 的真实测试套件和独立下游样例上通过。内网真实 Web、Android、需求系统和 Git 分发由现场使用同样的首装、升级、同号接管和插件场景核验，逐项说明已验范围。外网不读取内网个人仓、不替内网签署实测结论，不以缺少内网资料为由搁置公共实现。
