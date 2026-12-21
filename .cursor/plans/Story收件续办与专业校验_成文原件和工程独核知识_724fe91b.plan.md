---
name: Story 收件续办与专业校验、成文原件和工程独核知识
version: 3.1.0
overview: >-
  在现有原请求交付链中，让已获准的成文原件进入同版稿件依据，首稿未通过收件时将具体问题交还实际作者，
  按项目显式采用的同方规则检查最后一版；设计与工程独立方从宿主有效选择取得适用知识入口，
  在相关输入变化时重核实际结论，保留原工程范围、授权、独立性及在途恢复。
todos:
  - id: m3-publication-originals
    content: M3 复用真实消息路径角色与现有取材签发，补齐正式成文原件、分用途身份和前门恢复。
    status: completed
  - id: m3-consumption
    content: M3 接通作者、审读、只读工具、普通链接与同版完成，核本地图片和外部出版原件变化、工程隔离及外写边界，同步本批示例、协议和文档。
    status: completed
  - id: m1-native-receive
    content: M1 首次收件识别可改差距，保留原调用和实物，续接或重建、回放、原反馈合并、证据订正与无进展恢复。
    status: completed
  - id: m1-final-validation
    content: M1 接通默认关闭的同方专业校验、实际末版作用范围、结果处理和复验，覆盖直接及 Goal 完成读口与外写恢复，同步本批示例、协议和文档。
    status: completed
  - id: m4-independent-knowledge
    content: M4 按宿主有效选择为设计对照、质询、工程独核签发必要知识索引，接通真实读权及其相关性、在途和变化后的完成判定，同步示例、协议和文档。
    status: completed
  - id: maison-acceptance
    content: 核本轮联验矩阵、原请求 1–4 与 M2 直接回归，完成 Maison 全量、同 ZIP 校验及 consumer lifecycle smoke，交接新候选和证据。
    status: completed
  - id: paired-acceptance
    content: 取得同候选及配套版本的企业适用范围、弱模型实际纠错、工程独核和适用平台联验回交，按发布口径核 golden 和未验范围。
    status: in_progress
---

# Story 收件续办与专业校验、成文原件和工程独核知识

## 1. 范围、责任和交付条件

以 DevOps《1221-1 给 Maison 作者的 DevOps 接入问题与能力请求》及[分支交付范围](../goals/Extension_3.1.0_交付范围与演进边界.md)、[现状与联验依据](../verification/Extension_3.1.0_现状与联验依据.md)为准，承接 `Br_release_3.1.0` 当前代码 `04a4e410`。原请求 1–4 的机制继续回归，第 5 项由 DevOps 在交付的主会话办理。保留 `8961d130` 已验证的 DSH 受管配置兼容及 `91c40cd2` 候选已取得的联验事实。按 M3 → M1 → M4 实施和验收，仍用 3.1.0，插件采用本版新契约。[现行 Story 计划](Story扩展原请求交付与专业成果闭环_3f8a6c21.plan.md)的权责、书写和归档约定继续适用。本轮范围限本版新请求，主干探索架构与 3.2.0 RSI 验收单独办理。

| 真实场景与收益 | Maison 职责 | 项目、插件及独立方职责 |
|---|---|---|
| M3 本地同名参考图更新、外部大 Word 仅供读稿；使正式作者和审读同看实际来源，避免陈旧签收或无关工程缺证 | 核真实指认、取材来源、角色和物理文件摘要，签发实际可读路径，按用途使结论失效 | 项目批准来源，提供方区分工程材料与出版原件，作者和审读按实际内容核对 |
| M1 首稿断链、终稿缺少正式适用编号；在授权内自动把事实交给能修的人，并核实际改好 | 原生收件、正式动作、真实身份和反馈续办、末版签收、外写读回 | 作者自己修正或质疑事实。提供方说明规则及专业检查范围。独立方判业务含义，原责任方据原件订正真实要求 |
| M4 免稿时作者漏登实际适用知识；让工程独立方自行取得可靠原件、核结果 | 从 loader 有效选择签发角色范围内的只读索引，维护相关结论的当前适用性 | 项目管理选择和原件。独立方决定适用性、调查和实际影响，保留独立用户预期 |

本轮新增机制限出版专属来源字段、收件发现的必要记录、一个正式 Story action 和工程独核输入。无新平台通用工具、流程收尾回调、缓存排除、旧包兼容、全角色注册表或独立状态机。已有直接入口、Goal、父子 CU、取消/截止、在途动作、原授权和真实交付继续使用。同 zip 的 Maison 能力验证与企业端实际采用及模型实证各自记录，候选的晋升沿既有发布门禁。

## 2. M3 · 成文只读原件与同版依据

### 2.1 来源的取得、角色与存储

本地路径从 [automatic-request.ts](../../harness/scripts/utils/automatic-request.ts) 实际核实的当前原请求用户消息及有效补充裁决取得，复用 [request-intake.ts](../../harness/scripts/utils/request-intake.ts) `namedRequestPaths` 的 source/excluded/mentioned 和写入限定，并沿 `resolveRequirementReferenceImages` 现有工程参考图判定与实际点名路径集合取交集，收窄为真实消息中的具体项目内参考图。`source` 和实际被工程识别为参考图的 `mentioned` 均可纳入。例如“参考图：doc/req/a.png”“布局参见 doc/req/a.png”“像素级还原 doc/req/a.png”必须取得同一出版来源，即使现有路径角色为 `mentioned`，用户无需换种说法。结合现有路径角色、真实目标和有效裁决排除输出/修改目标、禁用、随口提及且非实际参考依据、个人/凭据材料、越权路径及未被点名的同级图片；不另建自然语言关键词判定器，不重写工程旁图发现规则。已签正式来源沿原路径，图片类型仅用于识别实际参考图。文件级收窄，拒绝不符合既有物理路径契约的输入，不通过目录递归赋权。仅 `mentioned` 且首次未找到、无明确依据证明是必需参考的文件提示缺口即可；明确作为必需参考的原件或已经受理的参考图之后丢失、不可读或与有效裁决抵触，必须保留义务并报告具体原件及续办条件。沿现有 `publication.json` 的来源身份保存已受理事实，换版不得静默删减来源后宣称完成。

