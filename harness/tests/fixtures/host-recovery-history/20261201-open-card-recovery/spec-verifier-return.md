### 7.1 汇总表

| id | status | severity | 证据（一行：文件:行 / 引文 / 数值） |
|---|---|---|---|
| acceptance_testable | FAIL | BLOCKER | `acceptance.yaml:401-428`（AC-18）/`:429-463`（AC-19）只有 `action: tap res_done_btn`；`expected_result`（`:408`/`:437-439`）承诺的「左缘右滑不再出现开卡过程页」「过程页均不在栈中」无观察动作、目标屏 forbidden 本就不渲染这些 id；「首页有卡态」用 `home_card_section`（`:419`），该 id 有卡/无卡两态共用（`spec/ui-spec.yaml:687-692`、`HomeTabPage.ets:83-99`） |
