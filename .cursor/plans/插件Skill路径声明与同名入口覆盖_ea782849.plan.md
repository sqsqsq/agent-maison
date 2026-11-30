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
    status: pending
  - id: replace-bridges
    content: 支持逐路径授权覆盖，更新冲突回执、管理 Skill、迁移说明与正式检查建议。
    status: pending
  - id: inspect-ownership
    content: 让按插件检视、全量检视及相关提示使用同一个 pluginId。
    status: pending
  - id: acceptance
    content: 验证首次安装及升级的失败边界、四种 adapter 的入口和覆盖后的完整生命周期。
    status: pending
---

# 插件声明 Skill 路径，宿主按授权替换同名入口

基线为 `4656115d`。11 月 30 日 Story 反馈中，`devops` 的四个 Skill 位于 `base/skills/`。现版在固定路径找不到入口仍登记为已启用，修好后同版本重装又被拒绝。合规对照包在三个 adapter 上有 12 个桥，`inspect devops` 却显示 0 个。遇到旧桥时，重复物化仍会保留原文件。这三种情况分别需要明确的路径、真实的归属和可执行的替换操作。本计划承接已完成的 [085f1da8](扩展按插件分目录_存量按需手工接入_085f1da8.plan.md)。

## 1. 插件入口及安装

```yaml
provides:
  skills:
    story: base/skills/story/SKILL.md
    story-stats: reporting/stats/SKILL.md
```

- 3.1.0 尚未对外发布。公开清单维持 `schema_version: "2.0"`，`provides.skills` 只有上述映射一种写法，可省略。键是对外 Skill ID，值显式指向包内安全、可读的普通 `SKILL.md`。目录名无需与 ID 相同。早期数组写法报格式错误。裸 Skill 导入器按其实际落点生成显式映射。
- [loader](../../harness/extension-loader.ts) 统一解析插件 ID、Skill ID 和真实路径。桥、根导航、`prepare-skill`、`verify` 及以 Skill ID 为 `ref` 的动作绑定复用这一结果。现有根导航策略沿用。
- 首装、重装和升级复用源包的 Skill 诊断。格式错误、非法 ID、路径越界或文件缺失，列明有问题的声明位置、可得的 ID 和路径，返回非零。校验先于导入、宿主登记、升级暂存和撤下旧入口。宿主不支持某个绑定时机仍只影响该贡献，已登记包沿用运行时隔离。
- 同步更新清单 schema、裸 Skill 生成及重装逻辑、仓内 UX 插件、随包 `design-notes` 和 `extension-m7-manifest.yaml`、OpenSpec、接入协议及生成表、管理 Skill、迁移说明和使用旧数组的夹具。已安装的内测包按既有同源升版规则重出。

## 2. 同名入口及覆盖授权

- 同名以**当前 adapter 最终应生成的实际入口路径**为准。安装、启用和物化照常生成无冲突入口。碰到同位置的无标记文件、旧或无法识别的标记、已标记但正文改过的文件，回执列出路径、现状、“新版入口尚未写入”和下一条操作。正式检查对缺失入口建议普通物化，对上述冲突建议按路径覆盖。只有桥冲突时沿用现有 `verify` 退出码。
- 交互中默认建议原位替换同名旧桥。管理 Skill 读取冲突文件，写入前列出具体路径并提示疑似手写内容。请求已授权的范围一次执行，其余冲突集中确认。无人值守且未获授权时保留冲突文件，其他入口继续。位置不同的历史入口交由宿主手工整理，已能确认归属的现行受管桥仍按原生命周期退出。
- `materialize --overwrite <项目相对路径>` 可重复指定。写入前按项目 adapter 和启用插件计算全部应生成的桥，一次校验整批参数，并沿用普通文件和链接边界。出现非目标、越界或不安全路径，整次调用返回非零，桥、项目入口文件及孤儿目录均无变化。尤其要把这项预检放在[管理入口的孤儿清理](../../harness/scripts/extension.ts#L208)之前。通过后仅对列名的冲突文件授权写入，生成正常的受管标记，后续可照常更新和卸载。
- [检视](../../harness/scripts/utils/extension-inspect.ts#L204)对预期桥及其提示使用目标的真实 `pluginId`，对可识别的孤儿桥使用其受管归属。没有归属依据的只在全量列出。避免用 Skill 名或文件的父目录推断插件名。

## 3. 验收

| 场景 | 通过条件 |
|---|---|
| 自定义路径及归属 | 隔离宿主安装一个多 Skill、多目录插件与一个邻居插件。Claude、Codex、DSH、OpenCode 按宿主配置生成入口；从薄入口实际调用能取得声明的原件，动作绑定按 Skill ID 命中同一原件，`verify` 通过。按插件检视的桥和提示等于全量中该插件的集合。 |
| 缺失或不合法的声明 | 错误格式、越界、缺少文件均拒装。首次失败不登记、不导入，修好可同版本重试。合规 v1 升级到坏 v2 时，v1 文件、宿主登记和各 adapter 原入口逐字节保留，没有升级暂存。另验不支持的绑定时机保持条目级诊断。 |
| 覆盖与退出 | 构造三类同位置冲突并保留一个不同位置旧入口。无授权时列明未更新路径；一次指定多个合法路径只替换选中的冲突，其余手写内容逐字节保留。混入一个无效路径时整次零改动。再次物化无重复冲突，后续升级、停用及卸载能管理新桥。 |

实施收口运行仓根 `npm test`、`npm run openspec:validate` 及上述发布件宿主验收。本轮计划交付以计划校验和文档差异核对为准。
