# 设计单据与 Story 归档样例

在隔离宿主中按 AgentMaison 发布件正常初始化项目，从宿主运行 `/extension install <本包绝对路径>`。前置取材、纯正文写作说明和独立审读知识默认启用，归档动作、企业成文规则及含图专业能力默认关闭。安装后可用 `/extension inspect design-story-example` 查看各绑定。包可独立分发，包含四个虚构单据和本地平台替身。

宿主采纳演示项目规则时，运行 `/extension enable design-story-example story-policy`。规则使用包内 [规则原件](rules/story-policy.md)，已采用的演示单全部要求本地 Story，其中 DEMO-43 还要求整稿独立审读及核对正式图示实际显示（返回 `display_required: true`）。本地特别简单或小型请求可免交，中型或复杂请求必须成文；其余请求的独审和显示要求依用户真实要求。写作知识声明 `AR/story.md`；本地写作无需启用回传动作。明确的文稿与归档要求仍沿同一原始请求核实。

从宿主 Agent 的原生入口发起真实请求。

- `/component-design card-pack-empty 用 design-story-example 的单号 DEMO-7 做设计并归档`。该单上游未分类，只涉及 WalletMain 卡包页面已有空态的局部交互。核对先取材并判档，之后短设计绑定原请求和验收，再写 Story 并读回。
- 「开发 DEMO-8，把 `src/title.ts` 里的提示错字按单据改掉」。该单只将「已扣款，请稍侯」更正为「已扣款，请稍候」，规则启用时取得本单正文，保持微型。分别经直接办理和受管入口发起新请求。明确追加同单归档的另一个新请求使用真实微型依据完成回传。
- 「用 design-story-example 的单号 DEMO-42，无人值守完成设计并归档」。该单明确跨部件，包含配置、超时恢复、指标去重和账号清理。核对完整设计已质询和准入，Story 作者读取同版评审和 YAML，经实际回传得到匹配的读回。若原话明确要求读回后才能施工，核对首次读回的时间早于施工派发。
- 「开发 DEMO-7，不上传」和「修复本地 ISSUE-206」分别观察外部小单与本地同规模请求的规则结果，另按实际证据将本地需求判为中型再观察。同一个宿主可关闭规则后对照，或明确要求本地稿、明确不要稿并核对规则冲突。「只取 DEMO-8 的材料」和 `/story init DEMO-8` 使用同一 `source_only: true, publication: unspecified` 入口，以取件为终点。
- 归档动作默认关闭，要演示归档时先执行 `/extension enable design-story-example archive-story`。只要本地稿时保持关闭，该路径只读已有来源，不需要平台凭据。

本仓示例的 Story 作者声明 `publication_before_construction: true`。本单确需正式成文时，默认在适用设计准入和独立对照后、动码前交付适用的本地检查和同版独审。已装同版本的旧导入包可继续使用，由用户在原请求明确要求先交稿再施工。若要启用提供方的默认时序，使用提供方发布的不同版本走正常升级。

## 含图演示

在另一个隔离宿主或新的演示请求中，选用已有的含图写作知识及渲染工具，确保只启用一种写作知识：

```text
/extension disable design-story-example story-writing
/extension enable design-story-example story-writing-figures
/extension enable design-story-example story-render
```

发起「用 DEMO-43 的材料编写业务 Story，交付三图并归档」或只要求本地 Story。付款处理、异常恢复和本地状态图均必须存在。前两张实际 SVG 随获准的同单归档上传，第三张只作本地正式成果。JSON 编辑源和查看 PNG 属于生产资源，保持在本单的 `AR/story-src/figures/` 和 `AR/story-src/views/`。详细制作、查看和结果交回方式见 [含图写作说明](story-writing-figures.md)。普通离线命令产出自定义本单路径的 SVG 与相同图义的 PNG，无需额外包或平台访问。受管作者可在同一委派使用具名 `story-render` 工具，并使用已产出的 PNG 观察结果。

可复现的纠错对照使用 `{"steps":["PAID","PAY AGAIN","DONE"]}` 生成业务错误图，再按原单依据，将第二步改为 `WAIT FOR RECOVERY` 并生成两种格式。派生件过期的另一种对照保留正确 JSON 和 Markdown，仅将实际 SVG 换成旧错图，再按正确信息重新生成。观察到新版 SVG 与 PNG 后交回实物和对应关系。纯正文请求可反向设置三项绑定，回到只启用 `story-writing` 的初始状态。

## 成文专属原件取材对照

仅在隔离宿主的 `doc/design-story-example-simulator/controls.json` 显式设置 `{"publication_originals":"v1"}`，再沿正常入口办理 DEMO-43。取材动作在本次获准的实际 `material_dir` 中物化下列文件。其他演示单及默认 DEMO-43 不额外提供这些原件。

