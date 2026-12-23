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
| 拿到了新版 DevKit | [换到新的官方版本](#换到新的官方版本) |
| 在业务工程里安装、更新或使用 Maison | 不用这份包。看 [README](README.md#第一次接入) 和[升级指南](MIGRATION.md)，由 [framework-init](skills/project/framework-init/SKILL.md) 完成 |

三处目录各装各的依赖，不要混用。共建仓放在哪、叫什么由团队决定，`devkit` 这个目录名不要改：

| 目录 | 放什么 | 依赖装在 |
|---|---|---|
| 共建仓的 `devkit/` | 本包解出的官方内容，加上 `profiles/` 下的自有平台。平台的开发、测试和构建都在这里 | `devkit/` 和 `devkit/harness/` |
| 共建仓的 `extensions/<插件>/` | 团队自己的业务插件 | 插件自己的目录 |
| 业务工程的 `framework/` | 装好的 Framework。更新时整个替换，不在里面开发 | 只有 `framework/harness/` |

## 执行命令之前

需要 Git 和 Node.js（官方用 24 验证）。命令用变量代替你们自己的路径和名字，每段前面写着它要用哪几个：

| 变量 | 填什么 | 从哪里来 |
|---|---|---|
| `$zip` | DevKit ZIP 的完整路径。同批的 `.manifest.json` 放在它旁边，文件名对应 | 拿到的文件 |
| `$repo` | 共建仓根目录的完整路径，`devkit/` 就在它下面 | 第一次由团队指定，以后看本机的克隆在哪 |
| `$url` | 共建仓的远端地址 | 团队给出，或在已有克隆里执行 `git remote -v` |
| `$id` | 自有平台名 | 新平台由团队定，已有的看 `devkit/profiles/` |
| `$app` | 业务工程根目录的完整路径，`framework/` 就在它下面 | 要联验的工程 |
| `$plugin` | 插件目录的完整路径，里面有 `manifest.yaml` | 共建仓 `extensions/` 下要装的那个 |

- **值从已经说清的内容和实际文件里取。** 取不到再问，一次问齐缺的那几项。不要猜盘符、下载目录、仓库名和版本号，也不要拿样例里的名字代替。版本、标签、自有平台清单和升级用的目录由命令自己从清单和仓库里读。
- **先说清再执行。** 每段前面写着它会写什么。Agent 执行前先把这句话和要用的实际值告诉使用者，使用者没有要求做这一步的，等同意再动手。所有命令都不推送，要推什么由团队决定。
- **先赋值，再整段原样粘贴。** 用 Windows 自带的 PowerShell，赋值写成 `$repo = '完整路径'`，有空格也不用另外处理。新开的终端要重新赋值，Agent 把赋值和整段命令放在同一次调用里。
- **失败就停。** 停在检查上时什么都没写，处理后重跑这一段。动手以后才停下的，现场会留着，解决原因后从失败的那条接着做，不要跳过它。`run` 和中间变量出了这一段就没有了，接着做时换成实际的命令和值。

其他系统步骤相同，命令要自己改写，解压在 macOS 上用 `tar -xf`，Linux 用 `unzip`。

## 第一次建仓

用到 `$zip` 和 `$repo`。`$repo` 是还不存在的目录、空目录，或者空的 Git 仓，里面最多有 README、LICENSE、`.gitignore` 和 `.gitattributes`。

**会写什么**：没有 Git 仓就新建一个，只提交 `devkit/`，在本机打标签 `devkit-<版本>`。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  # 先检查，不通过就停
  $zip = (Get-Item -LiteralPath $zip).FullName; $repo = $repo.TrimEnd('\/')
  $new = Get-Content -LiteralPath ($zip -replace '\.zip$', '.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($new.inZipManifest.path -ne 'devkit/DEVKIT-MANIFEST.json') { throw "不是 DevKit 的 ZIP：$zip" }
  if ((Get-FileHash -LiteralPath $zip).Hash -ne $new.sha256) { throw "ZIP 的 sha256 和旁边的清单不一致：$zip" }
  if (-not (Split-Path $repo -IsAbsolute)) { throw "`$repo 要写完整路径：$repo" }
  $git = $repo; while ($git -and -not (Test-Path -LiteralPath "$git\.git")) { $git = Split-Path $git }
  if ($git -and $git -ne $repo) { throw "`$repo 在别的 Git 仓里面：$git\.git" }
  $other = @(if (Test-Path -LiteralPath $repo) { Get-ChildItem -LiteralPath $repo -Force -Name })
  if ($git) { $other = @($other -notmatch '^(\.git|\.gitignore|\.gitattributes|(README|LICENSE)(([._-][\w-]+)*\.(md|txt|rst))?)$') }
  if ($other) { throw "`$repo 里还有别的内容：$repo → $other" }
  $null = run git -C $(if ($git) { $git } else { [IO.Path]::GetPathRoot($repo) }) var GIT_COMMITTER_IDENT
  # 动手
  if (-not $git) { run git init -q $repo }
  cd -LiteralPath $repo
  run git config core.longpaths true
  run "$env:SystemRoot\System32\tar.exe" -xf $zip
  run git add -f devkit
  run git commit -q -m "DevKit $($new.version)" '--' devkit
  run git tag "devkit-$($new.version)"
  "已导入 $repo，本机标签 devkit-$($new.version)"
}
```

- **`$repo` 里还有别的内容**：会列出来并停下，由使用者决定。有 `devkit/` 就是已经导入过，回到开头的表另选。是业务工程就换个地方。确认是共建仓，就先把列出的内容挪到仓外，导入后原样挪回，它们不会进这次提交。
- **长路径**：包里最长的相对路径超过 240 个字符，仓库要放在短路径下。命令打开了 Git 的长路径支持，并用系统自带的 `tar` 解压，Git Bash 自带的那个不认 ZIP。
- **`git add -f` 不能省**：个人或上级目录的忽略规则常含 `*.log`、`bin/`，会让官方测试数据漏提交，等同事克隆后才报缺文件。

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

`--profile` 跑这个平台目录下的全部单测和 fixture，换成 `--filter` 加套件名可以只跑一个套件。两者都不算全量，提交前在 `devkit/` 下跑不带参数的 `npm test`。命令里写 `npm.cmd`，是因为 PowerShell 的默认执行策略会拦下 `npm`。

只改自己的平台目录，官方文件一个都不改。官方接口不够用，先看能不能在平台目录里解决。解决不了就向上游提诉求，写清场景和期望，去掉内部名称、地址和代码。

## 构建自己的 Framework

构建只认已提交的内容，先提交。用到 `$repo`。

**会写什么**：`devkit/dist/` 下的两件产物，不提交。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  cd -LiteralPath "$repo\devkit"
  run npm.cmd run release:all
}
```

它依次检查工作区、跑完整测试、打一次 ZIP，再用这一份 ZIP 做内容校验和安装、克隆、升级冒烟。全部通过才写出两件，要一起分发：

- `framework-<版本>.zip`
- `framework-<版本>.manifest.json`

完整测试在官方的 24 核 Windows 机器上约 10 分钟，单个用例超过 30 秒算失败。出现超时，先看是不是同时在跑另一份完整测试，再看仓库和 `TEMP`、`TMP` 是不是放在 C 盘的用户临时目录：官方实测放在那里耗时多一半，换到别的目录再试。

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

分两段，都用 `$zip` 和 `$repo`，`$zip` 是新版的 ZIP。先拼新版。

**会写什么**：在共建仓旁边新建目录 `<共建仓>-<新版本>` 和分支 `upgrade/devkit-<新版本>`，在那里提交一次。`$repo` 的文件和当前分支都不动，新版没验过之前照常使用。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  # 先检查，不通过就停
  $zip = (Get-Item -LiteralPath $zip).FullName; $repo = (Get-Item -LiteralPath $repo).FullName.TrimEnd('\/')
  $new = Get-Content -LiteralPath ($zip -replace '\.zip$', '.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($new.inZipManifest.path -ne 'devkit/DEVKIT-MANIFEST.json') { throw "不是 DevKit 的 ZIP：$zip" }
  if ((Get-FileHash -LiteralPath $zip).Hash -ne $new.sha256) { throw "ZIP 的 sha256 和旁边的清单不一致：$zip" }
  cd -LiteralPath $repo
  $old = Get-Content -LiteralPath devkit\DEVKIT-MANIFEST.json -Raw -Encoding UTF8 | ConvertFrom-Json
  $tag = "devkit-$($new.version)"; $next = "$repo-$($new.version)"
  if ($new.version -eq $old.version -or (run git tag --list $tag)) { throw "共建仓已经换到过 $tag" }
  if ($found = run git status --porcelain) { $found; throw "还有没提交的工作：$repo" }
  if ((run git rev-parse --is-shallow-repository) -eq 'true') { throw "浅克隆（shallow）查不出官方内容有没有被改过，先执行 git fetch --unshallow" }
  $own = @(run git ls-tree -d --name-only HEAD:devkit/profiles | Where-Object { -not ($old.files.path -like "profiles/$_/*") })
  $keep = $own | ForEach-Object { ":(exclude)devkit/profiles/$_" }
  $base = run git log -1 --format=%H '--' devkit/DEVKIT-MANIFEST.json
  if ($found = run git diff --name-status $base '--' devkit $keep) { $found; throw "上面这些官方内容在导入（$base）之后被改过" }
  if ($found = $own | Where-Object { $new.includedFiles -like "profiles/$_/*" }) { throw "新版自带同名平台 profiles/$found" }
  $null = run git var GIT_COMMITTER_IDENT
  # 动手：旧的官方文件整体删掉，再放进新包，自有平台和插件留在原位
  run git worktree add -q -b "upgrade/$tag" $next
  cd -LiteralPath $next
  run git rm -r -q '--' devkit $keep
  run "$env:SystemRoot\System32\tar.exe" -xf $zip
  run git add -f devkit
  run git commit -q -m "DevKit $($new.version)"
  "新版在 $next，自有平台：$own"
}
```

停在检查上时这样处理：

- **还有没提交的工作**：先提交。
- **官方内容被改过**：把改动归回自己的平台目录，或者向上游提诉求，再从提示里的那次提交还原这些文件并提交，多出来的文件挪走。
- **新版自带同名平台**：停在这里，两份都留着。不要自己给平台改名，业务工程靠这个名字找它，先和上游商定名字归谁。

拼好以后，在新目录里用 `git show --stat` 看官方这次的增、删、改。官方改了 `profiles/generic/skills/` 的话，自有平台里的那份不会跟着变，需要的自己补进去。

然后验证新目录：把 `$repo` 换成它的路径，给每个自有平台执行一次“开发自有平台”的命令，再执行“构建自己的 Framework”的命令，最后用有代表性的业务工程试装。没通过就留着这个目录，在里面改好、提交，重新验证。

都通过后，把 `$repo` 换回共建仓，执行第二段。

**会写什么**：让 `$repo` 的当前分支快进到刚验过的提交，在本机打标签 `devkit-<新版本>`，把构建好的两件移到 `devkit/dist/`，再删掉新目录。

```powershell
& {
  Set-StrictMode -Version 3; $ErrorActionPreference = 'Stop'
  function run { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; $exe, [array]$rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "这一步失败了：$args" } }
  # 先检查，不通过就停
  $new = Get-Content -LiteralPath ($zip -replace '\.zip$', '.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $repo = (Get-Item -LiteralPath $repo).FullName.TrimEnd('\/'); $tag = "devkit-$($new.version)"; $next = "$repo-$($new.version)"
  if ($found = run git -C $next status --porcelain) { $found; throw "新目录里还有没提交的改动：$next" }
  $built = @(Get-ChildItem -LiteralPath "$next\devkit\dist" -Filter framework-*)
  # 动手
  cd -LiteralPath $repo
  run git merge -q --ff-only "upgrade/$tag"
  run git tag $tag
  $null = New-Item -ItemType Directory -Force devkit\dist
  $built | Move-Item -Destination devkit\dist
  run git worktree remove $next
  "已经换到 $tag，构建好的两件在 $repo\devkit\dist"
}
```

- **新目录里还有没提交的改动**：要留的就提交、重新验证，再执行这段。不要加 `--force`。
- **`git merge` 报不能快进**：验证期间当前分支有了新提交。不要改用普通合并，那样进来的是没验过的组合。到新目录里把那个分支合并进来，重新验证，再执行这段。
- **删除新目录时报 `Permission denied`**：有编辑器或终端还开着它。这时已经换好，关掉它们，把剩下的目录删掉就行。

最后重新执行一次“开发自有平台”的命令装依赖，就可以继续开发。下次升级还是这几步。

## Bootstrap 引导工具

团队可以另外分发一个用户级的引导 Skill，让还没装 Maison 的业务工程也能用一句话接入或更新。它不在这份包里，入口和发行源以共建仓根目录的 README 为准，那里没写就当作没有，不要猜。

引导工具只负责找到并核对选定的版本。安装、更新和初始化交给那一版自带的 [framework-init](skills/project/framework-init/SKILL.md)，插件走 `/extension install`。没有引导工具时，按 [README](README.md#第一次接入) 在本地接入。

## 发布验收范围

官方发布验收在 Windows 自带的 PowerShell 里原样执行上面每一段命令，只给变量赋值，使用带空格的路径。用包里的样例平台和样例插件走完建仓、克隆、开发、构建和插件安装，连续验证两次换版，并逐项核对会停下的情况。实际验证结果以对应版本的验收记录为准。真实平台的工具链、设备、需求系统和内网分发要由你们在自己的环境里验证。
