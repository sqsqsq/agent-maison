---
name: 施工闭环：Review 复核接收、Testing 准备派发与 UT DAG 写域
version: 3.1.0
parent_goal: complex-capability-construction-75411223
advances:
  - g6-change-unit-feature-pipeline-integration
  - g8-real-host-development-and-governance
relation: core
layer: change-unit
goal_requires:
  - one-public-completion-driven-execution-path
  - existing-obligation-scope-and-responsibility-contract
goal_provides:
  - review-recheck-evidence-consumption
  - testing-preparation-dispatch
  - ut-dag-write-ownership
  - cu-ut-after-author-source-write
real_host_validation: >-
  宿主联合回归由用户另行安排。整批修订一次实现、仓根全量与整体检视通过后，在同一修复包上用开卡原始需求新建 Feature，观察默认 DAG、Review 逐题采信、作者最后写入后的有效 UT、Testing 准备、真实 Hylyre 和原请求终点。
parallel_authority_added: false
overview: >-
  整批交付 Review 复核、Testing 派发、UT DAG 写域与 §5–§6。Review 逐题采信。UT 沿原清单比对输入，当前 CU 作者修改模块产品源码后，调度及完成入口共同要求写入后的有效 UT。清理被替代的工作树实现，一次整体验收。
todos:
  - id: consume-review-recheck
    content: 沿已签发 Review 原件消费匹配答复。核验请求仍适用时生成并消费当前报告；重算后义务已解除时，旧请求退出待办。
    status: completed
  - id: dispatch-testing-preparation
    content: 派发和决定下一轮工作时复用同一份可执行 Review 待办，使已就绪的 Testing 准备得到原运行器派发。
    status: completed
  - id: authorize-default-ut-dag
    content: 对齐默认 UT DAG 产出与写域，沿 UT、Testing 方法与实际签发链核对准备产物，修复会挡住正常入口的已证实错配。
    status: completed
  - id: consume-strength-answers
    content: 按 §5 简化断言强度的逐题采信，按题复核变化和给出补答原因，验证 i16 九条结论及其去向。
    status: completed
  - id: audit-evidence-consumers
    content: 按 §6 逐项核对放宽与收紧的依据，保留有实证的同类修复，撤下没有实际事故或误通过反例支持的新增收紧项。
    status: completed
  - id: cu-ut-after-author-writes
    content: 按 §5 对齐 UT 清单前后比对、作者自测与正式检查和完成判定，覆盖清单外的模块内作者写入，一并删除工作树中 Review 介入 UT 输入与尝试快照回传的接线。
    status: completed
  - id: repository-acceptance
    content: 对 §1 至 §6 使用同一最终实现做仓内正反验证，在最终代码上运行一次有效的仓根 npm test，提交整批结果供用户检视。
    status: completed
  - id: verify-new-feature
    content: 外部联合回归。记录同一修复包上新建开卡 Feature 的实际派发、Hylyre trace 和原请求终点；由用户另行安排。
    status: cancelled
    # 3.1.0 窗口责任转交至 ./现行联合交付与生产组合验证承接_f4555ae9.plan.md#todo-joint-clean-delivery；原状态 pending，原有效关闭条件仍欠验；取消不表示通过。 已被取代的旧执行载体取消，现行等价闭环见后继来源表。
---

# 施工闭环：Review 复核接收、Testing 准备派发与 UT DAG 写域

宿主使用 `4656115d`，前门按中型进入完整设计，正式接收了一个 CU。施工阶段在两个地方丢失了继续所需的工作：先是方法指定的默认 DAG 路径被判越权，随后是 Review 复核意见一直未关闭，Testing 已有派生提示却一次都没拿到准备任务。这三项保留在同一交付。§5、§6 处理随后用 i16 答卷和隔离实验发现的问题，全案合并验收。[原始需求][need] · [CU 运行事件][events]

## 1. 让 Review 能接收自己要求的证据

i18、i19、i20 对 CR-002 的同三个指纹均交回 `refuted`。i20 的指纹和当前生产文件匹配，简报还要求引用 i4 的历史审查报告。消费答复时，读取器在本轮普通文件快照里查找这份历史原件，导致三条答复失效。现场另有 8 份 Review 核验请求、0 份对应核验报告。修复须观察当前核验报告的真实产出和消费。[i20 派发简报][prompt] · [三条复核答复][answer] · [读取器][reader]