外部来源采用 [design-source-acquisition.ts](../../harness/scripts/utils/design-source-acquisition.ts) 现有 `component-design.before_source_binding@1` action，在返回的 `material_sources` 之外接收可选 `publication_sources`（项目相对路径数组）；由宿主在同一取材批次目录实际核普通文件、正式角色、路径及 SHA-256。无论文件后缀及大小，专供成文的原件都按显式字段办理。正式需求来源（含 materialization 条目）、工程 `material_sources`、出版专属原件各保留角色。重复路径只出现一次于所属角色，冲突的双重声明说明具体问题。企业固定阅读件可作为正式需求输入，原 Word 作为出版原件。举例（`${material_dir}` 为动作入参中的真实批次目录；脚本先依法落盘）：

```js
return {
  status: 'success', materialization: `${material_dir}/materialization.json`,
  material_sources: [`${material_dir}/reference.png`],
  publication_sources: [`${material_dir}/enterprise-original.docx`],
};
```

`ExternalDesignSource` 在原 request 的 `external_source` 中将取材动作交回的 `publication_sources: string[]` 规范化保存为 `publication_sources?: {path:string, sha256:string}[]`（摘要由宿主实际读取计算，非插件自报，稳定顺序、去重）。延续现有 `materialization_sha256` 对清单与工程材料的含义，新增字段不得改变工程用途 fingerprint。出版文件与受理它们的真实取材批次身份一并保存，若后续单独更新到新批次，增加必要的 `publication_batch`（本批物化清单路径和实际摘要），同属原 provider/locator/request；`verifyExternalDesignSource` 复用现有批次定位、授权及原件哈希查验，按消费用途核实工程或出版身份。`PreparedDesignRequest` 以 `publicationSourceRefs`/该记录派生本单实际出版来源列表，明确区分已签外部原件与本地用户参考。不得让可变 request 自行登记一个无实际取材证明的目录或路径而成为可信来源。

外部正式源失效仍由原取材入口办理，普通查询只读取已受理批次并报告变化。仅出版原件失效时，保持工程 `originGap` 原语义，由出版读口独立报告来源缺口。原 Goal 在 `readInitialDesignSource` 后的当前取材准备入口（`goal-phase-runtime.ts`）除工程 `originGap` 外，还应在确认本单已有有效出版义务且出版批次失效时调用原 `prepareDesignRequestWithSource`，恢复来源后刷新本单准备及后续出版依据；可用已受理的决定确定重取条件，不能因缺出版原件擦掉已知义务。直接 `--prepare-source`（`check-component-blueprint.ts`/`design-delivery-entry.ts`）的同源主动办理同样触发。`automatic-request.ts` 的同一指认提前返回及 `acquireExternalDesignSource` 的已受理旧批返回，在上述已授权重取路径都先核出版身份。已进入 Goal 则仍由原 Goal 协调器取材，不另起直接调用。普通查询、免稿工程无需发这一额外动作；仅取件如实交代实际取材缺口；重取未成功使相关出版待续办，保留仍可信的工程来源和结果。

重取沿原 provider、单号、授权、截止与取材锁，现有 action 建新 `batch-*` 后整批校验。仅出版变化的判断在新旧工程原件均已验证基础上进行，比较同批内相对来源定位/片段、正式工程条目的全部业务身份（含来源修订、项 ID、角色、权威关系及实际摘要）及工程材料的实际内容和用途，去除每轮必然变化的批次路径前缀及纯观察/取材时间。若真实工程内容、来源身份及角色等均相同且旧工程原件仍有效，保留 `materialization`、`materialization_sha256`、工程 `material_sources`、正式项定位和相关 intake 判断的原受理批次，只在同一 `external_source` 更新本次真实新出版批次的来源身份和 `publication_sources`。取材待结果或失败期间也保留该旧工程受理记录。如此旧工程独立预期、设计绑定、施工判词及其有效实跑仍适用。任一实际工程内容、来源修订、正式关系或用途有变化，或旧工程原件无法验证，按原有正式来源重绑、替换条目和相应复验路径办理。不得将未由本次真实取材签入的新字节自动作为已受理原件。复用原 request 和原子持久化、原取材协议，不另建并行取材流程。

### 2.2 真正的消费、局部换版及链接

