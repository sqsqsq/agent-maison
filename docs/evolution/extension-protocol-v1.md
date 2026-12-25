# Extension 接入协议

实例扩展由本地来源包、宿主管理选择和实际消费者共同决定。发布件中的管理入口负责安装、启停、校验及项目入口物化。宿主在 `framework/harness` 安装运行依赖后，从该目录运行本文的命令。例子使用默认扩展根 `doc/extensions`，宿主可用 `paths.extension_dir` 指定其他项目相对目录。

## 1. 包怎么组织，每个字段写了会发生什么？

一个来源目录提供一个插件。插件 ID、Skill ID 与绑定 ID 应随升级保持稳定。安装后，扩展根的 `manifest.yaml` 记录宿主选择，每个 `<插件ID>/manifest.yaml` 保存同名插件的提供方声明。一个包可同时提供多个 Skill，提供方自行决定包内目录。下面是随包可直接安装的 [design-notes](../operations/samples/design-notes/) 示例，含一条知识和一个作者动作。

```text
design-notes/
├── manifest.yaml
├── knowledge/
│   └── design-notes/
│       └── guide.md
└── skills/
    └── design-notes/
        └── SKILL.md
```

`manifest.yaml`

```yaml
schema_version: "2.0"
kind: plugin
name: design-notes
version: "1.0.1"
description: 设计前核对需求与待确认问题。
provides:
  skills:
    design-notes: skills/design-notes/SKILL.md
bindings:
  guide:
    at: component-design.before_discovery@1
    kind: knowledge
    ref: knowledge/design-notes/guide.md
    enabled_by_default: true
  note:
    at: component-design.before_discovery@1
    kind: action
    ref: design-notes
    enabled_by_default: true
```

`knowledge/design-notes/guide.md`

```markdown
# 设计前核对指南

从需求原件摘出可验收的约束，每条保留来源位置。另列可能改变设计的待确认问题，说明它影响的决定。
```

`skills/design-notes/SKILL.md`

```markdown
---
name: design-notes
description: 在允许写入的蓝图目录中记录设计前核对结果。
---

# 设计前核对记录

在设计前动作中使用本次送达的核对指南和需求原件。获得当前蓝图目录的写入授权后，向该目录下的 `notes.md` 写入两节“可验收的约束”和“待确认的问题”。已有合适笔记可回读复用，有未经授权的现有内容时保留原件并写明冲突。

回读笔记，核对每条约束的来源位置及待确认问题所影响的设计决定。按实际结果在原作者交回中记录产物路径。缺少需求原件或写入授权时记录 `skipped` 及原因。
```

`provides.skills` 可省略。声明时使用 Skill ID 到包内入口路径的映射，例如 `handover: skills/handover/SKILL.md`。每个值须指向随包提供、安全且可读的普通 `SKILL.md`。Skill ID 列表、字符串和对象列表都会报格式错误。物化、调用和动作绑定共同使用该声明。普通 Skill 连同随附资源可直接安装，裸来源根须有有效 `SKILL.md`，安装时导入到 `skills/<Skill ID>/`，生成含实际路径的包清单并公布手动入口。

知识与 Hook 的 `ref`、承载脚本、`cwd` 和 `outputs` 都以插件根为基准。`MAISON_EXTENSION_ROOT` 指向当前插件目录。宿主的导入指纹以插件相对路径记录，MCP 产物和显式 `project_outputs` 以宿主工程根为基准。路径使用 `/` 并须落在声明的边界内。Skill 与 MCP 动作绑定的 `ref` 分别使用对应的 Skill ID 或 MCP 动作 ID。

### 宿主清单

由管理入口生成和维护。空根的内容为 `schema_version: "2.0"`、`kind: host`、`plugins: {}`。表中记录安装来源、团队开关、绑定选择和导入文件归属。

<!-- BEGIN GENERATED host-fields -->
| 字段路径 | 必填 | 默认 | 运行效果 |
| --- | --- | --- | --- |
| `schema_version` | 是 | — | 宿主清单协议版本。 |
| `kind` | 是 | — | 标记顶层安装登记。 |
| `plugins` | 是 | — | 每个键对应同名插件目录。仅登记的包参与运行。 |
| `plugins.<插件ID>.source` | 是 | — | 安装来源记录。带清单导入包的目录仅供查看，首装或新版清单提交时更新。裸 Skill 使用 `bare-skill:<插件ID>` 标记。 |
| `plugins.<插件ID>.enabled` | 是 | — | 宿主的整包开关。 |
| `plugins.<插件ID>.bindings` | 是 | — | 宿主对各绑定的开关。重装保留已有选择。 |
| `plugins.<插件ID>.files` | 是 | — | 受管导入文件的插件相对路径与 SHA-256。退出时用于核对所有权。 |
| `plugins.<插件ID>.in_place` | 可选 | — | 就地登记自有包。卸载时保留来源文件。 |
| `plugins.<插件ID>.binding_overrides` | 可选 | — | 宿主保存的按绑定时点覆盖，取代提供方的 at 和 phase。 |
| `plugins.<插件ID>.binding_overrides.<绑定ID>.at` | 是 | — | 校验通过的版本化时点 ID。 |
| `plugins.<插件ID>.binding_overrides.<绑定ID>.phase` | Feature 和 harness 时点必填，项目时点省略 | — | 当前 workflow 中选定的阶段。 |
<!-- END GENERATED host-fields -->

### 插件清单

提供方在包内维护 `kind: plugin` 清单。宿主自有包也用同一结构。字段表由 [扩展清单 schema](../../specs/instance-extension-manifest.schema.yaml) 生成。

<!-- BEGIN GENERATED plugin-fields -->
| 字段路径 | 必填 | 默认 | 运行效果 |
| --- | --- | --- | --- |
| `schema_version` | 是 | — | 提供方清单协议版本。 |
| `kind` | 是 | — | 标记插件目录内的提供方声明。 |
| `name` | 是 | — | 稳定的插件 ID。安装后与目录名及宿主登记键一致。 |
| `version` | 是 | — | 由提供方维护的包版本，用于核对升级与本地产物就绪。 |
| `description` | 可选 | — | 面向读者的能力简介。 |
| `framework_compat` | 可选 | — | 向读者描述适用的框架版本范围。 |
| `provides` | 可选 | — | 手动 Skill 及既有消费者可用的资源。 |
| `provides.skills` | 可选 | — | 手动 Skill ID 到本包入口路径的映射。 |
| `provides.skills.<Skill ID>` | 可选 | — | 插件根相对路径，须指向随包提供、安全且可读的普通 SKILL.md。 |
| `provides.mcp_actions` | 可选 | — | 声明宿主角色调用的 MCP 工具及产物。连接与凭据由宿主管理。 |
| `provides.mcp_actions.<动作ID>.tool` | 是 | — | 宿主 agent 可见的工具 ID。 |
| `provides.mcp_actions.<动作ID>.required` | 是 | — | 影响既有消费者是否要求产物。 |
| `provides.mcp_actions.<动作ID>.severity` | 可选 | `"MAJOR"` | 所需产物缺失时由既有消费者使用的严重级别。 |
| `provides.mcp_actions.<动作ID>.produces` | 是 | — | 要核对的宿主工程根相对产物路径。 |
| `provides.mcp_actions.<动作ID>.usage` | 是 | — | 面向作者的工具使用说明。 |
| `provides.capabilities` | 可选 | — | 将键映射到原 harness capability registry 的本地 provider 和严重级别。 |
| `provides.capabilities.<能力键>.provider` | 是 | — | 插件根相对的 capability provider 路径。 |
| `provides.capabilities.<能力键>.severity` | 是 | — | 原 capability 检查使用的严重级别。 |
| `provides.phase_rules_overlays` | 可选 | — | 为指定阶段追加本包规则 YAML。值为插件根相对路径。 |
| `provides.skill_assets` | 可选 | — | 按 Skill 与资源键指定插件根相对路径，覆盖 profile 同键资源。 |
| `bindings` | 可选 | — | 稳定的绑定 ID 与其自动投递声明。 |
| `bindings.<绑定ID>.at` | 是 | — | 使用时点表中已发布且带版本的 ID。 |
| `bindings.<绑定ID>.purpose` | 仅 request.delivery@1 必填 | — | 本单交付中使用该资源的用途，同一插件除 tool 外每种用途只可启用一项。 |
| `bindings.<绑定ID>.phase` | Feature 和 harness 时点必填，项目时点省略 | — | 使用当前 workflow 中的有效阶段。 |
| `bindings.<绑定ID>.kind` | 是 | — | 按时点选择知识或动作。 |
| `bindings.<绑定ID>.ref` | 是 | — | 知识、lifecycle hook、设计取材及交付资源填插件根相对路径。专用动作脚本须为 .mjs。作者 Skill 或 checker MCP 贡献填对应 ID。 |
| `bindings.<绑定ID>.summary` | 可选 | — | 显示在知识索引中的摘要。 |
| `bindings.<绑定ID>.document` | 仅交付用途 author 必填 | — | 成果入口文件，相对本单 output_root，格式由提供方决定。其他绑定不可声明。 |
| `bindings.<绑定ID>.publication_before_construction` | 仅交付用途 author 可选 | `false` | 原请求确需正式交付时，默认先完成本地成文、适用检查及同版独审再施工；此声明不产生必交义务或外写授权。 |
| `bindings.<绑定ID>.write_paths` | 仅交付用途 author 可选 | — | 成果入口之外的本单专业写入位置与成果用途，按实际需要核定并签发。 |
| `bindings.<绑定ID>.write_paths[].path` | 是 | — | 相对本单 output_root 的文件或专属资源目录，不得与成果入口或其他声明重叠。 |
| `bindings.<绑定ID>.write_paths[].match` | 是 | — | 精确文件或本单独占子目录。 |
| `bindings.<绑定ID>.write_paths[].purpose` | 是 | — | 此资源的业务用途。 |
| `bindings.<绑定ID>.write_paths[].delivery` | 可选 | `"local"` | 生产输入、正式本地成果或正式且应归档的资源，外写仍需用户明确授权。 |
| `bindings.<绑定ID>.write_paths[].required` | 仅正式成果可选 | — | 本次适用声明下需要实际存在的资源。 |
| `bindings.<绑定ID>.write_paths[].editor_source_required` | 仅正式成果可选 | — | 此正式资源每个实际文件须具有唯一且有内容的本单编辑源，允许源内嵌在成果入口。 |
| `bindings.<绑定ID>.write_paths[].remote_name` | 仅 archive 精确文件可选 | — | 归档附件的确定名称，目录项使用目录内相对路径。 |
| `bindings.<绑定ID>.describe` | 仅交付用途 author 可选 | — | 包根相对的只读解析脚本，由宿主调用，交回当前成果的引用关系、待核对象和发现。 |
| `bindings.<绑定ID>.description_inputs` | 仅声明 describe 时可选 | — | 解析脚本实际依赖的包根相对确切文件路径数组，宿主核真实普通文件和摘要。 |
| `bindings.<绑定ID>.validation_inputs` | 仅交付用途 check 可选 | — | 正式检查实际依赖的包根相对确切文件路径数组，宿主核真实普通文件和摘要。 |
| `bindings.<绑定ID>.indexes` | 仅 project.entry@1 的 knowledge 可选 | — | 企业、项目各自维护的原生知识清单。每份清单含 entries 数组，条目的 path 相对该清单所在目录，enabled 决定启停，其余字段由提供方解释。清单和条目都留在插件目录内，项目原件不计入安装 files。 |
| `bindings.<绑定ID>.indexes[].path` | 是 | — | 插件根相对的 YAML 清单路径。 |
| `bindings.<绑定ID>.indexes[].optional` | 可选 | — | 项目首次未适配时可以没有这份清单。损坏或采用后消失仍报缺口。 |
| `bindings.<绑定ID>.enabled_by_default` | 可选 | `false` | 插件首装并启用时采用的绑定开关。可选的交付规则、正式检查和外写须由宿主显式启用。 |
| `bindings.<绑定ID>.required` | 可选 | `false` | 选中后资源不可用时，在实际消费者处报告依赖缺口。与 enabled_by_default 同时用于交付规则时，表示启用插件即采用的只读规则，升级首次引入时也自动采用，宿主已关闭的保持关闭并报告冲突。 |
| `activation` | 可选 | — | 由提供方定义准备、显式启用和退出的步骤。 |
| `activation.steps` | 是 | — | 启用按声明顺序运行，退出按逆序撤回。 |
| `activation.steps[].id` | 是 | — | 插件内唯一的稳定步骤 ID。 |
| `activation.steps[].cwd` | 是 | — | 插件相对工作目录。用 “.” 表示插件根。 |
| `activation.steps[].run` | 是 | — | 可执行程序及参数数组。 |
| `activation.steps[].scope` | 是 | — | local 是可重复生成的本机包内文件。repo 由维护者显式执行与退出，适用于共享文件或非文件效果。 |
| `activation.steps[].outputs` | 是 | — | 本步独占的插件相对输出。local 必须声明输出，非文件效果填空数组。 |
| `activation.steps[].ready` | 是 | — | 声明如何判断本工作区产物或效果已就绪。两种写法选一。 |
| `activation.steps[].ready.version_file` | 与 check 二选一 | — | 插件相对 JSON 产物路径。指定版本字段的值须等于插件 version。 |
| `activation.steps[].ready.version_field` | 可选 | `"plugin_version"` | 使用 version_file 时可选的顶层 JSON 键。 |
| `activation.steps[].ready.check` | 与 version_file 二选一 | — | 只读检查程序及参数。退出码 0 表示当前版本所需效果已就绪。 |
| `activation.steps[].project_outputs` | 仅 repo 可选 | — | 显式 repo 步骤管理的宿主工程相对输出，须位于扩展根以外。 |
| `activation.steps[].undo` | repo 步骤必填 | — | 显式退出时运行的可重复命令，只撤销当前实例效果。 |
<!-- END GENERATED plugin-fields -->