沿现有 Review 调用和交回记录验证历史出处。复用 `independentReviewInvocations` 和 `readIndependentReviewReport` 的已签发调用及报告摘要，核对当前发现指纹实际指向的历史原件。历史出处支持确认当时发现了什么，当前发现对象及生产源码仍须与本轮快照相符。复核结果按每个指纹分别消费。[历史原件读取][archive]

**回归标准。** 同号三个不同指纹均对应真实原件、当前源码相符时，三条分别关闭。替换历史原件、引用另一运行中无关联的报告，或改变某条所依赖的生产源码时，依赖这项证据的答复不能关闭相应发现。

8 份请求、0 份报告是下游观测。用两组仓内运行时正例核实 Review 原件和阶段核验各自的终点。[请求签发][attest-request] · [核验派发与物化][attest-producer]

- **当前核验请求仍适用。** 独立 Review 写回自己的 `review-report.md`。检查结果绑定且输入稳定后，运行器用既有 `review-verifier-format-repair` 签发当前 subject 的核验草稿。核验交回时 subject 仍一致，机器按现行规则将其物化到 `review/reports/verifier.report.<subject>.md`，正式读取并用有效的通过结论关闭 `attestation_present`。过期 subject 的报告不能替代当前报告。
- **重算后无需核验。** 若原本仅因 CR-002 仍待核而产生的核验请求在发现关闭后已解除，旧 subject 可以留档，当前待办不再包含该请求，Testing 准备能够推进。

## 2. 让 Testing 准备获得派发

i14、i16 已各收到一次相同的 8 个断言强度问题。派发前按送达次数和输入过滤，循环末尾却又按未过滤的问题列表决定跳回 Review。此时顶层测试计划已存在，检查返回 `device_test_run=FAIL`、`derive_hint.coverage_reason=no_derived` 及 16 个缺失用例。现场有 8 次独立 Review，`testing-preparation` 派发为 0。[过滤送达记录][dispatch] · [循环末尾][loop] · [缺少派生计划的检查结果][missing]

让两处决策复用“本轮仍可派发什么”的既有判断，保留输入变化、真实冲突和未送达问题的原有处理。已无可执行 Review 工作且 Testing 准备条件满足时，同一 run 派给现有测试计划作者，接着由正式 Testing 读取派生计划并执行。

**回归标准。** 在有已用尽本轮送达次数的问题、已复核发现及缺少派生计划的组合输入下，观察到实际 `testing-preparation` 调用及其产物。仍有可执行的新 Review 问题时，保留其责任与复核。轮末也要覆盖同一份 Review 待办同时包含已送达的问题和其他待核发现的情况。沿既有路径保留冲突问题、用户明确继续、输入确实变化及预算处理。Hylyre 成功且只新增本次 trace 时，已关闭的 CR-002 保持关闭。真实设备失败若推翻旧结论，只重开受影响事项并交回相应责任方。

## 3. 对齐默认 UT DAG 写域

首个施工 run 在 `ut/reports/flow-dag/` 写入五份 DAG，全部被判 `outside_authority`、`owner=null`。UT 方法要求优先使用该位置，检查器也会从这里读。转到模块归档路径后运行才能继续。联合验收必须覆盖这个默认入口。[UT 方法][method] · [DAG 检查器][checker] · [首次停机原件][dag-event]

通过既有 UT 产出和写域解析链，使本 CU 的 UT 作者能在当前 Feature 默认目录生成、修订合法 DAG，并由原检查器读取。保留有归档条件时的 `{module}/test/dag/` 通道。授权限于相应的 DAG 产物，其他 Feature 和相邻报告保持原写界。[写域来源][boundary]

**回归标准。** 正常 UT 作者调用在默认位置写 `*.dag.yaml` 后能交回并通过归属检查，已有归档方式仍可读。默认目录内 DAG 使用本 CU 的 UT 归属。用适配器的真实工具写事件形状走 `readInvocationWritePaths → invocationWriteConflicts`，覆盖 reports 快照未捕获文件哈希的情形。反例覆盖相邻机器报告、跨 Feature 写 DAG，以及 Review 写 `tmp-verify-parser.ts`。[工具写事件核对][write-events]