[design-publication.ts](../../harness/scripts/utils/design-publication.ts) `publicationBasis` 将正式成文来源按路径和实际摘要纳入 `basis` 及 `sources`，同版规则决策若实际消费该来源亦核其身份。复用这些文件级路径为作者和独立审读编制正式输入、实际只读签发与不可变输入快照，供 `story.local_tool@1` 的 `read_paths`（含 DSH 实际 `story_tool` 权限），并供 M1 的正式 action。`reviewGuard` 将已获准原图纳入与其摘要绑定的 `imageInputs`，沿 direct 和 Goal 的实际运输消费。`readPublicationCompletion`、`currentBasis`、收件/审读回前后以及首次/新版外写前用相同来源计算。区分稳定原生用户文字的自动准备与实际文件原件缺失，不能让 `preparePublicationOriginal` 尝试重造二进制原件。Word 等较大原件由 DevOps 提供本地原件及可核对应版本的固定阅读件，供获准读者使用。真实工具能打开、模型能理解和业务已满足分别核实；缺少必要读取能力时按原审读 `missing_evidence` 处理。无需为此扩展独立 DSH 工具权限、引入 Office 解析/自动化或扩大目录权限。

- [story-publication-artifacts.ts](../../harness/scripts/utils/story-publication-artifacts.ts) 原生收件沿正式来源的普通 Markdown 链接校验。例如 `AR/story.md` 可链接到实际相对的 `../references/enterprise-original.docx`（取相对正文的真实路径）。核物理原件与本次授权、路径关系和当前摘要。普通链接只读，不成为正文交付资源、编辑源或应传附件。若直接内嵌 `![图](...)`，仍须用已有正式资源范围及编辑关系。必要时由作者按授权复制实际字节到已声明输出，归档桥仍按正文与实际应传集合、平台读回核验；原件不会自动进上传集合。
- [independent-request-observations.ts](../../harness/scripts/utils/independent-request-observations.ts)、`design-extension-preparation.ts`、`check-component-blueprint.ts`、`design-delivery-entry.ts` 和 Goal 的原始工程输入继续使用工程来源投影。出版专属材料不加入 `requirement_sources`、`current_scope_items`、工程 `material_sources`、正式验收编号、盲预期或工程文本缺失集合。对仅出版图片，既有旁图自动扫描也不能把它升为工程来源（如用户另有明确的工程要求，沿其正式来源办理）。对同时确属用户工程参考图者，已有工程判据和图证据继续按实际工程作用范围核验。不得删减原有合法用户证据。
- 同文件名图/Word 临时缺失或替换后，本地完成读口立即拒用旧出版结论；核同版新来源后按原请求继续，必要时重写/重审。仅出版原件变化，保留不依赖该原件且仍有效的独立工程预期、实际工程检查和产品结果。规则、已签成文稿与审读分别按实际输入重核。未变应传集合与已读回远端相符时继续复用回执；处于未知写入状态先用原授权对账。

## 3. M1 · 首次收件续办与正式专业终稿检查

### 3.1 收件产生处的差距、反馈与续办

