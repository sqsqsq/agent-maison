---
name: 插件声明 Skill 路径，宿主按授权替换同名入口
version: 3.1.0
parent_goal: complex-capability-construction-75411223
advances:
  - g1-meta-model-and-boundary
  - g8-real-host-development-and-governance
relation: core
layer: capability-handoff
goal_requires:
  - plugin-directory-layout-and-manual-onboarding
goal_provides:
  - plugin-declared-skill-paths-and-targeted-bridge-replacement
real_host_validation: >-
  在集成受测发布件的隔离宿主，从安装、物化、实际 Skill 入口、动作绑定和检视验证自定义路径与按文件覆盖。
parallel_authority_added: false
overview: >-
  插件决定包内 Skill 的位置。Maison 在导入前校验这些入口，为项目已接入的 adapter 物化薄入口，并允许维护者原位替换已确认的冲突文件。
todos:
  - id: skill-paths
    content: 统一 Skill 映射与安装预检，更新所有清单生产方、样例、协议和测试。
    status: completed
  - id: replace-bridges
    content: 支持逐路径授权覆盖，更新冲突回执、管理 Skill、迁移说明与正式检查建议。
    status: completed
  - id: inspect-ownership
    content: 让按插件检视、全量检视及相关提示使用同一个 pluginId。
    status: completed
  - id: acceptance
    content: 验证首次安装及升级的失败边界、四种 adapter 的入口和覆盖后的完整生命周期。
    status: completed
---

# 插件声明 Skill 路径，宿主按授权替换同名入口

基线为 `4656115d`。Story 的 `devops` 将四个 Skill 放在 `base/skills/`。现版找不到入口仍登记为已启用，修好后同版本重装又被拒绝。反馈的升级复现中，坏新版还撤下了旧版 8 个可用入口。另一个合规对照包在三个 adapter 上有 12 个桥，`inspect devops` 却显示 0 个。同位置的旧桥反复物化也不会更新。本计划承接已完成的 [085f1da8](扩展按插件分目录_存量按需手工接入_085f1da8.plan.md)。

## 1. 插件声明路径

```yaml
provides:
  skills:
    story: base/skills/story/SKILL.md
    story-stats: reporting/stats/SKILL.md
```

- 提供方决定包内目录。清单中指向插件文件的路径均相对插件根，协议中的目录树仅作示例。知识、Hook、能力文件、阶段规则和 Skill 资产已按此解析，本次补齐 Skill。动作绑定用 Skill ID 或 MCP 动作 ID，MCP 工具及产物沿用原契约，产物路径与显式 `project_outputs` 均相对宿主根。
- 3.1.0 尚未对外发布。维持 `schema_version: "2.0"`。可省略 `provides.skills`，声明时只接受上述映射。键是对外 Skill ID，值显式指向包内安全、可读的普通 `SKILL.md`。数组、字符串简写及 `{id, path}` 列表均报格式错误。裸 Skill 仍可导入 `skills/<ID>/`，导入器把实际路径写进清单。
- [loader](../../harness/extension-loader.ts) 统一解析插件 ID、Skill ID 和真实路径。安装、桥、根导航、`prepare-skill`、`verify`、动作绑定及检视复用这份映射。
- 同步更新清单 schema、裸 Skill 导入器、仓内 UX 插件、随包 `design-notes` 和 `extension-m7-manifest.yaml`、OpenSpec、接入协议及生成表、管理 Skill、迁移说明和旧数组夹具。带清单的内测包按既有同源升版规则重出。旧数组裸 Skill 没有提供方版本，须先卸载再安装。

## 2. 同名入口及覆盖授权