**同批核对 Testing 准备路径。** 对 UT、Testing 方法明确要求写入的 Feature 产物，按实际模式查到写入者、签发目标、读取器和机器产出保护。所需写权可以来自阶段约定或单次签发，缺 inventory 条目本身不能证明错配。下面几处随代码验收记录实际结论；默认正式链确有错配时同步修复。[Testing 方法][testing-method] · [正式准备派发][testing-targets]

| 文档中的位置 | 实施时核对的边界 |
|---|---|
| `testing/notes.md` | 一般阶段约定提供 notes 写位。仅准备输入的派发收紧为当次精确目标，其他观察经当次交回说明。核对准备指令与这两种写界一致。 |
| `testing/staging/test-steps.json` | 方法所指完整路径在 `_adhoc` 即席工作区。正式 Feature 走派生计划，两种入口各用自己的授权。 |
| `testing/visual-diff-nav.json` | 历史位置可供读取。当前正式视觉导航写到 Feature 的 `device-testing/visual-diff-nav.json`，按本次检查点名的位置签发。 |
| 顶层 `test-plan.md`、派生 `test-plan.hylyre.md` 及相邻 trace | 用现有路径解析器核对顶层和本次时间目录内的派生计划。核实 `derive-hint-from-plan.json` 由提示命令产出。覆盖窄派发能写目标计划或导航、作者不能写相邻机器 trace 的正反例。 |

## 4. 一次联合验收的终点

1. 定向用例用于排错。§1 至 §6 全部落地、替代的接线清理后，使用同一份最终代码运行仓根 `npm test`，提交整批结果供用户整体检视。含真实核验方或受控 provider 的仓内结果要注明其证据边界。此前的阶段性全量保留作历史记录。
2. 整体检视通过后，用户安排真实宿主联合验收。在具备既有设备授权的干净宿主副本安装同一修复包，用原始开卡需求新建 Feature。原事故 run 只作只读取证。
3. 记录默认 DAG 路径、本 CU 作者最后一次产品写入与覆盖它的 UT 结果、Review 签发与对应核验报告、Testing 准备调用、实际生成的 `test-plan.hylyre.md`、绑定本次构建 HAP 的 Hylyre 执行与 trace。用原 request、CU、运行事件和现有报告串起各环节。
4. 成功结果应被原请求采信，并在其余义务齐备时走到 CU/Feature 及部件收口。遇到真实产品或设备失败，核对是否回到正确责任方，记录原请求的未完成依据。设备执行尚未发生时，联合验收保留待验。Review 次数、耗时和范围修订次数仅作诊断。

## 5. Review 逐题采信，UT 按执行和作者写入决定是否有效

**Review 怎么判。** 本机 DSH 会话 `session-3394a869-41ed-4ac0-b2c0-3d6aeee0a0f3` 的 i16 答卷能解析出 9 条。旧读取器要求每个声明的生产文件都在正文再写一次行号，结果只收下 AC-3。[现场复核与仓内重放][audit-record]

- 按已签验收项和当前测试匹配答卷。验收和测试未变、答复有依据且结论唯一时，逐题受理。`refuted` 还须写明实际具名用例，并至少引用一处可核的产品源码。识别产品源码沿用本次补充前 HEAD 的既有测试/实现分区和源码识别规则。辅助文件可以只列路径，一项不属于产品源码时从产品依据中排除。若剩余依据不足以支持该结论，再指出本题缺什么。
- 只对该题确实列出且用作判断依据的产品文件核对 Review 签发时的内容。某份文件改变或消失，只重审依赖它的题。UT 清单里有没有该文件，不参与 Review 答卷采信。`confirmed` 沿原处置交 UT 补断言，`unclear` 保留待核。有效答复与测试实际通过是两件事。
- 继续保留第二次派发时的逐题诊断。题号重复、结论冲突、缺答、用例错名或唯一生产依据无效时，由原读者给出原因，供派发和最终待办共用。空交回或只回答兄弟题时，保留该题最新明确答复的状态。沿用既有送达上限，诊断措辞不能刷新次数。[强度读取器][strength] · [完成归责][strength-route]

