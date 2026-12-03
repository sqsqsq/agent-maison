- **裁决**：`CR-003 52639…` = confirmed（契约缺 `modules[]`，UT 6 项 BLOCKER 仍复现）；`CR-001 853359…` = confirmed（范围收窄：系统返回窗口已在 TC-007 补齐，剩余为「无标题栏返回箭头」无机器锚点）；`CR-001 0f11b080…` = confirmed（范围收窄：visual 通道/可执行步骤/精确文案已补齐，剩余与 `853359…` 同一否定锚点）。

```issue-verification
- issue: open_finding:CR-001
  verdict: confirmed
  evidence: |
    item_fingerprint: 0f11b080dd07c70d120190a0ef0daa90529e7024b0d783647e7509372e1b58c6
    原件路径: doc/features/bc-openCard-2/cu-open-card-flow/testing/headless-assumptions.jsonl（decline.testing.cr001.residual-after-system-back）；原发现签发报告 doc/features/bc-openCard-2/cu-open-card-flow/goal-runs/20261202T061411Z-22b99c/phases/review/review-i2/independent-review-report.md；本次现场 testing/test-plan.md（第 62 行 TC-007）、testing/reports/20261202T070826Z-863/hylyre/test-plan.hylyre.md（第 31 行 TC-007）、testing/reports/merged-report.md、acceptance.yaml（第 244–277 行）、spec/ui-spec.yaml（第 275–333 行）、02-Feature/WalletMain/src/main/ets/presentation/pages/CardOpenResultPage.ets（第 132–136 行）。
    当前观察:
    1) 原发现的主体已在计划层修复，且不应回退：test-plan.md 第 62 行 TC-007 已从 visual 改为 hylyre；派生计划第 31 行 TC-007 现有完整导航、5 个结果页元素、wait_for by_text「可用于实体店二维码支付和网上商城支付」（match=exact）、{"back":{"mode":"swipe","side":"LEFT"}} 与 {"back":{}} 两个返回窗口，以及每次动作后的 wait_for cr_root/「添卡成功」与 wait_gone 选卡页/添加卡片页观测。作者 testing 账本（decline.testing.cr001.residual-after-system-back）所述「已补系统返回第二窗口」与现场一致。
    2) 因此原发现中「visual 通道没有可执行步骤」「未比对小字精确文本」「删拦截与成功态误绑失败小字两类反例不可区分」已被证据推翻：删掉 onBackPressed 拦截会让 {"back":{}} 后的 cr_root/「添卡成功」观测失败；成功态误绑失败小字会让 exact 文案观测失败。
    3) 但同一触发下的残余仍可复现：TC-007 唯一的「无返回控件」步仍是 wait_gone by_id bs_back_btn；bs_back_btn 只定义在 02-Feature/WalletMain/src/main/ets/presentation/pages/BankCardSelectPage.ets 第 141 行（选卡页返回钮），结果页本就不存在该 id，该步恒真；TC-007 没有任何步观察结果页标题栏/返回箭头。
    4) 验收/规格侧仍无否定锚点：acceptance.yaml 全文 forbidden_element_ids 0 处；AC-29（第 244–277 行）checkpoint 只有 required_element_ids 与 swipe LEFT；spec/ui-spec.yaml 结果屏（第 275–333 行）root cr_root 下只有 cr_status_icon/cr_title/cr_desc/cr_guide_image/cr_complete_btn，无 nav_bar/返回节点。故「保留 onBackPressed→true 但同时把 CardOpenResultPage.ets 第 132 行 .hideTitleBar(true) 改成 false」仍能整条通过 TC-007。
    5) 设备侧仍无通过证据：testing/reports/merged-report.md（2026-12-02T10:06:09.515Z）BLOCKER 9 / 裁定 FAIL，device_test_run 仍因 pip install 失败（hylyre-doctor.log）短路，can_claim_done: NO；无 CaseResult/trace/device-test-evidence.json，不能据 TC-007 存在宣称 AC-29 通过。
    结论：confirmed（范围收窄）。测试计划层已补齐的部分（hylyre 通道、完整导航、5 元素、精确文案、左滑与系统返回双窗口）真实生效且不再要求返修；剩余「无标题栏返回箭头」的否定事实仍无机器锚点，与 853359… 同一缺口。作者账本以「计划层做尽 + 设备工具链阻塞」拒修，但没有推翻该残余；在验收责任方补真实否定锚点或明确降级截图/人审通道并给出可复核产物前，AC-29 仍不可判定通过。
  production_paths: []
- issue: open_finding:CR-001
  verdict: confirmed
  evidence: |
    item_fingerprint: 853359e6c48c09019cc82a15f797f9d344204278bbd1481eaa372ce70ecc2bbd
    原件路径: doc/features/bc-openCard-2/cu-open-card-flow/spec/headless-assumptions.jsonl（decline.spec.cr001.ac29-negative-anchor）；原发现签发报告 doc/features/bc-openCard-2/cu-open-card-flow/goal-runs/20261202T061411Z-22b99c/phases/review/review-i4/independent-review-report.md；本次现场 acceptance.yaml（第 244–277 行）、spec/ui-spec.yaml（第 275–333 行）、testing/test-plan.md（第 62 行）、testing/reports/20261202T070826Z-863/hylyre/test-plan.hylyre.md（第 31 行）、02-Feature/WalletMain/src/main/ets/presentation/pages/CardOpenResultPage.ets（第 132–136 行）、framework/harness/scripts/utils/p0-semantic-gates.ts（第 861–876 行）。
    当前观察:
    1) 本指纹要求的验收/规格否定锚点仍未提供：acceptance.yaml 全文无 forbidden_element_ids；AC-29（第 244–277 行）checkpoint 的 action 只有 {type: back, mode: swipe, side: LEFT}，required_element_ids 是 5 个正向元素，assertions 只有 cr_title=添卡成功；expected_result（第 256 行）仍写「左滑与返回手势都被拦截」。spec/ui-spec.yaml 结果屏（第 275–333 行）仍无 nav_bar/返回节点（全文件 nav_bar 只出现在选卡页，第 137 行；bs_back_btn 只在选卡页 must_have，第 123 行）。
    2) 系统返回窗口已在 TC-007 补齐，故本指纹中「TC-007 只执行 swipe LEFT」这一半已被修复：test-plan.md 第 62 行 TC-007 第 5 步「再执行一次系统返回」；派生 TC-007 第 31 行在 swipe 窗口之后有 {"back":{}} ; wait_for cr_root ; wait_for 添卡成功(exact) ; wait_gone 招商银行(exact)。但 AC-29 checkpoint 仍只有 swipe LEFT，未同步第二个窗口；testing 的补丁没有绑定到验收声明（验收侧仍无第二个 checkpoint）。
    3) 反例仍成立：CardOpenResultPage.ets 第 132–136 行仍是 .hideTitleBar(true) + .onBackPressed(() => true)；把 hideTitleBar(true) 改成 false（显示系统标题栏返回箭头）并保留 onBackPressed→true，派生 TC-007 的所有步仍通过（bs_back_btn 永不出现、左滑与系统返回仍被拦截），AC-29 明写的「无标题栏返回箭头」（description 第 247 行）被违反却无任何步能发现。
    4) 作者 spec 账本（decline.spec.cr001.ac29-negative-anchor）主张「系统标题栏节点无 id/文本，Hylyre 无区域缺席原语，自绘 id 只能证明我们没画它」。该主张解释了为什么当前锚点是恒真，但没有推翻「错误实现仍可通过」这一失败；它要求验收责任方在①真实否定锚点 + 实现约定、②截图/人审降级之间定档。当前 acceptance/ui-spec 两者都未发生，故失败仍在。
    5) 机器判据可承载：p0-semantic-gates.ts 第 861–876 行消费 forbidden_element_ids 并要求裸 wait_gone by_id 证据；framework/profiles/hmos-app/skills/device-testing/reference/hylyre-planned-step-fields.md 第 38 行也要求「后置屏与禁止节点由 checkpoint 的 required_element_ids、forbidden_element_ids 承载」。缺口是「错误实现会真实渲染」的锚点 id 与实现约定，不是门禁不支持。
    6) 旁证：spec.md 已收敛为单个 yaml 块（第 39–64 行，fidelity_target=pixel_1to1 生效；spec/reports/merged-report.md 2026-12-02T10:07:08Z 为 BLOCKER 0/PASS），但该报告仍对 4 屏报 ref_undeclared（visual_handoff 包装未补），说明 spec 侧即使现在补否定节点，也仍需先让 handoff ref 被解析；这不改变本指纹的否决结论，但会影响修复顺序。
    结论：confirmed（范围收窄）。系统返回窗口已在 TC-007 补齐，不再要求 testing 重做；剩余「无标题栏返回箭头」仍无机器锚点、AC-29 checkpoint 仍无 forbidden_element_ids、ui-spec 结果屏仍无否定节点，错误实现仍可整条通过。作者以「宿主不可构造」拒修，属于把决定权交验收责任方，不是修复生效；在验收责任方定档并产出可复核证据前，AC-29 记「未验证」。
  production_paths: []
- issue: open_finding:CR-001
  verdict: confirmed
  evidence: |
    item_fingerprint: ceb4fec6b95ea9b8b85cb756f55e5f057ea96ce02e5fdde1837ed910c5568982
    原件路径: doc/features/bc-openCard-2/cu-open-card-flow/goal-runs/20261202T061411Z-22b99c/phases/review/review-i4/independent-review-report.md；作者原件 .../work-unit-author-i5/agent-output.log。
    当前观察:
    1) 计划层已按要求修好且不应回退：testing/test-plan.md 第 62 行 TC-007 为 hylyre，含同 case 导航、结果页身份前置观测、cr_desc 精确文案、{"back":{"mode":"swipe","side":"LEFT"}} 与动作后观测；派生计划同。
    2) 计划侧残余仍可复现：TC-007 的「核对顶部没有标题栏与返回箭头」只写在步骤/预期散文里，唯一机器步是 wait_gone by_id bs_back_btn（选卡页返回钮，结果页恒真）；同一 case 无系统返回 {"back":{}} 窗口。
    3) 该残余归属未变：否定锚点需验收责任方提供（或明确降级截图通道），testing 才能派生 wait_gone；计划不应自造锚点、也不应把散文当断言。
    4) testing/reports/merged-report.md 仍记 device_test_run 及其下游 BLOCKER，无 trace 可证明该项通过。
    结论：计划修订生效但残余仍可复现，判 confirmed（不再要求改 TC-007 的通道/导航/文案）。
  production_paths: []
- issue: open_finding:CR-001
  verdict: confirmed
  evidence: |
    item_fingerprint: 03d2668e1f81ec6a502e5fabcc56548a93b6aced28a8a9946313381689e992eb
    原件路径: doc/features/bc-openCard-2/cu-open-card-flow/goal-runs/20261202T061411Z-22b99c/phases/review/review-i6/independent-review-report.md；作者原件 .../work-unit-author-i5/agent-output.log（第 213–214 行）。
    当前观察:
    1) 重新核对 acceptance.yaml AC-29（第 244–277 行）与 spec/ui-spec.yaml 结果屏（第 275–372 行）：仍无 forbidden_element_ids、无 nav/返回节点；作者 i5 亦在第 213–214 行自认「机器锚点仍需验收/规格责任方补」。
    2) 本报告 CR-007 进一步证实：spec.md 的 Visual Handoff 因两个 ui_change yaml 块被遮蔽，authoritative_refs 未被解析，ui-spec 的 ref_id 全部 ref_undeclared——这意味着即使现在补否定节点，也不会进入参考图/视觉门禁的分母，必须先修 CR-007。
    3) AC-29 的设备证据仍为 0：testing/reports/merged-report.md（09:21:35Z）device_test_run FAIL、无 trace。
    结论：维持 confirmed（spec 侧仍需补否定锚点与返回双窗口；前置是 CR-007 的 handoff 修复）。
  production_paths: []
- issue: open_finding:CR-001
  verdict: confirmed
  evidence: |
    item_fingerprint: 91c32cc19f7d4c1a0d34e206bbdc8dc84bf9081af78fbd679f74501c1c186774
    原件路径: doc/features/bc-openCard-2/cu-open-card-flow/goal-runs/20261202T061411Z-22b99c/phases/review/review-i6/independent-review-report.md；作者原件 .../work-unit-author-i5/agent-output.log（第 213–214 行）。
    当前观察:
    1) testing/test-plan.md 第 62 行与派生计划 TC-007 仍无系统返回 {"back":{}} 窗口、无「无标题栏返回箭头」的机器断言；同一派生计划 TC-011 已两次使用该系统返回原语，说明不是工具能力限制。
    2) testing/reports/merged-report.md 仍记 9 项 BLOCKER（含 device_test_run 与 p0_* 系列），can_claim_done=NO；无 trace 可核对动作前后观测。
    3) 计划侧不要回退已验证有效的部分（hylyre 通道、导航、cr_desc 精确文案、左滑后置观测）。
    结论：维持 confirmed；补齐动作取决于验收侧锚点（本报告 CR-001/CR-007）。
  production_paths: []
- issue: open_finding:CR-003
  verdict: confirmed
  evidence: |
    item_fingerprint: 52639e6fd15b9eb80dd2ecbefa0a45fa11dff116d58ef4d3b8456b0b85038c0a
    原件路径: doc/features/bc-openCard-2/cu-open-card-flow/plan/headless-assumptions.jsonl（decline.plan.cr003.contracts-modules）；原发现签发报告 doc/features/bc-openCard-2/cu-open-card-flow/goal-runs/20261202T061411Z-22b99c/phases/review/review-i6/independent-review-report.md；本次现场 contracts.yaml、ut/reports/merged-report.md、use-cases.yaml、framework/harness/scripts/utils/capability-resolution.ts。
    当前观察:
    1) contracts.yaml 顶层键仍为 state_management/files/interfaces/components/data_models/module_dependencies/change_unit/feature/source，无 modules（用 YAML 顶层键扫描复核）。
    2) 作者 i8 之后的机器结果仍复现原失败：ut/reports/merged-report.md（2026-12-02T09:53:42.198Z）总检查项 61 / PASS 22 / FAIL 6 / BLOCKER 6 / 裁定 FAIL；6 项为 change_unit_dag_required、ut_hvigor_build、ut_hvigor_test、ut_coverage_evidence_mappings_complete、ut_coverage_evidence_resolves、ut_case_per_unit_ac。ut_hvigor_build 详情（第 31–36 行）逐字含 contracts.modules=(缺失)、4 条测试路径 scope-path-not-discovered；ut_hvigor_test 因构建失败短路；can_claim_done: NO。报告仍把修复路由写成「请由原契约写方按本 CU 已授权的冻结路径核对 modules[].name/package_path」。
    3) 同一契约口径问题仍在：ut/reports/merged-report.md 第 122–128 行 boundary_matches_contracts 记 6 处不匹配，都是 use-cases.yaml data_boundaries[].type 的中文描述（如「开卡领域服务」「本机卡片仓储」）不在 contracts.yaml interfaces[].class 的类名集合中。
    4) 作者账本（decline.plan.cr003.contracts-modules）称「就地补 modules[] 两次实测 → capability_input_unresolved: ... contracts@1: input binding stale，已回退」。我未复跑该实验（会改冻结 contracts 字节，超出本次只读复核边界）；但代码判据与该自述一致：framework/harness/scripts/utils/capability-resolution.ts 第 656–678 行把 content_fingerprint 明确列为不放宽项，指纹不等即 throw new Error('input binding stale; return to scope owner'...)。因此这是契约产物完整性缺口，不是产品代码缺陷，也不是作者能在本 run 内合法就地修的项。
    5) 由于 modules 未补、UT 未真实编译/执行，AC-24/26/27/29(unit)/30/31/34/35 与各 BD 的 unit 证据仍无法产出；原发现未被推翻，也未见修复生效。
    结论：confirmed。契约/范围责任方仍需按已授权冻结路径补 modules[]（WalletMain/Phone/AccountManager 的 name/package_path），并在同一冻结窗口把 use-cases.yaml 的 data_boundaries[].type 对齐 contracts.interfaces[].class；按既有入口重新冻结输入后重跑 UT。不要在本 run 内就地改 contracts.yaml（会使绑定失效）。在 modules 补上并重跑前，UT 的 6 项 BLOCKER 与 unit 层证据缺口保持未闭合。
  production_paths: []
```
