<!-- maison:generated:test-report v1 -->
# 测试报告 — cu-YmMtb3BlbkNhcmQtMgBiYy1vcGVuQ2FyZC0yLW9wZW4tY2FyZC1mbG93

> **模块标识**: `cu-YmMtb3BlbkNhcmQtMgBiYy1vcGVuQ2FyZC0yLW9wZW4tY2FyZC1mbG93`
> **版本**: harness-generated 2026-12-01T00:51:31.382Z
> **日期**: 2026-12-01T00:51:31.382Z
> **测试执行人**: harness（机器生成；agent 观察见 testing/notes.md）
> **对应测试计划**: `doc/features/bc-openCard-2/bc-openCard-2-open-card-flow/testing/test-plan.md`
> **权威 run**: `doc/features/bc-openCard-2/bc-openCard-2-open-card-flow/testing/reports/20261201T005129Z-593/hylyre/trace.json`（trace sha256 14e59612e9138977）

> 本文件由 harness 从 trace / timing / meta / gaps / visual-diff / visual-debt / measure / stability 整份生成，重跑 harness 或 `--report-reconcile-only` 会重写；请勿手改，观察与决策写 `testing/notes.md`。


## 四、通过率统计

| 优先级 | 总用例 | 通过 | 失败 | 阻塞 | 跳过 | 通过率 | 达标阈值 | 是否达标 |
|--------|--------|------|------|------|------|--------|---------|---------|
| P0 | 13 | 13 | 0 | 0 | 0 | 100% | 100% | ✅ |
| P1 | 2 | 2 | 0 | 0 | 0 | 100% | ≥ 95% | ✅ |
| **总计** | **15** | **15** | **0** | **0** | **0** | **100%** | **≥ 90%** | **✅** |

> 通过率 = 通过 / 总用例；unsupported_gap 留在总用例分母、不计入通过（P0 五数口径见 summary.json p0_coverage_integrity.structured）。

---

## 五、结论

**测试结论**: 有条件达标

**按轴结论**（确定性派生）:
- 功能：PASS（hylyre 15/15 通过，失败 0，阻塞 0，trace.outcome=success；显式断言 61/61 通过，自然语言预期跳过 15 条）
- 交互稳定性：UNKNOWN（15 条用例有同键多轮数据）
- 视觉几何：PASS（visual-diff.json 4 屏：bank_card_picker=pass、card_add_result=pass、card_type_sheet__overlay__cts_root=warn、sms_code_sheet__overlay__scs_root=warn）
- 视觉内容：CHECKED
- 视觉样式：CHECKED
