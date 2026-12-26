---
name: DevKit 内网构建可靠性与测试结果保留
version: 3.1.0
overview: >-
  让 Windows 共建仓按 DevKit 手册准备环境后，能在 Node 22 和官方 Node 24 环境构建自己的 Framework。
  避免安装改写、代理警告和临时 Node 文件占用造成的误失败，保留中断前已交回的结果。
  减少受管工具子进程的重复转译和初始设计进度计算中的重复读取，保持原有时限与交付判定。
todos:
  - id: install
    content: 修正根仓和 DevKit 共用的 harness 安装入口，验证 npm 10.9.4 与官方环境均不改清单、不安装父工程。
    status: completed
  - id: python-and-proxy
    content: 补齐无设备测试所需的 Python 准备与缺依赖提示，隔离两处测试子进程的代理启动警告，保留真实诊断。
    status: completed
  - id: windows-cleanup
    content: 五处 Windows 夹具共用 Node 目录联接，避免夹具 Git 扫描真实安装目录，仅对改名的可执行文件采用有限异步清理。
    status: completed
  - id: case-results
    content: 在通用入口和根脚本逐例回传结果，收拢事故相关的手写循环，核对中断、未回传、收尾失败及正常完成的判定。
    status: completed
  - id: slow-cases
    content: 在测试加载入口消除受管工具子进程的重复转译，验证 goal-testing-preparation 的耗时与输入一致性。
    status: completed
  - id: design-progress
    content: 减少单次初始设计进度计算中的重复读取，核对 design-publication 慢例的实际改善、事件顺序及进度内容。
    status: completed
  - id: downstream
    content: 同步包内手册、验证入口与受影响的测试说明，用同一份 DevKit 完成 Node 22 内网配置复验及官方 Node 24 验证。
    status: completed
---

# DevKit 内网构建可靠性与测试结果保留

## 1. 交付目标和边界

下游在普通 Windows Git 仓导入 DevKit，照包内 `DEVKIT.md` 准备环境、开发平台、执行 `npm.cmd run release:all`，无需还原官方文件、关闭企业代理、安装真机组件或跳过检查。成功时得到对应共建提交的 Framework ZIP 和清单。失败时知道哪一例出了什么问题、哪些结论已收到、哪些还没有依据。失败不晋升新产物，原有产物保持不变。

适用于 `Br_release_3.1.0`，基线已核至 `33efec74`，保留该提交对 `compile-entry` 和 `goal-testing-preparation` 的回补。依据为内网《DevKit-3.1.0-构建门禁问题-上游报告.md》§4 和同包隔离验证。受测预览包来源 `ea63426b26de9ee795553daf00eb4e23169587f4`，ZIP SHA-256 为 `78660b5c01be9abfc7aeb70b2859e1e06c95146c7e05a7f156c2427dd3b6b3c4`。验收使用修复后的新包，测试数量随实际登记变化。

| 现场现象 | 已知事实与判断边界 |
|---|---|
| D1 删除临时 `tools/node/node.exe` 报 `EBUSY` | 内网 `compile-entry` 单跑仍失败，`hmos-build-closure` 单跑通过。本地同包同 Node 的前者 14/14 通过，持有文件句柄可复现同一删除错误。占用者未确认，不能归咎于某款安全软件或某个盘符。 |
| D2 两次全量均有 2 次超时、3 个套件错误和 150 条缺结果 | 第二轮登记 4414，收到 4261 通过、3 失败。4367 条结束通知中有 103 条无判定，另有 47 条未结束。两者合计 150。缺结果、超时、套件错误有重叠。慢套件单跑通过，具体慢例与并发影响待按计时核对。 |
| D3 准备环境后仍会误失败 | 同包在 Node 22.21.1、npm 10.9.4 下复现安装写入 `agent-maison: file:..` 和代理启动警告。隔离 Python 第三方库后运行包内 Hylyre 入口报缺 `typer`。内网补依赖后 6/6 通过。 |

