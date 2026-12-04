---
derived_from:
  artifact: component-blueprint@1
  component_id: wallet-bank-card-opening
  blueprint_id: bc-openCard-2
  revision: 1
  source_fingerprint: sha256:92c31da604afc02e5ecf52ad5c3a90f0f6c8d6b727b764253bd5671f1f210ee3
  artifact_sha256: sha256:73e9590809e9c42fadb01f1be45dd7ad63d344632dd31610450577ebed546a8c
  change_units:
    - change_unit_id: bank-card-opening-flow
      binding: bound
      identity_neutral_digest: 670f0db07eff770ee3151b01d1159c6a74acb7119d0560716c3bcf87a5b924e1
projection: component-blueprint-review@14
---

# 银行卡模拟开卡完整流程

## 1 一页看懂

bc-openCard-1 已完成银行列表、全部银行页面与既有导航，但点击银行仍只提示暂不支持，尚无开卡流程和银行卡持久化。

用户无法从任一银行继续选择银行卡，钱包也没有本地银行卡数据库、验证码交互或清栈完成语义。

在既有添加银行卡与全部银行入口上接通选卡类型、具体卡片、短信验证、RDB 持久化和不可返回的结果页，形成可完整演示和验证的模拟开卡闭环。

本轮是 WalletMain 的 feature 内演进；Phone 只扩展路由装配，AccountManager 只补齐账号 mock 的可读手机号，不改变外层架构。

- 从两个既有银行列表入口完成同一条模拟开卡旅程。· 四个目标界面与参考图语义一致；任意六位验证码可继续；成功写入后可按完整卡号从 RDB 重新查询
- 完整卡号仅用于领域处理和应用私有数据库，所有用户可见位置只展示前四后四。· UI 与日志无完整卡号；RDB 保存完整卡号；失败结果仍保持正确交接

### 本次范围

- 银行卡类型半模态、具体卡片页、验证码半模态、结果页
- 银行卡 mock 数据、完整卡号脱敏显示与 RDB 持久化
- 添加银行卡页和全部银行页到新流程的路由接线
- 成功与失败结果、禁止结果页返回、完成后清理整段开卡栈
- 相关业务 UT、路由回归与真机视觉/交互验收

### 范围之外

- 不接真实银行、短信网关、支付清算或 NFC 激活
- 不实现银行卡详情页；成功完成暂回钱包首页
- 协议文本不做富文本点击
- 不设计独立密钥管理或字段级加密；仅使用 relationalStore 的加密 store，并关闭 Phone 应用备份恢复
- 首页与卡包的现有 mock 读模型不在本轮改造；成功完成仅回到首页，不承诺首页立即展示新增银行卡

### 设计取舍