**UT 怎么签收。** UT 只使用现有 UT 输入清单和实际选出的具名用例。原有 `bindNativeUtInputs` 已在执行前后核对测试源码和辅助文件，本次把**原本就在 UT 清单中的产品源码**纳入同一次前后比对。作者自测和正式检查走相同的绑定与发布规则。沿用作者报告时，连同原输入清单及其原摘要一起沿用，保留未列入施工清单的原生测试辅助文件。执行中清单输入改变或证据未成功发布时，原始输出按实保留，该尝试不能满足 UT 义务。结束时看到的新字节不能当作已测输入。[现有原生输入核对][ut-bind] · [执行清单发布][ut-manifest] · [具名 UT 结果][ut-result]

**何时必须再做 UT。** 对适用 UT 的在途 CU，读取同一 CU 当前 run 及其前序 run，优先复用 `readRepairDeclineHistory` 的既有血缘。正常派发、恢复入口与 CU/Feature 完成判定共用下列判断。[运行血缘][run-history] · [作者窗口变化][write-class] · [调度比较][product-change] · [完成判定][completion-gate]

1. 触发条件是**作者调用期间，本 CU 模块内产品源码的内容有变化**。优先读该调用的 `phase_write_observed`，`owned` 和 `observations` 两组都计入。shell 写入同样适用，无需查明是谁写的或解析哪个工具执行了写入。清单外的模块内产品源码也适用，快照无法核实时，补一次正式 UT。作者交回后他人改了无关文件、模块外发生无关变化，不触发本条规则。已完成的 CU 沿既有失效范围处理。
2. 一个有效 UT 必须覆盖这段调用期间的最后一次相关变化。作者自测的清单内文件按原摘要核对。清单外的文件用最后修改时间与自测开始时间比较，结合作者交回时的内容判断。文件被删除、时间没有足够精度或先后无法判断时，补一次正式 UT。自测前改完且能证明覆盖时可沿用，自测后再改时不能用旧报告签收。相同 HAP 在现有成功预构建、用例选集和执行键均合格时可复用真机结果。[受管自测回执][self-ut] · [HAP 复用条件][ut-key]
3. 沿前序血缘查找最后一次尚未由已发布 UT 结果覆盖的作者窗口变化。后续无关交回不能掩盖它。一次或一组写入最多触发一次重跑。已发布的真实 FAIL 同样覆盖此次写入，保留失败并交相应责任方，不能算通过。检查期间清单内输入发生变化或证据未发布时，原始输出保留、UT 义务未满足，运行器自动补验。结束时的字节不能当作已经检查的输入。持续相同条件的发布失败沿既有无进展出口收口。[同输入门][ut-reuse-gate] · [共用读取器][check-reuse]
4. 一条“断言充分”的验收，只有在该 Review 判断仍适用、对应具名用例确有有效 UT 通过原件且该结果已覆盖本 CU 的相关作者写入时，才允许通过。UT 缺证归 UT。出现了需要补充断言的结论则按原责任修复。完成入口不得先于这一步生成有效完成凭据。

**清理工作树。** 一次移除 `productionDependency` 的逐文件归类否决，以及 Review 向 UT 传递输入的 `readAcceptedUtProductionInputs`、`acceptedUtProductionInputs`、`utReviewInputs`、`utReviewReturned`、`productionReview`、`missingExecutionInputs` 和仅为它们设置的绑定、派发、去重与测试。撤下 `current_check_result.utAttempt`、`utAttemptInputs`、`unboundUt` 及 Goal 对原始 PASS 的二次改判。保留现有 UT 清单、重发作者报告时对原清单的保护、源码变化后真实补验的行为断言。CU 使用既有 UT 清单，轻量请求的执行指纹保留在原入口。 还原仅服务于已撤销归类门槛的 `profile-path-conventions.ts`、`device-test-build-reuse.ts` 中 `buildScriptBasenames` 改动。

## 6. 全局排查后的取舍与整体验收