遵循[四条总设计原则](../../docs/overview.md#121-四条总设计原则)。范围包括开发安装、无设备测试、执行器和配套说明。生产代码仅涉及 §5.2 已定位的初始设计进度读取开销。保持宿主 Goal 行为、交付判定、真实设备授权、消费者集成方式和版本号不变。沿用现有构建、测试和发布决定，不新建测试服务、状态库、证明文件或审批步骤。

## 2. 先让干净仓按手册装好

### 2.1 npm 安装

- 保留 [package.json](../../package.json) 的 `harness:install` 命令名，实际在 `harness` 目录内执行无参数安装。优先采用已验证的切换工作目录做法。核对 [DevKit 打包脚本](../../scripts/pack-devkit.mjs) 对根脚本的选取，让两边共用同一定义。保留原有镜像、代理、退出码和消费者在 `framework/harness` 内安装的约定。
- 干净导入后依次执行根安装及 `npm.cmd run harness:install`，在进入构建前检查两个 `package.json` 字节未变、没有新增指向父工程的依赖或目录链接，正常依赖能加载。用真实安装覆盖一次路径含空格的共建仓。仅加 `--no-save` 仍会安装父工程，已实测排除。不得自动还原文件、忽略清单差异或把误写提交进基线。
- 另核预先存在的受控文件改动仍由 [release-build.mjs](../../scripts/release-build.mjs) 拒绝，原改动保留。手册为受影响旧工作区说明如何核对差异并在干净副本复试，避免整文件覆盖。

### 2.2 Python 与包内 Hylyre

- [入口测试](../../harness/tests/unit/hylyre-entry-conformance.unit.test.ts) 通过 `PYTHONPATH` 读取包内源码，依赖以 [pyproject.toml](../../profiles/hmos-app/vendor/hylyre/src/pyproject.toml) 为准。说明 Python 版本要求、本次验证的 3.12、仓外虚拟环境、镜像和解释器选择。优先把包内源码复制到临时目录，从副本安装基础依赖，避免在 vendor 产生 `build/`、`egg-info/`。无需全局安装、真机、设备或 MCP 扩展，不复制第二份依赖清单。
- 在手册的环境准备步骤提供可直接运行的轻量自检，用同一个 Python 和包内源实际加载 CLI。缺解释器或依赖时指出执行路径、原始错误和补装方式。沿用测试入口的 `MAISON_PYTHON` 或 `python` 选择，确保实际失败也保留 stderr。只在需要该能力时检查，不让无关筛选依赖 Python，不在测试中隐式联网安装。
- [下游验证](../../scripts/verify-devkit.mjs) 会清除外层 `MAISON_*`，手册各段可能在新终端运行。让准备好的虚拟环境在实际执行测试和构建的进程中可用，例如沿用显式选择的环境 PATH。按手册从无全局依赖的环境核实，避免只在上一段 PowerShell 中生效。验证 `hylyre-entry-conformance` 的真实拒绝、离线执行和报告断言，不能因依赖不足跳过用例。

### 2.3 代理与标准错误

仅对 [publication-status-entry](../../harness/tests/unit/publication-status-entry.unit.test.ts) 的空 stderr 用例和 [agent-invoke-settle](../../harness/tests/unit/agent-invoke-settle.unit.test.ts) 的逐字节输出夹具，在启动相应离线 Node 子进程时用环境副本排除 `NODE_USE_ENV_PROXY`。后者要求保留指定中文、表情与结尾字符。保留原有输出断言，不过滤日志、不全局禁用警告、不修改用户代理或实际产品调用。

在 Node 22.21.1 下带 `NODE_USE_ENV_PROXY=1` 和代理变量验证。先确认对照子进程能产生 `UNDICI-EHPA`，再核两例通过且父环境不变。额外真实 stderr 仍须被观察到。记录诊断时不输出代理凭据。

## 3. Windows 工具链夹具直接使用已安装的 Node

[compile-entry](../../harness/tests/unit/compile-entry.unit.test.ts) 与 [hmos-build-closure](../../profiles/hmos-app/harness/tests/unit/hmos-build-closure.unit.test.ts) 需要从模拟的 DevEco 目录找到并运行真实 Node。旧夹具创建可执行文件硬链接，失败时复制，清理必须删除该文件。外层 worker 清理重试无法挽回内部异常。隔离试验中，改用目录联接后这两套在 Node 22、24 均通过（14/14、17/17）。现场文件占用时长未知，同步删除重试的实测表现随版本不同。

- 五处共用一个测试辅助函数。除上述两处，还包括 [design-publication](../../harness/tests/unit/design-publication.unit.test.ts)、[goal-handoff-runner-wiring](../../harness/tests/unit/goal-handoff-runner-wiring.unit.test.ts) 和 [check-disposition-consumers](../../harness/tests/unit/check-disposition-consumers.unit.test.ts)。Windows 只创建父目录，将夹具的 `tools/node` 建为指向 `process.execPath` 所在目录的 junction。其他平台保留原有可用做法。
- 五套联接试验均通过，但 `check-disposition-consumers` 的 Git 扫描曾把真实 Node 目录中的 1805 个文件列为未跟踪。该夹具的 `seedGit` 在首次提交前将 `/test-ide/` 加入临时工程的 `.gitignore`，保留已有 `framework` 规则。`compile-entry` 已忽略 `ide/`。其他夹具仅在实际执行 Git 扫描时按真实路径处理。核对联接存在时 Git 不列出或暂存安装目录内容，正常源码变更仍可见。不改正式仓或全局忽略规则。
- 真实工具发现、进程启动与原有构建断言不变。联接只供读取和执行，不向目标目录写入。清理只移除夹具内的联接和临时文件，核对原 Node 仍可运行。复用五套现有场景验证，不再为这些夹具制造短时和持续锁定两组实验。
- [agent-containment](../../harness/tests/unit/agent-containment.unit.test.ts) 的 Windows 用例需按 `Fake Harness.exe` 验证带空格的改名入口，保留该复制及其启动断言。仅此处等待异步删除完成，复用[已有有限重试参数](../../harness/tests/utils/unit-suite-processes.ts)。成功路径不加固定等待。最终清理失败仍报告用例、路径和系统错误，恢复环境并保留原断言错误，不能吞错或重跑用例。

## 4. 中断只影响尚未取得的结论

现有 [worker](../../harness/tests/unit-worker.ts) 逐例发送开始和结束通知，整套收尾才发送结果。[父进程](../../harness/tests/utils/unit-suite-processes.ts) 能定位当时正在执行的例，但拿不到前面各例的断言结论。目标是一次失败就能找到已发生的错误，减少隔离重跑。

1. 复用现有 IPC、登记名称和顺序校验。在[通用同步与异步入口](../../harness/tests/utils/unit-cases.ts)和[根脚本测试](../../harness/tests/root-test.cjs)随结束通知交回实际结果。根脚本仍等相应用例钩子和末例收尾完成。`design-publication` 和 `goal-testing-preparation` 已走通用入口。将 `compile-entry` 的手写循环改用通用异步入口，保留每例夹具、缓存清理和环境恢复。§3 已涉及的 `hmos-build-closure` 可直接用通用同步入口替换重复循环。发现阶段只登记，不运行夹具。
2. 正常收尾保留[运行期失败合并](../../harness/tests/utils/runtime-test-control.ts)、根测试钩子、清理和完整性校验。逐例与收尾共用同一份判定，迟到的运行期失败须能修正先前结果，不能重复计数、把已知失败改绿或用逐例消息绕过整套收尾。真正的重复、错名、漏报和异常退出仍报错。
3. 其余手写 `beginUnitCase` 循环及单例 fixture 保留原有整套回传，不批量迁移。正常退出时按完整结果判定。中断时保留已收到的有效结果及错误原文，标明中断位置与原因。只有结束通知的例显示“已结束，未收到结果”，与“执行中断”“未开始”分开，不推断通过或断言失败。
4. 沿用 [run-unit.ts](../../harness/tests/run-unit.ts) 控制台和现有报告。按登记集核对 `通过 + 失败 + 缺结果 = 登记数`，完成数按结束通知计算。超时和套件错误单列原因，不重复加进失败例数。任何中断、缺结果或收尾错误都不能签发全量通过。

最小回归在已有 [run-unit-processes](../../harness/tests/unit/run-unit-processes.unit.test.ts) 和 [test-infrastructure](../../harness/tests/unit/test-infrastructure.unit.test.ts) 上补齐。保留同步挂死、钩子超时及进程树回收验证，更新原先锁定整套丢结果的断言。

| 触发 | 期望 |
|---|---|
| A 通过、B 断言失败、C 超时、D 未开始 | 保留 A 和 B 的结果及 B 原因，定位 C，说明 D 未运行。4 登记、2 完成、1 通过、1 失败、2 缺结果，整轮失败。 |
| 前 6 例已交回，第 7 例进程异常退出，共 14 例 | 前 6 例可查，未取得的 8 例缺结果。用现有测试入口模拟，不依赖真实文件锁。 |
| 旧手写循环只发出前 6 例结束通知，同样在第 7 例退出 | 6 例已结束但无判定、第 7 例中断、7 例未开始，共 14 条缺结果。正常收尾仍按完整结果计数。 |
| 用例已交回，随后出现运行期错误或收尾失败 | 可归属的失败落回对应例，其余报告套件错误，即使没有缺结果也不得通过。正常整套无重复。 |

## 5. 两个慢套件分别处理

内网报告定位到了两个超时套件。以下依据来自隔离试验，尚未经过修复后同包全量。原报告缺少具体超时例名，不能把新版慢例直接归为旧包事故原因。沿用已有数据，无需重做整组性能对照。

### 5.1 goal-testing-preparation 复用本轮编译产物

复验中，[goal-testing-preparation](../../harness/tests/unit/goal-testing-preparation.unit.test.ts) 整套从 442 秒降至 273 秒，原慢例从 24.7 秒降至 11.6 秒，49 例通过。主要的重复转译来自测试执行期间 [work-unit-tools.ts](../../harness/scripts/utils/work-unit-tools.ts) 的 `executeTool` 经 `spawnHeadlessChild` 启动的 `-r ts-node/register/transpile-only` 子进程。只改测试文件中的四次直接 CLI 调用会漏掉这条路径。

- 在测试专用的 [compiled-register.cjs](../../harness/tests/compiled-register.cjs) 处理上述子进程，沿用[本轮编译入口](../../harness/tests/compiled-entry.cjs)和已有源码索引。已有 [testCliArgs](../../harness/tests/utils/test-cli-args.ts) 路径继续使用。只对本轮受测的对应加载方式生效，不改 `work-unit-tools.ts` 的正式执行方式、消费者加载行为或真实代理环境，不另建缓存。
- 用实际受管工具调用确认子进程复用了本轮产物。已编译源码改动仍报错，动态夹具按实际内容执行，显式预加载和 CLI 参数仍生效。保留真实调用次数和集成断言。

### 5.2 design-publication 减少单次进度计算内的重复读取

[design-publication](../../harness/tests/unit/design-publication.unit.test.ts) 已使用编译产物，复用转译后仍有用例耗时 23～28 秒。隔离分析的一例单跑 26.5 秒，28 次进度刷新合计约 12 秒。整例读文件 23,488 次，涉及 1,147 个不同文件，同一份 `events.jsonl` 读了 1,879 次。该例属于 `873d396f` 新增的 Story 场景，内网 `ea63426b` 预览包未包含。这里解决新版接近 30 秒上限的风险。整例统计不能直接当成一次刷新可省去的次数。

- [goal-phase-runtime.ts](../../harness/scripts/goal-phase-runtime.ts) 的 `emit` 追加事件后通常调用 `refreshDesignProgress`，由 [projectInitialDesignDelivery](../../harness/scripts/utils/initial-design-delivery.ts) 计算交付进度。先沿一次调用确认重复读取的位置，优先复用它已读出的同一运行事件和已有的完成结论、就绪信息。仅把确实重复且语义相同的读取结果传给需要它的下层。不同运行、不同筛选口径的事件不能混用。
- 复用限于本次只读计算。下一次刷新重新读取当前事实，不跨事件缓存，不合并或延后刷新，不改变事件写入顺序、进度内容、原子落盘和恢复判定。不得以进度快照代替权威原件，或为测试关闭进度计算。
- 复用现有 Story 用例，核对相邻事件之间新增的材料或等待状态在下一次刷新可见，原有执行顺序、等待及终态断言保持有效。用一次针对性计数或剖析确认同一次刷新内重复读减少，结合本轮慢例耗时说明收益。若没有实质改善，撤掉无效改动并按实际热点继续定位。无需常驻计数器或固定提速比例。

### 5.3 共同验收

用本批定向及全量的 `[CASE-TIMING]`、失败行分别核对两个套件的慢例与余量。`--filter design-publication` 也匹配 `-sources`，内网 532 秒和 360 秒均为筛选总耗时。仍超时再按具体调用追查重复准备或资源争抢，仅在有依据时调整已有队列的安排，不增加串行模式、调度配置或独立性能工程。

保持单例 30 秒、全量 30 分钟、原登记范围和同轮全过要求。不得以自动重试、拆开同一限时动作、降低断言或合并多轮结果满足门禁。超时仍阻断候选时按[全量失败处理规则](../rules/full-test-run.mdc)定位并修复，不能用单跑通过代替候选证明。

## 6. 验收与交付

- 更新[手册源文件](../../scripts/devkit-guide.md)的准备、首次建仓、构建和排障段，核对 [DevKit 手册命令测试](../../scripts/tests/devkit.unit.mjs) 与独立验证实际执行包内命令。同步修正全量失败处理规则中“整个套件的结果都会丢”的旧描述，保留开发补验和发布证明的区别。对照现有 [发布边界](../../openspec/specs/release-boundary/spec.md) 与 [Harness 规格](../../openspec/specs/harness-gates/spec.md)，仅同步受影响条款。
- 开发时按上述反例和改动入口做类型检查、定向回归，核对候选对失败报告的拒绝。共用测试执行器的完整验收按[仓库要求](../../AGENTS.md)执行。已有同一输入的有效结果直接复用，候选自带全量时不额外预跑。全量和构建按本机队列串行。
- 以下两项用同一提交、同一份 DevKit ZIP。记录包摘要、实际 Node/npm/Python 版本、全量结果、慢例耗时、共建提交与产物位置。沿用既有验证日志，无需新建证明格式。Node 22 为本次兼容复验，不给每次开发和今后发布增加一轮固定全量。

| 验收环境 | 执行与完成条件 |
|---|---|
| 官方 Windows、Node 24 | 复用既有候选构建及 DevKit 独立验证，覆盖仓根全量、同包校验、消费者 smoke、下游平台开发与下游完整构建。保留同源、内容和干净树检查。 |
| Windows、Node 22.21.1、npm 10.9.4、Python 3.12 | 从同一 ZIP 在另一干净目录按包内手册首次建仓，启用代理环境，用可用镜像和独立 Python 环境。先确认实际进程版本及清单未改，再在 `devkit/` 执行一次真实 `npm.cmd run release:all`。同轮全量通过、ZIP 校验和消费冒烟通过、产物归属正确、工作树干净。可复用现有下游验证入口，不重复跑官方根全量。 |

两项分别给出实测结论。缺少指定环境或仍有失败时注明未通过的具体步骤，保留对应待办。外部等配验证只说明所测条件，企业安全代理、内网镜像和现场机器的实际表现以现场复验为准。随包提供可照做的复验步骤，无需访问内网仓、企业账号或真机。
