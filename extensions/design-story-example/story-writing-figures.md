# 带图业务 Story 写作

沿同包 `story-writing.md` 核实原请求、有效补充、实际规模和正式依据。正文、图注及图形同样使用稳定要求和可核实的业务事实，随稿件签收变化的临时进度留在正式交付记录，实际业务等待状态及验证缺口据实表达。在签发的本单输出根下分别提供三张真实图：

| 源文件 | 实际 SVG | 查看 PNG | 交付 |
| --- | --- | --- | --- |
| `AR/story-src/figures/payment.json` | `AR/figures/payment.svg` | `AR/story-src/views/payment.png` | 本地与获准归档 |
| `AR/story-src/figures/exception.json` | `AR/figures/exception.svg` | `AR/story-src/views/exception.png` | 本地与获准归档 |
| `AR/story-src/figures/state.json` | `AR/figures/state.svg` | `AR/story-src/views/state.png` | 本地专用 |

每个 JSON 是该图唯一编辑源。示例为 `{"steps":["PAID","WAIT FOR RECOVERY","DONE"]}`。根据本次实际业务依据写有先后关系的英文图示标签，支持 2 至 6 个步骤，每个标签 1 至 28 个大写英文字母、数字、空格或基本标点。禁止把已经扣款的恢复过程画成再次付款。文字正文使用用户能读懂的语言。

在宿主根调用已启用的包内 `scripts/render-story.mjs`。使用宿主根相对的实际签发路径，向同一脚本传入源文件、SVG 与查看 PNG。例如：

```bash
node <已安装包>/scripts/render-story.mjs --input <本单>/AR/story-src/figures/payment.json --output <本单>/AR/figures/payment.svg --output <本单>/AR/story-src/views/payment.png
```

在具有受管工具的作者上下文使用 `extension_tool`，绑定 `story-render`；`input` 为同一源路径数组、`output` 为上述两个相对路径数组。执行后读取实际 PNG 或使用客户端支持的方式查看 SVG。错图时修正编辑源并在同次工作中重新生成实际图和查看图；由派生错误造成的旧图，仅重新生成，无需更改已正确的原始输入。

独立读者指出图义冲突后，分别查实际 SVG、对应查看 PNG 和唯一 JSON 源。若 JSON 写成了 `PAY AGAIN`，据原请求修正 JSON 后渲染并复看。若 JSON 已经表达 `WAIT FOR RECOVERY` 而实际 SVG 仍是旧错图，保持正文和源字节不变，重新生成正确的实际图及查看图。材料不足或实际正式依据冲突而无法继续时，按 `story-writing.md` 的 `needs_owner` 形状交回原责任方，保留实际已写稿件和资源。

正文引用付款处理与异常恢复 SVG，例如 `![付款处理](figures/payment.svg)`。本地状态图独立提供，正文说明其本地用途，不用远端无法读取的本地图路径作为必要说明。正文及所需资源都只使用本单签发位置。

若取材额外签入出版专属 Word 或参考图，保留其只读身份，按实际路径和固定阅读件核对事实。普通本地链接可指向获准原件；内嵌或归档须依正式资源声明及本单真实授权，不将参考原件自动当作应传附件。

已采用同包正式编号覆盖规则时，为正文本次实际适用编号保留可读标记。可在授权内调用 `story-acceptance-check` 试查，但正文和实际引用图仍须针对真实业务要求核对。修正编号或重新生成图后，依最终实物交回复验。

三张正式 SVG 的声明均要求编辑源。实际产出并查看后，交回 `status: ready`，逐图提供唯一 JSON 图源和已有 PNG 查看入口。以下以 `doc/features/payment-recovery` 为本单输出根，实际交回使用本次签发路径。

```json
{
  "status": "ready",
  "document": "doc/features/payment-recovery/AR/story.md",
  "resources": [
    "doc/features/payment-recovery/AR/figures/payment.svg",
    "doc/features/payment-recovery/AR/figures/exception.svg",
    "doc/features/payment-recovery/AR/figures/state.svg"
  ],
  "editor_sources": [
    {"resource": "doc/features/payment-recovery/AR/figures/payment.svg", "source": "doc/features/payment-recovery/AR/story-src/figures/payment.json"},
    {"resource": "doc/features/payment-recovery/AR/figures/exception.svg", "source": "doc/features/payment-recovery/AR/story-src/figures/exception.json"},
    {"resource": "doc/features/payment-recovery/AR/figures/state.svg", "source": "doc/features/payment-recovery/AR/story-src/figures/state.json"}
  ],
  "view_paths": [
    "doc/features/payment-recovery/AR/story-src/views/payment.png",
    "doc/features/payment-recovery/AR/story-src/views/exception.png",
    "doc/features/payment-recovery/AR/story-src/views/state.png"
  ]
}
```

归档和应传子集由协调器根据宿主采用的声明和真实授权确定。