- 同名指同一 adapter 的最终目标文件相同。两个已启用插件声明同名 Skill 时，先沿用现有冲突诊断和 `ext-` 改名规则。3.0.0 旧桥可能完全没有标记，仅凭文件名无法认定归属。
- `install/enable/materialize` 照常生成无冲突入口。无标记、旧或无法识别的标记、当前标记但正文已改，这三类都保留原文件。回执列出 adapter、项目相对路径及新版入口是否已写入。可直接执行的覆盖命令只列**仍是当前目标且可安全写入**的冲突。已退出目标集的历史桥和不安全目标另列为手工处理。`check-extensions` 使用同一判据，缺失入口建议普通物化。只有桥冲突时维持既有 `verify` 退出码。`driftedFiles`、`untouchedFiles` 和状态名本身不能证明路径可覆盖。
- 管理 Skill 读取并说明现有内容，默认建议覆盖疑似旧桥，单独提醒疑似手写入口。让用户一次确认整批或排除部分文件。已明确授权的路径不再询问。单纯打印提示不构成授权。无人值守且未获授权时保留冲突项，其他工作继续。不同路径的历史入口由宿主按需手工清理，现行受管桥按既有生命周期退出。
- 仅 `materialize` 接受可重复的 `--overwrite <项目相对路径>`。例如 `materialize --overwrite .dsh/skills/story/SKILL.md --overwrite .opencode/skill/story/SKILL.md`。按项目 adapter 与已启用插件算出实际桥路径，对整批参数预检并沿用普通文件和链接检查。任一路径无效，整次返回非零，先于[孤儿清理](../../harness/scripts/extension.ts#L208)及任何其他写入。通过后只接管列名的冲突文件，写入现行受管标记。
- 同步修订 [OpenSpec 的桥接要求及 Drift 场景](../../openspec/specs/instance-extension-management/spec.md)与接入协议。默认保留冲突文件，只有维护者明确指定且通过上述检查的文件可以覆盖。

## 3. 安装前拒绝坏包，按真实插件归属检视

- 预检的对象是**安装后实际生效的清单和文件集合**。带清单的包按实际导入集合核对每个 Skill。就地登记对包内原件应用同一排除规则。`node_modules`、`.npm-cache` 及 `scope: local` 输出里的文件即使现在存在，也不能充当随包 Skill 入口。裸 Skill 首装校验将生成的清单，重装校验实际保留的清单。旧数组裸 Skill 拒绝重装，提示先卸载再安装，保留现有清单和入口。
- 首装、重装和升级复用 loader 的 Skill 诊断。错误格式、非法 ID、越界、未随包导入或缺失均报告声明位置、可得的 ID 与路径，返回非零。校验先于任何持久写入，包括孤儿清理、导入、登记、升级暂存和关闭旧入口。宿主不支持绑定时机仍按条目处理，已登记插件沿用运行时隔离。
- 桥检视结果携带已有的 `pluginId`。[adapter 不支持桥的提示、桥行和漂移提示](../../harness/scripts/utils/extension-inspect.ts#L204)均按此归属。可识别的孤儿用其受管归属，无法归属的文件只在全量报告列出。
- 范围限于现有安装、物化和检视入口，不新增根导航开关、状态、登记文件、备份目录或旧桥生成代码，不做旧扩展自动迁移，不改 `framework-init`。

## 4. 验收与收口

| 场景 | 通过条件 |
|---|---|
| 自定义路径 | 隔离宿主安装多 Skill、多目录插件。Claude、Codex、DSH、OpenCode 按配置生成入口，从薄入口实际调用 `prepare-skill` 得到声明的原件，动作绑定按 Skill ID 命中同一原件，`verify` 通过。 |
| 按插件检视 | `devops` 提供 `story`、`story-stats`，另装一个邻居插件。`inspect devops` 的桥及提示与全量中属于它的集合一致。分别覆盖旧桥漂移和 adapter 不支持桥的提示，排除邻居条目。 |
| 缺失或不合法的声明 | 错误格式、越界、缺少文件均拒装。首次失败不登记、不导入，修好可同版本重试。合规 v1 升级到坏 v2 时，v1 文件、宿主登记和各 adapter 原入口逐字节保留，没有升级暂存。另验不支持的绑定时机保持条目级诊断。 |
| 安装后不可用、裸 Skill 重装 | 对三类排除位置分别覆盖首次导入、从合规旧版升级、就地登记。失败时文件、登记和原桥不变。旧数组裸 Skill 重装失败，卸载再安装可调用。新映射裸 Skill 同源重装保留入口。跨版本测试在同一宿主的同一 `framework/` 位置切换发布件，排除相对路径变化造成的假漂移。 |
| 覆盖与退出 | 构造三类同位置冲突并保留一个不同位置旧入口。无授权时列明未更新路径。一次指定多个合法路径只替换选中的冲突，其余手写内容逐字节保留。混入一个无效路径时整次零改动。再次物化无重复冲突，后续升级、停用及卸载能管理新桥。 |
| 回执可直接使用 | 同一 adapter 同时有可覆盖冲突、不再使用的旧标记入口和不安全目标。按回执原样执行覆盖命令应成功，后两者原样保留。正式检查报告相应的手工处理建议。 |

实施收口运行 `npm run openspec:validate`、仓根 `npm test`，并用受测发布件完成上述隔离宿主验收。真实 `devops` 包由 Story 更新清单后再实测安装和原生 `/story` 调用。到位前，验收记录写明“真实包未验证”，隔离宿主的结果可独立用于本次代码收口。

## 实施记录

2026-11-30，提交 `399c1d7c` 的仓根 `npm test` 通过 422 个套件，5,799 项通过、0 项失败。受测 ZIP 的隔离宿主验收通过。真实包未验证。详见[隔离宿主与全量验收记录](../verification/插件Skill路径与同名入口覆盖_ea782849.md)。
