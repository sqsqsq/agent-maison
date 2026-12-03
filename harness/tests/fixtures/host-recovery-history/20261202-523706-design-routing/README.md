# 523706 开卡根设计恢复原件

原件裁剪自 `20261202T122131Z-523706` 已保全的 rev2 蓝图和待接受候选。原路径、哈希与行号登记在 [sources.json](../sources.json)。

- `duplicate-home-card-mode.yaml` 保存两份完整事实。根设计作者 i5 的签发前像有一条该 `fact_id`，SHA-256 为 `db23674fe1888d30c0a508ee906ddfa832f96f576184167b3bfee7c485e7ca3f`。该次作者 `design-result.json#/draft_outputs/component-blueprint.yaml` 解码后有两条，SHA-256 为 `f023ac884b5cd6f266d4472ee76b57a73a128c8edc667a32137b90b52505cb3d`。rev2 的 i21–i25 在未改蓝图上反复返回 29 项，独立答复保留一条 `open_decision`，业务 blocker 为零。
- `ac-11.yaml` 保存现有完整验收和 checkpoint。动作后只观察结果标题与完成按钮的存在，有箭头的反例仍能满足 checkpoint 的这些条件。该 run 尚未产生正式 CU、设备测试或产品完成结果。
- `candidate-blueprint-ref.json` 保存 `cu-card-open-flow` 的完整蓝图引用。`author-candidate-handback.json` 保存 i20 同一作者写入蓝图和待接受候选的事件。`artifact_sha256` 匹配 i20 作者交回 `draft-output.yaml` 的字节。i25 的签发前像与当前 rev2 正本相同，都为 `35e46686…`。原候选在该现场仍待原分解消费者接受。

测试里的 ID 消歧、独立新签和候选接续是受控回放。现场根进程停在 i26，磁盘业务原件和事件保持原有记录。
