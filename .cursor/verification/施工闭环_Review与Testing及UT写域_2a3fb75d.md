# 施工闭环开发仓验收

原三项在 `4656115d` 基线上开发。用户确认简化后的 §5、§6 在独立工作树 `codex/cu-closure-2a3fb75d` 实施，基线为 `93285ab1`。两条基线之间，本任务迁入的 33 个实现和测试文件没有提交差异。真实宿主回归由用户安排。[计划](../plans/施工闭环_Review复核接收与Testing派发及UT_DAG写域_2a3fb75d.plan.md)

## 计划与代码检视

先由主会话拟订计划。Claude Code CLI 首轮指出需要明确当前 Review 核验报告的两种终态。计划补入仍需核验时的签发、物化与消费，以及义务已经解除时旧请求退出待办的反例，并补实 DAG 工具写事件与 Testing 路径。第二轮检视给出 PASS，确认没有待修项。冻结计划后才向 `gpt-6.2-sol`（`xhigh`）派发开发和返修。CLI 以 `claude -p --model opus --effort high --tools Read,Glob,Grep` 只读检视，返回型号为 `claude-opus-5-5`。[计划首审](../../.codex/reports/closure-2a3fb75d/plan-1/review.md) · [计划复审](../../.codex/reports/closure-2a3fb75d/plan-2/review.md) · [冻结计划与开发派发](../../.codex/reports/closure-2a3fb75d/dispatch.json)

## 仓内观察

| 问题 | 运行结果 |
|---|---|
| CR-002 的三个责任指纹附带上轮审查出处 | 修复前受控用例关闭 0 条，修复后分别关闭 3 条。历史报告须来自当前问题指向的较早关联调用且字节与交回匹配，当前源码仍按本轮输入快照核对。换原件、换无关 run 或改变一组生产输入时，相应答复失效。 |
| 复核只交回发现结论，下一轮会覆盖同名工作文件 | 两种运输沿签发调用保留独立 Review 原件。受控的会话交回实测证明，覆盖 live 报告后仍能按签发原件复核。改写会话交回后，旁边相同字节的 Markdown 无法替代它。 |
| 当前 subject 仍需核验或在重算后解除 | 受管运行器实际签发阶段核验，核验方写入私有草稿，正式读取器消费该 subject 的公开 PASS 报告，`attestation_present` 关闭。过期 subject 的报告无法顶替。重算确实不再签发时，旧请求留盘并退出当前待办。 |
| 同一份 Review 同时有已送达两次的问题和仍待复核的发现 | 修复前隔离对照先派第三次 Review 后才准备 Testing。修复后原 run 在两次送达后先派 `testing-preparation`，作者按签发的精确路径写入派生计划，调度用例核实准备派发和交回先于第三轮 Review，正式 Testing 读取该目标作为派生计划。 |
| Testing 成功或出现新的产品反证 | 两组独立用例从已签派发和已关闭的 Review 发现起步。正式 Testing 检查、既有凭据提交器和原请求裁决消费仓内受控 Hylyre provider 的结果，核对 run、attempt、HAP 及 native trace。目标页面出现时旧 CR-002 保持关闭。同一 TC-001/AC-1 的目标标题断言失败时，失败证据回到原请求并归 coding，无关 CR-002 保持关闭。 |
| UT 写默认 DAG 被误判越权 | 修复前用同类工具写事件复现 `outside_authority`，`owner=null`。修复后本 CU 具有 UT 义务的作者可写和修订默认专用目录。检查器读取默认与合法归档两条通道。其他 Feature 的 DAG、相邻机器报告及 Review 的临时文件仍被拒。 |

[历史证据与核验用例](../../harness/tests/unit/standalone-coding-review.unit.test.ts) · [调度与结果消费用例](../../harness/tests/unit/goal-testing-preparation.unit.test.ts) · [工具写界用例](../../harness/tests/unit/phase-write-boundary.unit.test.ts)

## Testing 写入路径核对