目标和 15 个反例以[范围 §2.7](../goals/Extension_3.1.0_交付范围与演进边界.md#story-correction)、[联验 §2.4](../verification/Extension_3.1.0_现状与联验依据.md#story-correction-check)为准。`collectStoryDraft` 在实际检查位置以结构化 finding（`problem`、`evidence`、`close_condition` 及少量机器分类/位置）描述缺/空正文、实际断链、声明内缺资源、编辑关系缺失等作者能够修正的差距。缺件证据可以是原始引用或实际声明。域外误引用若可由作者改稿解决，只传引用事实和已有写域；身份冲突、实际越权、路径重定向、不可读或输入不稳定依原恢复或权限边界办理。声明配置错误由提供方处理，不将故障文案转成稿件反例。

协调器收到真实作者 ready 后核写窗、`publicationInvocationEvidence`、实际交回后的必要文件、当次签发范围与当前依据，再采认机器发现。原生收件不通过时不保存无效新 draft，保留已有稿及资源；既有有效稿只有仍覆盖当前实物时可作为该版证据。复用 `publication.json`、原子保存和当前锁，在其中保留一条当前机器纠错记录（可为现有 feedback 的附项），绑定实际作者调用、作品与依据身份、由协调器认定的发现来源（collector/validator）、具体问题/关闭条件及已处理机会。发现沿现有 `PublicationFinding`（`kind: counterexample | missing_evidence`、`problem: string`、`evidence: string[]`、`close_condition: string`）结构，只有可改的 `counterexample` 交作者修稿。此前独立反例和有效 owner 答复与当前机器差距一并送给作者，对应来源的关闭依据各自有效；补齐图或通过专业脚本不会自动关闭图义反例。

`design-publication.ts`、`direct-design-publication.ts`、`goal-phase-runtime.ts` 沿当前原请求的真实角色继续。恢复优先用实际 author invocation（包括尚无 draft 的首稿失败），核会话、授权、模型与当前调用材料。已收件但尚未保存反馈时，`reusablePublicationHandback` 允许按已验证的 ready 交回复现结构化失败；现有前后快照、相关文件后像、可信 handback 和实际 ready 自报关系均须相符。原调用不可恢复时按既有条件重建同角色，将问题、有效原件、前次独审与有据答复随实际新指令交付。作者可修稿、补件、自查或提出具体来源异议，原 N1 `needs_owner`/`--publication-response` 仍用于正式设计、工程或规则的有据订正。原 Goal 不另开直接作者。取消、硬截止、批准与身份不变。

先保存问题并送达，一次实际处理机会后才判断无进展；稳定差距、实际稿件/交回关系、正式依据及有效答复事实相同且无在途结果时，沿原 `no_progress_guard` 暂停并返回具体恢复条件。使用 `partialPublicationScope`/实际 draft 所能提供的身份，排除新 invocation ID、无关缓存或 scratch 等无关变化。重复查询和无变化续办不空派；有效的新稿、正式来源或责任方订正允许沿原任务继续，无固定返修次数。

### 3.2 正式入口、采用方式与示例

新增专用 `story.validate@1`（action、hook_script `.mjs`、项目级、无 phase），默认关闭，清单拒绝 `enabled_by_default: true`。使用 `extension-loader.ts`、`extension-lifecycle.ts`、`design-extension-action.ts` 现有加载、选择、执行和实际身份核验链，沿规则或外部来源选择的同一 Story 提供方取唯一显式采用的 validator；用户直接要求本地稿而无前述提供方时，沿本单已选写作知识的提供方。多个采用项说明冲突，包可自行聚合。未采用、其它包、仅取材或免稿均不增加调用或签收条件。安装新绑定时保持既有用户选择。已采用的本单正式要求先保存实际采用身份与规则依据，暂不可用或中途停用不能静默解除已知义务；真实有权修改本单采用规则时，按现行决定途径更新。

```yaml
story-validation:
  at: story.validate@1
  kind: action
  ref: scripts/validate-story.mjs
  enabled_by_default: false
  validation_inputs: [rules/checks.md]
```

在同包正式选择已有的前提下，正常 `extension enable design-story-example story-validation` 对该绑定作显式选择。只读动作的目的为协调器正式检验当前真实对象；作者可以共用检查库并沿 `story.local_tool@1` 自由试查。作者漏调自查不成为失败理由。为使同入口脚本依赖文件改文时旧判词也能失效，专用可选 `validation_inputs: string[]` 只用于该时点，列出实际影响判定的包根相对规则/共享实现等确切文件（沿现有物理资源和包管理检查，无目录、通配或项目外路径）。提供方可以使用自包含脚本；有适用的既有规则来源仍沿 `rule_refs`。由宿主实际解析并绑定路径/摘要。提供方负责声明全部影响该检查的包内文件及业务规则，若其检查依赖无法按此契约核当前依据，不可签复用成功。只读检查仅处理签发的正式稿、原件与版本，不引入新的外部动态取材。由 Maison 核真实版本、范围、顺序和动作结果，项目提供方负责专业语义。在原生收件与身份验证之后、独审或正式签收之前调用；已有有效 draft 的恢复入口同样先核其当前专业状态。

动作输入沿现有 runner 的 JSON 参数，不再由作者声明适用资料。以下字段为本版拟定的明确契约（路径为宿主相对路径，摘要为完整 SHA-256；`S` 代表实际 64 位摘要，示例以短设计为例）：

```js
const input = {
  project_root, plugin_id, request_file, // 由协调器签发
  basis, // 当前 PublicationBasis，含实际 kind、sha256、设计身份
  scope_sha256, // 本次专业检查输入的实际身份
  rule_refs: [{path: 'doc/extensions/design-story-example/rules/story-policy.md', sha256: S}],
  validation_inputs: [{path: 'doc/extensions/design-story-example/rules/checks.md', sha256: S}],
  sources: [{path: 'doc/req/payment.png', sha256: S}],
  acceptance: {kind: 'bound', ids: ['AC-1', 'AC-3']},
  document: {path: 'doc/features/demo/AR/story.md', sha256: S},
  resources: [{path: 'doc/features/demo/AR/figures/payment.svg', sha256: S}],
  editor_sources, // 沿真实 StoryDraft 关系，连同实际编辑源文件摘要
}
```

微型无蓝图为 `acceptance: {kind:'none', ids:[]}`，短蓝图沿原 request 已正式绑定的适用编号 (AC-1/3 可为全集的子集)。完整设计或外部单据若现行 Maison 没有独立绑定验收集合，传正式蓝图、当前 `current_scope_items`、实际规则出处并明确 `acceptance.kind:'from_sources'`，由提供方按采用规则核适用范围及理由。无法取得应有依据的状态有别于确无适用项。任何 `ids:[]` 都不能自行推出没有正式义务。资源及编辑关系从现有 draft 投影，含必要查看入口，来源集合与 §2.2 同一处生成。

正式动作的 `status` 沿现有 runner 表达执行是否交回有效结果。成功交回还须带实际受验范围和业务判定，例如：

```js
// 在脚本实际检查后返回；末版缺 AC-3，输出引用均来自当前输入
return { status: 'success', scope_sha256,
  validation: { status: 'findings', applicable_acceptance_ids: ['AC-1', 'AC-3'],
    checked: ['acceptance-number-coverage'], evidence_refs: [rule_refs[0].path, document.path], findings: [
    {kind:'counterexample', problem:'末版正文缺正式 AC-3', evidence: [document.path, rule_refs[0].path],
     close_condition:'正式正文实际覆盖本次适用 AC-3'} ] } };
```

同一 action 可以交回 `validation.status:'pass'`、实际 `checked: string[]`（执行或核实的专业检查项 ID）、`applicable_acceptance_ids: string[]`（`bound` 时与给定集合一致，`none` 时为空，`from_sources` 时须有实际确定范围的依据说明）、`evidence_refs: string[]`（核真实已签原件的路径或可核位置）和空 `findings`。若确无适用检查项，成功结果允许 `checked:[]`，但须给出非空 `no_applicable_reason` 和 `evidence_refs`，例 `validation:{status:'pass', checked:[], applicable_acceptance_ids:[], no_applicable_reason:'规则只检查正式编号；本次微型请求无设计编号', evidence_refs:[request_file,rule_refs[0].path], findings:[]}`。完整/外部由规则确定编号的适用范围时附实际非空 `scope_reason`；不能把应有但缺失的编号当作无适用项。input.scope_sha256 由协调器计算，回包引用同一值，仅供关联；来源身份、实际执行和文件当前性由协调器实核。输入适用范围未确定、缺材料、故障或取消等按 runner 的等待/失败返回具体原因和解除条件，不发成稿件差距。有效专业结果必须明确实际适用范围及条件、检查或所认等效依据，指向当前受验对象；脚本启动或退出成功、空报告、作者说明不能独立作为合格证明。规则若只要求结果，正式入口按已采纳规则可接收同条件的可信同版原件，脚本运行后给实际判定。若规则明确要求某程序动作，须取得该动作对本版的实际执行结果（含身份及约定顺序），无法取得时按具体故障续办。可选自查方法可换，已见反例仍处理。规则/输入误判允许沿 N1 交有据异议给有权方订正后复核，不另建任意配置的豁免子系统。

### 3.3 只读、版本、完成和外写共用接线

`design-extension-action.ts` 更新时点与白名单，采用现有最小本地环境、脚本与绑定核验、在途管理、原 deadline/signal；正式专业检查无写域、无平台凭据及上传权限。复用 `phase-write-boundary.ts` 前后快照，显式保护所有受验实物（包括运行目录里的正式输入、正文、资源、编辑源、查看件、规则/实际依赖、选中绑定脚本、出版记录及既有回执）并按既有项目写界核实际变化。拒用检查器修改验收对象或越权后的结论，保留现场交责任方处理；不得用缓存排除隐藏写入。沿现有可信本地插件及文件级签发，事后写界核对与最小环境不构成 OS 沙箱。

在同一 `publication.json` 保存实际采用身份和正式结果作用范围、必要原件引用及作者纠错；复用 `storyReviewScope` 的已有共享实物计算，专业检查身份追加实际署名规则、适用范围、所选提供方/绑定、版本、脚本与实际会影响检查的已声明依赖身份。只在同版和同适用规则下使用该结果。检查实现变动使专业结论过期；独立结论依自己的实际审读作用范围判定。正式出版输入或资源变化时各按实际依赖复验。无法覆盖程序依赖时，正式执行优先重跑低成本检查，不维护跨请求缓存。动作运行、独审交回及正要签收或外写时重读实际受验身份与当前采用选择，拒绝旧版结果。`readPublicationCompletion` 为纯读取同口径投影，未关闭/未证的必要差距会被反映；查询不执行程序、不派作者、不写状态。无关缓存不影响真实候选身份。

归档仍沿已有 `pending` 及 `runPending`。旧写入未知时先按原授权 `recover_only` 对账。已有实际读回仅当当前应传集合相同且本地必要条件已复核才可作为本轮完整交付的一部分，绝不因专业结论变化发起无谓新写。首次或新版外写前，重新核当前实际稿、原正式来源、必要校验和审读、用户同单授权、原始远端基线/附件及读回；无外写权只办本地稿。保留原已有施工批准与原 closeout 的最终适用性检查，取消/截止及协作恢复继续有效。

## 4. M4 · 从当前宿主选择交接工程独核知识

### 4.1 一处只读投影：范围、真实状态与原件

当前独立方通常有读取普通工程文件的工具，但现有设计质询的 `questioningKnowledgeFiles` 依作者登记、工作单元在 `goal-phase-runtime.ts` 只给作者 `prepareWorkUnitExtensions`，无法保证独立方取得当前已启用原件。`knowledge-context.ts` 已有共享原生知识装配、`extensionResourceSha256` 及 phase 投影；`extension-runtime.ts` 有 `currentExtensionVerifierMaterial` 和 `issueWithExtensionVerifierMaterial`，尚未连接这些实际工程核验入口，单核旧文件摘要也无法发现启停。依[范围 §2.9](../goals/Extension_3.1.0_交付范围与演进边界.md#independent-knowledge)收编这些机制的只读部分，不把全量作者装配交给 verifier。

从 `loadInstanceExtensions` 按 `paths.extension_dir` 取得真实宿主 `manifest.yaml`、包清单、已解析的有效 `at`（含合法 override）、`phase`、`kind`、`resource`、`selected`/`enabled`、`reason` 及原件定位。候选限定为宿主已认可共同查阅的工程 `kind:knowledge`、`resource:knowledge_file`。公开协议明确这些知识文件作为工程事实、术语及规则原件可供授权内独立角色浏览；提供方应把仅供作者的写作/动作指导、私有输入从共享原件拆出。真实私密、非项目内或原角色无读权的文件不能由绑定授予额外权限。

| 核验角色与实际范围 | 交接 |
|---|---|
| 初次独立用户预期（`initial-design-expectations`） | 维持原始用户来源及明确指认的规范。宿主默认知识候选不加入这一首签，不改其用户承诺编号、原裁决与权威链 |
| 同版设计独立对照、实际设计修复质询 | `project.entry@1`、`component-design.before_discovery@1` 和当前已知相关工程阶段的 `feature.before_phase_work@1` 知识原件。已采用规则的适用性由独立方核原件和实际设计决定 |
| 单结果、CU 工程独核及原父层组合 | 上述项目/设计公共知识及本次实际施工/检查所涉工程 phase 的同类知识。按现行阶段选择与正式依赖/CU 归属限定，复用实际工程来源；免 Story 同样适用。原本无此独立核验的简单直改不平添该阶段 |

结构化只读输入段（在真实签发中由 loader 投影形成；以下为字段示意，`S` 为当前完整 SHA-256）：

```js
{
  extension_verifier_knowledge: {
    host_manifest: 'doc/extensions/manifest.yaml',
    host_status: 'usable',
    bindings: [{
      ability: 'finance-guidance', version: '2.0.0', id: 'coding-guidance',
      plugin_manifest: 'doc/extensions/finance-guidance/manifest.yaml',
      at: 'feature.before_phase_work@1', phase: 'coding',
      selected: true, enabled: true,
      path: 'doc/extensions/finance-guidance/rules.md', resource_sha256: S,
      summary: '付款恢复及错误码规则'
    }],
    // 已选但不可用的同范围条目可带 reason；停用项只供识别状态
  }
}
```

可定位项目 manifest/包 manifest、包/绑定/版本、实际路径及内容摘要；原清单摘要可随现有过程证据追溯。停用只显示相关标识和状态或让独立方从实际清单查证；已选但不可用显示原诊断，不能伪称未选。无插件的有效空集合有别于不可读清单，两者都不能假称实际查阅了不存在的知识。知识不相关或可选时不使整个任务停住；实际依赖必需而无法取得时沿原 `missing_evidence` 或待恢复条件办理。

沿现有只读工具实开项目内普通非敏感文件（含自定义 extension 目录），送指针及摘要，检查现有实际读权与原件字节。复用 `managed-read-scope.cjs` 私密、opaque、路径和角色准入，现有 verifier 写界/不可变输入保护。排除 action、Skill 操作步骤、MCP usage/produces、激活/准备/清理、作者 `extension-result` 与作者私有提示或过程、草稿、日志、旧评测、Story 专用材料；不得运行这些动作或由缺失原件扩权。仅当某份实际产物已按原授权成为正式可读工程来源时走已有材料链。现有 `prepareExtensionPlugins`/`prepareDesignExtensions` 不用于这一只读交接，无新增时点或已退役 verifier hook。

### 4.2 确保实际签发、回读与续办认同一份有效知识

复用 `knowledge-context.ts` 的资源身份和 loader 解析，按角色/阶段范围重算有效知识投影。现有短互斥签发、取消/截止及管理在途保护继续适用（`extension-author-issuance.ts`、`extension-runtime.ts`、`extension-requests.ts` 中的可共用取源/保护部分）；签发时核当前选择和实际原件，回读及复用时仍核这份投影。只在现有独立调用的签发材料留依据段并维护实际判词的适用性，无另建运行库、全局依赖图或新长锁。原件字节、包版本/有效时点、相关选择与可用情况构成真实知识身份；整份宿主/包 manifest 字节或仅无关 Story 开关、无关包/阶段、纯行动变化不参与业务适用性比较。新增、停用、同名改文、相关包换版及在途变更均需考虑。新知识的业务影响无法精确定位时，在相关角色/工程范围复核即可；具体可定位时收窄。相关选择变化不自动改变产品候选。

实施须覆盖下列实际消费和读回点（依现有相邻函数复用同一当前投影）：

| 入口 | 签发、恢复及实际读取 |
|---|---|
| [independent-request-observations.ts](../../harness/scripts/utils/independent-request-observations.ts) / `goal-phase-runtime.ts` | `independentComparisonMaterial` 与 `askIndependent` 在当前蓝图/CU/原始来源后附独立知识；`readIndependentDesignComparison`、当前 design-only、`readInitialDesignDeliveryFromRead` 等完成判定核当前依据。旧对照仍返回其有效历史事实、已采信用户订正及归属，并明确其知识依据是否当前；实际对照重跑条件纳入当前知识投影变化，沿原 `initial-design-comparison` 复核设计。保留原首签用户预期，不把历史 `initial-design-questioning` 设为新需求前置 |
| [design-repair-unattended.ts](../../harness/scripts/utils/design-repair-unattended.ts) / `blueprint-questioning.ts` | `questioningPrompt`、实际 `guarded` 质询请求及 snapshot 保护当前可读原件。`reusableDesignQuestioning`、`assessDesignQuestioning`、`questioningDependencyChanges` 的实际复用核独立签发依据，包含漏登及已停用项的变化。沿原 mandatory/current 质询范围及 `publishedQuestioningRef` 等真实事件闭环重核，保留仍有效的独立原件、质询退回链及真实关闭条件 |
| [work-unit-construction.ts](../../harness/scripts/utils/work-unit-construction.ts) / `goal-phase-runtime.ts` | `CONSTRUCTION_VERIFIER` 的选证、终验、补证及回放都签入当前知识投影，保护确切原件，优先把它并入已有最后一个 verifier `Material` 段以保持真实读取位置。旧 `calls`/`matchedVerifier`、`current.completionEligible` 复用核当前知识。已有选证或工具实跑按自身输入、当前产品及真实性判断是否复用 |
| [work-unit-completion.ts](../../harness/scripts/utils/work-unit-completion.ts) / parent、CU、组合 | `readWorkUnitJudgments`、`resolveWorkUnitCriteria`、`readActualResults` 及通读结果核当前知识，读取的旧通过/关闭不得替当前结论；用户订正仍按用户事实归属。共享 `readWorkUnitCompletion`、`readWorkUnitConstructionEvidence`、`observeChangeUnitCompletion`、`deriveChangeUnitReadySet`、`readInitialDesignCompletionDisposition`、`continueInitialDesignConstruction` 及 monitor/assess 路径消费当前有效结果。若旧 child 或父层组合依据变化，沿原属 child run 或组合重核，已有 parent closure 不能掩盖缺口，不重拆 CU |

设计对照指令优先要求将知识证实的实际差距挂到受影响的既有用户承诺编号。确无该编号而发现已启用工程规则的具体设计差距时，在同一对照反馈中单列 `knowledge_findings`，每项给出 `knowledge_ref: {path:string, sha256:string}`（本次已签发的原件路径及其摘要）、`design_ref`（设计定位）、`difference`、`close_condition`。沿现有独立回读校验实际签发身份和原字段格式，拒绝引用未签发路径、摘要不符或未提供具体差距的内容；可核原件指向本次独立知识，不能靠作者登记。该项不参与用户编号、ownership、corrections 的推导，不新增独立否决权。纯设计及普通设计在 `initialDesignAuthorInstruction` 的实际材料/`initial-design-author` 反馈中送达当前独立发现，复用 `goal-phase-runtime.ts` 已有 `comparison_invoke_id`、实际作者交回及一次处理机会判断，使无编号发现也能进入原作者的下一次指令；作者处理实际缺陷或随原件交回有据异议，沿现有设计实际检查及权责处理，不因仅无承诺编号丢弃真实问题。无需新增历史质询阶段或为此请求施工通读。

在途签发和交回之间发生相关变化，保留当次原件，当前签收用新版本复核。管理占用、短锁、原 owner fence 和当前截止取消沿已有机制。只读状态查询按实时投影报告未完成/已不适用，实际续办才派发；已封存的历史交付留原事实，用户新需求边界照常。已有独立用户要求与真实反例不会因宿主停用知识而消失。关联知识变化可以使原通过及缺陷关闭需要重核，但不能全滤旧调用而丢事实。使用现有 findings/质询/编号判词或工程通读 defects，核实际差距、关闭条件并交责任方。独立方可说明不适用；知识索引与用户需求是不同来源，不机械转成新增用户承诺。继续用 `readCandidate` 的真实产品身份、已验证测试、实际 UT/设备及工具产物；只在有效知识确实改变待验条件或需要新事实时重跑。无关变化及无插件路径不新增检查调用或门禁。

## 5. 按批验证、公开契约与交付

### 5.1 最小反例矩阵

编号以[联验依据](../verification/Extension_3.1.0_现状与联验依据.md) §2.4–2.6 为真源。优先沿既有 `design-publication`、`direct-story-publication`、`design-extension-action`、`request-intake`、`knowledge-context`、`extension-loader/lifecycle/management`、`goal-extension-author-inputs`、`initial-design-repair`、`design-authority-repair-daily`、`work-unit-completion` / `work-unit-owner-verification` 的真实入口及 fixture。核业务结果、完整实际原件、签发材料、实际角色交回和真实完成读取，脚本退出码、静态类型或提示包含字符串单独不能证明交付成立。

| 本批 | 需实际构造的对照及验收证据 |
|---|---|
| M3-01–03 | “参考图：doc/req/a.png”“布局参见 doc/req/a.png”“像素级还原 doc/req/a.png”三种真实表达均绑定。另对照同级未点名图、非依据提及、排除及输出/修改目标、私密、越界、仅提及且首次找不到、受理后丢失。直接微型、正式设计及 Goal 的实际走法有区分力；验证作者、读者、受限工具与快照真实取得同一 a.png，未签 b.png 不能作工具输入。换 a 的实际字节旧 Story 完成/独审/后续专业校验不适用，换不相关 b 无此影响 |
| M3-04–05 | 经真实取材动作交 >256 KiB 的可打开 Word、固定阅读件及明确出版专属图片，另有适用工程来源。实际原件可普通链接、身份准确，工程独立 `RequestSource` 无 Word 缺件/专属旁图；如明确 Word 为工程材料则保留原上限。Goal 删除 Word 后实际续办触发取材、直接 `--prepare-source` 同源重取实际执行；若只换 Word 而新旧已核工程内容/身份/角色一致，工程批次路径仍不变、已有盲预期调用、设计及施工判词、适用 UT 和真机原件复用。若需求文字同时变化、工程角色不同或旧工程原件不可用，则真重绑并复核；提供方交回越出本批次的文件拒收。纯查询及免稿对照无额外取材 |
| M3-06 | 本地普通链接、内嵌仍须按正式资源、编辑源关系和声明、应传子集的正反例。脚本或作者越界改原件拒签，无授权零上传；已读回且应传集合相同复用旧结果，需新版外写核授权及真实附件/引用读回 |
| M1-01–03、12、15 | 首稿断链、缺编辑关系、无实际有效 draft、原生交回已落盘但机器反馈未保存时恢复；直接及 Goal 验真实第二次作者输入含具体依据/关闭条件、身份匹配、原件保留和修好收件。不可恢复时同角色重建实际上下文。已送达后原问题无进展暂停，新实物/事实可续，无额外空派；实际越界或身份异常不发修稿 |
| M1-04–08、13 | 采用样例脚本，作者漏调自查/自查后删正式 AC-3，最后一版专业程序真正读取并报差距，修好后复验；正确稿误规则走 N1 有据订正。真实短设计部分编号、无编号微型、依据未给齐；明确结果型规则及指定动作必做。脚本错误、超时/取消、改稿或改保护来源时拒用其结果。无插件、停用/未选、其他包、免稿、仅取材均无正式校验，已采用义务不能静默消失 |
| M1-09–11、14–15 | 检查通过仍有独立图义反例，返修中再犯收件/专业错误时旧反例需继续送达并关闭。仅换必要图/原件、规则/脚本/共享依赖、运行中换稿分别核旧结果；无关变化和查询不派发。纯本地无外写，已有 pending 未知优先原对账，应传集合不变无重复写，有权新版外写核当前全部适用状态；Direct 与已有 Goal 的交付恢复分别走正常调用 |
| M4-01–02 | 免稿、已启用规则“失败可重试且保留错误码 E1”，有意漏登记。真实设计对照、实际修复质询、单结果/CU 施工核验实收当前公共原件、版本及定位，独立方能按原承诺指出具体后果。纯设计任务中独立方发现 E1 没有保留且无用户承诺编号时，下一次实际作者输入仍含已签知识路径、具体差距及关闭条件，核作者有一次有效处理机会；对照未签路径拒收、规则不适用且正确的样本无发现、现有编号/归属/订正不变。原件不变时只停用该项或包、已选却不可用并对照，核新旧状态、关闭条件与授权 |
| M4-03–05 | 相关知识新增、同名换文、改选/版本、在途变更、相关缺件，实际完成及历史 CU/父层组合读口不能复用旧判词；沿原请求复核且仍可复用有效工程原件、用户订正与真实反例。对照无插件、无关开关、不同阶段、纯动作和私有作者材料，不增加实跑、动作、读写权或启动独立首签；不适用知识的正确样本不得被机器定为新增承诺 |

原请求 1–4 回归（显式成文规则、微型规模保持、同版独立审读、按需编辑源/资源与应传集合及原归档恢复），以及既有 M2 启动与真实工具白名单、原取消/截止、多角色身份、平台写权、升级选择、无插件工程路径均沿现有受验正常入口核直接回归。第 5 项不新增框架调度或回调。

### 5.2 同步公开契约、官方样例及 CLI

每批随能力同步维护 `specs/instance-extension-manifest.schema.yaml`、`specs/lifecycle-hooks-schema.yaml`（M1 action 的允许类型、默认关闭、资源与专有验证依赖）、`docs/evolution/extension-protocol-v1.md`、适用公开操作文档、`openspec/specs/instance-extension-management/spec.md` 及现有相关规格，核相应执行入口。沿 `scripts/generate-extension-protocol.mjs` 生成相应协议段及其单测，避免手改生成段造成不一致。M3 说明取材的两个用途与重取/同版链接，M1 给显式选用、实际输入输出、无适用项与续办示例，M4 给共享工程知识/provider 拆分及只读角色范围。无需新通用 Schema 或旧契约并行分支。

`extensions/design-story-example/` 官方实例样例在本轮按实际配套契约提升其自身版本；取材动作交真实同批出版原件及固定阅读件，提供可独立使用的最低成本确定性 validator、单独的正式入口及清晰规则，作者自查可共用检查实现。专业反例一项足以说明检查末版收益，例如覆盖当前正式验收编号，同时保持图义由独立方核验。补实际工程公共知识的小样例或已存在工程知识样例，与 Story 专用知识分清。独立实例扩展沿既有分发路径提供。clean install 默认仍由原选项决定，新的 validator 即使包已安装、整包启用也保持关闭；有权人通过实际 `extension enable <插件ID> <绑定ID>` 明确启用。用真实 CLI 核安装、检查、显式开启/停用、当前覆盖规则、在途、原存量绑定选择及升级；旧协议插件/Feature 迁移不列入本版。README、样例和现行 OpenSpec 中的采用方式须与实跑保持一致。

### 5.3 最终候选与外部联验

每批在相关目标测试核反例及回归，最终生产改造在稳定来源以仓根现有 `candidate:build` 或适用 `release:all` 链路运行正式全量 `npm test` 一次，并完成同一 ZIP 的规则、打包校验及 consumer lifecycle smoke；不重复跑无新增信息的全量。新候选独立于 `91c40cd2`，明确提交、ZIP/内包身份和官方样例版本，执行 `node scripts/check-plan-version.mjs`、`npm run openspec:validate`、既有发布 plan/候选门禁并核 LF。发布件按现有排除 SSOT，仅包含允许的框架发布内容，安装于临时宿主的 `framework/`，仅在 `framework/harness` 安装运行时依赖。样例扩展按独立分发件装入宿主已配置 extension 目录，由 `extension` 管理；不把开发工具或 extensions 整仓塞入 framework ZIP。保留旧候选事实及原受验包，生成同号新候选的联验证据和 3.1.0 消费者变更说明。

Maison 交出可安装、可复验的同 ZIP 候选，以及受控作者/核验者、真实调度材料、实际脚本收件和错例、原件摘要与关闭条件、当前完成读口和模拟归档读回、安装与全量结果。DevOps 用同候选及配套版本、脱敏原件、真实采用规则和有权隔离宿主核真实业务适用范围、Word 本地打开及实际阅读件、企业插件与允许的平台行为（真实外写次数及读回），对 M4 漏登与正式停用/不适用做真实独立判读。至少一场既定弱模型的 M1 真实任务，记录机器差距实际送达、模型自行选择调查/修复、修复前后实际结果、独立复验；试验若构造错误须说明起因，区分受控触发与真实后续行为。需要既有设备验证时先按隔离宿主前置条件确认环境可用。企业未回交、真实模型、平台以及未验证领域按事实登记，受控模拟不替代该实证。3.1.0 发布边界和受验包晋升以现有正式门禁及实际 golden 为准，本次不将工程接口接通作为 3.2.0 RSI 达成证明。
