# AgentMaison DevKit

这份开发包给要长期维护自有平台 Profile、并自己构建 Framework 的团队。包里有完整的框架源码、测试、样例和打包工具，放进一个普通 Git 仓（下面叫共建仓）就能独立开发、测试和构建。

## 先看是哪种情况

看过实际目录再选，不要按目录名猜。

| 情况 | 做什么 |
|---|---|
| 只是问版本、影响或做法 | 只读取和解释。咨询不等于授权写入，下面的命令一段都不执行 |
| 团队还没有共建仓 | [第一次建仓](#第一次建仓)，由一个人做一次 |
| 已经有 Git 仓，还没放 `devkit/` | 同样看[第一次建仓](#第一次建仓)。空仓直接导入，不重新初始化，也不带上别的改动。有别的内容会停下，由使用者决定 |
| 共建仓里已有 `devkit/`，自己本机还没有 | [克隆共建仓](#克隆共建仓)，然后就能开发、构建和换版本 |
| 新增或修改自有平台 | [开发自有平台](#开发自有平台) |
| 要一份能分发的 Framework | [构建自己的 Framework](#构建自己的-framework) |
| 只改了业务插件 | [单独发布插件](#单独发布插件)，不用重新构建 Framework |
| 拿到了目标 DevKit（包括同版本的新构建） | [换到新的官方版本](#换到新的官方版本) |
| 在业务工程里安装、更新或使用 Maison | 不用这份包。看 [README](README.md#第一次接入) 和[升级指南](MIGRATION.md)，由 [framework-init](skills/project/framework-init/SKILL.md) 完成 |

三处目录各装各的依赖，不要混用。共建仓放在哪、叫什么由团队决定，`devkit` 这个目录名不要改：

| 目录 | 放什么 | 依赖装在 |
|---|---|---|
| 共建仓的 `devkit/` | 本包解出的官方内容，加上 `profiles/` 下的自有平台。平台的开发、测试和构建都在这里 | `devkit/` 和 `devkit/harness/` |
| 共建仓的 `extensions/<插件>/` | 团队自己的业务插件 | 插件自己的目录 |
| 业务工程的 `framework/` | 装好的 Framework。更新时整个替换，不在里面开发 | 只有 `framework/harness/` |

## 执行命令之前

需要 Git 和 Node.js。官方构建使用 Node 24，内网兼容复验使用 Node 22.21.1 和 npm 10.9.4。完整测试还需准备 [无设备测试用的 Python](#准备无设备测试用的-python)。命令用变量代替你们自己的路径和名字，每段前面写着它要用哪几个：

| 变量 | 填什么 | 从哪里来 |
|---|---|---|
| `$zip` | DevKit ZIP 的完整路径。同批的 `.manifest.json` 放在它旁边，文件名对应 | 拿到的文件 |
| `$repo` | 共建仓根目录的完整路径，`devkit/` 就在它下面 | 第一次由团队指定，以后看本机的克隆在哪 |
| `$url` | 共建仓的远端地址 | 团队给出，或在已有克隆里执行 `git remote -v` |
| `$id` | 自有平台名 | 新平台由团队定，已有的看 `devkit/profiles/` |
| `$venv` | 共建仓外的 Python 虚拟环境完整路径 | 使用者指定 |
| `$python` | 已准备好的虚拟环境的 `Scripts\python.exe` 完整路径 | 用下面的步骤创建，或用已按本包准备好的环境 |
| `$app` | 业务工程根目录的完整路径，`framework/` 就在它下面 | 要联验的工程 |
| `$rollback` | 可选，明确选定较低版本或曾经导入的历史构建时填 `yes`，两段均使用同一选择 | 使用者决定 |
| `$plugin` | 插件目录的完整路径，里面有 `manifest.yaml` | 共建仓 `extensions/` 下要装的那个 |

- **值从已经说清的内容和实际文件里取。** 取不到再问，一次问齐缺的那几项。不要猜盘符、下载目录、仓库名和版本号，也不要拿样例里的名字代替。版本、标签、自有平台清单和升级用的目录由命令自己从已核实的清单和仓库里读。
- **先说清再执行。** 每段前面写着它会写什么。Agent 执行前先把这句话和要用的实际值告诉使用者，使用者没有要求做这一步的，等同意再动手。所有命令都不推送，要推什么由团队决定。
- **先赋值，再整段原样粘贴。** 用 Windows 自带的 PowerShell，赋值写成 `$repo = '完整路径'`，有空格也不用另外处理。新开的终端要重新赋值，Agent 把赋值和整段命令放在同一次调用里。
- **失败就停。** 停在检查上时什么都没写，处理后重跑这一段。动手以后才停下的，现场会留着，解决原因后从失败的那条接着做，不要跳过它。`run` 和中间变量出了这一段就没有了，接着做时换成实际的命令和值。

其他系统步骤相同，命令要自己改写，解压在 macOS 上用 `tar -xf`，Linux 用 `unzip`。首次导入和换版命令使用目标包内的脚本，不需要先在共建仓安装依赖。

## 第一次建仓

用到 `$zip` 和 `$repo`。`$repo` 是还不存在的目录、空目录，或者空的 Git 仓，里面最多有 README、LICENSE、`.gitignore` 和 `.gitattributes`。

**会写什么**：没有 Git 仓就新建一个，只提交 `devkit/`，在本机打标签 `devkit-<版本>-<包内清单摘要前12位>`。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  $zip = (Get-Item -LiteralPath $zip).FullName; $repo = $repo.TrimEnd('\/')
  $new = Get-Content -LiteralPath ($zip -replace '\.zip$', '.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($new.inZipManifest.path -ne 'devkit/DEVKIT-MANIFEST.json') { throw "不是 DevKit 的 ZIP：$zip" }
  if ((Get-FileHash -LiteralPath $zip).Hash -ne $new.sha256) { throw "ZIP 的 sha256 和旁边的清单不一致：$zip" }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
  $null = New-Item -ItemType Directory -Path $tmp
  try {
    run "$env:SystemRoot\System32\tar.exe" -xf $zip -C $tmp devkit/scripts/devkit-import.mjs devkit/scripts/release-build.mjs devkit/scripts/release-pack-rules.mjs
    run node "$tmp\devkit\scripts\devkit-import.mjs" create $zip $repo
  } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
```

- **`$repo` 里还有别的内容**：会列出来并停下，由使用者决定。有 `devkit/` 就是已经导入过，回到开头的表另选。是业务工程就换个地方。确认是共建仓，就先把列出的内容挪到仓外，导入后原样挪回，它们不会进这次提交。
- **长路径**：包里最长的相对路径超过 240 个字符，仓库要放在短路径下。命令打开了 Git 的长路径支持，并用系统自带的 `tar` 解压，Git Bash 自带的那个不认 ZIP。
- **`git add -f` 不能省**：个人或上级目录的忽略规则常含 `*.log`、`bin/`，会让官方测试数据漏提交，等同事克隆后才报缺文件。
- **旧版安装曾误改清单**：先看 `git -C "$repo" status --short` 和 `git -C "$repo" diff HEAD -- devkit/package.json devkit/harness/package.json`。如果发现安装新增了指向父工程的 `agent-maison: file:..`，先保留现有工作，在干净的共建仓副本里导入当前包并重做安装。仅移除经核实由旧安装产生的依赖或链接，保留团队自己的清单改动。

插件、安装引导、组合清单和联验放在 `devkit/` 外面，怎么组织由团队决定：

```text
共建仓/
├── README.md               团队自己的说明：发行源、引导工具入口等
├── devkit/                 官方内容，加上 profiles/<自有平台>/
├── extensions/<插件>/
└── bootstrap/  distribution/  tests/
```

## 克隆共建仓

用到 `$url` 和 `$repo`。`$repo` 是还不存在的目录或空目录。

**会写什么**：只新建这个目录。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  if (-not (Split-Path $repo -IsAbsolute)) { throw "`$repo 要写完整路径：$repo" }
  run git clone -q -c core.longpaths=true $url $repo.TrimEnd('\/')
}
```

## 开发自有平台

从样例改起最快。先定平台名，把 `scripts/tests/fixtures/sample-downstream/profiles/acme-node/` 复制到 `profiles/` 下，目录换成这个名字，再改这几处：

1. `profile.yaml` 的 `name`（与目录同名）、`display_name` 和 `detect.signature_files`。
2. `harness/` 下的模块发现、编译和单测执行，换成自己的工具链。各接口见 [Profile 说明](profiles/README.md)。
3. `harness/tests/unit/` 的单测，以及 `harness/tests/fixtures/acme-node/`：目录改名，`INPUT/framework.config.json` 里的平台名一起改。
4. 把 `profiles/generic/skills/` 整个复制进来，`skill-assets.yaml` 里的 `profile` 改成自己的平台名。公共 Skill 从这里取模板和示例，以后按平台改内容。

然后装依赖，只跑这个平台的测试。用到 `$repo` 和 `$id`。

**会写什么**：`devkit/` 和 `devkit/harness/` 下的依赖，不提交。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  cd -LiteralPath "$repo\devkit"
  run npm.cmd install
  run npm.cmd run harness:install
  run npm.cmd test '--' --profile $id
}
```

`--profile` 跑这个平台目录下的全部单测和 fixture，换成 `--filter` 加套件名可以只跑一个套件。两者都不算全量。单独跑完整测试时，用下面自检通过的解释器设置 `MAISON_PYTHON`，再在 `devkit/` 执行 `npm.cmd test`。命令里写 `npm.cmd`，是因为 PowerShell 的默认执行策略会拦下 `npm`。

`harness:install` 会在 `devkit/harness/` 内安装依赖。检查 `git -C "$repo" diff HEAD -- devkit/package.json devkit/harness/package.json`，两次安装都应保持清单原样。内网继续使用团队指定的 npm 镜像和企业代理。

只改自己的平台目录，官方文件一个都不改。官方接口不够用，先看能不能在平台目录里解决。解决不了就向上游提诉求，写清场景和期望，去掉内部名称、地址和代码。

## 准备无设备测试用的 Python

包内 Hylyre 的 [pyproject.toml](profiles/hmos-app/vendor/hylyre/src/pyproject.toml) 要求 Python 3.10 或更新版本，本次验证用 3.12。先用 `python --version` 确认当前终端选中的基础解释器。按企业环境使用现有的 pip 镜像和代理配置，例如事先在当前终端设置 `PIP_INDEX_URL`。安装只用包内基础依赖，无需真机、设备组件、MCP 扩展或全局安装。

用到 `$repo` 和 `$venv`。虚拟环境放在共建仓外。安装从临时副本读取源码，避免给包内源码留下构建目录。

**会写什么**：新建 Python 虚拟环境和临时源码副本，安装后清理副本。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  $src = (Get-Item -LiteralPath "$repo\devkit\profiles\hmos-app\vendor\hylyre\src").FullName
  if (!(Split-Path $venv -IsAbsolute) -or (Test-Path -LiteralPath $venv)) { throw "请选择仓外尚不存在的虚拟环境路径：$venv" }
  run python -m venv $venv
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
  $null = New-Item -ItemType Directory -Path $tmp
  try {
    $copy = Join-Path $tmp 'hylyre'
    Copy-Item -LiteralPath $src -Destination $copy -Recurse
    run "$venv\Scripts\python.exe" -m pip install $copy
  } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
```

用到 `$repo` 和 `$python`。填入刚建好的 `$venv\Scripts\python.exe` 的完整路径。下列命令用包内原件加载 CLI，能同时检查解释器和基础依赖。自检失败时，按输出的解释器与错误核对路径，或从同一份源码副本补装基础依赖。

**会写什么**：临时设置当前段的 `PYTHONPATH`，结束时恢复。这段不写共建仓或虚拟环境。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  $src = (Get-Item -LiteralPath "$repo\devkit\profiles\hmos-app\vendor\hylyre\src").FullName
  $oldPythonPath = $env:PYTHONPATH
  try {
    $env:PYTHONPATH = $src
    run $python --version
    run $python -B -m hylyre --help
  } finally { $env:PYTHONPATH = $oldPythonPath }
}
```

## 构建自己的 Framework

构建只认已提交的内容，先提交。用到 `$repo` 和已通过自检的 `$python`。若在新终端运行，这两个变量都重新赋值。

**会写什么**：`devkit/dist/` 下的两件产物，不提交。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  cd -LiteralPath "$repo\devkit"
  $oldPython = $env:MAISON_PYTHON
  try {
    $env:MAISON_PYTHON = $python
    run npm.cmd run release:all
  } finally { $env:MAISON_PYTHON = $oldPython }
}
```

它依次检查工作区、跑完整测试、打一次 ZIP，再用这一份 ZIP 做内容校验和安装、克隆、升级冒烟。全部通过才写出两件，要一起分发：

- `framework-<版本>.zip`
- `framework-<版本>.manifest.json`

单例限时 30 秒，完整测试限时 30 分钟。失败时看 `FAIL`、`[CASE-TIMING]` 和 `[RESULT]`。已经收到的用例结果会保留，缺结果会按已结束、执行中断和未开始分别列出。可按套件筛选复查具体问题，修复后用完整构建取得可交付的两件产物。

自有平台随包发出。它的测试、业务插件、本说明和开发工具都不进包。版本号沿用官方的，同号的不同构建靠清单里的 `sha256` 和包内 `source_commit`（你们共建仓的提交）区分。

排查单步问题时可在 `devkit/` 下分开跑 `npm run release:pack`、`release:verify`、`release:smoke-consumer`。官方仓专用的候选晋升、计划门禁和 OpenSpec 不在包里。

## 单独发布插件

插件不进 Framework。先用选定的 Framework 装好一个测试工程，再装插件联验。用到 `$app` 和 `$plugin`。

**会写什么**：测试工程里的插件目录、清单和入口。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  cd -LiteralPath "$app\framework\harness"
  run npx.cmd ts-node scripts/extension.ts install $plugin.TrimEnd('\/') --project-root $app.TrimEnd('\/') --json
}
```

只改了插件，就只发插件，原来那份 Framework 不用重新构建。插件内容变了要换版本号，同一版本号的不同内容会被拒绝。

## 换到新的官方版本

换版时先在共建仓外核对目标 ZIP：从同批外侧清单读取 `sha256`，与 `Get-FileHash -LiteralPath $zip` 算出的摘要比较，一致后用 ZIP 查看器打开 `devkit/DEVKIT.md`，或在仓外空目录解压后阅读。以目标包自带的这份手册为准，旧仓里原有的手册可能拒绝同版本换版。已有旧式 `devkit-<版本>` 标签或完整克隆里没有本地标签都可以直接换入。

两段都使用同一个目标 `$zip` 和 `$repo`。目标身份取包内清单完整摘要；版本、官方来源提交和摘要都会显示。同版本的不同摘要可以正常换入。同一构建即使 ZIP 改名（连同外侧清单一起改名），也无需再次导入、安装或构建。若前一次已经快进但尚未收尾，请继续第二段。

选择较低版本或曾经导入的历史构建会替换官方内容，先确认使用者明确选择回退，再给两段同时赋值 `$rollback = 'yes'`。历史标签保留原指向。普通换版无需赋这个变量。先拼目标构建。

**会写什么**：在共建仓旁边新建目录 `<共建仓>-devkit-<版本>-<清单摘要前12位>` 和分支 `upgrade/devkit-<版本>-<清单摘要前12位>`，在那里提交一次。`$repo` 的文件和当前分支都不动，新版没验过之前照常使用。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  $zip = (Get-Item -LiteralPath $zip).FullName; $repo = $repo.TrimEnd('\/')
  $new = Get-Content -LiteralPath ($zip -replace '\.zip$', '.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($new.inZipManifest.path -ne 'devkit/DEVKIT-MANIFEST.json') { throw "不是 DevKit 的 ZIP：$zip" }
  if ((Get-FileHash -LiteralPath $zip).Hash -ne $new.sha256) { throw "ZIP 的 sha256 和旁边的清单不一致：$zip" }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
  $null = New-Item -ItemType Directory -Path $tmp
  try {
    run "$env:SystemRoot\System32\tar.exe" -xf $zip -C $tmp devkit/scripts/devkit-import.mjs devkit/scripts/release-build.mjs devkit/scripts/release-pack-rules.mjs
    $flags = @(); if ((Test-Path variable:rollback) -and $rollback -eq 'yes') { $flags += '--rollback' }
    run node "$tmp\devkit\scripts\devkit-import.mjs" assemble $zip $repo @flags
  } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
```

停在检查上时这样处理：

- **还有没提交的工作**：先提交。
- **官方内容被改过**：把改动归回自己的平台目录，或者向上游提诉求，再从提示里的那次提交还原这些文件并提交，多出来的文件挪走。
- **新版自带同名平台**：停在这里，两份都留着。不要自己给平台改名，业务工程靠这个名字找它，先和上游商定名字归谁。
- **升级目录里目标尚未提交**：先解决原提交错误。在提示的升级目录查看 `git status`、核对暂存的是这次导入的官方内容，按提示提交后重跑第一段。目标文件没有完整落盘时，先处理原错误并核对该工作树，再继续。

拼好以后，在新目录里用 `git show --stat` 看官方这次的增、删、改。官方改了 `profiles/generic/skills/` 的话，自有平台里的那份不会跟着变，需要的自己补进去。

然后验证新目录：把 `$repo` 换成它的路径，给每个自有平台执行一次“开发自有平台”的命令，再执行“构建自己的 Framework”的命令，最后用有代表性的业务工程试装。没通过就留着这个目录，在里面改好、提交，重新验证。

都通过后，把 `$repo` 换回共建仓，执行第二段。

**会写什么**：让 `$repo` 的当前分支快进到刚验过的提交，在本机打标签 `devkit-<版本>-<清单摘要前12位>`，把本次构建的 Framework ZIP 与同批清单成对换入 `devkit/dist/`，成功后清理升级工作树和临时分支。已存在的同名旧两件将被替换，其它文件和历史版本保留。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  $zip = (Get-Item -LiteralPath $zip).FullName; $repo = $repo.TrimEnd('\/')
  $new = Get-Content -LiteralPath ($zip -replace '\.zip$', '.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($new.inZipManifest.path -ne 'devkit/DEVKIT-MANIFEST.json') { throw "不是 DevKit 的 ZIP：$zip" }
  if ((Get-FileHash -LiteralPath $zip).Hash -ne $new.sha256) { throw "ZIP 的 sha256 和旁边的清单不一致：$zip" }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
  $null = New-Item -ItemType Directory -Path $tmp
  try {
    run "$env:SystemRoot\System32\tar.exe" -xf $zip -C $tmp devkit/scripts/devkit-import.mjs devkit/scripts/release-build.mjs devkit/scripts/release-pack-rules.mjs
    $flags = @(); if ((Test-Path variable:rollback) -and $rollback -eq 'yes') { $flags += '--rollback' }
    run node "$tmp\devkit\scripts\devkit-import.mjs" finish $zip $repo @flags
  } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
```

- **新目录里还有没提交的改动**：要留的就提交、重新验证，再执行这段。不要加 `--force`。
- **缺少产物、清单不匹配或来源提交不对**：检查两次都选了同一 DevKit，回到升级目录完成构建（下一次提交也需重新构建）。
- **当前分支不能快进**：验证期间当前分支有了新提交。不要改用普通合并，那样进来的是没验过的组合。到新目录里把那个分支合并进来，重新验证，再执行这段。
- **合入后产物还没换好**：原来的产物会尽量成对放回，无法放回时错误会指出它们保留的位置。解除文件占用或其它错误后（如有提示，先把原件放回），用同一 ZIP、原共建仓路径重跑第二段。已合入的提交和标签有效，已验产物仍在升级目录。
- **两件已换好，只剩升级目录清理**：解除占用，在原共建仓执行 `git worktree list`。升级目录仍登记时用 `git worktree remove` 加其完整路径清理。若已经注销，确认是这次升级的残余目录后手工清理。临时分支仍存在时用 `git branch -d` 加提示中的分支名。无需再次换入产物。

最后重新执行一次“开发自有平台”的命令装依赖，就可以继续开发。下次升级还是这几步。

## Bootstrap 引导工具

团队可以另外分发一个用户级的引导 Skill，让还没装 Maison 的业务工程也能用一句话接入或更新。它不在这份包里，入口和发行源以共建仓根目录的 README 为准，那里没写就当作没有，不要猜。

引导工具只负责找到并核对选定的版本。安装、更新和初始化交给那一版自带的 [framework-init](skills/project/framework-init/SKILL.md)，插件走 `/extension install`。没有引导工具时，按 [README](README.md#第一次接入) 在本地接入。

## 发布验收范围

官方在 Windows 自带的 PowerShell 中使用带空格的路径，按包内命令走完建仓、克隆、开发、Python 自检、构建和插件安装。创建 Python 环境及安装依赖单独复验。换版测试覆盖同号异构建、跨版本、重复执行和收尾恢复。实际验证结果以对应版本的验收记录为准。真实平台的工具链、设备、需求系统和内网分发要由你们在自己的环境里验证。