| 位置 | 责任与边界 |
|---|---|
| `testing/notes.md` | 一般 Testing 阶段的工作文件。仅准备输入的调用限于本次签发目标，其他观察随交回说明。 |
| `_adhoc/testing/staging/test-steps.json` | 即席入口的手写步骤，由对应 lint 和执行命令消费。正式 CU 的准备调用使用自己的派生计划。 |
| `testing/visual-diff-nav.json` / `device-testing/visual-diff-nav.json` | 前者供核对历史导航，后者是当前 Feature 的正式导航文件。检查指出缺口时按目标精确授权。 |
| 顶层计划、派生计划、提示和结果 | 顶层计划沿 artifact 解析。运行器签发本次时间目录中的 `test-plan.hylyre.md`。提示命令生成 `derive-hint-from-plan.json`，执行器负责 trace。准备作者写相邻 trace 或 hint 时拒绝。 |

自定义 `features_dir` 并采用其默认报告布局的夹具通过。显式将 `reports_dir_pattern` 移出已有 Testing 写域时，该目标仍会因无归属被拒。本次只对已授权的正式输入派发写权。[Testing 方法](../../skills/reference/device-testing-workflow-detail.md)

## 真实宿主联合回归

外部待验，由用户另行安排。在同一修复包上用原始需求新建 Feature，记录默认 DAG、Review 核验报告或义务解除、Testing 准备调用、实际 HAP 和 Hylyre trace，以及原请求对成功或失败的消费。以上仓内结果只覆盖受控执行和框架消费链。

## 原三项的阶段验收

仓根 `npm test` 包含类型检查。423 个套件、5,795 个用例全部实跑并通过，0 漏跑、0 超时，609.3 秒。全量运行的起止输入快照一致，受测生产、方法和测试文件与最后检视的字节一致。首次全量暴露了组合夹具在并发下超过既有 30 秒上限的问题。返修将调度、成功消费及失败归责拆成三个用例，保持原上限，旧调度依然能使组合反例失败。OpenSpec 严格校验 65/65 及执行路径检查通过。这是原三项交付时的阶段记录。

[首轮定向代码检视](../../.codex/reports/closure-2a3fb75d/code-evidence-paths/review.md) · [整批代码检视](../../.codex/reports/closure-2a3fb75d/code-1/review.md) · [夹具返修复核](../../.codex/reports/closure-2a3fb75d/code-final/review.md) · [原三项全量原件](../../.codex/reports/closure-2a3fb75d/full-final.json) · [规格校验](../../.codex/reports/closure-2a3fb75d/openspec.log)

## i16 答卷与全局排查