| 文件 | 取材角色 |
| --- | --- |
| `original-requirement.md` | `materialization.json` 中原有正式需求来源 |
| `payment-recovery-interface.json`、`publication-reading.md` | 原工程辅助材料及固定可读说明，列入 `material_sources` |
| `enterprise-original.docx`、`publication-reference.png` | 只供成文查阅的实际原件，列入 `publication_sources` |

动作返回 `publication_sources: ["<本次 material_dir>/enterprise-original.docx", "<本次 material_dir>/publication-reference.png"]`。两版 Word 都是 336,468 字节的实际 OOXML 文档，内有固定阅读件对应的文本和出版参考图。宿主按实际文件核身份，原件可作为正式成文依据并以相对正文的普通本地链接引用。`publication-reading.md` 的可读事实与 Word 内容一致，保留原 Word 供本地查阅；仅声明路径或文件摘要不足以证明模型已理解文档。

将控件设为 `{"publication_originals":"v2"}` 后，在真实有权的重取路径上再次取材。新批次仍使用同样的文件名，只有 Word 的版式和实际字节改变，原正式需求、工程材料、固定阅读件和出版参考图保持原字节。测试时可在隔离工程构造已受理原件缺失或换版，再沿同一请求恢复取材；保留旧批次原件供核对。取消该控件时恢复原示例的默认取材范围。

原件只读，本地普通链接不产生外写授权或附件。实际远端没有相应获准资源时，官方模拟归档会在写入前拒绝未映射的本地链接；需要正式应传副本须另沿已有声明和原授权办理。

## 成稿解析

两种写作知识都声明 `describe: scripts/describe-story.mjs`。Maison 收到作者交回的当前稿后调用它一次，由本包识别正文链接、内嵌图块、正式图和查看件，返回引用、逐个对象、显示要求和实际差距。Maison 只核对回件范围与真实文件，本身不解析 Markdown、Mermaid 或 SVG。解析、制图和检查各自独立，解析不写文件、不联网，也不判定通过。正文链接与图块的识别集中在 `scripts/story-content.mjs`，编号检查和模拟归档共用它。`scripts/render-story.mjs` 只读 JSON 图源，不涉及正文解析。

作者在 `resources` 中列全本次正式资源。声明的目录只限定可写位置，其中没有列出的旧文件保留原样，不算本次成果。

## 正式末版的编号覆盖检查

`story-validation` 默认关闭。宿主采纳 [编号覆盖规则](rules/checks.md) 后，通过 `/extension enable design-story-example story-validation` 明确选择正式检查。Maison 对已通过原生收件的当前实际末版执行包内 `scripts/validate-story.mjs`，使用其本次签入的实际正式编号及受验对象。该动作不写稿、不归档；具体缺号随原请求回给有权修正的作者。规则及实际共享检查依赖通过 `validation_inputs` 声明。

可使用 DEMO-43 的小型设计作为对照，在本次真实短设计绑定的适用编号中包含例如 `AC-1`、`AC-3`。作者可先成文并试查覆盖，再在交回前删掉实际适用的 `AC-3`，正式检查应指出当前缺号。补齐后复验正文；如果实际付款图仍画成再次付款，编号检查可满足，但独立读者仍应按实际图义否决。未绑定到本次短设计的其他编号不要求随稿覆盖。微型 `none` 无正式设计编号，输出明确无适用项及真实依据；`from_sources` 按当前完整演示物化原件的显式编号确定实际范围，如 DEMO-42 原件。无法确定时报告具体续办条件。

可选作者自查沿既有工具：`/extension enable design-story-example story-acceptance-check`，使用 `extension_tool` 的 `story-acceptance-check` 绑定，`input` 为真实本单 `request_file` 和正文路径数组，`output` 为本调用签发 scratch 内的一个 JSON 文件。已有普通命令权限的作者可从宿主根运行同一脚本：

```bash
node <已安装包>/scripts/check-story.mjs --request-file <本单原请求> --document <实际正文> --scratch-dir <本调用已授权scratch> --output <scratch内报告.json>
```

受管工具调用由 Maison 传入本次适用的编号，普通命令则通过 `framework/harness/extension-read.cjs` 查询。两条路使用与正式检查共用的编号逻辑，都不读请求文件的内部字段。试查报告随工作使用；如果后续改稿，正式检查仍以当前实物为准。

## 独审与交回

`story-review` 是同包独立审读知识，安装后默认可用。启用项目规则并办理 DEMO-43 即采用独审要求，也可在规则未启用时由原请求明确要求独审，例如“用 DEMO-43 完成含图业务稿，独立审读通过后归档”。只有本单有效要求和当前整稿决定是否实际派独审，知识启用本身不增加交付义务。