逐项按已观察的宿主问题或仓内可复现的误接收、误拒收决定最终增量。以实施前的 HEAD 为基线，已经存在的签发、文件新鲜度、写权和真实执行条件照常。凡拟新增的拒绝条件没有真实事故或已证实的误通过反例，均从最终实现及相应用例中撤下。[原排查与反例记录][audit-record]

| 消费入口 | 放宽或简化 | 保留或收紧的边界及依据 |
|---|---|---|
| 验收断言强度（i16） | 删除所有声明路径必须分类成功、逐个写行号或进入 UT 清单的要求。受理依据按 §5。 | 保留准确具名用例及至少一个真实产品引用。仓内曾复现只引用另一条长用例名中的短名却判通过，以及明确无效答复之后空交回使旧 PASS 复活。只保留能拦住这两种误通过的处理。 |
| 独立 Review 原发现 | CR-002 可引用本次题目关联的已签历史审查原件。无写回仍可报告缺答原因。 | 沿用已有原件内容与当前源码核对。已复现改写归档、无关 run 的文件不能作为当前问题的证据，以及空交回遮住旧有效发现的反例，按 §1 验证。 |
| Coding 既有测试的聚合判断 | 已签比较允许用自己的话解释，取消整段 `details` 的机械复述。 | 两份实际删弱测试只反证一份不能关闭整项。声明一份确有缺陷可以派修。相同文件、不同实际比较不能串用原结论。均有两文件对照。 |
| 阶段核验读表及逐项沿用 | 当前题表已绑定时可按唯一 ID 和实际对象作答。签发材料已有原核验位置时，省去再抄一次链接。 | `src/target.ts.bak` 或错误目录同名文件曾冒充 `src/target.ts`，原件或责任源码改变也曾错误沿用，因此保留准确对象及原件核对。未预先绑定的 Spec/Plan 问题仍需识别对应原摘要。 |
| Testing 原失败复验 | 缺哪份计划、trace 或哪个用例就在该候选补答。已绑定依据按原入口消费。 | 已实证备份后缀和相似用例编号可冒充原失败，保留确切定位和既有 HAP/原生执行关联。正常标点和合法链接可用。 |
| 设计质询、拒修及普通引用 lint | 拒修按实际条目说清缺口。普通源码行号漂移沿原 WARN 提示。 | 保留既有决定、目标和独立质询依据。未证实需要新增的格式门禁、目录黑名单及整批否决统一撤掉。 |

**共用路径引用。** Testing 原失败复验、Coding 既有测试、阶段核验统一使用 `citesFilePath`。只有引用实际属于另一个更长路径时才拒绝。正常相对写法（含 `./`）、中文紧挨路径、表格、加粗、`:L12`、反引号、Markdown 链接、行号、中英文句号均接受。`.bak`、错误父目录的同名文件、多余后缀及 `../` 不匹配当前文件。同组含糊裸名仍按原有消歧。

**仓内必测。** 以下均走正常签发、检查或完成入口，定向夹具只用于开发排错。以前针对临时补丁内部字段或旧指纹方案的断言，用下列可观察结果替换。

| 场景 | 最终验收结果 |
|---|---|
| i16 九条答卷 | 9/9 被采信。AC-4、AC-10 派回 UT 修断言。其余七条分别核具名用例的有效 UT 结果。辅助文件不带行号或混有一个非产品项，不抹掉本题已有的真实依据。只剩错用例或无产品依据则给出具体原因。 |
| UT 通过后，作者调用中通过 shell 改本 CU 模块内、清单外的产品文件 | 正式完成入口不能直接沿用旧通过。同一 run 自动补一次有效 UT 后能继续完成。以相同写入再次进入不多派。通过 owned、observations 及快照不可核实的反例检验。已发布真实 FAIL 仍挡完成，但不会只因同一写入再次派 UT。 |
| 同一 CU 跨 run A→B→C | A 的 UT 通过后，作者调用内清单外的产品源码改变，A 随后停止。B 沿同一 CU 血缘发现未覆盖变化，只补验一次后能完成。无新修改再进入 C，不重跑。无关 run 的事件不参与。 |
| 同一作者在自测前或自测后改代码 | 能证明先改后测时沿用有效自测。先测再改，或已知有修改但无法判明先后时，补一次正式 UT。相同 HAP/原生键可复用真机结果。不得拿自测前的输入重签。 |
| UT 运行中，清单内产品文件改变。或证据未发布 | 保留原输出，完成义务仍待验。文件稳定、发布条件可用后自动补验一次，新清单可读才关闭。相同条件持续失败有明确原因和停点。另测沿用报告不会丢失原测试辅助文件。 |
| 作者交回后他人改无关文件、或模块外发生无关变化 | 原在途 CU 不因这次变化额外跑 UT，先前已经完成的 CU 保持有效。 |
| 引用写法及路径边界 | 三个正式消费者共用上述规则，正反例覆盖列出的写法、错误后缀和父目录，已签同组文件的分辨仍有效。 |
| 同批原三项 | 默认 DAG 工具写事件获得正确归属。Review 的有效复核能消费。Testing 获得派发，成功或真实反证回到原请求。按 §4 在最终字节上跑一次有效全量，用户整体检视后再安排宿主。 |