## 2. 能注入哪些时机？

版本化时点、资源和实际消费者来自随包的 [lifecycle hooks schema](../../specs/lifecycle-hooks-schema.yaml)。先对目标宿主运行 `extension inspect` 或 `extension inspect --json`，即使没有扩展也可以查完整时点。Feature 和 harness 的阶段以宿主当前 workflow 为准，Feature 时点要求实际的 Feature 阶段。

<!-- BEGIN GENERATED supported-timings -->
| 时点 ID | 实际触发时刻 | 范围与阶段 | 消费者 | 资源 |
| --- | --- | --- | --- | --- |
| `project.entry@1` | 物化项目入口时生成供项目维护者和作者阅读的随仓知识索引。 | 项目，省略 `phase` | AGENTS.md / CLAUDE.md | `knowledge_file` |
| `feature.before_phase_work@1` | 作者动笔前接收适用的知识、Skill 和已登记动作。 | Feature，填有效 `phase` | 工作单元作者 / 具名请求准备 | `knowledge_file`、`skill`、`mcp` |
| `feature.before_phase_verify@1` | 旧检查前登记，仅供检视。 | 已退役，登记仅供检视 | extension inspect | `mcp` |
| `feature.after_phase_verify_before_close@1` | 旧收口登记，仅供检视。当前独立核验使用工作单元的实际原件。 | 已退役，登记仅供检视 | extension inspect | `mcp` |
| `component-design.before_source_binding@1` | 原生设计前门核实本请求的外部来源定位与选择后，在首次选择设计深度及绑定来源之前准备材料。 | 项目，省略 `phase` | component-design 统一前门（直接或受管入口） | `hook_script` |
| `component-design.before_discovery@1` | 绑定蓝图、需求来源和写入范围后，P1 事实发现与首次设计写作前。 | 项目，省略 `phase` | component-design 作者（直接或受管入口） | `knowledge_file`、`skill` |
| `request.delivery@1` | 原请求已受理，办理本单附带成果时按绑定声明的 purpose 选用资源。作者可声明本单必需的成果默认在施工前完成本地签收，是否必交仍由原请求和采用的规则决定。 | 项目，省略 `phase` | `knowledge_file`：author 交本单受限作者，review 交本单独立读者；`hook_script`：rule 判断本单是否须交付成果，tool 由受限作者按需调用，check 在收件后检查当前成果，external_write 仅在本单外写获准时执行 | `knowledge_file`、`hook_script` |
| `harness.pre_phase@1` | 普通检查分支开始时，阶段状态写为 running 之后。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.pre_check@1` | 普通检查开始时，在 checker 及其扩展产物检查之前。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.post_check@1` | 阶段 checker 结束后，违规分类之前。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.on_violation@1` | 按普通检查分支已分类的 BLOCKER 或 MAJOR 违规逐项触发。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.pre_verifier@1` | 检查末尾第一个收尾事件，在判断是否签发验证请求之前。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.on_context_load@1` | 检查末尾，位于 pre_verifier 和 post_verifier 之间，在判断是否签发验证请求之前。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.post_verifier@1` | 检查末尾，位于 on_context_load 和 post_phase 之间，尚未判断是否签发验证请求。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
| `harness.post_phase@1` | 检查末尾最后一个收尾事件，在报告落盘和判断是否签发验证请求之前。 | harness，填有效 `phase` | `hook_markdown`：本轮实际组装的 verifier 提示；`hook_script`：harness checker（脚本结果）；本轮实际组装的 verifier 提示（片段） | `hook_markdown`、`hook_script` |
<!-- END GENERATED supported-timings -->

表中的资源种类对应清单的 `kind` 和 `ref`。`knowledge_file` 与 `hook_markdown` 用 `kind: knowledge`，`ref` 填插件根相对路径。`skill`、`mcp` 和 `hook_script` 用 `kind: action`，`ref` 分别填 Skill ID、MCP 动作 ID 或插件根相对的 `.mjs` 路径。

`project.entry@1` 在入口物化时为已启用的静态知识生成可随仓阅读的项目相对链接。需要逐 clone 生成的本地产物可绑定到实际发出准备请求的消费者。

知识条目分散在多个文件时，`project.entry@1` 的知识绑定可以用可选的 `indexes` 指向条目清单，不必把条目全部写进入口说明。`path` 相对插件目录，清单使用 `entries: [{path, enabled}]`，其中的 `path` 相对清单所在目录。尚未建立的清单标 `optional: true`；用过之后又丢失的，仍会报告缺失。Maison 只负责定位、核对启停和文件身份，条款的适用条件与例外由插件说明。索引内容不会因为被引用就归插件所有，也不会因此取得写权。

```yaml
project-knowledge:
  at: project.entry@1
  kind: knowledge
  ref: knowledge/README.md
  indexes:
    - {path: knowledge/manifest.yaml}
    - {path: project/manifest.yaml, optional: true}
```

普通检查末尾依次发出 `pre_verifier → on_context_load → post_verifier → post_phase`，随后才判断是否签发 verifier 请求。

宿主可以为已装绑定保存时点选择。例如，来源按 `feature.before_phase_work@1 / coding` 投递，宿主可执行 `extension enable wallet-rules guide --phase review` 改为评审阶段。也可同时指定 `--at feature.before_phase_work@1 --phase review`。项目级时点省略 `--phase`。已有启用结果完好时，改选阶段只改变后续投递。升级后已存选择失效时，检视会点名受影响绑定，宿主可重新选择。

## 3. 谁消费知识和动作，怎么交回？

设计前知识会以内联正文或项目相对回读路径送给当前蓝图作者。收到路径的作者应打开原件。设计前动作发送 Skill 路径及本次授权的写入目录。作者按 Skill 说明和请求约束执行，交付仍在原蓝图请求中。Feature 动笔时点由当前 Feature 作者使用，MCP 声明产物沿各时点的 checker 或收口检查验证。宿主 agent 自行检查工具是否可见并负责认证、执行和脱敏。Hook 的 `.mjs` 接收 stdin JSON context，stdout 返回 JSON，例如 `{"ok":true,"promptFragments":["核对记录"]}`。Hook Markdown 与脚本片段由实际组装的 verifier 提示消费。

在原作者交回中，每条实际参与的绑定各写一行，行首用 `extension-result:`，后接 JSON 对象。正文中的代码块展示两行原始内容，实际回执不加代码围栏或项目符号。

```text
extension-result: {"ability":"design-notes","binding":"guide","status":"read","artifacts":["doc/extensions/design-notes/knowledge/design-notes/guide.md"],"reason":"已读取指南。"}
extension-result: {"ability":"design-notes","binding":"note","status":"generated","artifacts":["doc/features/demo/blueprint/notes.md"],"reason":"已写入并回读本次核对记录。"}
```

`ability` 与 `binding` 使用本次发放的 ID。`status` 使用 `read`、`reused`、`generated`、`skipped` 或 `failed`。`artifacts` 填确已使用或生成的宿主根相对路径，无产物填写 `[]`。`reason` 说明实际动作、业务结果或具体缺口。准备输出列出本次已发放的输入，原签发请求及实际交回提供消费证据。由 checker 消费的贡献使用原 checker 报告。

### 工程独立核验的共享知识

宿主在现有 `project.entry@1`、`component-design.before_discovery@1` 或实际相关工程阶段的 `feature.before_phase_work@1` 中选择的 `kind: knowledge`、`knowledge_file` 可作为工程事实、术语和规则原件，在本单授权内供设计作者和独立工程角色查阅。提供方应把共享原件与仅供作者使用的写作和动作指导、私密输入分开；例如公共付款恢复规则放工程 knowledge，作者的执行方式留在相应 Skill，附带成果的审读方法放进 `purpose: review` 的说明。已有工程原件保持原来源权威，安装或启用知识本身不授予读写或平台权限。

这项只读交接由原有角色在实际签发中消费，不增加时点或阶段：

| 当前实际角色 | 共享知识范围 |
|---|---|
| 初次独立用户预期 | 只依据原用户来源、实际参考附件和用户明确指认的规范，维持原始承诺编号与权威链。宿主默认扩展知识不进入该首签 |
| 同版设计独立对照（含实际设计修复发布后的必要复核） | 共同查阅项目入口、设计前知识及当前相关工程阶段的动笔知识。实际范围包含工作流中适用的 coding、review，按原请求选定阶段及正式设计验收等真实依据再确定相关 UT、testing 等 |
| 单结果、CU 工程独核及父层组合 | 同样的项目/设计公共知识，加当前实际施工与检查所涉工程阶段的动笔知识。普通施工含 coding 与实际适用的 review；按已有工程义务和本次实际选择的工具纳入其关联阶段，允许调用的全部工具集合不直接决定检查范围。当前组合及只核验按各自实际职责判断，父组合不凭空附加 coding 或普通通读；没有附带成果的工程请求也沿这一范围。原本无需独立调用的特别简单直改不额外增加核验角色 |

独立签发由 loader 解析宿主实际启停、有效时点覆盖和当前资源，形成 `extension_verifier_knowledge` 只读材料。项目入口生成的静态索引用于导航，当前独核依据仍按真实宿主选择和签发确定。以下展示其中的可用条目，实际值由现有签发入口取得：

```js
{
  extension_verifier_knowledge: {
    phases: ['coding', 'review'],
    host_manifest: 'doc/extensions/manifest.yaml',
    host_status: 'usable',
    bindings: [{
      ability: 'finance-guidance', version: '2.0.0', id: 'coding-guidance',
      plugin_manifest: 'doc/extensions/finance-guidance/manifest.yaml',
      at: 'feature.before_phase_work@1', phase: 'coding',
      selected: true, enabled: true,
      path: 'doc/extensions/finance-guidance/rules.md',
      resource_sha256: S,
      summary: '付款恢复及错误码规则'
    }]
  }
}
```

`S` 是当前实际原件的完整 SHA-256。`phases` 是实际签发范围，`host_status` 可为 `absent`（无清单）、`usable` 或 `unreadable`，可定位时带清单路径及实际诊断。`selected` 表示宿主真实选择，`enabled` 表示该项在本次核验中具备可用原件。启用且经原有读取界核准的知识附实际原件路径及摘要；已选但不可用的项保留实际诊断；停用项供辨别选择状态及原件是否仍纳入依据。无插件或有效空集合可以核实，与清单不可读或局部知识不可用不同。实际项目的共享原件按当前角色和阶段筛选，无须作者先在蓝图登记，无须扫描其它目录或把原有作者 `extension-result`、提示、自评、动作、MCP 声明及附带成果专用知识送给独立方。该交接不运行包激活、准备、清理或其它脚本。

独立方沿真实只读能力回读原件并判断适用性、实际差距及关闭条件；知识索引只证明已提供实际查阅定位，不能证明已经理解或产品已满足。知识仅在确属实际要求或已有工程约束时影响核验。可选或不相关知识不增加门禁，确需而无法取得的原件按原核验缺证办理。已有用户承诺和真实反例保持原有事实依据。

