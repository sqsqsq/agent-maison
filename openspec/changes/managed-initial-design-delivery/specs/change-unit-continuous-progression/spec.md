## MODIFIED Requirements

### Requirement: Thin progression reuses Goal Mode facts and recovery

The original parent SHALL derive and select from the current ready set and dispatch the shared construction loop directly. CU identity, formal design refs, dependency and authorized write scope SHALL stay bound to the original request. The author consumes their exact design slice and independently assigned promises.

单元完成 SHALL 读取共同的当前候选结果。父层优先恢复本原请求的在途子运行，保持单并发。已有实际可验收的单结果按原请求施工；零正式 CU 不等于缺少施工许可。

caller 返回 `completed` 后，薄循环 MUST 立即重读当前 CU completion；若结果不是 `VALID`，MUST 保留未验证完成缺口，且 MUST NOT 仅因该返回值重复选择同一CU或判验收无进展。caller 返回值本身不得充当完成事实。child 正式完成的报告 SHALL 自动返回原请求重读 P2，不要求人或主 Agent 手动再启动 root。全部适用CU正式完成不代签原部件终点；共同root按原授权继续必要装配/独核，原writer正式记录并重读校验后才使用完成事实。ready_for_component_closure不冒称部件成功。

Enforcement: `harness/scripts/utils/change-unit-progress-loop.ts`, `harness/scripts/utils/change-unit-ready-set.ts`, `harness/scripts/goal-phase-runtime.ts`, `harness/scripts/goal-mode-entry.ts`, `harness/scripts/utils/verify-feature-completion.ts`.

#### Scenario: Three dependent units progress continuously

- **WHEN** fixture 有 A→B→C 三个合法 CU，Goal Mode 每次为选中 Feature 产生可验证 completion
- **THEN** 同一原请求root依次派生并调用A、B、C，每次使用一个当前ready-set步，且三次完成均由既有验证入口确认

#### Scenario: Failed unit stops the outer loop

- **WHEN** Goal Mode 对当前 CU 返回失败、暂停或 awaiting-human 且无 VALID completion
- **THEN** P2 停止选择新 CU，返回同一 run 的恢复/阻塞信息，不把失败投影成 provides 已满足

#### Scenario: Completed return without completion fact makes no progress

- **WHEN** caller 返回 `completed`，但重读后当前 CU completion 仍为 ABSENT、INCOMPLETE 或 INVALID
- **THEN** 公共步骤返回具体未验证完成缺口，由共同协调器按真实可执行工作/等待处理，不循环重启同一Feature或把未知当无进展

#### Scenario: A child report returns to the original delivery

- **WHEN** a direct child report formally completes its CU under an original complete component request
- **THEN** runtime SHALL automatically reread original P2 and select/resume the next legal CU until all applicable CUs formally complete
- **AND** the original coordinator SHALL continue its required component work and consume the formally written and validated original closure, keeping unknown evidence unsatisfied