用户指出 i16 逐项 Review 有答复却未被采信。按同一计划的 §5、§6 补充设计，独立 Claude Code CLI 两轮确认范围和验收口径后，以 `gpt-6.2-sol`（`xhigh`）开发和返修。[补充计划](../plans/施工闭环_Review复核接收与Testing派发及UT_DAG写域_2a3fb75d.plan.md#5-review-逐题采信ut-按执行和作者写入决定是否有效) · [计划首审](../../.codex/reports/closure-2a3fb75d/plan-answer-1/review.md) · [定稿复审](../../.codex/reports/closure-2a3fb75d/plan-answer-2/review.md)

### 原答前后对照

从用户指定的本机 DSH 会话 `session-3394a869-41ed-4ac0-b2c0-3d6aeee0a0f3` 还原 i16 的写入和后续编辑，未执行日志里的命令。正式解析器读出九条强度答复。从同一日志还原的 693 行测试源码中，正式解析器识别出 21 个真实用例，每条答复均含其中的准确用例名。下表保留了实际答复的定位数量。

| 题目 | 已写生产行定位 / 声明生产依赖 | 受理后归责 |
|---|---:|---|
| AC-3 | 7/7 | 原判 `refuted`。由 UT 核实际执行 |
| AC-4 | 2/3 | 原判 `confirmed`。补 17–19 位卡号掩码断言 |
| AC-9 | 2/3 | 由 UT 核实际执行 |
| AC-10 | 2/3 | 原判 `confirmed`。补写入失败前后行数断言 |
| BD-1 | 4/5 | 由 UT 核实际执行 |
| BD-2 | 2/4 | 由 UT 核实际执行 |
| BD-3 | 1/2 | 由 UT 核实际执行 |
| BD-4 | 2/3 | 由 UT 核实际执行 |
| BD-5 | 1/2 | 由 UT 核实际执行 |

用以上九条原答文本、日志中完整测试源码，以及可读、已签的**受控生产文件**，在独立临时工程运行正式 Review 交回、读取和完成判定。旧读取器采信 1/9，新读取器采信 9/9。仅 AC-4 和 AC-10 进入 UT 修复。该对照没有提供真实设备执行原件，7 条反证仍待执行。此处保留首次重放数据。用户定稿后由 UT 自己的有效清单及实际具名用例决定执行结果；Review 声明的产品依赖用于重审对应题。[日志还原摘要](../../.codex/reports/closure-2a3fb75d/answer-followup/i16-summary.json) · [旧读取器](../../.codex/reports/closure-2a3fb75d/answer-followup/i16-replay-before.json) · [新读取器](../../.codex/reports/closure-2a3fb75d/answer-followup/i16-replay-after.json)

### 全局排查结果

沿当前发布代码、阶段合同和提示、各 profile、适配器及扩展追查了签发、解析、采信、归责和再次派发两端。能造成可复现交付问题的分支均有对应修复或回归。表内列出这次实际核对的行为。[完整排查与定向验证](../../.codex/reports/closure-2a3fb75d/answer-followup/audit.md)

| 消费路径 | 核查与处置 |
|---|---|
| 验收断言强度 | 按验收项核对真实具名用例与该题的生产依据。充分结论至少引用一处产品源码；有效的其他依据可用文件路径定位。可判定的欠证进入该题的补答和最终待办，诊断文字不重置送达次数。 |
| 独立 Review 原发现 | 保留问题指纹、已签原件和当前文件验证。歧义或错误引用给出具体缺口。无写回仅参与缺答诊断，之前有效的独立 Review 行可继续派修。 |
| Coding 既有测试是否被削弱 | 用已签的真实比较识别当前问题。对已绑定材料可用自己的话裁决。两份受影响测试的整体反证必须核对两份。已确认一份实际删弱即可转修。相同文件的另一组比较不沿用原裁决。 |
| 阶段核验与逐项复用 | 从已签题表和与当前字节匹配的材料辨认题目。复用行的原件由已签范围定位，遗漏重复粘贴的链接仍能核实。冲突引用、原件错误或受影响源码变化仍会被拒。 |
| Testing 原失败复验 | 对同一 HAP、原/新用例、trace 和计划保留既有身份与内容检查。CU Review 退回时指出缺哪份原件或哪个用例，类似 `.bak`、其他目录的同名路径和相似 TC 编号无法关闭原失败。 |
| 设计质询与拒修 | 蓝图义务仍按稳定目标和独立质询核对。拒修逐个报告缺哪条判断、事实依据或原文身份，保留原件关联和原责任方的确认。 |
| 引用 lint、适配器、profile 与扩展 | 普通源码引用 lint 继续只给提示。原生会话、subject、授权、trace、HAP 和执行来源仍需真实绑定。共用同一消费链的适配器不另增协议。 |

本节阶段性全量（含上述消费者、反馈与审计修复）为 423 套件、5,804/5,804，零漏跑、零超时，起止快照一致。最终代码及全量另列。[受控旧答重放程序](../../.codex/reports/closure-2a3fb75d/answer-followup/real-rows-replay.cjs) · [本阶段全量](../../.codex/reports/closure-2a3fb75d/answer-followup/full-prebinding.json) · [全局代码首审](../../.codex/reports/closure-2a3fb75d/answer-followup/code-1/review.md) · [相邻回归复核](../../.codex/reports/closure-2a3fb75d/answer-followup/review-adjacent/review.md)

## 独立工作树上的简化方案验收

基线 `93285ab1`。按 Claude 对计划的最终检视，写入触发条件、同 CU 的前序运行和共享引用路径边界已在开发前写入计划，计划校验通过。实现由三个独立的 `gpt-6.2-sol`（`xhigh`）承担。[工作树与迁入文件摘要](../../.codex/reports/closure-2a3fb75d/simplification/isolation.json) · [开发及检视调用](../../.codex/reports/closure-2a3fb75d/simplification/dispatch.json)

| 仓内输入 | 实际结果 |
|---|---|
| 原始 i16 九条答复、从 DSH 日志还原的具名测试、受控已签生产文件 | 正式读取器受理 9/9。AC-4 与 AC-10 进入 UT 修复，另七条待 UT 查证。独立具名执行夹具另核了缺一例及补齐后的完成结果。[原答重放](../../.codex/reports/closure-2a3fb75d/answer-followup/i16-replay-simplified.json) · [断言与具名执行回归](../../harness/tests/unit/coverage-evidence.unit.test.ts) |
| 施工 A 的 UT 已通过，作者用 shell 改了清单外的模块源码后中断 | B 从正常恢复入口取得一次正式 UT 发布回执，完成其阶段链。C 沿同一 CU 前序恢复，UT 派发 0 次。受管自测按原摘要或修改时间判先后；删除、快照无法核实走一次正式 UT。已发布的真实 FAIL 能覆盖该写入，实际失败继续挡住完成。[运行器 A→B→C 与自测回归](../../harness/tests/unit/cu-ut-freshness.unit.test.ts) |
| 已生成 schema 1.2 正式 CU 完成凭据，封卷后由外部进程改同模块、清单外的无关源码 | 生产完成读取器在修改前、后和再次请求进入时均为 `VALID`。完成原件、投影和事件文件摘要一致，UT 实际执行仍为 1 次。封卷运行保持关闭。[完成读取器实测](../../.codex/reports/closure-2a3fb75d/simplification/completed-cu-external-edit/result.json) |
| 在正式 UT 执行期间修改清单内产品源码；另模拟证据发布一次或连续失败 | 输入稳定或发布恢复后自动补一次，原始输出照实保留。连续两次相同输入未能发布，转既有无进展停点。沿用作者报告时保留原生测试辅助文件的原摘要。[Goal 调度回归](../../harness/tests/unit/goal-testing-preparation.unit.test.ts) · [报告复用](../../harness/tests/unit/coverage-evidence.unit.test.ts) |
| Testing 原失败、Coding 既有测试和阶段核验引用同一文件 | 三处均可识别正常 Markdown、中文紧邻、`./` 及 `:L12` 等定位。错父目录、备份或额外后缀及 `../` 均无法指认目标。[Testing](../../harness/tests/utils/testing-retest-cases.ts) · [Coding](../../harness/tests/unit/standalone-coding-review.unit.test.ts) · [阶段核验](../../harness/tests/unit/verifier-evidence.unit.test.ts) |

仓内运行使用临时工程与受控检查器。上表的阶段链完成指夹具签发的阶段，开卡真实宿主的正式 Hylyre 结果仍由外部回归验证。

Claude Code CLI 在整批代码检视时返回 5 小时额度上限。独立 `gpt-6.2-astra`（`xhigh`）发现，作者交回被拒时，普通与会话入口可能同时丢掉同窗内其他产品文件的变化。返修后，两条入口均保留非冲突的写入观察，并继续拒绝原交回。后继运行重用调用名时，原拒收标记随新调用重置；历史冲突仍按原有责任与字节条件解除。独立复核结论为 PASS。[CLI 返回](../../.codex/reports/closure-2a3fb75d/simplification/code-review/review.md) · [首审](../../.codex/reports/closure-2a3fb75d/simplification/astra-first.md) · [最终复核](../../.codex/reports/closure-2a3fb75d/simplification/astra-final.md)

剩余一项已知成本。hvigor 重写模块根的 `BuildProfile.ets` 时，若历史作者窗口没有当时冻结的 product 和 buildMode，运行器会把它当作潜在源码变化，保守补一次 UT。以当下的默认配置来识别旧生成物会让真实手改也有机会被跳过。

### 最终仓根全量

在独立工作树运行一次 `npm test`，退出码 0。424 个套件登记、执行并通过 5,821 个用例，零跳过、零缺失、零超时、零套件错误，耗时 543.918 秒，含完整类型检查。全量起止快照一致，最终实现与测试逐文件匹配受测摘要。运行后更新本记录和计划待办。七项仓内待办已完成，真实宿主联合回归由用户安排。[完整运行原件](../../.codex/reports/closure-2a3fb75d/simplification/full.json) · [正常入口日志](../../.codex/reports/closure-2a3fb75d/simplification/npm-test.log)

混合写入反例在普通执行与会话交回两个旧入口均复现。修复后两例均保持拒收和越权文件恢复条件，正式 UT 在后续运行补一次，再次进入派发零次。包含中断与自测先后核对的 `cu-ut-freshness` 四个用例在全量通过。[两个真实交回入口的回归](../../harness/tests/unit/cu-ut-freshness.unit.test.ts)

## 主干补充复核（自测沿用与模块生成物）

基于 `70249c20` 的主干工作区包含三处返修。仓根 `npm test` 在最终代码上执行 424 个套件、5,829 个用例，全部通过，起止快照一致。先前并发全量出现 4 个套件超时；新增复合回归拆分后保留正式工具采用、交回后完成读取和后继调度的覆盖，沿用仓库 30 秒上限。[主干全量原件](../../.codex/reports/closure-2a3fb75d/adopted-ut-final/full.json) · [定向验证](../../.codex/reports/closure-2a3fb75d/adopted-ut-final/targeted.md)

Claude Code CLI 在全量之后以 `claude-opus-5-5` 复核三处改动和直接回归。自测沿用、缺少交回的作者窗口通过复核。清单外源码被后来进程修改或仅变更 mtime 时，已经沿用该自测的原 CU 保持有效，后继 UT 派发为 0。自测后交回前的源码改动仍补一次正式 UT。被新独立调用取代的未结束作者窗口也只补一次。[独立复核](../../.codex/reports/closure-2a3fb75d/adopted-ut-final/claude-final/review.md)

本轮复核结论为 **BLOCK**。标准 HAR 构建模板能按作者窗口当时的字节获豁免，但读取旧窗口时仍依赖磁盘现状。之后由另一构建翻转模板模式时，旧窗口可能重新要求 UT。复核后在隔离工程实测，原件、投影、运行事件与 UT 清单四个摘要均未变化。完成读取按顺序返回 `VALID → INCOMPLETE → VALID`（test 模板、后来切 debug、还原 test）。之后写入非模板字节和删除文件，两次的唯一阻断也均为旧窗口的 `lineage_fresh`。[正式完成读取实测](../../.codex/reports/closure-2a3fb75d/adopted-ut-final/har-template-flip/result.json)该轮据此暂停，最终修复及验证见下文。

## 成功封卷后的 UT 覆盖

正常施工先核实当前范围的完成资格，再生成完成原件，最后写入成功终态。作者窗口的 UT 覆盖只在被评估 run 需要继续工作时重算。正式读取若看到该 run 的有效终态为 `CHAIN_SLICE_COMPLETED` 或 `COMPLETED`，直接沿用封卷时已核过的窗口。历史里出现后续 `run_start` 或 `resume` 时，旧终态失效；`HALTED` 及仍在途的后继 run 均继续核查。UT 清单内的输入仍走已有的新鲜度校验。模板分类器沿用前一轮实现；这次没有新增观测字段。[当前 run 的判断](../../harness/scripts/utils/cu-ut-freshness.ts)

在与旧阻断相同的隔离工程中，切换模板模式、写非模板内容、删除 `BuildProfile.ets` 后，完成原件的正式读取均保持 `VALID`。前序 run 执行一次正式 UT，记录了模板写入的后继 run 执行零次。只改清单内的 `src/ledger/LedgerFeature.ets`，UT 清单立刻转为 `stale`，CU 为 `INCOMPLETE`；恢复原字节后为 `VALID`。在途 CU 的模板如被下一次构建翻转，允许多补一次正式 UT。[真实运行器隔离回放与复跑命令](../../.codex/reports/closure-2a3fb75d/sealed-run/har-template-replay/summary.txt)

本轮在主干工作区运行四个受影响套件：`cu-ut-freshness` 10/10、`goal-runner-phase` 36/36、`verify-feature-completion` 23/23、`change-unit-progression` 106/106，共 175/175，含类型检查。Claude Code CLI（`claude-opus-5-5`）复核通过。前面的全量记录属于上一轮实现。宿主真机仍由用户另行安排。[目标套件结果](../../.codex/reports/closure-2a3fb75d/sealed-run/target-summary.json) · [独立复核](../../.codex/reports/closure-2a3fb75d/sealed-run/claude/review.md)