施工独核的编号判词可在原 `evidence` 中引用本次已签且启用的知识原件，以 `路径#L12-L14`、`路径#实际逐字内容` 或 JSON Pointer（如 `路径#/rules/0`）定位。协调器核当前知识选择、包版本、签发路径和原件摘要，再按真实内容核具体定位，通过的辅助规则依据在判词中记录为 `knowledge_evidence`。它不能替代当前候选的实际产品观察、受管工具实跑、测试结果或原用户承诺的证据。宿主和插件清单的路径及启停信息用于定位来源和选择，清单原文不属于此次已签知识内容；未签原件或不能核实的引用不能作为正式观察。

设计对照如发现具体工程规则差距，优先关联受影响的既有用户预期编号；确无该编号时，在该独立回报中以 `knowledge_findings` 提供当前已签原件和实际设计差距，例如：

```js
{
  knowledge_findings: [{
    knowledge_ref: {
      path: 'doc/extensions/finance-guidance/rules.md',
      sha256: S
    },
    design_ref: '<当前设计实际位置>',
    difference: '恢复失败时缺少规则明确要求保留的错误码 E1。',
    close_condition: '核对当前实际规则和适用范围，设计明确保留 E1 或给出可核实的不适用依据。'
  }]
}
```

该条真实发现沿原有权作者的反馈办理，实际签发与交回关联原独立对照的 `comparison_invoke_id`；不创建用户承诺编号、改变已有 CU 归属或赋予新的设计写权限。原作者可调查、修正或有据提出不适用。实际设计修复正式发布后，当前有关联已选工程知识时，将真实修复发布时的版本和产物摘要记录为既有 `basis.design_repair_publication` 的一部分，核当前设计与原对照的适用性，必要时由同一现役独立角色复核。普通作者交回不凭空产生新的正式修复发布事实；已送达且仍适用的意见沿其原处理结果消费，无真实新依据时不反复派评。旧设计质询原件继续按其实际历史身份和已签原件读取；本机制不恢复已退役的全卷或修复质询调度。施工核验仍使用原编号判词和通读缺陷的反馈形状。

办理附带成果时，项目入口的共享知识（含 `indexes` 里各处条目）同样可用，提供方不必把条目抄进规则返回的 `rule_refs`。成果作者的任务列出这些原件的位置，专业工具可以把它们作为输入，独立读者可以引用条目原件，清单只供查找。两类依据变化后的处理不同：

- `rule_refs` 里的文件变化，成文依据随之变化，稿件回到原作者。
- 只有共享知识变化，例如新增条目、启停或同路径换版，稿件保留，由原独立读者重判是否适用。无关或已经满足时恢复签收，不符时按普通审读意见退回作者。

本单不要求独立审读时没有重判这一步，必须遵守的规则仍应列入 `rule_refs`。

当前独立判断按实际角色范围、相关有效选择、包版本和原件摘要复用。同文件名换内容、从无相关知识到实际启用、从启用到停用、相关原件不可用或在途换版，都须复核受影响的旧结论。仅涉及附带成果的开关、无关阶段或绑定、清单的无关编辑不触发相关工程复核。真实在途管理继续遵守现有签发和占用约定，实际相关变化使旧交回不能代替当前判断；可核历史原件和用户订正仍保留。工程知识版本与产品候选身份分别核对，已有有效施工、测试及设备原件按实际适用范围复用。只读状态可报告当前知识适用性缺口，不签发新工作；尚在办理的原请求沿原有责任方重核，已正式完成的历史 Goal 保留当时事实，当前结论因知识变化失去适用性时返回 `next_action: new_request`。用户需要新交付时按新需求办理。

复核先判相关，再局部重判。框架比较原结论签发时和当前的知识快照，把新增、删除、换版、启停和适用范围变化逐项列入原独立方这次调用的 `knowledge_changes`，此前没有引用过的条目也在内。独立方按变化序号说明影响哪些承诺：

```json
{"knowledge_changes":[{"changes":[0],"affects":[],"affects_review":false,"reason":"现行条款只约束批量报表，本单只改保存入口"}]}
```

- 无关的承诺沿用原判据、结论和证据，不重跑检查，也不再派作者。用户订正、未关闭的反例和关闭条件原样保留。
- 受影响的承诺只重判对应编号。新增硬约束或扩大适用范围，由这一步查漏并形成反例。
- 每项变化须恰好答一次并写明理由。原结论直接引用的原件已变化时，对应编号必须重判。漏答、无效，或知识读不全、列不出完整差异时，按整体重新判断。
- 相关性由独立方判断，作者的说法不作依据。知识没有变化的请求不增加字段和调用。

### 原请求交付的脚本接口

插件可以参与原请求中的两件事。一是开工前按外部编号取得材料，二是办理一份可选的附带成果。附带成果由一个主文件和若干资源组成，格式、名称和内容要求都由插件决定，可以是 YAML、配置、说明文件或其他普通文件。没有安装或没有启用插件时，普通工程照常办理，不调用插件动作，也不要求安装。

取材使用 `component-design.before_source_binding@1`。附带成果的资源共用 `request.delivery@1`，用 `purpose` 说明各自的用途。

| `purpose` | 资源 | 用在哪里 |
|---|---|---|
| `rule` | 动作，`.mjs` | 判断本单是否必须交附带成果，是否须独立审读。只读 |
| `author` | 知识，`.md` | 交给成果作者的说明，同时声明成果入口 `document`、资源位置和可选的解析脚本 |
| `tool` | 动作，`.mjs` | 作者按需调用的本地专业工具，可以启用多个 |
| `check` | 动作，`.mjs` | 收件后对当前成果做正式专业检查 |
| `review` | 知识，`.md` | 交给独立读者的审读说明 |
| `external_write` | 动作，`.mjs` | 取得本单授权后写到外部平台，并读回核对 |

这个时点只用来选资源，走到某个阶段不会批量执行。同一插件除 `tool` 外每种用途只能启用一项，同一原请求的作者、规则、检查、审读和外写取自同一插件。取材与交付绑定只由各自的原请求消费者调用，宿主不能用时点覆盖把它们改作别的用途。

下例是一个交付 YAML 交接单的插件片段。`document` 相对本单的 `output_root`，后者由 Maison 按原请求确定。

```yaml
bindings:
  handover-rule:
    at: request.delivery@1
    purpose: rule
    kind: action
    ref: scripts/handover-rule.mjs
    required: true
    enabled_by_default: true
  handover-author:
    at: request.delivery@1
    purpose: author
    kind: knowledge
    ref: guide/author.md
    document: handover/handover.yaml
    write_paths:
      - {path: handover/flow.png, match: exact, purpose: 交接流程图, delivery: archive, remote_name: flow.png}
      - {path: handover/work, match: directory, purpose: 制作源和查看件, delivery: production}
    describe: scripts/describe-handover.mjs
    description_inputs: [scripts/lib/handover-fields.mjs]
    enabled_by_default: true
  handover-check:
    at: request.delivery@1
    purpose: check
    kind: action
    ref: scripts/check-handover.mjs
    validation_inputs: [rules/fields.yaml]
    enabled_by_default: false
  handover-review:
    at: request.delivery@1
    purpose: review
    kind: knowledge
    ref: guide/review.md
    enabled_by_default: true
```

#### 哪些会默认生效

清单里有两个同名的 `required`，含义不同。绑定上的 `required` 表示这项资源选中后必须可用。规则脚本返回的 `required` 才表示本单必须交附带成果。

- 规则绑定同时写 `required: true` 和 `enabled_by_default: true` 时，是**随包必需规则**。宿主启用插件就采用它，不再逐条询问。这只适用于只读规则，不能借它打开检查、工具或外写。
- 其他规则默认关闭，需要宿主执行 `extension enable <插件ID> <绑定ID>`。`check` 和 `external_write` 一律默认关闭，清单里写成默认开启会报错。
- 升级和重装保留宿主保存过的开关，新增的可选绑定默认关闭。宿主以前明确关掉的规则，新版改成随包必需时，管理入口报告冲突和恢复位置，不会替宿主打开。
- 外写绑定启用只说明渠道可用。没有本次授权时不会外写。
- 插件已启用、但随包必需规则被关闭或读不了时，框架无法判断本单要不要交成果。涉及成果的新请求会说明原因和恢复办法，不会当作不需要。整个插件停用时没有这个问题，普通工程照常办理。

用户明确不要附带成果，而规则要求必须交付时，沿原请求向有权处理的人说明冲突。用户拒绝审读同样不等于豁免审读要求。只取材的请求不运行规则，也不写成果。

#### 脚本怎么运行

脚本用默认导出函数接收一个 JSON 对象，可以异步返回一个 JSON 对象。工作目录是插件根，环境变量 `MAISON_EXTENSION_ROOT` 指向同一位置。标准输出只能有这一个结果，日志、原始异常和凭据不能进入结果。结果上限 64 KiB，超过时按无效结果处理，请返回定位而不是正文或图片字节。

取材和外写沿用宿主环境，可以取得本次获准的平台能力。规则、解析、检查和本地工具只得到运行所需的系统变量，例如 `PATH` 和临时目录，也不应访问平台。环境变量限制和文件变化检查不等于操作系统级隔离，插件包仍须由宿主信任。

每次动作有 30 分钟的防挂死兜底，原请求的截止更早时以该截止为准，收到取消时中止脚本。兜底到期返回 `waiting`，原因是 `action_timeout`。请为每次网络请求另设较短的超时，缺条件时尽早返回：

```json
{"status":"waiting","reason":"platform_unreachable","unlock_condition":"恢复平台连接后继续原请求。"}
```

`status` 为 `waiting` 或 `failed`，`reason` 用短错误码，`unlock_condition` 写清怎样才能继续。返回 `success` 只说明脚本执行了，业务是否合格看具体结果。

