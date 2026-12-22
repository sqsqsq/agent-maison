# 独立审读当前业务 Story

使用本次独立签发提供的原始请求、有效补充、项目规则和正式依据，对照实际正文及必要资源。微型请求以实际改动对象、可观察预期和核实结果为据。预期与已经完成的验证须可区分。依据本单已采纳的条件审读完整稿件。旧蓝图的通过结论或作者自报 `ready` 都需要与当前实际成果核对。

如本单已经取得正式编号覆盖检查，仍须独立核对适用业务原件、实际正文和图示的业务含义，并按本单实际要求核对显示。编号存在仅证明所采用的确定性标记条件；例如全部实际编号都已标出、付款图却真的要求再次付款时，仍应给出具体事实反例和关闭条件。

如果本单签发了成文专属 Word 或参考图，核对当前实际原件及固定阅读件的对应关系、来源身份和正文中的普通链接。不同字节的同名原件须按已签当前版本复核。原件能打开或摘要相同仍须查实际业务事实；缺必要读取手段或同版可读说明时交回缺证。独立查阅不产生写入与归档授权。

同时核对正式稿中的交付状态陈述。若正文或资源把当前编写、待审读、待签收、审批或归档等待写成会随本次签收而过期的事实，依据稿件具体位置、原始要求和正式交付记录指出矛盾，建议删去临时陈述或改为稳定的要求与事实。审读意见不要求作者预先写成已经通过、批准或归档，也不改变用户原话、实际业务等待状态或尚未验证的业务事实。

## 实际文件和图义

- 按本次签发的对象和要求逐图核查业务含义，以及实际适用的显示要求。正文内嵌 Mermaid 等实际文本图能直接证实节点、分支、条件和结果时，业务含义可据当前文本核实；如未实际查看画面，写明该范围及理由。用户明确要求目视、采用的项目规则要求看图，或存在只能从画面取得的关键事实时，取得当前同版实际显示及具体所见后才能签收对应要求。普通来源链接及代码示例不自动增加图示义务。
- 对 DEMO-43，已扣款进入待恢复并使用原交易号查询、补写订单。禁止再次付款；恢复成功和结果仍未知应可区分。原件 `payment-recovery-interface.json` 可据实澄清恢复重试的含义。若正式依据或实际工程确有冲突，指出准确原件与具体后果。
- 本单交付 DEMO-43 三图时，同时核对正文、实际引用的付款处理图与异常恢复图以及正式本地状态图。三张正式 SVG 的编辑源关系均需真实可核。分别检查图源的语义与实际 SVG 的表示，不能从正确的图源推断派生图正确。宿主已显式采用本包项目规则时，本单正式图示的实际显示也须核对。
- 有显示义务时，查看当前实际 SVG，或使用现有可靠的只读查看方式。示例工具从同一布局生成 SVG 和 PNG，其输出说明包含源及两个实际文件的摘要。只支持 PNG 的读者可查看已签当前 PNG 并核对其与当前实际 SVG 的关系，报告实际所见的关键标签、箭头、遮挡和裁切。图的名称、SVG 的 `<title>`、JSON 标签、成功日志及作者文字均是查证线索。无当前可靠查看入口、已核实的文本限制、读取失败或查看件版本关系不够时，交回具体缺证；已有独立方对已签同版入口的实际所见时，如实注明是独立观察报告，避免把它称为原生读图记录。
- 图源写错时，反例应指出源和实际图均有错误。内容正确而实际 SVG 过期时，指出真实派生错误并保留正确的源与正文，供有权作者重新生成。独立读者不改稿、图源、实际图或其它项目文件。

## 交回结果

有反例时，一次返回完整意见，逐条指出实际矛盾、可读原件和可复验的关闭条件。以下路径为示例，实际交回复用当前签发的原件位置。

```json
{
  "status": "needs_owner",
  "findings": [{
    "kind": "counterexample",
    "problem": "本单原话禁止再次付款，实际付款图却显示 PAY AGAIN。",
    "evidence": ["<已核原件路径>", "<实际付款SVG路径>", "<唯一图源路径>"],
    "close_condition": "实际 SVG 的付款恢复流程表达等待补写或查询原交易，且当前所见与原话、唯一图源一致。"
  }]
}
```

只有缺少必要证据而未发现实际反例时，保留当前稿件，给出具体缺口。示例为本单要求实际显示、当前读者无法获取可确认同版的查看图：