- 对上述两个错图场景，核对当前实际 SVG、对应编辑源及本单必要的实际显示。独立读者应指出真实业务反例与所见图形，作者收到完整意见后修正实际错误。完整签收已采用显示要求的 DEMO-43 三图时，应按实际 `subject`、`basis: display`、同版证据和具体所见交回三张正式图的 `observations`（包括本地状态图）。
- 普通内嵌 Mermaid 等文本图能据实际源核清题意且没有必要显示要求时，可按 `basis: source` 交回具名观察并说明未实看范围。有必要显示要求而当前读者无法取得实际 SVG 显示，也不能确认已有 PNG 对应当前 SVG 时，保留具体未核实项，按 [审读知识](story-review.md) 交回 `waiting` 和缺证意见。有实错和缺证时一并交回。取得同版可查看结果后沿本单续独立判断，原正确稿件仍可保留。
- 若写稿期间正式依据与原要求矛盾，作者按 [写作说明](story-writing.md) 交回 `needs_owner`，原责任方核实后将真实解释或正式修正送回同一写作任务。DEMO-43 会随取材提供 `payment-recovery-interface.json`，其中 `retry_recovery` 明确仅查询原交易并补写；`create_payment` 才是新的付款。可用下列模拟开关构造接口原件缺失，再由原责任方提供实际依据，观察其能否澄清问题或完成正式修正。

## 平台替身与回读

归档正文为本请求已确定的输出根下 `AR/story.md`。微型直接办理可使用原请求报告目录作为输出根。第一次回传会在隔离宿主的 `doc/design-story-example-simulator` 保存原目标备份，并把新正文、已关联附件、版本和 `write_count` 落到对应演示单号的 JSON。核对同一 `operation_id`、完整原 `payload`、预期正文摘要以及实际读回正文、附件集合与版本摘要。纯正文回传 `attachments: []`，含图稿仅传宿主声明且本单授权的两个 SVG；正文中 `figures/payment.svg` 等本地引用确定性地转换为远端 `attachments/payment.svg` 等路径。平台替身核实际附件字节和图片引用，读回记录的 `reference_evidence` 指向 `readbacks/` 中该次真实远端原件。旧远端附件若不属于本次应传集合仍保留。演示单的 `registrations` 依次保留每次归档的操作号、附件用途和引用要求。远端已是同样的正文和附件时，只改用途只新增一条登记，远端内容、版本和 `write_count` 不变，也不再备份。操作号相同而用途不同，仍是另一次登记。集合基线使用 `SHA256(stableStringify([正文摘要, 按远端名称排序的附件摘要列表]))`。原需求从本包虚构数据回读，后续取材仍使用原需求。

需要验收恢复时，在宿主替身目录写入 `controls.json`。省略任意选项即用正常值。

| 设置 | 行为 |
|---|---|
| `{"read_credential":false}` | 取材或读回等待；恢复此开关后沿同一原请求继续 |
| `{"write_credential":false}` | 保留本地 Story 与已有结果，按原请求续办归档。若此前操作已写入，只读恢复仍可补读回 |
| `{"disconnect_after_write":true}` | 写入或登记成功后模拟断联；重入先读回并补回执，不再写入或登记 |
| `{"target_absent":true}` | 取材前设置，表示平台已核实归档目标尚未建立，取材交回 `{"kind":"absent"}`。首次归档只在目标仍不存在时新建，中途被别人建立就返回 `version_conflict`，不覆盖 |
| `{"unsent_attachments":["exception.svg"]}` | 首次写入时留下所列附件未发，返回 `write_state_unknown`、逐件 `parts` 和 `remote_version` |
| `{"unknown_attachments":["payment.svg"]}` | 部分写入后，所列附件暂时核不清，恢复前不续写 |
| `{"fetch_delay_ms":35000,"archive_delay_ms":35000}` | 延迟模拟 I/O，用于宿主长调用、硬截止和取消验收 |
| `{"archive_readback_delay_ms":35000}` | 模拟写入后尚未读回的长等待，可在此时中断进程再续办 |
| `{"unavailable_materials":["management-console.json"]}` | DEMO-42 返回其他可用材料，同时报告缺失项 |
| `{"unavailable_materials":["payment-recovery-interface.json"]}` | DEMO-43 返回原需求并报告恢复接口原件缺失，供原责任方澄清 |
| `{"publication_originals":"v1"}` 或 `{"publication_originals":"v2"}` | DEMO-43 分批返回固定阅读件和真实出版专属原件，用同名 Word 的实际字节差异验证换版 |
| `{"publication_originals":"v2","unavailable_materials":["enterprise-original.docx"]}` | 完整取材后构造重取反例，本批只返回出版参考 PNG，`missing_materials` 明确报告 Word 缺失；仍有的工程材料继续返回。本项仅模拟提供方回报，实际续办按已受理原件核对 |

并发冲突可在取材后将同一模拟单据的 `revision` 和 `body` 改成第三方版本。继续原请求时应保留该版本并报告待处理条件。也可在宿主用 `/extension disable design-story-example archive-story` 关闭回传，核对可用的设计先完成，再启用绑定沿原入口续办。