| 动作 | 输入 | 成功结果 |
|---|---|---|
| 取材 | `project_root`、`plugin_id`、`locator`、`request_ref`、`blueprint_id`、`component_id`、`material_dir`、`origin`、`interaction`、`selection_sha256` | `{status:"success", materialization, material_sources, publication_sources?, remote_baseline?, missing_materials?}` |
| `rule` | `project_root`、`request_file`、`subject_id`、`source?`、`scale`、`fixed_scale?`、`targets`、`intent`、`user_messages`、`source_refs`、`material_sources`、`publication_sources?` | `{status:"success", required, review_required, display_required?, reason, rule_refs}` |
| `describe` | 见[解析脚本](#解析脚本) | `{status:"success", scope_sha256, references, subjects, requires_reference_evidence, findings}` |
| `tool` | 见[专业工具](#专业工具) | `{status:"success", outputs, observations?}` |
| `check` | 见[正式检查](#收件纠错与正式检查) | `{status:"success", scope_sha256, validation}` |
| `external_write` | 见[外写与读回](#外写部分成功与读回) | `{status:"success", receipt}` |

除 `project_root` 外，文件路径都相对宿主工程并使用 `/`。文件身份写成 `{path, sha256}`，摘要是原始字节的 64 位小写十六进制 SHA-256。

规则输入中，`scale` 为 `trivial`、`small`、`medium`、`complex` 或 `unknown`。`intent.publication` 有四个值：用户没有提到为 `unspecified`，明确不要为 `none`，要本地成果为 `local`，要求同单归档为 `archive`。`user_messages` 是真实原话 `{id, text}`。规则返回的 `rule_refs` 指向包内或宿主工程内的规则原件，可以带 `#` 定位。`display_required: true` 表示审读时还要核对实际显示效果，它本身不要求交付或审读。`required: false` 表示本单可以不交。缺少判断所需的事实时返回待续条件，不要猜。规则不能改变任务档位或用户权限。

同一原请求只判断一次，多个 CU 共用结果。材料、裁决或规则实际变化时才重新判断。

#### 取材用途、成果依据及换版

取材脚本把文件写进本次 `material_dir` 后，按用途分开返回：

| 返回字段 | 放什么 |
|---|---|
| `materialization` | 正式需求的物化清单，条目摘要沿物化 schema 使用 `sha256:<64 hex>` |
| `material_sources` | 工程办理时可以参考的辅助材料 |
| `publication_sources` | 只供成果写作和审读使用的原件，不进入工程需求和验收 |
| `missing_materials` | 没有取到的材料，写成 `[{kind, reason}]` |
| `remote_baseline` | 外写目标的当前状态。已有内容时为 `{revision, sha256}`，平台已证实目标不存在时为 `{"kind":"absent"}`，查不清时省略或填 `null` |

```js
return {
  status: 'success',
  materialization: `${material_dir}/materialization.json`,
  material_sources: [`${material_dir}/reference.png`],
  publication_sources: [`${material_dir}/original.docx`],
};
```

`remote_baseline` 只能来自平台的真实查询结果。查询失败、没有权限或没有查过都算未知，不能写成 `absent`。目标存在但内容为空时仍有版本，照常返回 `{revision, sha256}`。未知时 Maison 不外写，本地成果照常交付。

`origin` 的形状是 `{session_ref, user_id, source_only}`，指出这次取材从哪条用户消息发起，取不到的值为 `null`。它只用来定位，不能证明用户后来答复过什么。

`interaction` 是框架替本次取材核实的用户原话。取材脚本不能自己查询会话，直接用这份结果。它与只读入口 [`interaction` 查询](#核实用户原话)的返回相同，另有一个字段 `retained`：

```json
{"status":"ok","data":{"basis":"reply","origin_ref":"<会话>#<消息>","subject_ref":"REQ-8","question_ref":"q1","reply_ref":"a1",
 "question_excerpt":"还有要补的吗？","order":"origin_before_question_before_reply","excerpt":"只用其中两张图"}}
```

```json
{"status":"unavailable","reason":"当前客户端无法定位本次会话：……"}
```

- 主会话用 `--source-interaction` 给出定位。没有给时，沿用本单上次核实过的定位；从未核实过就核原委托，此时 `basis` 为 `origin`，只说明用户最初说过什么，不表示后来答复过。
- 核实成功的结果随原请求保存。续办的进程没有权限查看会话时，框架交回保存的同一结果，并带 `retained: true`。
- `status` 不是 `ok` 时没有可用的核实结果，`reason` 写明原因。脚本应保留已有选择，返回等待和恢复办法，不能当成用户同意，也不能自行补一个结果。
- 插件自己保存过选择的，比较 `origin_ref`、`question_ref`、`reply_ref`、`message_ref` 是否与保存的一致，再核对原件版本和用途。

用户改了选择后，主会话带新的定位续办，框架核实后重新取材。同一选择重复提交不会再取一次。本单已有取材记录时，新给的定位核不成就直接报错，原记录不变。

`selection_sha256` 是提供方给自己的材料选用算出的版本，写成 64 位小写十六进制。用户的原话没变、选用却换了版时，例如纠正了一张图的用途，主会话随原定位带上新的版本：

```json
{"basis":"reply","question_ref":"q1","reply_ref":"a1","selection_sha256":"<64hex>"}
```

- 框架只比较版本是否相同，不解释内容，也不拿它代替用户原话。版本变了会重新核实同一句原话，再取一次材料。核不成就不取。
- 动作输入外层的 `selection_sha256` 是本次要取的版本，没有时为 `null`。续办没带时沿用本单已记下的版本，待办的新版本优先；只换了定位、没带版本时为 `null`。
- 新批核收成功后才记为已送达。没取成时，已送达的那一批连同它的原话和版本都保留，新的定位和版本另记为待办，本单报告材料缺口，不拿旧批顶替。下次续办会接着取，已在 Goal 中的沿原 Goal 取。改回已送达的版本不用再取。
- 换版本、换定位都不等于用户同意撤件。此前受理的工程材料和成果原件少了一件，新批就不受理，重试时也照样核对。确实不再使用的，由用户明说，例如“说明不用了”“只用其中两张”，再带那句话的定位续办。补充材料、答“不补了”和“不用归档”都不算撤件。文档换了内容、不再链接的随附图除外。

路径须是本批取材目录内的普通文件。同一文件不能同时声明为工程材料和成果专用原件。工程和成果的依据分别记录版本，只换了成果专用原件时，相关成果和审读结论重新核对，已有效的工程事实保留。

重取时，此前已受理的成果原件要按原来的相对位置逐件交回，内容可以是新版。漏报、改名或只报总数都不能清掉旧依据。同一原件换了用途时可以换位置，只要本批恰有一份字节相同的文件，并且登记的用途确实变了。同样字节有几份不同的原件、分不清是哪一件时，缺口保留。

转换或分片后的材料，字节与原件不同。在物化清单的条目里写明原件，框架才认得出是同一件：

```json
{"item_id":"spec-p01","source_ref":"<material_dir>/spec-p01.md","origin":{"path":"<material_dir>/originals/spec.docx","sha256":"sha256:<64hex>"}}
```

`origin.path` 可选，是工程相对路径，用正斜杠，不带 `#` 片段，文件须在本批取材目录内，实际字节与 `origin.sha256` 一致。同一原件的各分片写同一组值。阅读稿与原件字节相同时，也按同一件计。它只用来认原件，不会把原件变成工程来源，也不扩大范围或读取权限。没写时按文件自身的字节核对。需要成果或只取材时，缺件会让请求等待；本单已明确不需要成果时，工程可以先按新批次继续，未补齐的缺口照实保留。

用户在原话里点名的参考图也是成果依据，例如“参考图：doc/req/a.png”。同一句话里的修改目标和参考图按各自用途处理。没有点名的同级图片、随口提到的文件和输出目标不会因为放在同一目录而变成依据。原件丢失时，恢复原位置的文件或受理用户更正后再继续。

成果主文件引用只读原件时，不会因此多出一份正式资源，也不会取得上传权。需要随成果交付的文件通过 `write_paths` 声明，并放在获准的输出位置。

后继请求即使外部单号和委托文字相同，仍比较实际正式来源、工程辅助材料和专供成果的原件。工程依据实质变化时重估设计影响。仅成果原件变化时重核受影响的稿件和签收，仍适用的工程证据可复用。原件和成果均未变时复用有效签收，取材路径与批次时间本身不使其失效。

### 资源声明、解析脚本与专业工具

#### 资源声明

作者绑定的 `write_paths` 列出主文件以外允许写的位置。它是本次写入和交付的上限，不是待发送清单。

| 声明 | 含义 |
|---|---|
| `delivery: production` | 制作源、查看件等中间文件，不交付 |
| `delivery: local`（默认） | 正式资源，只留在本地 |
| `delivery: archive` | 正式资源，取得授权后可以随成果外写。精确文件可用 `remote_name` 指定远端名称，目录按相对路径取名 |
| `required: true` | 适用时必须实际存在的正式资源 |
| `editor_source_required: true` | 每个正式文件都要有唯一、有内容的编辑源，编辑源可以在主文件内 |

作者完成后交回：

```json
{
  "status": "ready",
  "document": "doc/features/demo/handover/handover.yaml",
  "resources": ["doc/features/demo/handover/flow.png"],
  "editor_sources": [{"resource":"doc/features/demo/handover/flow.png","source":"doc/features/demo/handover/work/flow.drawio"}],
  "view_paths": []
}
```

`resources` 只列本次成果的正式资源，制作源和查看件不列在里面。目录里无关的旧文件会保留，不会被收走、删除或上传，也不影响本次交付。漏报新写的文件、把制作件误报为正式资源、缺编辑源等能改的问题，一次交回给作者更正。未声明的路径、异常物理路径和越界写入直接拒收。

#### 解析脚本

框架不解读成果的格式。主文件里有引用、关联资源、须逐项核对的对象或外写时要转换的引用时，在作者绑定上声明 `describe`，由脚本说明这些关系。没有这些内容的单文件成果可以不声明。脚本依赖的其他包内文件都列在 `description_inputs`，包括经另一依赖间接引入的文件。任何一个声明文件变化，已有解析结果都会失效并重跑。Maison 不分析脚本的 import，漏列的文件变化不会触发重跑，只在 `extension` 查询里列为内容变化。

脚本在收件时运行，只读取输入里给出的文件，不启动渲染，不联网，不扫描其他目录。

```ts
type FileRef = { path: string; sha256: string };
type DescribeInput = {
  project_root: string; plugin_id: string; subject_id: string; request_file: string;
  output_root: string; scope_sha256: string; user_messages: { id: string; text: string }[];
  document: FileRef; resources: (FileRef & { remote_name?: string })[];
  editor_sources: { resource: string; source: string; sha256: string }[];
  view_paths: FileRef[]; sources: FileRef[]; rule_refs: FileRef[]; display_required: boolean;
};
type Description = {
  status: 'success'; scope_sha256: string;
  references: { from: string; to: string }[];
  subjects: {
    subject: string; source_refs: string[]; source_allowed: boolean;
    views: { path: string; association: 'object' | 'identified' | 'reported'; native_only: boolean }[];
    display_required: boolean; requirements: string[];
  }[];
  requires_reference_evidence: boolean;
  findings: { kind: 'counterexample' | 'missing_evidence'; problem: string; evidence: string[]; close_condition: string }[];
};
```

- `scope_sha256` 原样回填，用来确认结果对应本次输入。
- `references` 列出必须能打开的本地引用。`from` 是已知文件或其中的片段，`to` 是解析后的工程相对目标。目标可以是只读原件，这不会带来写入或上传权。目标缺失时，在 `findings` 里指出引用处。
- `subjects` 列出独立读者要逐项核对的对象。`subject` 是已签发文件的路径，或主文件路径加稳定片段；同一文件有多个对象时，片段必须能把它们分开。`source_refs` 是核对它要看的源依据。只看源不够时，`source_allowed` 填 `false`。
- `views` 是可以查看实际显示效果的文件。`object` 表示就是对象本身，`identified` 表示与对象有确定对应关系，`reported` 表示仅由作者报告关联。必须用原生图像能力查看时，`native_only` 填 `true`。
- `requires_reference_evidence` 说明外写后是否须核对远端引用能打开正确版本。
- 执行成功但发现可以修改的问题时，仍返回 `success` 并把问题写进 `findings`。

没有要核对的对象时，`subjects` 可以为空。用户或规则明确要求的内容不会因为数组为空而免除。解析结果只说明内容关系，不能代替检查、审读或签收。

#### 专业工具

`purpose: tool` 声明包内的本地工具。受管 DSH 作者可以直接调用：

```json
{
  "binding_id": "handover-render",
  "input": "doc/features/demo/handover/work/flow.drawio",
  "output": ["doc/features/demo/handover/flow.png"]
}
```

工具名是 `extension_tool`，`input` 和 `output` 为单个工程相对路径或路径数组。输入须是已经存在的授权原件或本次可写范围内的文件，输出须落在本次签发的主文件、资源或临时范围内。授权原件包括原请求、已签材料和物化清单、正式设计和评审稿、写作说明、规则原件，以及共享知识的条目与清单。主文件首写前还不存在，不能列为输入，脚本从 `document` 取得它的位置并自行判断是否已有。只有持有本次有效授权的成果作者能调用，独立读者没有这个工具。

脚本收到 `project_root`、`request_file`、`subject_id`、`output_root`、`document`、`allowed_writes`、`scratch_dir`、`input`、`output`，以及供预写和自查用的 `acceptance`、`external_source`（没有外部来源时为 `null`）。原请求有截止时还有 `deadline`。`allowed_writes` 的元素为 `{path, match, excludedPrefixes?}`，`match` 为 `exact` 或 `prefix`。返回本次实际写出的文件：

```json
{"status":"success","outputs":["doc/features/demo/handover/flow.png"],"observations":["已按当前图源生成。"]}
```

作者应打开生成结果核对，需要时修改图源再调用。工具执行成功不代表成果合格。没有配置工具时，作者仍可按授权直接编辑文件。其他客户端可以按写作说明调用已获准的本地命令。

### 收件纠错与正式检查

作者交回 `ready` 后，Maison 先核对主文件、资源、编辑源、引用和写入范围，再使用解析结果。缺文件、引用失效、清单误报等可以修改的问题一次收齐，连同位置和关闭条件交回原作者。无法恢复原会话时，带着已有稿件和完整问题重建同一作者任务。来源失效、越权、身份冲突和程序故障按各自条件处理。

需要对最终稿做固定专业检查时，声明 `purpose: check`。`validation_inputs` 列出影响检查结果的包内文件，例如规则和共享实现，只接受确切的普通文件。检查在收件通过后、审读和签收前运行，恢复、签收和外写前会核对结论是否仍适用。作者用工具自查不能代替它。

输入里的 `resources`、`editor_sources`、`view_paths` 和 `sources` 就是本次实际提供的全部文件。脚本需要而列表里没有的，按未提供报缺，不要自行扫描目录补齐。

```js
const input = {
  project_root, plugin_id, request_file, subject_id,
  basis, scope_sha256,
  rule_refs: [{path: 'doc/extensions/handover-kit/rules/policy.md', sha256: S}],
  validation_inputs: [{path: 'doc/extensions/handover-kit/rules/fields.yaml', sha256: S}],
  sources: [{path: 'doc/req/payment.png', sha256: S}],
  acceptance: {kind: 'bound', ids: ['AC-1', 'AC-3']},
  document: {path: 'doc/features/demo/handover/handover.yaml', sha256: S},
  resources: [{path: 'doc/features/demo/handover/flow.png', sha256: S}],
  editor_sources, view_paths
};
```

`acceptance` 说明本单的正式验收编号从哪里来：

| `kind` | 适用情形 | 结果要求 |
|---|---|---|
| `none` | 微型任务没有正式编号，`ids` 为空 | `applicable_acceptance_ids` 为 `[]`，其他适用检查照常做 |
| `bound` | 短设计已绑定确切编号 | 适用编号须与输入一致 |
| `from_sources` | 从正式来源和 `current_scope_items` 确定，包括没有正式设计的成果核收 | 用 `scope_reason` 说明范围和来源 |

检查返回实际结论：

```js
return {
  status: 'success', scope_sha256,
  validation: {
    status: 'findings',
    applicable_acceptance_ids: ['AC-1', 'AC-3'],
    checked: ['acceptance-coverage'],
    evidence_refs: [rule_refs[0].path, document.path],
    findings: [{
      kind: 'counterexample',
      problem: '交接单没有写 AC-3 的恢复步骤',
      evidence: [document.path, rule_refs[0].path],
      close_condition: '交接单写明 AC-3 的恢复步骤'
    }]
  }
};
```

合格时 `validation.status` 为 `pass`，`findings` 为空，并列出检查项和依据。确实没有适用检查项时，`checked` 可以为空，须填写 `no_applicable_reason` 和依据。`evidence_refs` 必须指向已签发的实际文件或其中的片段。脚本退出 0、空结果或只回显 `scope_sha256` 都不算检查通过。

`counterexample` 交给作者处理，`missing_evidence` 先补证据。两者同时出现时都保留。规则本身有问题时，作者可以用 `needs_owner` 交给有权处理的人。

作者反复交回却没有实际改善时，沿原有的无进展规则暂停，不会无限返修。改无关文字、更换未解决的目标或来回改动都不算改善；问题实际减少、必要文件补齐或出现新依据算改善。稿件和问题都没变时，查询或再次续办不会重新派作者。

检查只读取当前成果，不能修改它。成果、依据、规则、脚本或声明的依赖变化时重核受影响结果，仅批准施工不会触发重写、重检或重审。

### 成果独立审读与问题回送

用户明确要求，或采用的规则返回 `review_required: true` 时，成果须由独立读者审读。审读说明由 `purpose: review` 提供，须与作者说明来自同一插件。仅仅安装了审读说明，不会增加审读义务。

独立读者先按当前成果判断能否使用，再对照用户来源、正式依据和规则查找遗漏。没有逐项对象时，通过可以返回 `{"status":"ready","findings":[]}`。有 `subjects` 时，还要逐项写出看了什么：

```json
{
  "status": "ready",
  "findings": [],
  "observations": [{
    "subject": "doc/features/demo/handover/flow.png",
    "basis": "display",
    "evidence": ["doc/features/demo/handover/flow.png"],
    "finding": "重试箭头指向“查询原交易”，与交接单第 3 步一致。"
  }]
}
```

`subject` 沿用解析结果里的对象标识。`basis` 为 `source` 表示核对了源内容，`display` 表示实际看过显示结果。`source_allowed` 为 `false`、明确要求看显示效果，或当前已有可核的同版显示件时，只看源不够。一张查看图里有多个对象时，读者须分别写出能区分的所见。引用无法核实、对象不对或漏项时，协调器带着准确缺项再问一次。

| 结论 | 后续 |
|---|---|
| `ready` | 当前成果通过审读，只对这一版有效 |
| `needs_owner` | 发现实际问题，附完整 `findings` 交给责任人 |
| `waiting` | 只缺证据，每条写明缺什么和怎样关闭。补齐后由独立读者继续，不重派作者 |

需要原责任方答复或补证时，原请求入口给出 `feedback_invoke_id`、`findings` 和续办命令。处理人这样交回：

```json
{
  "feedback_invoke_id": "<本次实际反馈调用 ID>",
  "explanation": "已核接口原件，重试是查询原交易，不是再次扣款。",
  "evidence_refs": ["doc/material/payment-interface.md#查询原交易"]
}
```

直接办理时用 `--deliver-publication --request-file <原请求路径> --publication-response <JSON> --json` 提交。已有 Goal 时回到原 Goal。提交答复不等于问题关闭，还要由相应责任方核对。直接命令遇到 `waiting` 或 `needs_owner` 时返回非零退出码，并列出待办事项。

成果问题牵涉正式设计时，回到设计处理；牵涉工程时，回到原工程单元处理。施工还没批准时，只处理成果和设计，需要改代码的部分留到批准后。

### 外写、部分成功与读回

只有用户对本单、本目标的明确授权仍有效时，Maison 才会调用 `external_write`。成果必须已在本地正式签收。

输入包含七个字段的操作载荷：

```json
{
  "locator": "REQ-123",
  "subject_id": "demo",
  "request_file": "doc/reports/request/r1/component-design/request.json",
  "basis": {"kind":"trivial","sha256":"<64hex>"},
  "document": {"path":"doc/features/demo/handover/handover.yaml","sha256":"<64hex>"},
  "attachments": [{"path":"doc/features/demo/handover/flow.png","remote_name":"flow.png","sha256":"<64hex>"}],
  "baseline": {"revision":"r17","sha256":"<64hex>"}
}
```

`baseline` 有两种形态：`{revision, sha256}` 表示只在远端仍是这个版本时写入，`{"kind":"absent"}` 表示只在目标仍不存在时新建。它来自取材结果、上次读回或用户对某个远端版本的覆盖确认，作者和模型不能自填，也不会以 `null` 发出。取材时没拿到旧版本，用户之后确认覆盖某个准确版本的，就以那个版本为 `baseline`。

`basis.kind` 为 `trivial`、`compact`、`full` 或 `sources`。`compact` 和 `full` 带 `design: {revision, sha256, review_sha256?}`，短设计另有 `acceptance_ids`。`sources` 是本来就不需要正式设计的成果核收，只有 `sha256`，它绑定所核的业务原件及版本、对应的主体和原请求。`attachments` 按 `remote_name` 排序，名称不能重复。`operation_id` 是载荷稳定 JSON 的 SHA-256，即对象键排序、数组保持顺序、没有多余空白。脚本应按同一方法复算核对。

载荷之外还有 `project_root`、`output_root`、`operation_id`、`receipt_path`、`recover_only`、`overwrite_confirmation`，以及三个说明附件用途的字段：

| 字段 | 含义 |
|---|---|
| `attachment_uses` | 每个附件的用途和依据。`uses` 可以同时包含 `referenced`、`required`、`named`，用户点名的附件还有原件身份 |
| `expected_references` | 主文件实际引用、须核对远端能打开的附件。确认没有时为 `[]`，不清楚时为 `null` |
| `requires_reference_evidence` | 是否必须交回远端引用的核对证据。引用不清楚时为 `true`，确认没有引用时只按提供方声明，与附件数量无关 |

这三个字段不进载荷，所以同一份文件只改用途时，`operation_id` 可能与以前某次相同。脚本不能只凭操作号认定已经办过，见[只改用途](#只改用途)。

`overwrite_confirmation` 说明本次写入的版本是不是用户亲口同意覆盖的。是的话为 `{revision, sha256, user_ref}`，版本与本次 `baseline` 相同，`user_ref` 指向那条用户消息。其余情形都是 `null`：普通取材恰好取到同一版本，或确认之后远端又变了，都不算确认。它不在七个字段的载荷里，不影响 `operation_id`。

用户点名但主文件没有引用的附件也可以发送，须逐件读回，不必为它造一个链接。`null` 不能当成没有引用，也不能当成全部附件都有引用。

用户点名的附件须对应唯一一份同字节副本，与原件同名的那份优先。仍有多份时，Maison 列出候选路径退回作者说明，不任取一份。同一份文件有多种用途时只发送一次。

条件写入由渠道提供，核对 `baseline` 和写入须由平台一次完成。平台既没有条件写，也没有等效的占用保护时，动作不写入，返回 `waiting`、`conditional_write_unavailable` 和解除条件。Maison 收到后保留本地成果和归档待办，并说明在等什么。本地锁、写前再读一次、写后才发现冲突都不能代替条件写。

写入按这个顺序：备份将被覆盖的正文，以 `baseline` 为条件写入，再读回。目标已被别人建立或改过时返回 `version_conflict`，不覆盖任何内容。成功时在 `receipt_path` 写脱敏回执：

```json
{
  "operation_id": "<64hex>",
  "payload": {"...": "完整载荷"},
  "expected_document_sha256": "<64hex>",
  "readback": {
    "revision": "r18",
    "sha256": "<64hex>",
    "document": {"sha256":"<64hex>"},
    "attachments": [{"remote_name":"flow.png","sha256":"<64hex>"}]
  }
}
```

`readback` 覆盖目标上由平台管理的正文和附件，`readback.sha256` 为 `SHA256(stableStringify([document.sha256, attachments]))`，附件项只含 `remote_name` 和 `sha256`。`baseline.sha256` 用同一算法。平台需要改写引用时，`expected_document_sha256` 填按本次载荷算出的远端正文摘要，否则与本地摘要相同。需要引用证据时，在 `readback.reference_evidence` 返回脱敏证据。远端原有的其他附件要保留，不能删除。

没有全部成功时，返回能核实的逐件结果：

```json
{
  "status": "waiting",
  "reason": "write_state_unknown",
  "unlock_condition": "恢复平台读取后核对 flow.png。",
  "parts": [
    {"path":"doc/features/demo/handover/handover.yaml","state":"confirmed"},
    {"path":"doc/features/demo/handover/flow.png","state":"unknown"}
  ],
  "remote_version": {"revision":"r18","sha256":"<64hex>"}
}
```

`parts` 只能列本次操作的主文件和附件。`remote_version` 是核对时的远端版本，剩余件据此续写。

| 情形 | 怎么返回和继续 |
|---|---|
| 只查旧结果 | 输入 `recover_only: true`，三个用途字段是原操作当时的。只查已登记的原操作，不能有任何新写入，也不补登记。这一操作号按这些用途还没有登记过时返回 `not_written`，不能拿同号的另一次登记作答 |
| 确认一件都没写 | 返回 `waiting` 和 `not_written`。Maison 只在整次确认未写时清除待办。带了 `parts` 而其中有别的状态，或列了本次操作以外的文件时，待办保留 |
| 部分成功或有未知项 | 返回 `write_state_unknown`、`parts` 和 `remote_version`。`path` 用本次载荷里的工程路径，不用远端名称。`state` 为 `confirmed`、`not_written`、`unknown` 或 `conflict`，漏列的按 `unknown` 处理，列了对不上的路径时全部按 `unknown` 处理 |
| 旧结果全部查清，剩余件确认未写 | 归档授权仍有效，且稿件、附件、用途和基线与原操作相同时，Maison 用同一 `operation_id` 再次调用，给出 `resume_paths` 和 `resume_baseline`。只能补这些件，不得重发已成功的部分 |
| 各件都是 `confirmed`，只缺整组读回证明 | 仍返回 `write_state_unknown`。Maison 保留原操作、`operation_id` 和待办，之后只用 `recover_only: true` 补核。用户此时给出的覆盖确认不能代替证明，本地稿件换版或另行授权归档新稿也不例外，证明补齐前不会有新写入 |
| 远端被别人改过 | 返回 `version_conflict`、脱敏的解除条件和 `remote_version: {revision, sha256}`，部分写过时同时给 `parts`。这种结果不续写。用户确认该版本后才可另起新操作覆盖，本次查询没有把旧操作逐件核清时，先核清，新的确认不能代替，也不沿用从前的逐件结果 |
| 平台没有可靠的条件写 | 返回 `waiting` 和 `conditional_write_unavailable`，零写入 |

`recover_only` 与 `resume_paths` 不会同时出现。用户只要求核实旧结果，或已撤回授权时，Maison 只用 `recover_only: true` 查原操作，整次办理不补发也不首写，结果随本地成果一起说明。之后用户重新要求归档，才沿原操作补写。用户只问结果时，本次也不派作者、不补审、不改稿。用户明确不许访问平台时，连 `recover_only` 也不调用，只按本地记录说明，未决操作保留到用户再要求归档或核实。

覆盖确认说的是哪一稿，在受理那句原话时就定下：只管当时本地的正文、应传附件、点名原件和用户说的用途。副本还没有跟上点名原件的，以原件为准。之后正文、附件、点名原件及其用途或应传范围再变，都要对着当前稿重新确认，给同一件添一个用途也算变，催办和续办不改变这个归属。当时本地已经是新稿的，先等原操作补核成立，再按那份新稿的完整集合另起操作写一次。同一句话里就要求改稿的，确认管的是改后的稿。

补核成立或本地已有有效回执，确认的又正是这一版，而且稿件、附件和用途没有变时，沿原操作完成，不再写，这次确认随即用掉。版本号和摘要都相同才算同一版，只有内容相同不算。

旧回执不能签收新稿，成果后来又修改时也不会自动重传。一次归档完成后，正文、附件字节、附件用途或发送集合有变化，都要用户再要求一次归档，原先那句授权不再适用。同一次操作中断后的续办和补传不受影响。

#### 只改用途

用户可以更正一份已归档文件的用途，例如流程图原来作参考件，现在作接口说明，正文和文件都没变。`uses`、`purpose`、点名原件、文件位置与名称的对应、引用子集或证明要求有一项不同，就算换了用途。只有 `basis_refs` 不同不算：Maison 直接沿用已完成的归档，不调用脚本，公开查询给出现行出处。

用户另行要求归档后，Maison 按普通首写调用一次：`recover_only` 为 `false`，没有 `resume_paths`，用途字段是这次的。改回原来的用途也一样，不能从历史里找一条旧登记代替。登记成立以前，本单不算完成，约定归档读回后开工的也不能开工。改用途本身不是覆盖确认，`overwrite_confirmation` 只来自用户真实的覆盖原话。

脚本按本次用途登记，保留以前的登记和备份。远端已经是同样的正文和附件时不重发，读回核实后写回执。`operation_id` 与以前某次相同时，`receipt_path` 会另给一个位置，旧回执原样保留，不能用它代替本次回执。

| 中断在哪里 | 怎么继续 |
|---|---|
| 登记以前断开 | Maison 先用 `recover_only: true` 核查，脚本返回 `not_written`，再按首写登记一次 |
| 已经登记，回件丢失 | 核查时按已有登记读回并补写回执，不再登记，也不重传 |
| 旧操作还没有核清，用户又改了用途 | 先按旧操作当时的用途核清，再按当前授权登记新用途。旧操作只写了一部分的，剩余件不按新用途补进去，由用户确认当前远端版本后另写一次 |

### 稳定只读入口

插件需要知道安装、设计、请求或交付状态时，使用发布件中的 `framework/harness/extension-read.cjs`。不要解析 `request.json`、运行事件等内部文件，也不要加载 `harness/scripts` 下的源码。

```js
import { createRequire } from 'node:module';
import { join } from 'node:path';

const api = createRequire(import.meta.url)(join(projectRoot, 'framework/harness/extension-read.cjs'));
if (api.apiVersion !== 1) throw new Error('framework_read_unavailable');
const reply = api.read(projectRoot, { kind: 'delivery', request_file });
```

`read` 是同步函数，返回 `{status:"ok", data}`，或 `{status:"missing"|"invalid"|"stale"|"unavailable", reason, issues?}`。`ok` 只表示读到了，业务状态看 `data`。未知值为 `null`，不能当作否定答案。读取期间文件变化返回 `stale`，可以重读一次。

| `kind` | 其他参数 | 用途 |
|---|---|---|
| `extension` | `plugin_id` | 安装、开关、绑定用途和冲突 |
| `feature` | `feature` | 需求或 CU 的实际目录和蓝图关系 |
| `blueprint` | `blueprint_id` | 正式设计的版本、有效性和验收编号 |
| `requests` | `plugin_id?`、`feature?`、`locator?`、`request_file?`、`include_mismatched?` | 查找候选请求和未决外写。多个候选会全部列出，不按时间猜 |
| `delivery` | `request_file`、`subject_id?` | 一张原请求的当前成果、审读、外写和整单状态 |
| `activities` | 三选一：`feature` 与 `run_id`，`request_file`，或 `report_file` | 已采信的办理活动、执行者、模型和时间 |
| `interaction` | `plugin_id`、`subject_ref`、`basis`，其余见[核实用户原话](#核实用户原话) | 取得本次操作的定位，核对委托原话，或核对一个已展示问题的真实答复 |

`delivery` 分开给出几件事，不要互相推断：

| 字段 | 含义 |
|---|---|
| `publication.required` | 本单是否必须交附带成果，规则尚未判断时为 `null` |
| `publication.local_current` | 当前本地成果已正式签收 |
| `publication.plugin_id` | 交回当前成果时实际采用的成果插件，还没有正式成果时是当前选中的插件。它和 `external_source.plugin_id` 是两回事，后者只是取材来源 |
| `publication.preview_only` | 现在只有可读初稿，还没有正式收件，或用户本次只看初稿。`document` 给出它的位置和版本 |
| `publication.review.verdict` / `current` | 上次审读结论 / 该结论是否适用于当前这一版 |
| `publication.archive_pending`、`operation_id` | 是否有未决外写，以及对应操作 |
| `publication.complete` | 本单的附带成果义务已全部完成 |
| `request.target` | 这张请求办到哪里为止：`delivery` 工程交付，`design` 只做设计，`source` 只取材，`verification` 只核验，`publication` 只核收现有成果 |
| `request.complete` | 整张原请求已完成 |
| `request.next_action`、`reason`、`owner`、`unlock_condition` | 还差什么、等谁、怎样继续 |

例如成果已交、施工待批时，`publication.local_current` 为 `true`，`request.complete` 为 `false`。

没有 Goal 的请求正式交付之后，用户又手工改了成果，`next_action` 为 `new_request`。原来那次交付已经了结，现稿归用户，可以另行润色或另开请求。`local_current` 同时为 `false`，原来的签收和独立审读只说明旧版本，不能用在现稿上。从未签收、用户另有交代、问题没有关闭或外写没有核清时仍是 `resume_publication`，沿原请求继续。

请求只核收现有成果时，查询结果像这样（只列有关字段）：

```json
{
  "request": {"target":"publication","complete":true,"next_action":null},
  "basis": {"kind":"sources","sha256":"<64hex>"},
  "publication": {"plugin_id":"sample-record","local_current":true,"document":{"path":"doc/features/demo/handover/handover.yaml","sha256":"<64hex>"}},
  "locator": null,
  "external_source": null
}
```

`locator` 和 `external_source` 在返回数据的顶层，说的是这张请求指向哪个外部目标、从哪里取材。纯本地核收时两者都在，值为 `null`。

办理方法见[核收现有成果](../operations/project-entry.md#核收现有成果)。

`activities.data.activities` 每行是一次真实贡献，不是最后一次，也不是写过文件的全部调用。同一文件先编码、后返修，各有一行。写了又被撤回或替换的调用不列。

| 字段 | 含义 |
|---|---|
| `role`、`operation` | `design` 设计，`design_review` 设计质询，`work` 工程修改，`verify` 核验，`publication_author` 成文，`publication_receipt` 只读核收现有成果，`publication_review` 审读，`tool` 工具执行。`operation` 只在 `tool` 行给出 |
| `run_id`、`invoke_id` | 所属运行和那次调用。查父运行、子运行或原请求，得到的是同一组身份 |
| `subject_ref` | 没有调用号时用来认同一份成果：工程修改与核验是候选内容摘要，正式设计是版本号，短设计是验收绑定摘要，成文与审读是稿件摘要 |
| `started_at`、`ended_at` | 那次调用自己的起止。取不到就是 `null`，原因在 `timing_gap`，不用编译或检查耗时代替 |

工具可能在作者或核验调用期间执行。`parent_intervals` 给出这些调用的区间，计算合计时长时从工具里扣掉重叠部分。

没有运行的工程修改，用一份正式报告来查：`{kind:"activities", report_file}`，报告是工程内的 `compile-report.json`，或请求检查的 `summary.json`。报告本身不证明改过代码。Maison 还会核对报告确实执行通过、所核文件至今没变，以及同一用户请求下实际成功的修改。结果有四种：

| 结果 | 含义 |
|---|---|
| `status:"ok"`，`data.status` 为 `INDEPENDENT` | 不属于任何请求或运行的独立修改。`feature`、`run_id`、`request_file`、`owner_run` 都是 `null`，`report` 给出报告身份、完成时间和实际改动文件 |
| `status:"ok"`，其他 `data.status` | 这份工作已属于某张请求或某个运行，回件与直接查它相同。不要再当作独立修改 |
| `status:"unavailable"`，`issues[].code` 为 `ownership_unverified` | 来源或归属没有核实，`path` 列出有关记录。文件在请求开始时的内容无法证明时也返回它，避免把用户原有的未提交修改算作本次贡献。留作待核，不能当成独立修改或没有修改 |
| `missing`、`invalid`、`stale` | 报告不存在或没有实际改动；报告不正式、没通过，或有改动没核对到；核对过的文件后来又变了 |

有请求但没有运行时，直接用 `request_file` 查也能得到同一行，`report` 同时给出依据。依据不足时没有工程修改行，`report` 为 `null`。`candidate_inputs` 只是本次涉及的文件范围，不表示已经改过。

#### 核实用户原话

`interaction` 只能由持有用户对话的主会话使用。受派角色和插件动作查询时返回 `unavailable`。它只返回一次关联所需的最小原话，不提供会话历史。`subject_ref` 是正在办理的对象，例如外部编号或蓝图 ID。

| `basis` | 起点 | 返回 |
|---|---|---|
| `operation` | 不带起点，可带 `operation_quote` | `{basis, operation_ref, subject_ref, subject_named, excerpt?}`，供没有原请求的操作使用 |
| `origin` | `request_file` 或 `operation_ref` | `{basis, origin_ref, subject_ref, excerpt}` |
| `reply` | 同上，另加 `question_ref` 和可选的 `reply_ref` | `{basis, origin_ref, subject_ref, question_ref, reply_ref, question_excerpt?, order, excerpt}` |
| `statement` | 同上，另加 `message_ref` 或 `message_quote`，二选一 | `{basis, origin_ref, subject_ref, message_ref, excerpt}`，供用户没有被问、自己说的话使用 |

**没有原请求时怎样开始。** 用户发起操作后，先用 `operation` 取得 `operation_ref` 并一直带着它：

```js
api.read(projectRoot, { kind: 'interaction', plugin_id: 'my-plugin', subject_ref: 'REQ-8', basis: 'operation' });
// {status:'ok', data:{basis:'operation', operation_ref:'<会话>#<消息>', subject_ref:'REQ-8', subject_named:true, excerpt:'更新 REQ-8 的说明'}}
```

- 不带 `operation_quote` 时只取当前会话最后一句真实用户发言，而且这句话要写明办理对象，前面也没有紧接着一个询问。否则返回 `invalid`，框架不会往前猜。
- 带 `operation_quote` 时，取唯一包含这段原话的用户发言。没有写明对象又紧接着询问的短答会被拒绝，它是答复，不是委托。
- `subject_named` 为 `false` 表示这句话没有写明办理对象。它可以当起点，之后的问题里要写明对象，答复才核得成。
- 返回的 `origin_ref` 与 `operation_ref` 是同一种定位。之后建了原请求，用 `request_file` 核到同一个 `origin_ref` 就是同一次委托。

**用户主动补充时怎样核。** 用户没有被问就说“REQ-8 把会议纪要也用上”，用 `statement` 核实。第一次用 `message_quote` 给出其中一段原话，之后一直用返回的 `message_ref`：

```js
api.read(projectRoot, { kind: 'interaction', plugin_id: 'my-plugin', subject_ref: 'REQ-8', basis: 'statement', operation_ref, message_quote: '会议纪要也用上' });
// {status:'ok', data:{basis:'statement', origin_ref:'<会话>#<消息>', subject_ref:'REQ-8', message_ref:'<消息>', excerpt:'REQ-8 把会议纪要也用上'}}
```

| 情况 | 返回 |
|---|---|
| 委托起点之后没有这样一句用户本人的发言。起点之前的话、引用、命令输出和模型转述都不算 | `invalid` |
| 这段原话出现在几条发言里 | `invalid`，`issues` 逐条列出 `message_ref` |
| 这句话在回答已展示的问题，没写问号的提问和“请确认……”也算 | `invalid`，`issues` 给出 `question_ref` 和 `reply_ref`，改用 `reply` 核实 |
| 说的是另一对象，或看不出接续的是本单 | `invalid` |
| 用户紧接着又说了一句，或其后更正过、明说同一样东西不用了 | `stale` |
| 当前会话和委托所在会话里都没有所给 `message_ref` | `unavailable` |

它只证明用户说过这句话，并且说的是本单。选哪些材料由主会话和插件判断。

**怎样指明问题。** `question_ref` 可以是先前返回的定位，也可以是问题里展示过的一段文字，不需要给问题编短号。

- 只认委托之后展示给用户的内容。只在命令输出里出现过的文字返回 `invalid`。
- 对应多个问题时返回 `invalid`，`issues` 逐条列出 `question_ref` 和开头文字，选一个重查即可。一个问题后有多条发言时，`issues` 同样列出 `reply_ref`。
- 一次提问含多道子题时，每道题有自己的 `question_ref` 和 `reply_ref`。拿一道题的定位去核另一道的答复会被拒绝。
- 同一会话先后办理多个对象时，问答要仍属于本单才核得成。用户已转到另一对象，或问题、答复只写了另一对象，返回 `invalid`。以实际提问的分句为准，前面提到过本单不算，与标点和排版无关；“可以吗”这类没点名的短问，看它承接的那件事；同时问到两单而答复没点名的，也返回 `invalid`。需要继续问本单时，在问题里写明本单编号。

```json
{"status":"invalid","reason":"所给定位对应多个已展示的问题，请改用 issues 中的一个 question_ref，或给出更长的问题原文。",
 "issues":[{"code":"question_candidate","message":"question_ref=q1：四张图都要采用吗？"},{"code":"question_candidate","message":"question_ref=q2：要归档吗？"}]}
```

**换会话。** 同一工程的新主会话持有原请求或原 `operation_ref` 时，可以用同一定位重新核实，也可以核实在新会话里展示的问题。新会话里要先写明本单编号，其中的问答才能算作本单答复。用户在新会话里更正后，旧答复返回 `stale`。

| 状态 | 含义 | 怎么继续 |
|---|---|---|
| `missing` | 用户还没有回答这个问题 | 等原问题的答复 |
| `invalid` | 对象、问题或答复对不上，或指得不够明确 | 按 `reason` 和 `issues` 重新指明 |
| `stale` | 用户后来更正了 | 按更正后的原话重新核实 |
| `unavailable` | 当前会话无权查看，或原会话的记录读不到 | 保留已登记的材料和选择，回到原会话或恢复记录后用同一定位再核，不要求用户重答 |

这些状态都不能解释成用户同意或拒绝。

#### 安装内容是否完整

`extension` 返回 `installations`、`rows`、`findings` 和 `manifestErrors`。文件存在、绑定显示 `scheduled` 或读取期间没有变化，都不能说明安装完整。判断时看 `installations[].content`：

| `content` | 含义 |
|---|---|
| `verified` | 安装记录里的每个文件都在，内容与记录一致 |
| `changed` | 有文件缺失或内容不同，逐项见 `findings` |
| `unrecorded` | 没有逐文件记录，例如原地登记的自有插件。无法判断是否完整 |

清单不可读而无法列出该插件时没有这个字段，按未核实处理。`findings` 里有三种内容结论，都带 `path`、`message`、`suggestion` 和受影响的 `bindings`：

| `code` | 结论 | 判断依据 |
|---|---|---|
| `extension_file_missing` | 受管文件缺失 | 安装记录里有，磁盘上没有 |
| `extension_file_modified` | 受管文件内容变化 | 摘要与安装记录不同，或路径已不是独立的普通文件。仅由 Git 检出造成的换行差异不算 |
| `extension_dependency_missing` | 正式依赖缺失 | 绑定声明的文件不可用，不论它是否在安装记录里。可缺的项目索引从未建立时不算 |

`bindings` 每项给出 `id`、`at`、`purpose`（仅交付绑定）、`selected`（宿主是否启用）和 `fields`（由清单哪些字段引用）。数组为空表示清单没有哪个绑定直接声明这个文件，它仍可能被包内脚本使用。

宿主可以改写受管文件，升级和卸载都会保留改写。`extension_file_modified` 只说明内容与记录不同，不判断是不是有意改写，也不阻止使用。宿主启停选择不算内容变化。

完整的安装：

```json
{
  "installations": [{"ability": "handover-kit", "version": "1.2.0", "state": "enabled", "content": "verified"}],
  "findings": []
}
```

解析脚本的一个依赖被删除：

```json
{
  "installations": [{"ability": "handover-kit", "version": "1.2.0", "state": "enabled", "content": "changed"}],
  "findings": [
    {
      "code": "extension_file_missing", "ability": "handover-kit",
      "path": "doc/extensions/handover-kit/scripts/lib/handover-fields.mjs",
      "message": "handover-kit：安装记录里的文件不在：scripts/lib/handover-fields.mjs",
      "suggestion": "用已安装的同一版本包重新执行 /extension install 可补回，宿主改写过的其它文件不受影响。",
      "bindings": [{"id": "handover-author", "at": "request.delivery@1", "purpose": "author", "selected": true, "fields": ["description_inputs"]}]
    },
    {
      "code": "extension_dependency_missing", "ability": "handover-kit",
      "path": "doc/extensions/handover-kit/scripts/lib/handover-fields.mjs",
      "message": "handover-kit：绑定声明依赖的文件不可用：scripts/lib/handover-fields.mjs",
      "suggestion": "补回这个文件，或改用包含它的完整包。",
      "bindings": [{"id": "handover-author", "at": "request.delivery@1", "purpose": "author", "selected": true, "fields": ["description_inputs"]}]
    }
  ]
}
```

只读入口不运行插件脚本，不写文件，不加锁，不调用模型或平台，也不能当作外写许可。

### 附带成果的命令行状态查询

只想知道当前成果是否还是审过的那一版时，也可以在宿主工程根执行：

```sh
npm --prefix framework/harness run --silent check:component-blueprint -- --project-root "<宿主工程绝对路径>" --request-file "<工程相对的原请求路径>" --publication-status --json
```

`--request-file` 指向本工程内一份 component-design 的 `request.json`，不能含 `..`。可以用 `--framework-root` 指定框架位置，用 `--blueprint` 校对主体。这个模式只读，不能与取材、准备、交付、补答或工具等其他模式同时使用。没有蓝图的微型请求也能查。

```json
{
  "status": "OK",
  "request_file": "doc/reports/request/example/component-design/request.json",
  "blueprint_id": "example",
  "publication": {
    "required": true,
    "complete": false,
    "reason": "当前稿件缺少适用的独审通过结论。",
    "review": {
      "required": true,
      "verdict": "ready",
      "current": false,
      "reason": "当前稿件或审读依据与上次通过的范围不一致。"
    }
  }
}
```

回答“还是审过的那一版吗”看 `publication.review.current`，并用 `review.required` 说明本单是否需要审读。`verdict` 是最后一次保存的结论，可能是 `ready`、`needs_owner`、`waiting` 或没有记录的 `null`。只缺外写回执时，可能出现 `review.current: true` 而 `publication.complete: false`。

状态未完成仍是有效结果，退出码为 0。原请求身份、成果记录或交付义务无法可靠确定时退出 1，`--json` 返回 `FAIL` 和 `issues`。同一会话里还没受理的新消息不计入本次状态，原因中会注明范围。

完整办理流程见[宿主适配指南](../operations/component-design-host-adaptation.md#7-附带成果类扩展的职责映射)。

## 4. 生命周期里谁执行，怎样退出？

| 宿主管理命令 | 实际效果 |
| --- | --- |
| `install <本地目录> [插件ID]` | 校验来源包，首装、重装或升级同名插件。首装按提供方默认选择启用，加 `--no-enable` 暂缓启用。裸 Skill 首装公布手动入口。 |
| `enable <插件ID> [绑定ID]` | 整包启用按步骤确认效果，再公布入口和选定绑定。指定绑定时保存单条选择，整包关闭时需另行启用整包。 |
| `disable <插件ID> [绑定ID]` | 停止目标的新投递。整包撤下手动入口并按逆序退出，单条保留其他选择及共用依赖。 |
| `uninstall <插件ID>` | 停止新投递并退出，按归属和指纹清理受管副本及入口。宿主改写、自有来源及已交付业务产物保留。 |
| `materialize [--overwrite <项目相对路径>]…` | 按项目已接入的 adapter 刷新入口。仅覆盖维护者明确指定且通过预检的冲突文件。 |
| `inspect [插件ID]` | 管理检查。查看团队选择、磁盘就绪、按插件归属的桥及提示、在途占用和请求证据。此操作可清理已删除包的本地残留，并执行插件声明的就绪检查程序。 |
| `inspect [插件ID] --readonly` | 只读查询。返回同一结构的实例状态，宿主工程保持原样，不执行插件程序。见[只读查询实例状态](#只读查询实例状态)。 |

停用、卸载、替换或重新准备资源时，按插件 ID 核对受管蓝图或 CU 作者的有效在途请求。单独操作绑定时还按绑定 ID 核对。签发中的来源记录保留供追溯，已有资源路径的占用检查继续生效。有效请求仍占用时，管理命令列出请求 ID 和可重试的原命令，原资源保留到交回。升级等待回执的 JSON 可读取 `mutation.requestIds` 和 `mutation.outcomes[].pending.command`。例如从 B 安装时，在途请求交回后重试回执中指向 B 的安装命令。

### 只读查询实例状态

扩展需要向维护者说明当前安装、启停、绑定、客户端桥和异常时，从宿主根运行：

```bash
npm --prefix framework/harness run --silent extension -- inspect --readonly --json
npm --prefix framework/harness run --silent extension -- inspect <插件ID> --readonly --json
```

标准输出是一个 JSON 对象，状态在 `inspection` 中，结构与普通 `inspect --json` 相同，`cleaned` 恒为空数组。能取得结果时退出码为 0，扩展自身的异常列在结果里。参数错误或宿主无法读取时退出码非 0，原因写到标准错误。

| 要回答的问题 | 读取位置 |
| --- | --- |
| 当前安装根和宿主清单 | `inspection.extensionRoot`、`inspection.manifest`，没有时为 `null` |
| 插件是启用、停用还是异常 | `inspection.installations[].state`。`enabled` 为已启用，`installed` 为已安装但整包停用，`failed` 为启用后产物未就绪，`pending_cleanup` 为待升级或仍被在途请求占用，`unverified` 见下文 |
| 绑定是否已调度 | `inspection.rows[]` 中带 `bindingId` 的行。`state` 为 `scheduled` 表示已调度，`available` 表示未启用或不可用，原因在 `status`。插件为 `failed` 时，它的绑定、动作、能力、阶段规则和 Skill 资产都不会报 `scheduled` |
| 客户端桥是否完好 | `type` 为 `bridge` 的行，`status` 为 `present`、`missing`、`stale`、`drifted`、`unowned`、`orphan` 或 `unsafe` |
| 当前异常 | `inspection.manifestErrors` 和 `inspection.findings`，用 `code` 区分类别 |

只读查询与普通检视的区别只有三处。

- 不清理已删除插件的本地残留。残留目录不属于已安装插件，不会出现在结果里。
- 不删除持有进程已经退出的动作占用记录，这类记录也不计入在途占用。
- 不执行 `ready.check` 程序。产物缺失、`ready.version_file` 版本不符等可以直接读出的问题仍给出确定结论。产物齐备而就绪只能由程序证明时，对应步骤、`activation.status` 和安装 `state` 为 `unverified`，该插件原本会报 `scheduled` 的绑定、动作、能力、阶段规则和 Skill 资产也为 `unverified`。

`unverified` 表示宿主已选择启用、就绪未核实，不能当作已就绪、已失败或已调度。需要确定结论时，由维护者运行普通 `inspect`。希望只读查询也能给出确定结论的提供方，可改用 `ready.version_file`。

`--readonly` 只用于 `inspect`，可与 `--request`、`--tool-visible` 和 `--tool-missing` 同用。业务渠道是否可用由扩展自己判断。

### 从任意本地目录重装或升级导入包

安装归属按插件 ID 和安装方式核对。带清单导入包、扩展根下已有自有包的就地登记、裸 Skill 是三种安装方式。同一 ID 想切换方式，须先卸载。就地修改自有包后可重新登记。同一裸 Skill 可从新目录更新，保留宿主已补充的生效清单。

带清单导入包可从新版所在目录直接安装。提供方可以在导入内容相同的情况下沿用原版本。若改变内容，须更换版本字符串。正式发布建议递增，调试可用 `1.0.1-dev.1`。版本字符串只比较是否相同，因此可安装更低版本或仅改变预发布后缀的版本。来自不同提供方、使用同一名称的带清单导入包也遵守以上规则。

同版本、同导入内容时保留宿主清单和 `source`，缺失的受管文件可用来包补回。安装已完整时返回 `changed: false`，宿主清单逐字节保持一致。同版本内容变化时拒绝安装，请提供方更换版本号。

版本变化时先预检和核对宿主改写，暂停新投递并等待旧请求交回，退出旧效果后再替换。升级保留整包启停、仍存在的绑定开关及其时点覆盖，新绑定默认关闭。宿主登记中的仓内来源为项目相对路径，仓外来源为绝对路径。首装或新版清单提交时写入此次来源，等待、拒绝和提交前的失败保留原值。成功升级且来源变化时，文本、JSON 和 `/extension` 回执均列出旧来源、新来源、旧版本及新版本。用户指定目录执行安装即为对该次安装的授权。

升级不会静默丢掉原有的提供关系和选择：

- 已安装的随包必需规则，新包里也要有随包必需规则，可以改 ID。没有时在替换前拒绝，规则开着还是关着都一样，文件和选择保持不变。请改用完整包。确实不再需要时，先卸载再安装新包。
- 已启用的其他规则、写作、检查、审读和外写绑定，新包里要有同 ID、同用途的绑定。没有时同样拒绝，停用该绑定后可以升级。
- 其余绑定不再提供时随升级移除，原来启用的会列在回执的 `mutation.outcomes[].incompatibleBindings`。

卸载后再安装按首装处理。留在目录里的项目知识和其他宿主文件原样接回，不会登记为插件文件。新包带有同路径文件时拒绝安装，由维护者先处理冲突。

安装在写入前校验实际生效的清单和文件集合，导入与就地登记采用同一规则。若来包仍匹配导入指纹而宿主改写过包清单，按将保留的宿主清单核对 Skill。`node_modules`、`.npm-cache` 和 `scope: local` 输出中的文件无法作为随包 Skill 入口。格式、ID、路径越界或入口缺失等问题会定位到实际生效的清单，附可得的 Skill ID 和声明路径，并以非零状态返回。宿主不支持的绑定时点仍按绑定单独诊断。

### 处理待升级

当暂存 `manifest.yaml` 的 SHA-256 等于宿主登记的 `files["manifest.yaml"]`，升级已提交。无论替换备份是否仍在，插件准备、阶段与作者输入、入口物化和 `inspect` 都按已安装版本处理。下次 `enable`、`disable`、`uninstall` 或通过预检的 `install` 会先清理剩余暂存和备份，再执行原操作。可直接使用本次所需的合规包安装。若新版已登记而备份清理报占用，管理入口会按已登记版本刷新 Skill 薄入口并报告原清理错误，待占用解除后可再次执行管理操作。

升级尚未提交时，`disable` 和 `uninstall` 会提示先完成恢复或取消。通过 `install` 提供对应的包，管理回执按是否已生成替换备份给出操作。

| 现场 | 操作与结果 |
| --- | --- |
| 只有暂存，来包版本与已装不同 | 安装希望换用的版本，替换原暂存后继续升级及在途等待。来包可与暂存包同版本异内容。更换暂存中断后，重复安装可继续。 |
| 只有暂存，来包与已装版本和导入内容均相同 | 装回当前版本的同一份包，清除暂存并恢复原有入口和选择，原来源保留。原版已退出的准备效果按需恢复，整包原先停用时继续停用。文件和效果已就绪时可在请求交回前取消，补文件或重新准备时仍检查占用。 |
| 只有暂存，来包与已装同版本但内容变化，或来包预检失败 | 安装拒绝，原暂存、登记和已装文件保留。 |
| 已有替换备份 | 从可用目录提供与暂存完全相同的待升级包。恢复前核对 ID、版本、完整的导入文件集合和内容。少文件或内容变化都会拒绝并保留现场，待取得相同的包后重试。 |

新版登记提交前的替换失败会尝试恢复旧版。提交后启用失败时保留新版并报告原因。

### 按文件处理同名入口

安装、启用和普通物化会继续生成无冲突入口。对同一 adapter 的目标文件，无标记、旧或无法识别的标记、当前标记但正文已改，默认保留并逐条报告 adapter、项目相对路径和写入结果。仅凭文件名无法确认无标记文件的归属。两个启用插件提供同名 Skill 时，仍沿用现有诊断与 `ext-` 改名规则。

维护者核对文件内容后可授权覆盖整批或选择其中几项。物化、安装和启用的回执以及检视会给出可直接执行的覆盖命令。JSON 模式下可读取 `overwriteCommand`，物化结果的 `bridges[].conflicts` 逐条标出 `overwriteAllowed` 与 `written`。从宿主根运行回执命令，或按选定路径调用，例如：

```bash
npm --prefix framework/harness run extension -- materialize --overwrite .dsh/skills/design-notes/SKILL.md --overwrite .opencode/skill/design-notes/SKILL.md
```

显式列出的路径必须都在当前 adapter 与启用插件的实际目标集合内，且通过普通文件与链接检查。任何路径未通过时，命令以非零状态返回，整个项目保持原样。通过后，指定的冲突文件换成带现行受管标记的入口，并随插件升级、停用和卸载管理。需要保留的历史入口和不安全目标在回执和正式检查中提示手工处理。缺失入口可普通物化。只有桥冲突且清单和时点表有效时，`verify` 仍以零状态退出。无人值守而未获得覆盖授权时，冲突文件保留，其他工作继续。

### 逐 clone 的本地准备

仅在插件功能需要准备步骤或启用效果时声明 `activation`。静态包和只需维护 `.gitignore` 的包均省略该字段。`scope: local` 仅用于运行所需、可重建的本机产物。每次重建会先清空该步声明的 `outputs`，人工资料和还未处理完的文件应放在这些路径之外。

以下示例将指南原文移入 `skills/design-notes/material.md`，生成格式为 JSON 的指南，把示例 `guide` 绑定的 `ref` 同步改为 `knowledge/index.json`。

```yaml
activation:
  steps:
    - id: build-guide
      cwd: skills/design-notes
      scope: local
      run: [node, build-guide.mjs]
      outputs: [knowledge/index.json]
      ready:
        version_file: knowledge/index.json
```

把脚本存成 `skills/design-notes/build-guide.mjs`。

```javascript
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MAISON_EXTENSION_ROOT;
mkdirSync(join(root, 'knowledge'), { recursive: true });
writeFileSync(join(root, 'knowledge/index.json'), JSON.stringify({
  plugin_version: process.env.MAISON_EXTENSION_VERSION,
  guide: readFileSync('material.md', 'utf8'),
}, null, 2));
```

正式请求在交给消费者前核对本次选中的插件。所有必需产物存在且就绪时复用；缺失、同名旧版或缺少版本依据时，清理该步独占的本地产物、执行声明并复查。同一工作区的准备共用并发保护。步骤失败时，本次相关插件停止投递，其他插件继续，后续请求可再试。团队开关维持原选择。

`ready.version_file` 读取插件相对 JSON 文件。顶层版本字段应在完整生成成功后写入，值须匹配插件清单中的 `version`。默认字段为 `plugin_version`。已有索引使用其他键时，例如 `generatedByVersion`，可声明 `ready: { version_file: knowledge/index.json, version_field: generatedByVersion }`。

也可用 `ready.check` 声明只读的程序和参数数组，退出码 0 表示当前所需产物就绪。比如 npm 的本机依赖按锁文件和安装结果检查，`npm ci --cache ./.npm-cache` 步骤在 `outputs` 中列出工作目录的 `node_modules` 和 `.npm-cache`。纯静态资源引用已随包提供的原件。

### 显式效果与 Git 归属

维护者通过安装和启用入口授权成品包。命令运行前会展示步骤，JSON 模式将预告写到 stderr。涉及共享文件、非文件或项目级效果时，用 `scope: repo`，提供就绪检查以及只撤销当前实例效果的可重复 `undo`。包内输出用 `outputs`，扩展根外的项目相对输出用 `project_outputs`。这些效果由维护者显式执行和退出。脚本可用 `MAISON_EXTENSION_PROJECT_ROOT` 和 `MAISON_EXTENSION_INSTANCE_ID` 定位其宿主及实例。由裸 Skill 描述提议的命令需先展示参数、工作目录、产物及退出方式，得到对具体提议的确认后写入清单并启用。

提交宿主登记、插件清单、源文件、锁文件、共享产物和扩展根 `.gitignore`。管理入口维护忽略文件的框架段，宿主可保留自己的规则。已跟踪文件、来源和宿主手工资料受保护。其他 clone 拉到整包停用后，下次正式准备会撤下无在途占用的受管本地产物。插件被删除后，本地产物仍受忽略。已删除包只剩可识别的受管忽略文件时，下次管理操作（含普通查看，`inspect --readonly` 除外）或正式准备请求会清理目录并报告结果。合法安装同名插件时，也可先清理符合上述条件的本机残留再导入，结果列在回执的 `cleaned` 中。含跟踪文件、手工资料、宿主改写或有效在途引用的目录保留。

## 5. 怎么自己验证？

准备一个已初始化、集成目标发布件的宿主。在宿主新建一份需求原件 `design-notes-requirement.md`，例如写明“订单查询页须显示最近三条订单，排序以提交时间倒序；离线能否展示历史订单待确认”。下列命令从宿主的 `framework/harness` 执行，把 `<宿主根>` 换成宿主绝对路径。可用上面的独立来源目录替换命令中的随包样例。

```bash
npx ts-node scripts/extension.ts inspect --project-root "<宿主根>" --json
npx ts-node scripts/extension.ts install "../docs/operations/samples/design-notes" --no-enable --project-root "<宿主根>" --json
npx ts-node scripts/extension.ts enable design-notes --project-root "<宿主根>" --json
npm run check:component-blueprint -- --project-root "<宿主根>" --blueprint demo --requirement-source design-notes-requirement.md --prepare-design --json
```

首次检视应列出宿主支持的时点。只安装回执显示已安装未启用。启用后，准备输出的 `extension_preparation.bindings` 应含 `guide` 和 `note`，知识正文在 `knowledge` 中，超出内联预算时提供回读路径。

在宿主 Agent 中发起 `/component-design demo`，说明「请以 `design-notes-requirement.md` 为需求原件创建蓝图，授权在 `demo` 的蓝图目录写入首稿和本次核对记录」。若客户端仅提供自然语言入口，请它按 `component-design` Skill 执行相同请求。直接作者按正常入口取得准备结果，受管作者读取正式签发的同一输入。验收时核对笔记中的约束来源、离线问题，以及作者原交回中上文两条 `extension-result`。持有已签发受管请求 ID 时，用 `extension inspect design-notes --request "<请求ID>" --json` 查询交付和已取得的交回证据。

```bash
npx ts-node scripts/extension.ts disable design-notes --project-root "<宿主根>" --json
npm run check:component-blueprint -- --project-root "<宿主根>" --blueprint demo --requirement-source design-notes-requirement.md --prepare-design --json
```

再次准备应撤下两条绑定，旧笔记仍在。动态版本可以移走一份本地产物，再发一次正式准备请求核对是否恢复。`inspect --readonly` 只报告当前状态，普通查看还可报告残留目录清理。检视中的 `available`、`scheduled` 和 `evidenced` 分别表示资源可用、配置已调度和已有实际证据。

## 版本与存量接入

需要默认先交施工评审材料的提供方为适用的作者绑定增加 `publication_before_construction: true`，例如官方 Story 示例。用户用成果名称明确同单并行时，从已选作者绑定的 `summary` 获取专业名称，也接受“本单稿件”和“附带成果”等通用称呼。已有 `request.delivery@1` 插件省略字段时沿用原时序，可在本单由用户明确先交正式稿再施工，沿原请求受理该裁决。提供方在插件中新增声明后，用不同版本的包走常规升级。同版本的已导入包拒绝异内容重装。用户明确约定的先归档与先批准照常核对。只有本单真实用户允许时，才可先做与待办无关且已经授权的工程工作。仅允许不等归档仍须完成前置本地签收。

框架 3.2.0 把附带成果的绑定统一到 `request.delivery@1`，旧时点不再识别，改法见 [迁移说明](../../MIGRATION.md#320-附带成果绑定改用-requestdelivery1)。按包的清单仍使用 `schema_version: "2.0"`，宿主和插件分别用 `kind: host` 与 `kind: plugin`。扩展清单、workflow DAG 和 lifecycle hooks 的版本各自演进。已登记绝对来源路径的 2.0 导入包可以直接从新目录升级。3.0.0 的平铺 1.0 以及早期内测布局按 [迁移说明](../../MIGRATION.md) 手工接入。采用 2.0 旧数组格式的内测包由提供方改为路径映射并更换版本，宿主从新版所在目录升级。旧数组裸 Skill 重装会保留现有清单和入口并提示先卸载再安装。

[管理 Skill](../../skills/project/extension/SKILL.md) · [扩展概念](../concepts/extensibility.md)
