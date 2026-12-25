# 为项目选择扩展方式

假设团队希望 AI 能在工程里编译应用、从团队的需求系统读取内容，还能按团队格式多交一份交接单。这三件事需要不同的接入方式。

| 你希望改变什么 | 配置位置 | 例子 |
|---|---|---|
| 项目怎样构建、安装和测试 | [工程 Profile](../../profiles/README.md) | 选择 `hmos-app` 或 `generic`，准备项目工具链 |
| AI 客户端怎样找到和调用 Maison | [Agent Adapter](../../agents/README.md) | 在初始化时选择客户端，生成对应入口 |
| 项目有哪些专业知识、工具和交付要求 | [实例扩展](../../skills/project/extension/SKILL.md) | 读取外部需求、调用制图工具、要求附带成果独立审读 |

## 合并顺序（overlay precedence）

工程选定的 Profile 决定平台能力；`active_workflow` 选用适用阶段及依赖关系。加载某一阶段的检查规则时，依次叠加框架默认规则、Profile、可选子变体和宿主启用的对应插件规则，同一规则 ID 以后一层的有效定义为准。插件的知识与动作绑定还要符合当前 workflow 的有效时点和阶段。它们各自的适用范围见[公开协议](../evolution/extension-protocol-v1.md)。业务覆盖不能授予额外执行权或修改宿主中的 `framework/` 发布件。

## 安装一个业务插件

插件由提供方单独分发。先检查包的来源、它会调用的工具和需要访问的文件，再在宿主工程使用 `/extension install <本地包目录>`。希望先检查再启用时，可加 `--no-enable`。

默认情况下，`doc/extensions/manifest.yaml` 保存工程的选择，`doc/extensions/<插件ID>/` 保存插件清单和资源。项目配置了 `paths.extension_dir` 时，使用该目录。安装后核对回执中的插件版本、启用状态和实际生成的入口。`/extension inspect <插件ID>` 还会逐个核对安装文件，列出缺失、被改写的文件和缺少的依赖，以及受影响的绑定。宿主有意改写的文件会一直保留，也会如实列出。

升级保留原来的启停选择。新包缺少正在提供的必需规则或已启用的交付用途时，升级会在替换前停下，原版本照常可用。

手动 Skill 由使用者按需调用。需要自动提供的知识和动作，由插件声明适用时机，项目决定启用哪些绑定。例如，写附带成果时可以提供团队术语和制图工具，审读时可以提供需要核对的业务规则。安装插件本身不会授予外部写入权限。

## 检查接入是否符合预期

先确认没有插件时工程照常完成，再装上插件，用一项有读取权限的测试需求逐步核对：

1. **取材。** 发起“开发 REQ-123”。核对读取的编号、提供方和原始内容。存在多个提供方时，明确指定要使用的来源。
2. **附带成果。** 没有提到成果时，核对插件规则是否要求交付。明确要求时，检查主文件、资源和引用能否一起打开。成果可以是任何格式，不必是 Markdown。
3. **审读。** 如果需要独立审读，确认读者查看了当前这一版和必要图片。缺少观察时补证，内容有错时修正并复验。涉及实现或设计的问题交回原请求的责任方。
4. **等待批准。** 发起“先给我正式稿，确认后再开发”。应先收到稿件和待批范围，此时工程代码没有改动。
5. **归档。** 没有授权时，确认外部系统没有新增内容。另有授权时，检查远端读回的正文、附件和引用。写后断连先查原操作，避免重复写入。
6. **停用。** 停用插件后发起新请求，确认普通工程仍能独立完成。

### 使用受管 DeepSeek Harness

成果作者在本单签发的主文件、编辑源和资源范围内使用已获准的 `extension_tool`，独立读者只读受验实物。框架核对本次冻结模型、角色权限、原生工具与进程内委派的最终有效组合。普通宿主设置仍按原授权使用。

若提示 `provider_authorization_unsupported`，请按诊断核对相关 headless、home 和前台 profile 的实际组件与权限。恢复符合原签发的组合后沿原请求或原 Goal 续办，已留存且仍有效的成果继续用于核验。具体配置装配、权限及恢复方式见 [DSH 受管执行](../operations/goal-mode-runbook.md#deepseek-harnessdsh)。

<a id="协议-ssot机器可读"></a>

## 插件提供方参考

扩展与工作流的契约定义于：

- [`framework/specs/workflow-schema.json`](../../specs/workflow-schema.json) — workflow YAML 校验
- [`framework/specs/instance-extension-manifest.schema.yaml`](../../specs/instance-extension-manifest.schema.yaml) — 宿主和插件清单
- [`framework/specs/lifecycle-hooks-schema.yaml`](../../specs/lifecycle-hooks-schema.yaml) — lifecycle hook 事件与上下文

字段、时点、动态启停和版本演进见 [Extension 接入协议](../evolution/extension-protocol-v1.md)。

扩展根的宿主清单登记插件及团队选择。每个插件目录保存提供方清单和资源。用 [`/extension`](../../skills/project/extension/SKILL.md) 安装和管理，知识与动作由版本化绑定投递到项目入口、Feature、蓝图作者或 harness。需要本地产物时在正式消费前准备，失败只影响相关插件。MCP 声明由宿主执行，harness 核对仓内产物。旧平铺格式按需手工接入。[迁移说明](../../MIGRATION.md#310-实例扩展按插件组织与手工接入)

工程中已启用的项目入口、设计前与相关阶段动笔 knowledge 可作为已授权的共同查阅原件，由现役设计对照（包括实际修复发布后的必要复核）和工程独立核验按当前选择只读取得。独立用户预期仍从原始用户来源建立。提供方把公共工程知识和仅供作者操作的指导分开；独立方自行核查实际适用性及具体差距。相关知识变化使受影响的独立结论需要重核，已有效且无关的工程结果继续使用。附带成果的作者和独立读者也能查用这些原件，知识变化先由原读者重判，稿件不因此重写。[工程知识接入](../evolution/extension-protocol-v1.md#工程独立核验的共享知识)

附带成果通过 `request.delivery@1` 接入。插件用 `purpose` 分别提供规则、写作说明、工具、检查、审读说明和外写动作。随包必需规则在启用插件后生效，其他规则和正式检查由宿主明确启用。Maison 按用户原话和规则结果决定本单要不要成果，核对实际文件，并把问题交回原请求的责任方。只交本地成果的包不需要外写配置，外写必须来自明确同单授权。[宿主接入说明](../operations/component-design-host-adaptation.md#7-附带成果类扩展的职责映射)

插件需要读取安装、设计、请求或交付状态时，使用 `framework/harness/extension-read.cjs` 这个公开只读入口，不要解析内部状态文件。[只读接口](../evolution/extension-protocol-v1.md#稳定只读入口)