| 取舍 | 选择及理由 | 已有被否方案 |
| --- | --- | --- |
| [使用单个 BankOpeningSession 贯穿四个 UI 节点，页面不复制完整卡对象。](./component-blueprint.yaml#L1137 "single-opening-session") | 使用单个 BankOpeningSession 贯穿四个 UI 节点，页面不复制完整卡对象。· 统一状态所有权可以避免半模态关闭、页面跳转和保存结果之间产生平行真源。 | 每页独立传散字段（完整卡号、协议态和保存结果会在多个页面重复维护。；容易出现清栈或失败分支丢字段。） |
| [在 WalletMain 内用 HarmonyOS relationalStore 建立 encrypt=true 的 wallet\_cards.db，以 account\_scope+full\_card\_number 唯一，版本 1 首次建表；事务内查询后 update 或 insert，异常 rollback。](./component-blueprint.yaml#L1157 "rdb-private-storage") | 在 WalletMain 内用 HarmonyOS relationalStore 建立 encrypt=true 的 wallet\_cards.db，以 account\_scope+full\_card\_number 唯一，版本 1 首次建表；事务内查询后 update 或 insert，异常 rollback。· 数据归银行卡 feature 所有，避免把卡片域扩散到账号或宿主壳；加密 store 与关闭备份降低完整卡号泄露面。 | AppStorage 保存卡片（不适合结构化记录、唯一约束与后续详情查询。；进程恢复和数据演进缺少可靠 schema。） |
| [银行卡属于设备本地钱包作用域 local\_mock\_wallet，与 AccountManager 的登录展示态解耦；logout 不删除卡片，当前无账号切换入口。](./component-blueprint.yaml#L1169 "device-local-account-scope") | 银行卡属于设备本地钱包作用域 local\_mock\_wallet，与 AccountManager 的登录展示态解耦；logout 不删除卡片，当前无账号切换入口。· 当前工程只有模拟登录且需求未定义多账号钱包。显式固定作用域避免错误地用脱敏手机号作数据库账号键，并为未来真实账号迁移保留字段。 | 以手机号作为 account\_scope（当前手机号是 mock，且登录/未登录都需要完成本地演示。；logout 或 mock 值变化会制造孤儿记录。） |

## 2 用户怎么走（场景）

### 银行卡开卡用户旅程

用户完成选类型、选卡、六位验证码和结果确认；只有完成按钮可退出结果页。

1. 银行数据加载成功 · 在添加银行卡页或全部银行页点击任一银行。· 展示银行信息、支持卡类型、提示、协议文本和同意并继续按钮的半模态。
2. 已选择银行与支持的卡类型 · 选择一种卡类型并继续，然后选择该银行的一张 mock 卡并同意协议。· 全屏页面只显示掩码卡号；领域对象继续持有完整卡号。
3. 已选择具体卡片并同意协议 · 点击下一步并输入任意六位数字验证码。· 半模态打开即模拟发送短信，60 秒倒计时内禁用重发；六位数字后才可继续。
4. 验证码为六位数字 · 点击验证码半模态的下一步，再在结果页点击完成。· 保存成功或失败都进入对应结果页；结果页屏蔽返回。成功完成清理开卡栈并回钱包首页，失败完成清理过程页并回最初添加银行卡页。

[旅程步骤 · bank-opening-journey](./component-blueprint.yaml#L153)

### 界面与入口

| 界面 | 用途 | 触发动作 |
| --- | --- | --- |
| [CardTypeSheet](./component-blueprint.yaml#L589) | 弹层 | selectType；continue |
| [BankCardSelectionPage](./component-blueprint.yaml#L596) | 过程 | selectCard；agree；next |
| [OtpVerificationSheet](./component-blueprint.yaml#L605) | 弹层 | inputOtp；resend；submit |
| [BankCardResultPage](./component-blueprint.yaml#L614) | 结果 | finish |

## 3 谁负责什么（逻辑）

建立 OpeningSession、BankCardRecord、BankCardRepository 与 mock 银行卡数据边界。

| 能力或对象 | 责任方 | 职责与边界 |
| --- | --- | --- |
| [银行卡开卡能力](./component-blueprint.yaml#L381) | WalletMain | 领域服务维护单个开卡 session，校验选择与 OTP 并调用 repository 保存。 |
| [银行卡持久化记录](./component-blueprint.yaml#L391) | WalletMain | 完整卡号作为唯一业务键，记录需求字段并提供查询能力。 |

### 模块依赖

| 使用方 | 依赖 | 依据 |
| --- | --- | --- |
| WalletMain | AccountManager | [依赖声明 · WalletMain](./component-blueprint.yaml#L769) |
| WalletMain | CommUI | [依赖声明 · WalletMain](./component-blueprint.yaml#L769) |
| WalletMain | CommFunc | [依赖声明 · WalletMain](./component-blueprint.yaml#L769) |

### 跨视图责任

看银行卡开卡用户旅程、银行卡开卡能力、前台开卡会话、WalletMain 开卡页面与协调器、银行卡持久化记录、WalletMain 银行卡数据与 RDB、Phone 根路由装配、Phone HAP 与应用私有数据目录在各视图中的归属与实现关系。

```mermaid
flowchart LR
  n1["银行卡开卡用户旅程（场景）"]
  n2["银行卡开卡能力（逻辑）"]
  n3["前台开卡会话（运行）"]
  n4["WalletMain 开卡页面与协调器（开发）"]
  n5["银行卡持久化记录（逻辑）"]
  n6["WalletMain 银行卡数据与 RDB（开发）"]
  n7["Phone 根路由装配（开发）"]
  n8["Phone HAP 与应用私有数据目录（部署）"]
  n1 -->|实现于| n2
  n2 -->|implemented_by| n3
  n3 -->|归属| n4
  n5 -->|归属| n6
  n7 -->|部署于| n8
```

### 存储表

| 表 | 主键 | 约束与列 |
| --- | --- | --- |
| bank\_cards | id | [存储明细 · bank-card-persistence / bank\_cards](./component-blueprint.yaml#L1316) |

### 契约边界

| 契约 | 责任方 | 操作与方向 |
| --- | --- | --- |
| [契约明细 · bank-card-persistence](./component-blueprint.yaml#L1224) | WalletMain | saveBankCard；WalletMain-domain-to-RDB |

### 数据使用与保护

| 数据 | 用途 | 保护与隔离 | 保留与清理 |
| --- | --- | --- | --- |
| [opening-session](./component-blueprint.yaml#L1400) | 单次前台开卡选择、OTP deadline、保存状态和结果交接。 | 完整卡号与 OTP 不写日志；UI 只用掩码字段。；每次银行点击创建新 session；SAVING 后拒绝重入。 | 仅当前进程内存；完成、取消或进程终止即清理。；完成后 clearSensitiveData，modal detach 释放 timer。 |
| [persisted-bank-card](./component-blueprint.yaml#L1406) | 设备本地钱包内的银行卡记录，供后续卡详情需求读取。 | relationalStore encrypt=true，S4；界面和日志不得输出完整卡号。；固定 account\_scope=local\_mock\_wallet，与登录展示态解耦。 | 直到应用清除数据或卸载；当前不提供单卡删除。；Phone 禁止系统备份恢复；卸载/清数据由系统删除加密 RDB。 |

- 完整卡号和手机号不得出现在界面、日志或系统备份；数据库使用加密 store。 · MaskUtil、BankCardRepository StoreConfig.encrypt、Phone backup\_config 与 NFR-2。 · [质量约束 · QA-privacy](./component-blueprint.yaml#L1364)
- 按参考图保持大触控目标、明确选中态、禁用态和结果状态；系统字体缩放下文本可读。 · 四个目标 UI 与资源化尺寸/颜色/文案。 · [质量约束 · QA-ux](./component-blueprint.yaml#L1373)
- 保存中禁止重入，重复卡在同一设备本地钱包作用域内只保留一条记录。 · BankOpeningSession.SAVING 与 BankCardRepository 事务 update-or-insert。 · [质量约束 · QA-idempotency](./component-blueprint.yaml#L1383)
- 错误日志只记录阶段、银行 code 和错误类别，不记录完整卡号、OTP 或完整手机号。 · CommFunc.Logger 调用约束。 · [质量约束 · QA-observability](./component-blueprint.yaml#L1392)

## 4 跑起来是什么顺序（运行）

#### 看前台开卡会话、WalletMain 开卡页面与协调器的关系与去向。

```mermaid
sequenceDiagram
actor User as 用户
participant Entry as 银行列表页
participant Coordinator as 开卡协调器
participant Sheet as 卡类型半模态
User->>Entry: 点击银行
Entry->>Coordinator: start(BankInfo, NavPathStack)
Coordinator-->>Sheet: 新会话与支持卡类型

```

[图源 · sequence:start-and-select-type](./component-blueprint.yaml#L1590)

#### 看前台开卡会话、WalletMain 开卡页面与协调器的关系与去向。

```mermaid
sequenceDiagram
actor User as 用户
participant Sheet as 卡类型半模态
participant Session as 开卡会话
participant Repo as BankRepository
participant Navigator as 开卡导航
participant CardPage as 具体卡片页
User->>Sheet: 选择卡类型并继续
Sheet->>Session: selectType(type)
Sheet->>Navigator: openCardSelection(session)
Navigator-->>CardPage: pushPath 到具体卡片页
CardPage->>Repo: getCards(bankCode, type)
Repo-->>CardPage: 1 至 2 张含完整卡号的 mock 卡

```

[图源 · sequence:select-type-and-card](./component-blueprint.yaml#L1606)

#### 看前台开卡会话、结果导航与清栈、WalletMain 银行卡数据与 RDB的关系与去向。

```mermaid
sequenceDiagram
actor User as 用户
participant CardPage as 具体卡片页
participant Otp as 验证码半模态
participant Account as AccountService
participant Session as 开卡会话
participant Coordinator as 开卡协调器
participant Repo as BankCardRepository
participant Result as 结果页
User->>CardPage: 选择卡片并点击下一步
CardPage->>Coordinator: openOtp(session)
Coordinator-->>Otp: 打开验证码半模态
Otp->>Account: getUserProfile()
Account-->>Otp: mock 完整手机号
Otp->>Otp: 显示掩码并设置 otpDeadlineMs
User->>Otp: 输入六位数字并提交
Otp->>Session: tryBeginSaving(code)
alt 成功进入 SAVING
  Session-->>Otp: true
  Otp->>Coordinator: submitOtp(code)
  Coordinator->>Repo: save(BankCardRecord)
  alt 写入成功
    Repo-->>Coordinator: success=true
    Coordinator-->>Result: 显示成功并携带完整卡号
  else 写入失败
    Repo-->>Coordinator: success=false
    Coordinator-->>Result: 显示失败并携带完整卡号
  end
else 已在 SAVING 或验证码非法
  Session-->>Otp: false 且不调用 save
end

```

[图源 · sequence:otp-and-save](./component-blueprint.yaml#L1627)

#### 看结果导航与清栈、WalletMain 开卡页面与协调器、Phone 根路由装配的关系与去向。

```mermaid
sequenceDiagram
actor User as 用户
participant Result as 结果页
participant Navigator as BankOpeningNavigator
participant Stack as NavPathStack
User->>Result: 点击完成
Result->>Navigator: finish(outcome, originBoundary)
alt 成功
  Navigator->>Stack: clear(false) 回钱包首页
else 失败
  Navigator->>Stack: removeByIndexes(origin+1..last)
end

```

[图源 · sequence:finish-and-clear-stack](./component-blueprint.yaml#L1667)

### 关键交互

| 流程与依据 | 顺序或参与方 | 动作与结果 |
| --- | --- | --- |
| [调用步骤 · bank-card-opening-flow](./component-blueprint.yaml#L546) | 1 | AddBankCardPage 或 AllBanksPage 调用 BankOpeningCoordinator.start(bank, stack)，记录 stack.getAllPathName().lastIndexOf('AddBankCardPage') 为 originAddBankCardIndex，得到新的 OpeningSession 并展示 CardTypeSheet。 |
|  | 2 | CardTypeSheet 调用 session.selectType(type)，校验银行支持后调用 BankOpeningNavigator.openCardSelection(session)，由 navigator 使用 NavPathContext.stack().pushPath 进入 BankCardSelectionPage。 |
|  | 3 | BankCardSelectionPage 调用 BankRepository.getCards(bank.code, type)，只渲染 maskedNumber；用户选择后调用 session.selectCard(card)，点击下一步调用 BankOpeningCoordinator.openOtp(session) 展示 OtpVerificationSheet。 |
|  | 4 | OtpVerificationSheet attach 时调用 AccountService.getUserProfile() 取得 mock 手机号，只渲染 MaskUtil.maskPhone(phoneNumber)；OtpCountdown.start(60) 写入 otpDeadlineMs=Date.now()+60000，页面每秒从绝对截止时间派生剩余秒数，detach 清理 timer。 |
|  | 5 | 用户提交时 session.tryBeginSaving(code) 原子校验六位数字并从 OTP\_VERIFYING 进入 SAVING；SAVING 期间禁用提交、重发和关闭。成功取得锁后 coordinator 仅调用一次 BankCardRepository.save(session.selectedCard.toRecord()) 并等待 RDB transaction 返回。 |
|  | 6 | repository 返回 BankCardSaveOutcome 后 coordinator 关闭 modal 并调用 BankOpeningNavigator.openResult(outcome, originAddBankCardIndex) push BankCardResultPage；结果页拦截返回。 |
|  | 7 | 完成按钮调用 BankOpeningNavigator.finish(outcome, originAddBankCardIndex)：成功执行 stack.clear(false) 回根首页；失败重新读取 names，构造 originAddBankCardIndex+1..names.length-1 的索引数组并调用 removeByIndexes，保留初始 AddBankCardPage；最后清空 session 中的完整卡号与 OTP。 |
| bank-card-opening-flow | 初次读取 | 前台开卡会话 · 用户点击银行时由所选 BankInfo 和 BankRepository mock 卡数据建立 OpeningSession。· 单次开卡流程 |
| bank-card-opening-flow | 发布 | BankCardSaveOutcome(success, fullCardNumber) |
| bank-card-opening-flow | result-page | publication:save-outcome |

### 状态归属

| 流程 | 持有方 | 状态 | 持久化、缓存与调和 |
| --- | --- | --- | --- |
| bank-card-opening-flow | 前台开卡会话 | TYPE\_SELECTING；CARD\_SELECTING；OTP\_VERIFYING；SAVING；RESULT | wallet-bank-card-rdb · 前台开卡会话 · 页面只消费当前 session；保存成功后 repository 的 RDB 记录成为银行卡真源，结果页不自行改写。 |

### 结果与恢复

| 触发情形 | 用户看到什么 | 接下来能做什么 | 依据 |
| --- | --- | --- | --- |
| save-card | RDB 初始化或事务写入异常先 rollback，再转换为 success=false，关闭 OTP modal 后进入失败结果页；commit 后进程终止则以 RDB 为权威保留记录，不恢复 UI session。 | 结果页不自动重试；失败完成后回添加银行卡页重新发起。重复提交由 SAVING 状态拦截，跨会话重复卡由 account\_scope+full\_card\_number 唯一键执行事务内 update-or-insert。 | [恢复 · bank-card-opening-flow / save-card](./component-blueprint.yaml#L486) |
| 成功保存 | 结果页显示成功，完成后回钱包首页并携带完整卡号作为后续详情页预留参数。 |  | [路径 · bank-opening-journey / 成功保存](./component-blueprint.yaml#L188) |
| 保存失败 | 结果页显示失败，完成后回最初添加银行卡页，不产生数据库记录。 |  | [路径 · bank-opening-journey / 保存失败](./component-blueprint.yaml#L190) |
| 保存成功 | 回钱包首页且 RDB 存在卡片记录。 |  | [用例分支 · UC-OPEN-BANK-CARD / success](./component-blueprint.yaml#L641) · [AC-1](./component-blueprint.yaml#L207) · [AC-2](./component-blueprint.yaml#L219) · [AC-3](./component-blueprint.yaml#L231) · [AC-4](./component-blueprint.yaml#L243) · [AC-5](./component-blueprint.yaml#L256) · [AC-6](./component-blueprint.yaml#L268) |
| RDB 保存失败 | 失败结果页完成后回最初添加银行卡页且无脏记录。 |  | [用例分支 · UC-OPEN-BANK-CARD / persistence-failure](./component-blueprint.yaml#L679) · [BD-1](./component-blueprint.yaml#L317) · [AC-6](./component-blueprint.yaml#L268) |
| 用户关闭验证码半模态 | 不保存，释放 timer 并回具体卡片页。 |  | [用例分支 · UC-OPEN-BANK-CARD / otp-cancel](./component-blueprint.yaml#L711) · [BD-2](./component-blueprint.yaml#L326) |

## 5 代码落在哪（开发）

3 个涉及模块，26 个不同文件。

### WalletMain 开卡页面与协调器

四个目标界面、单一 OpeningSession、导航与清栈 helper 全部位于 WalletMain。

<details><summary>02-Feature/WalletMain/src/main/ets/presentation/components、02-Feature/WalletMain/src/main/ets/presentation/pages、02-Feature/WalletMain/src/main/ets/domain/service、02-Feature/WalletMain/src/main/ets/domain/model、02-Feature/WalletMain/src/main/ets/presentation/navigation、02-Feature/WalletMain/src/main/ets/shared/constant、02-Feature/WalletMain/src/main/ets、02-Feature/WalletMain/src/main/resources/base/element、02-Feature/WalletMain/src/main/resources/base/profile、02-Feature/WalletMain/src/ohosTest/ets/test（17 个文件）</summary>

```text
└── 02-Feature/WalletMain/src/
    ├── main/
    │   ├── ets/
    │   │   ├── domain/
    │   │   │   ├── model/
    │   │   │   │   └── BankOpeningSession.ets
    │   │   │   └── service/
    │   │   │       ├── BankOpeningCoordinator.ets
    │   │   │       └── OtpCountdown.ets
    │   │   ├── index.ets
    │   │   ├── presentation/
    │   │   │   ├── components/
    │   │   │   │   ├── CardTypeSheet.ets
    │   │   │   │   └── OtpVerificationSheet.ets
    │   │   │   ├── navigation/
    │   │   │   │   └── BankOpeningNavigator.ets
    │   │   │   └── pages/
    │   │   │       ├── AddBankCardPage.ets
    │   │   │       ├── AllBanksPage.ets
    │   │   │       ├── BankCardResultPage.ets
    │   │   │       └── BankCardSelectionPage.ets
    │   │   └── shared/constant/
    │   │       └── BankConstants.ets
    │   └── resources/base/
    │       ├── element/
    │       │   ├── color.json
    │       │   ├── float.json
    │       │   └── string.json
    │       └── profile/
    │           └── route_map.json
    └── ohosTest/ets/test/
        └── bank_open_card_2_ut.test.ets
```

</details>

[文件声明 · wallet-opening-ui](./component-blueprint.yaml#L753)

### WalletMain 银行卡数据与 RDB

BankRepository 提供每银行每类型 1 至 2 张 mock 卡，BankCardRepository 管理应用私有 RDB。

```text
└── 02-Feature/WalletMain/src/main/ets/data/
    ├── model/
    │   ├── BankCardRecord.ets
    │   └── MockBankCard.ets
    └── repository/
        ├── BankCardRepository.ets
        └── BankRepository.ets
```

[文件声明 · wallet-card-data](./component-blueprint.yaml#L916)

### AccountManager mock 手机号来源

UserProfile 增加 phoneNumber 字段，AccountService 的现有 mock 登录与未登录档案均提供同一 mock 手机号。

```text
└── 04-BusinessBase/AccountManager/src/main/ets/
    ├── data/model/
    │   └── UserProfile.ets
    ├── domain/service/
    │   └── AccountService.ets
    └── index.ets
```

[文件声明 · account-phone-source](./component-blueprint.yaml#L996)

### Phone 根路由装配

注册 BankCardSelectionPage 与 BankCardResultPage builder，继续使用同一 NavPathStack。

```text
└── 01-Product/Phone/src/main/
    ├── ets/pages/
    │   └── Index.ets
    └── resources/base/profile/
        └── backup_config.json
```

[文件声明 · phone-route-host](./component-blueprint.yaml#L1015)

### 接口摘要（4 个类，15 个方法）

#### BankOpeningCoordinator

- [start](./component-blueprint.yaml#L818)
- [openOtp](./component-blueprint.yaml#L825)
- [submitOtp](./component-blueprint.yaml#L830)

#### BankOpeningSession

- [selectType](./component-blueprint.yaml#L838)
- [selectCard](./component-blueprint.yaml#L843)
- [setAgreementAccepted](./component-blueprint.yaml#L848)
- [setOtp](./component-blueprint.yaml#L853)
- [tryBeginSaving](./component-blueprint.yaml#L858)
- [cancelOtp](./component-blueprint.yaml#L863)
- [clearSensitiveData](./component-blueprint.yaml#L866)

#### BankOpeningNavigator

- [openCardSelection](./component-blueprint.yaml#L872)
- [openResult](./component-blueprint.yaml#L877)
- [finish](./component-blueprint.yaml#L884)

#### BankCardRepository

- [save](./component-blueprint.yaml#L981)
- [findByCardNumber](./component-blueprint.yaml#L986)

### 组件选型

| 目标 | 选择 | 已有资产 | 理由 |
| --- | --- | --- | --- |
| [WalletMain 开卡页面与协调器](./component-blueprint.yaml#L1200 "wallet-ui-custom") | 自定义实现 |  | component-index 只有旧银行列表页面和通用 SectionCard/ActionListItem，不含开卡半模态、OTP 或结果清栈组件。 |
| [Phone 根路由装配](./component-blueprint.yaml#L1210 "phone-route-custom") | 兼容演进共享定义 | WalletMain/src/main/ets/presentation/pages/AddBankCardPage.ets#buildAddBankCardPage | 延续现有 Phone navDestinationMap 加 WalletMain builder 的模式，只扩展两个路由，不另造导航系统。 |

## 6 装在哪、跑在哪（部署）

同一 Phone HAP 打包更新后的 HAR，首次保存时由 WalletMain 初始化加密应用私有 RDB；Phone 关闭应用备份恢复，避免完整卡号离开应用私有目录。

- [Phone HAP 与应用私有数据目录](./component-blueprint.yaml#L1075) · 装配 HAR；注册根导航；承载应用私有 RDB 文件；禁止完整卡号数据库进入系统备份 · RDB 初始化失败只影响本次保存并进入失败结果页，不阻止应用其它页面启动。

HarmonyOS relationalStore；应用私有本地数据库 API；无服务端依赖。

bank\_cards；wallet\_cards.db；local\_mock\_wallet

## 7 怎么拆着做

### bank-card-opening-flow

在一个可独立验收的垂直切片内完成双银行入口、卡类型与具体卡片选择、手机号与六位验证码、加密 RDB 保存、成功/失败结果和精确清栈，同时保持既有路由兼容。

- 交付 · 两个银行入口均可完成模拟银行卡开卡；数据库、验证码、结果与清栈行为满足蓝图验收。
- 安全中间态 · 单 CU 内按模型/RDB→session/coordinator→UI→Phone 路由顺序落地；每一步保持既有入口可编译，只有新 builder 全部导出后才注册 Phone 路由，完成时旧页面与新流程可共同运行。
- [CU 明细 · bank-card-opening-flow](../bank-card-opening-flow/change-unit.yaml)

## 8 怎么算做完

### 银行卡开卡用户旅程

- [AC-1](./component-blueprint.yaml#L207) · 都显示所选银行及其支持的卡类型，不再提示暂不支持。
- [AC-2](./component-blueprint.yaml#L219) · 只存在一个选中项，卡片集合与选择条件一致。
- [AC-3](./component-blueprint.yaml#L231) · UI 不出现完整卡号，repository 接收完整卡号。
- [AC-4](./component-blueprint.yaml#L243) · 倒计时和按钮可用性与规则一致。
- [AC-5](./component-blueprint.yaml#L256) · 写入成功返回 success=true，字段值完整且唯一。
- [AC-6](./component-blueprint.yaml#L268) · 返回动作无效；完成后目标页正确且过程页不可再返回。
- [AC-7](./component-blueprint.yaml#L280) · 无旧路由损坏或重复入栈。
- [AC-8](./component-blueprint.yaml#L292) · 页面显示 185\*\*\*\*3841 形态，完整手机号仅保留在账号领域对象中。
- [AC-9](./component-blueprint.yaml#L304) · BankCardRepository.save 只调用一次，所有会造成重入的控件保持禁用直到结果返回。
- [BD-1](./component-blueprint.yaml#L317) · 用户看到失败状态，点击完成回最初添加银行卡页。
- [BD-2](./component-blueprint.yaml#L326) · 无 RDB 写入，可重新发起流程。
- [BD-3](./component-blueprint.yaml#L335) · 数据最多保存一次，页面流程不伪造恢复中的结果状态。
- [NFR-1](./component-blueprint.yaml#L345) · OTP resend duration 60 seconds
- [NFR-2](./component-blueprint.yaml#L353) · sensitive data exposure 0 full PAN or full phone occurrences in UI/log/backup

- [打开设计原件](./component-blueprint.yaml)
- [独立质询原件](../../../../doc/reports/request/card-selection/component-design/questioning-output.2cb375ea5524c5ac8a135146e8e72042a9814933449bda9cdb3b869544f12ee3.json)