[need]: ../../../SimulatedWalletForHmos/doc/features/原始需求/1-2-银行卡/原始需求.md
[events]: ../../../SimulatedWalletForHmos/doc/features/bc-openCard-2/bank-card-open/goal-runs/20261129T175318Z-5d31d9/events.jsonl
[prompt]: ../../../SimulatedWalletForHmos/doc/features/bc-openCard-2/bank-card-open/goal-runs/20261129T175318Z-5d31d9/phases/review/review-i20/prompt.md#L62
[answer]: ../../../SimulatedWalletForHmos/doc/features/bc-openCard-2/bank-card-open/review/review-report.md#L365
[reader]: ../../harness/scripts/utils/repair-candidates.ts#L609
[archive]: ../../harness/scripts/utils/repair-candidates.ts#L450
[attest-request]: ../../harness/harness-runner.ts#L3123
[attest-producer]: ../../harness/scripts/goal-phase-runtime.ts#L8888
[write-events]: ../../harness/scripts/goal-phase-runtime.ts#L8115
[dispatch]: ../../harness/scripts/goal-phase-runtime.ts#L8688
[loop]: ../../harness/scripts/goal-phase-runtime.ts#L9063
[missing]: ../../../SimulatedWalletForHmos/doc/features/bc-openCard-2/bank-card-open/testing/reports/script-report.json#L1732
[method]: ../../skills/reference/business-ut-workflow-detail.md#L60
[checker]: ../../harness/scripts/check-ut.ts#L500
[dag-event]: ../../../SimulatedWalletForHmos/doc/features/bc-openCard-2/bank-card-open/goal-runs/20261129T171726Z-c3fb8b/events.jsonl#L234
[boundary]: ../../harness/scripts/utils/repair-responsibility.ts#L256
[testing-method]: ../../skills/reference/device-testing-workflow-detail.md#L44
[testing-targets]: ../../harness/scripts/goal-phase-runtime.ts#L8400
[strength]: ../../harness/scripts/utils/acceptance-review-strength.ts#L210
[strength-route]: ../../harness/scripts/utils/verify-feature-completion.ts#L1058
[audit-record]: ../verification/施工闭环_Review与Testing及UT写域_2a3fb75d.md
[ut-bind]: ../../harness/scripts/check-ut.ts#L2329
[ut-manifest]: ../../harness/harness-runner.ts#L1565
[ut-key]: ../../profiles/hmos-app/harness/ut-host-impl.ts#L1074
[ut-reuse-gate]: ../../harness/scripts/goal-phase-runtime.ts#L4368
[ut-result]: ../../harness/scripts/utils/ut-execution-evidence.ts#L39
[write-class]: ../../harness/scripts/utils/phase-write-boundary.ts#L413
[product-change]: ../../harness/scripts/goal-phase-runtime.ts#L7930
[self-ut]: ../../harness/scripts/utils/managed-goal-invocation.ts#L118
[completion-gate]: ../../harness/scripts/goal-phase-runtime.ts#L7966
[check-reuse]: ../../harness/scripts/utils/verify-feature-completion.ts#L440
[run-history]: ../../harness/scripts/utils/repair-candidates.ts#L2009
