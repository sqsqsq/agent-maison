---
name: 完整 App 设计公开现有运行数据流契约并统一键名来源
version: 3.2.0
parent_goal: recursive-self-improvement-e4663087
advances:
  - l1-converge-within-requirement
relation: core
layer: closure
goal_requires:
  - actionable-evidence-feedback
goal_provides: []
real_host_validation: >-
  用正式发布件和中性工程的现有输入，核实作者被指向的文件可以给出适用字段、判断依据及写法，与此前能执行的检查一致。时间和主动发现另据真实运行判断，不为这一项额外开交付。
parallel_authority_added: false
overview: 已有的适用要求在写设计前能够查到。消除同一组字段名在设计验证和交付义务之间的重复定义。
todos:
  - id: fields
    content: 将已有 App 根问题及运行数据流触发条件在现行公开契约中列清，由现行消费者共用键名，保留原范围与职责。
    status: completed
  - id: consistency
    content: 核适用和豁免两侧、范围和身份不变、原错误仍在，并用同源技术候选核实际交付内容。
    status: completed
---

# 让设计作者能查到现有运行数据流要求

## 已确认的问题

[四次完整设计](../verification/RSI第一层_真实结果与探索收敛_20261219.md)里，设计作者在写入前都从实现里读到了同一个字段名并继续检索。[入口](../../harness/scripts/utils/initial-design-delivery.ts#L940)指定作者读的[蓝图 schema](../../harness/schemas/app-component-blueprint.schema.json)只说明 `app_lens` 是对象。[现行工作流](../../skills/reference/app-component-blueprint-workflow.md#L119)说明了十个根问题并要求判定六类触发，但发布资料没有列出后者的准确键和形状。正式校验会逐项拒绝缺失。影响的是作者在开始设计时能否准确表示诸如“这项写入实际影响哪个读取方”的调查结果。

## 收编与保持

1. 在这份 schema 中给出现行完整 App 设计的根答案和 `runtime_flow_trigger_assessment` 形状，明确 `applies`、`evidence_refs`、成立时的真实数据流、没有触发且未列流时的依据与重新触发条件，沿用原运行数据流 schema。保持[原字段含义及适用范围](../../openspec/specs/app-component-blueprint/spec.md#L491)。
2. [根问题](../../harness/scripts/utils/blueprint-views.ts#L72)、[触发判断](../../harness/scripts/utils/runtime-data-flow-check.ts#L77)、[质询](../../harness/scripts/utils/blueprint-questioning.ts#L55)及[交付义务](../../harness/scripts/utils/component-blueprint-obligations.ts#L303)沿原消费者共享键名和顺序。十个根问题与六个触发条件分开。只在现有完整 App 的适用运行视图发生变化时判六项，不放宽真实数据流、后台写入或进程恢复条件。保留原问题类别和位置。不能因为公开形状，在公共入口、非 App 工程、短蓝图或未变化视图上增加校验。
3. 不增加填报内容、角色、运行时提示、原件或门禁。不替作者选择哪种触发成立。不改变来源、指纹、承诺、独立判断或交付要求。若存在可直接使用的同源公开定义，优先复用。

## 验证与停止

用有效完整蓝图做中性对照，核缺根、缺单项、缺全部触发、缺依据、真实触发未给流和合法不适用。原本能通过的仍通过，错误仍由原检查给出，短蓝图、无 App 要求及确认未变化的范围不扩大。核原根题顺序、质询范围、义务身份和来源不变。确认实际发布件包含同一份契约，在它指向的文件中能读回准确写法。

这一改动只证明原有要求不再藏在实现里。模型是否少读了实现、能否更早取得会使它修正判断的实际反馈，留给原有真实运行验证。不能把字段校验通过当作产品做对，也不要求模型减少合理调查。