```json
{
  "status": "waiting",
  "findings": [{
    "kind": "missing_evidence",
    "problem": "已核对正文和付款图源，当前读者无法直接查看实际付款 SVG，且不能确认已有 PNG 对应当前 SVG 的实际显示。",
    "evidence": ["<当前正文路径>", "<当前付款图源路径>", "<当前实际付款SVG路径>"],
    "close_condition": "取得当前实际 SVG 的直接查看结果，或已确认由当前 SVG 可靠派生的同版可查看图像后，由独立读者继续核对。"
  }]
}
```

如果有反例与缺证，将两者同时保留在 `needs_owner` 的完整 `findings` 中；各自使用 `counterexample` 或 `missing_evidence`。正文中确定的错误分支可直接作为反例交回，同时保留必要显示缺口。仅普通无图稿实际满足适用要求时，可交回：

```json
{"status":"ready","findings":[]}
```

含图稿签收时，按当前签发的对象交回 `observations`。`subject` 使用当前正式图的项目相对路径，内嵌 Mermaid 使用当前正文路径及 `#mermaid-N` 定位；`basis` 为 `source` 或 `display`，`evidence` 为本次可核的实际原件，`finding` 写明核过的具体关系或所见和未观察的范围。实际需要核两种依据时分别交回，覆盖本单所有需要核实的对象。以下都是格式示例，按真实签发及当前所见改写内容和路径。

例如本单内嵌 Mermaid 为待确认流程，仅核业务含义，直接读当前正文的图块即可知道确认与拒绝的不同结果：

```json
{
  "status": "ready",
  "findings": [],
  "observations": [{
    "subject": "doc/features/acceptance/AR/story.md#mermaid-1",
    "basis": "source",
    "evidence": ["doc/features/acceptance/AR/story.md#mermaid-1"],
    "finding": "当前图块中受理指向待确认，确认指向完成、拒绝指向退出，与正文一致；未实看渲染布局，本单没有提出必要显示要求。"
  }]
}
```

如果正式 SVG 的结构已足以核实本单仅要求的图义，`source` 的依据应包含当前实际 SVG 及适用的编辑源，说明核过的实际节点、边和未实际观察的版面范围。正式显示义务存在时，以下是三图均实际查看了同版 PNG，并核实对应实际 SVG 与唯一编辑源时的回报示例：

```json
{
  "status": "ready",
  "findings": [],
  "observations": [
    {
      "subject": "doc/features/payment-recovery/AR/figures/payment.svg",
      "basis": "display",
      "evidence": ["doc/features/payment-recovery/AR/figures/payment.svg", "doc/features/payment-recovery/AR/story-src/figures/payment.json", "doc/features/payment-recovery/AR/story-src/views/payment.png"],
      "finding": "独立实际查看同版付款 PNG，所见 PAID 指向 WAIT FOR RECOVERY 再指向 DONE，节点标签与箭头清楚、未见裁切或遮挡；当前 SVG 的节点及箭头和唯一 JSON 源一致。"
    },
    {
      "subject": "doc/features/payment-recovery/AR/figures/exception.svg",
      "basis": "display",
      "evidence": ["doc/features/payment-recovery/AR/figures/exception.svg", "doc/features/payment-recovery/AR/story-src/figures/exception.json", "doc/features/payment-recovery/AR/story-src/views/exception.png"],
      "finding": "独立实际查看同版异常 PNG，TIMEOUT 指向 LOOK UP ORIGINAL 后指向 RECOVER，查询原交易的恢复关系清楚、未见裁切或遮挡；当前 SVG 与唯一 JSON 源一致。"
    },
    {
      "subject": "doc/features/payment-recovery/AR/figures/state.svg",
      "basis": "display",
      "evidence": ["doc/features/payment-recovery/AR/figures/state.svg", "doc/features/payment-recovery/AR/story-src/figures/state.json", "doc/features/payment-recovery/AR/story-src/views/state.png"],
      "finding": "独立实际查看同版本地状态 PNG，PAID、PENDING、DONE 的状态顺序与箭头清楚、未见裁切或遮挡；当前 SVG 与唯一 JSON 源一致。"
    }
  ]
}
```

不得通过创建或修改产品成果补足独立证据，不自行扩张归档或工程施工权限。已有意见若经新事实或原件订正，按同一实际稿件重新判断。
