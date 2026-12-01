复核范围：按已签范围执行——缺可信前次公开报告、材料或真实差异原件，该缺口保留；本次完整核验当前适用材料，不以作者摘要或 HEAD 冒充上次真实字节。材料核对：ai-prompt.md 归一化 sha256=06c569fc…（与 request.prompt_sha256 一致）；card_open_flow_ut.test.ets sha256=5cb1487d…（与 material 一致）；执行原件 ut-result.WalletMain.json 与 hdc-test.WalletMain.log 记录 total=35、passed=35、failed=0。

      severity: BLOCKER
      details: |
        4 条 [BRANCH-*] 均为流程类用例（驱动 CardOpenService 且使用数据边界替身）。仅 b.success（card_open_flow_ut.test.ets:589-627）与 b.abort（:664-677）对替身做了 called*/callLog 断言；b.duplicate（:629-645）只断言 spyRepo.rows，b.store_failed（:647-662）只断言 rows 与 receivedAddedCardNo，均无调用计数或调用序列断言。
        更实质的缺口一：use-cases.yaml:147-148 与 :168-169 要求两条失败分支 not_called HomeRepository.setPendingAddedCardNo，但 b.store_failed 的探针是 home.getReceivedAddedCardNo()（:653、:660）——该位只由 takePendingAddedCardNo 写入（HomeRepository.ets:37-45），submitCard 失败时即使错误地调用 setPendingAddedCardNo（CardOpenService.ets:220）也不会被这两条断言发现；b.duplicate 完全未断言该 not_called。
        缺口二：没有任何 it() 断言成功 submitCard 会挂起完整卡号。AC-29 用例（:515-524）先手工 setPendingAddedCardNo 再 take，绕过了“写入成功→挂待引导卡号→修订号变化触发 take”的验收序列（acceptance.yaml AC-29 首句、DAG n3/n5）。按本项第 4 条反例规则：片段可全绿而缺失段/错序不被发现，判 BLOCKER FAIL。
      suggestion: |

    blockers: 1
    verdict: FAIL
```

<!-- maison-verifier-result:v1 -->
verifier_subject_id: 327d8bb618472a9432454fdfe7ec55b1f0369ad0d08f3cc7ab1c796ff1243f42
verdict: FAIL
blocker_count: 1
<!-- /maison-verifier-result:v1 -->
