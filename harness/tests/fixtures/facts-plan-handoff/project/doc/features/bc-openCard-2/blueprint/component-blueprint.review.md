---
derived_from:
  artifact: component-blueprint@1
  component_id: WalletMain
  blueprint_id: bc-openCard-2
  revision: 7
  source_fingerprint: sha256:ad09cb8164f86c79508d0262cfa350038e29f6870123b2f59780fff4f5533aae
  artifact_sha256: sha256:366f54c2b14a5f28e18cd08cc76b669deff9a4ad919762f3bd2c5b012c09cfce
  change_units:
    - change_unit_id: implement-bank-card-opening
      binding: bound
      identity_neutral_digest: 2449b147bd8116d1e626716cba78c67801246304d1ccaa17f435a234adabae29
projection: component-blueprint-review@14
---

# 银行卡开卡与本地卡片入库

## 1 一页看懂

现有添加银行卡与全部银行页面已经能展示银行列表，但点击银行只提示暂不支持，尚无选卡、短信验证、持久化和结果收口流程。

用户无法从既有银行入口完成银行卡添加；卡片也没有可供后续详情页消费的本地持久化记录。

在既有两个银行入口上接入统一开卡流程，完成卡类型选择、具体卡片选择、六位验证码校验、RDB 写入与不可侧滑返回的结果页；完成按钮一次性清理本轮开卡页面栈，并按成功或失败返回规定目标。

该能力属于 WalletMain 的添卡业务；AccountManager 只提供 mock 手机号，Phone 只登记新增 NavDestination，RDB 与流程状态均由 WalletMain 持有。

- 用户可从两个既有银行列表入口完成一次可验证、可落库、可正确收口的银行卡添加。· 任一银行点击后进入与参考图一致的卡类型半模态，且只能选择一个卡类型。；六位数字验证码是下一步按钮唯一输入门槛，倒计时归零后可重新发送。；写库成功或失败都进入结果页并携带完整卡号与结果，完成后不再回到流程中间页。；成功记录可在进程重启后从 RDB 读回，界面和日志不泄露完整卡号。

### 本次范围

- 添加银行卡页与全部银行页复用同一开卡入口行为。
- 卡类型半模态、具体卡片页、验证码半模态与添加结果页。
- mock 银行卡数据、账号 mock 手机号、RDB 建库建表与卡片记录写入。
- 新旧页面之间的导航回归、流程清栈与成功/失败出口。

### 范围之外

- 不实现真实短信、真实银行接口、真实华为支付或银联手机闪付开通。
- 不实现银行卡详情页；成功完成后暂回钱包首页。
- 不实现参考图中的 NFC 激活区。

### 设计取舍

| 取舍 | 选择及理由 | 已有被否方案 |
| --- | --- | --- |
| [银行卡持久化采用 WalletMain 端侧 RDB](./component-blueprint.yaml#L1085 "decision-local-rdb") | BankCardRepository 创建 WalletMainBankCardStore v1 与 bank\_cards 表，card\_id 为主键；不另建模块或第二份存储真源。· 原始需求明确要求从本需求开始建立卡片数据库；数据只供钱包 feature 后续详情页读取，放在 WalletMain 可保持职责与依赖方向一致。 | AppStorage 保存完整卡片列表（不适合作为结构化持久化数据库，也不满足表字段与后续查询扩展需求。；缺少表级约束与稳定升级边界。） |
| [一次开卡由单一流程对象持有状态](./component-blueprint.yaml#L1099 "decision-single-flow-owner") | BankCardOpeningSession 单例持有银行、卡类型、完整卡号、验证码与保存结果；页面通过订阅不可变快照渲染，所有退出路径统一 unsubscribe 和 reset。· 双入口、两个半模态和两个全屏页面共享同一状态与清理责任，单一 owner 可避免平行页面状态和重复写库。 | 每个页面用路由参数逐级传递全部状态（完整卡号和验证码会扩散到多个页面参数，清理与重复提交更难集中控制。；敏感数据暴露面和状态分叉更大。） |

## 2 用户怎么走（场景）

### scenario-open-bank-card

完成开卡或失败退出并到达规定页面。

1. 银行数据已加载 · 在任一银行列表点击银行 · 打开卡类型半模态并展示该银行支持类型
2. 已选择银行和卡类型 · 单选卡类型后选择具体卡片 · 只显示掩码卡号并在内存保留完整卡号
3. 已选择卡片 · 输入任意六位数字验证码 · 倒计时期间禁止重发且六位后启用下一步
4. 验证码长度为六 · 点击下一步 · 等待 RDB 写入并进入成功或失败结果页
5. 结果页已显示 · 点击完成 · 清除从 AddBankCardPage 到结果页的本轮页面；成功回首页，失败回 AddCardEntryPage

[旅程步骤 · scenario-open-bank-card](./component-blueprint.yaml#L1062)

### 界面与入口

| 界面 | 用途 | 触发动作 |
| --- | --- | --- |
| [AddBankCardPage/AllBanksPage](./component-blueprint.yaml#L701) | 入口 | 点击银行 |
| [SelectBankCardTypeSheet](./component-blueprint.yaml#L707) | 过程 | 选择卡类型并继续 |
| [BankCardSelectionPage](./component-blueprint.yaml#L713) | 过程 | 选择卡片并点击下一步 |
| [OtpVerificationSheet](./component-blueprint.yaml#L719) | 弹层 | 输入六位验证码并点击下一步 |
| [BankCardResultPage](./component-blueprint.yaml#L725) | 结果 | 点击完成 |

## 3 谁负责什么（逻辑）

银行信息带支持卡类型与 mock 卡片，用户经单选、验证码和写库得到明确成功或失败结果；完整卡号只在业务与存储链路使用。

| 能力或对象 | 责任方 | 职责与边界 |
| --- | --- | --- |
| [bank-card-opening-capability](./component-blueprint.yaml#L419) | wallet-main-team | 银行点击进入完整开卡流程并产出持久化结果。 |

### 模块依赖

看WalletMain、AccountManager、CommFunc、CommUI、Phone之间已声明的模块依赖。

```mermaid
flowchart LR
  m1["WalletMain（02-Feature；修改）"]
  m2["AccountManager（04-BusinessBase；修改）"]
  m3["CommFunc"]
  m4["CommUI"]
  m5["Phone（01-Product；修改）"]
  m1 --> m2
  m1 --> m3
  m1 --> m4
  m5 --> m1
```

- [依赖声明 · WalletMain](./component-blueprint.yaml#L837)
- [依赖声明 · Phone](./component-blueprint.yaml#L837)

### 跨视图责任

看bank-card-opening-capability、bank-card-opening-runtime、bank-card-opening-flow、wallet-bank-card-flow-ui、scenario-open-bank-card、on-device-wallet-runtime、wallet-bank-card-storage在各视图中的归属与实现关系。

```mermaid
flowchart LR
  n1["bank-card-opening-capability（逻辑）"]
  n2["bank-card-opening-runtime（运行）"]
  n3["bank-card-opening-flow（运行）"]
  n4["wallet-bank-card-flow-ui（开发）"]
  n5["scenario-open-bank-card（场景）"]
  n6["on-device-wallet-runtime（部署）"]
  n7["wallet-bank-card-storage（开发）"]
  n1 -->|实现于| n2
  n3 -->|implemented_by| n4
  n5 -->|exercised_by| n3
  n6 -->|hosts| n7
```

### 存储表

| 表 | 主键 | 约束与列 |
| --- | --- | --- |
| bank\_cards | card\_id | [存储明细 · saveBankCard / bank\_cards](./component-blueprint.yaml#L1256) |

### 契约边界

| 契约 | 责任方 | 操作与方向 |
| --- | --- | --- |
| [契约明细 · saveBankCard](./component-blueprint.yaml#L1182) | wallet-main-team | saveBankCard；internal |

### 数据使用与保护

| 数据 | 用途 | 保护与隔离 | 保留与清理 |
| --- | --- | --- | --- |
| [bank-card-record](./component-blueprint.yaml#L1497) | 保存已添加银行卡并供后续详情页读取。 | 应用沙箱 RDB，未声明额外加密；通过掩码显示与禁止完整卡号日志降低暴露面。；当前应用沙箱内单账号 mock 数据；账号切换隔离在后续真实账号接入时扩展。 | 用户未删除前持久保留；本需求不实现删除流程。；写入失败不留成功记录；流程完成清除内存中的验证码与完整卡号副本。 |

- 完整卡号只在业务对象与 RDB 中使用，UI 仅显示前四后四，日志禁止输出完整卡号。 · BankCardMask、BankCardOpeningSession、BankCardRepository 与 Logger 调用审查。 · [质量约束 · QA-PRIVACY](./component-blueprint.yaml#L1477)
- 四段界面参考归档图片，按钮具有禁用态，返回拦截只限结果页，文本和控件使用资源键及可缩放单位。 · WalletMain presentation 与资源文件。 · [质量约束 · QA-UX](./component-blueprint.yaml#L1483)
- 既有卡包、添加卡片、添加银行卡与全部银行路由仍可互相跳转，原银行展示和分组不退化。 · Phone navDestinationMap、WalletMain builders 与回归测试。 · [质量约束 · QA-COMPAT](./component-blueprint.yaml#L1489)

## 4 跑起来是什么顺序（运行）

#### 银行入口与卡类型选择

```mermaid
sequenceDiagram
    actor User as 用户
    participant Entry as 银行列表页
    participant Session as 开卡会话
    participant Sheet as 卡类型半模态
    User->>Entry: 点击银行
    Entry->>Session: 启动流程（start(bank, context)）
    Session-->>Entry: 返回 SelectingType 快照
    Entry->>Sheet: 打开卡类型半模态
    User->>Sheet: 单选卡类型并继续
    Sheet->>Session: 记录卡类型（selectType(type)）
    Session-->>Sheet: 返回 SelectingCard 快照

```

[图源 · sequence:entry-and-type](./component-blueprint.yaml#L1505)

#### 具体卡片与验证码

```mermaid
sequenceDiagram
    actor User as 用户
    participant CardPage as 具体卡片页
    participant BankRepo as 银行 Mock 仓库
    participant Session as 开卡会话
    participant Account as 账号服务
    participant Otp as 验证码半模态
    CardPage->>BankRepo: 查询卡片（getCards(bankCode, type)）
    BankRepo-->>CardPage: 返回一至两张完整卡记录
    User->>CardPage: 选择卡片并点击下一步
    CardPage->>Session: 记录卡片（selectCard(card)）
    Session->>Account: 读取账号资料（getUserProfile()）
    Account-->>Session: 返回 mock 手机号
    Session-->>Otp: 发布 WaitingOtp 快照并开始 60 秒倒计时
    User->>Otp: 输入六位数字验证码
    Otp->>Session: 提交验证码（submitOtp(code)）

```

[图源 · sequence:card-and-otp](./component-blueprint.yaml#L1527)

#### RDB 保存、结果与页面栈收口

```mermaid
sequenceDiagram
    actor User as 用户
    participant Result as 结果页
    participant Session as 开卡会话
    participant Repo as 银行卡仓库
    participant DB as WalletMainBankCardStore
    participant Nav as 根导航栈
    Session->>Repo: 保存卡片（saveCard(record)）
    Repo->>DB: 插入完整卡片记录
    alt 插入成功
        DB-->>Repo: 返回成功
    else 主键重复
        Repo->>DB: 读取既有卡片（getCard(cardId)）
        DB-->>Repo: 返回既有记录
    end
    Repo-->>Session: 返回真实或幂等保存结果
    Session-->>Result: 发布结果快照并替换到结果页
    User->>Result: 点击完成
    Result->>Session: 生成导航命令（finish）
    Session-->>Result: 返回不含卡号的 BankCardNavigationOutcome
    Result->>Nav: 删除本轮页面并到达结果对应落点
    alt 清栈成功
        Nav-->>Result: 返回完成
        Result->>Session: 清理会话（reset）
        Result-->>User: 成功回首页或失败回 AddCardEntryPage
    else 清栈失败
        Nav-->>Result: 返回失败
        Result-->>User: 保留结果页和结果快照，提示重试
    end

```

[图源 · sequence:persist-and-finish](./component-blueprint.yaml#L1553)

### 关键交互

| 流程与依据 | 顺序或参与方 | 动作与结果 |
| --- | --- | --- |
| [调用步骤 · bank-card-opening-flow](./component-blueprint.yaml#L651) | 1 | AddBankCardPage 或 AllBanksPage 从 UIAbility Context 调用 BankCardOpeningSession.getInstance().start(bank, context)；start 构造 BankCardRepository.getInstance(context)、重置上次会话并发出 SelectingType 快照，活动会话中的重复 start 被拒绝。 |
|  | 2 | 各页面与半模态只通过 BankCardOpeningSession.getInstance() 取得同一会话，subscribe(callback) 接收不可变快照，aboutToDisappear 时 unsubscribe；用户单选 BankCardType 后调用 selectType(type)。 |
|  | 3 | 继续按钮调用 NavPathContext.stack().pushPath 进入 BankCardSelectionPage(bankCode, type)，页面从 BankRepository 取得 1 至 2 张完整卡记录并只渲染掩码号。 |
|  | 4 | 用户选择卡片并同意协议后打开 OtpVerificationSheet；Flow 调 AccountService.getUserProfile() 读取 mock 手机号并立即调用 resendOtp() 开始 60 秒倒计时。 |
|  | 5 | 输入框每次变化调用 normalizeOtp(input)，只保留最多六位数字；canSubmit 仅在长度为六时成立。 |
|  | 6 | 用户提交后页面等待 BankCardRepository.saveCard(selectedCard)；Repository 用 start 注入的 Context 懒加载单一 RDB Promise，以 CREATE TABLE IF NOT EXISTS 初始化 v1 表并插入完整字段。 |
|  | 7 | insert 主键冲突时 Repository 调 getCard(cardId)；关键字段一致返回幂等成功，否则返回冲突失败。进程重启后 getCard 也可读回已确认记录。 |
|  | 8 | Session 收到成功或失败结果后清理验证码，携 fullCardNumber 与 success 替换到 BankCardResultPage；不在日志输出完整卡号。 |
|  | 9 | 结果页拦截返回与左滑；点击完成时 Session.finish() 先生成不含卡号的 BankCardNavigationOutcome，再由 NavPathContext.stack() 精确删除 BankCardResultPage、BankCardSelectionPage、AllBanksPage 与 AddBankCardPage；栈操作成功后才 unsubscribe/reset 并清除完整卡号，失败则保留当前结果快照供再次点击完成。成功回首页根目标，失败回 AddCardEntryPage。 |
| bank-card-opening-flow | 初次读取 | BankCardOpeningSession · 入口页调用 BankCardOpeningSession.getInstance().start(bank, context) 初始化单例会话；从 AccountService 读取 mock 手机号；不恢复中途草稿。· 当前一次开卡流程 |
| bank-card-opening-flow | 发布 | fullCardNumber 与 success；只在内存中交给结果页，不写日志。 |
| bank-card-opening-flow | bank-card-result-page | publication:bank-card-save-finished · 进入结果页时绑定当前结果快照。· 只读取当前保存动作产生的一次快照。· 清除流程内完整卡号与验证码。 |

### 状态归属

| 流程 | 持有方 | 状态 | 持久化、缓存与调和 |
| --- | --- | --- | --- |
| bank-card-opening-flow | bank-card-opening-runtime | SelectingType；SelectingCard；WaitingOtp；Saving；Success；Failed | WalletMainBankCardStore.bank\_cards · wallet-bank-card-flow-ui · RDB insert 成功或查询到关键字段一致的既有记录才产生成功结果；失败结果不把内存选择提升为已添加卡片。 |

### 结果与恢复

| 触发情形 | 用户看到什么 | 接下来能做什么 | 依据 |
| --- | --- | --- | --- |
| bank-card-opening-recovery | 写入异常转换为失败结果；重复卡号先 getCard 调和；半模态取消返回下方页面；结果页返回动作一律拦截。 | 本轮不在结果页自动重试；失败完成后回 AddCardEntryPage 重新发起。 | [恢复 · bank-card-opening-flow / bank-card-opening-recovery](./component-blueprint.yaml#L630) |
| 从全部银行页进入 | J1 前额外存在 AllBanksPage，完成时仍按结果统一清理。 |  | [路径 · scenario-open-bank-card / 从全部银行页进入](./component-blueprint.yaml#L1077) |
| 存储失败 | J4 显示失败状态，J5 回 AddCardEntryPage。 |  | [路径 · scenario-open-bank-card / 存储失败](./component-blueprint.yaml#L1078) |
| 六位验证码后 RDB 写入成功。 | 半模态展示银行信息与该银行支持的卡类型，且一次只能选择一种。；页面标题为银行名称，展示 1 至 2 张相应类型卡片并保持完整卡号在业务对象中。；手机号来自账号 mock 数据并脱敏，倒计时重置为 60 秒。；输入控件只接收最多六位数字，非数字不进入状态；恰好六位数字时下一步启用。；结果携带完整卡号与真实写入结果；成功记录字段完整且可跨 Repository 实例读回，失败不产生成功记录。；返回和左滑均被拦截；完成后清除本轮开卡栈。；页面栈只保留规定落点及其之前页面。 |  | [用例分支 · bank\_card\_opening / happy\_path](./component-blueprint.yaml#L751) · [AC-1](./component-blueprint.yaml#L428) · [AC-2](./component-blueprint.yaml#L437) · [AC-3](./component-blueprint.yaml#L446) · [AC-4](./component-blueprint.yaml#L455) · [AC-5](./component-blueprint.yaml#L464) · [AC-6](./component-blueprint.yaml#L473) · [AC-7](./component-blueprint.yaml#L481) |
| 六位验证码后 RDB 写入失败。 | 结果携带完整卡号与真实写入结果；成功记录字段完整且可跨 Repository 实例读回，失败不产生成功记录。；返回和左滑均被拦截；完成后清除本轮开卡栈。；页面栈只保留规定落点及其之前页面。；进入失败结果页；完整卡号仅用于结果流转，不记录到日志。 |  | [用例分支 · bank\_card\_opening / storage\_failure](./component-blueprint.yaml#L764) · [AC-5](./component-blueprint.yaml#L464) · [AC-6](./component-blueprint.yaml#L473) · [AC-7](./component-blueprint.yaml#L481) · [BD-2](./component-blueprint.yaml#L502) |
| 上次 insert 已提交但结果尚未展示，重新提交同一张卡。 | 结果携带完整卡号与真实写入结果；成功记录字段完整且可跨 Repository 实例读回，失败不产生成功记录。；Repository 读取既有记录；关键字段一致时返回幂等成功，不一致时失败且不覆盖已有记录。；不恢复未完成开卡草稿；已确认成功写入的记录仍可从 RDB 读取。 |  | [用例分支 · bank\_card\_opening / duplicate\_after\_commit](./component-blueprint.yaml#L774) · [AC-5](./component-blueprint.yaml#L464) · [BD-3](./component-blueprint.yaml#L513) · [BD-4](./component-blueprint.yaml#L523) |

## 5 代码落在哪（开发）

3 个涉及模块，21 个不同文件。

### wallet-bank-card-flow-ui

新增四段 UI 与 BankCardOpeningSession，复用 NavPathContext 和资源系统；页面统一订阅快照并在离开时解绑。

<details><summary>02-Feature/WalletMain/src/main/ets/data/model、02-Feature/WalletMain/src/main/ets/data/repository、02-Feature/WalletMain/src/main/ets/domain/flow、02-Feature/WalletMain/src/main/ets/presentation/pages、02-Feature/WalletMain/src/main/ets/presentation/components、02-Feature/WalletMain/src/main/ets、02-Feature/WalletMain/src/main/resources/base/element、02-Feature/WalletMain/src/main/resources/base/media、02-Feature/WalletMain/src/ohosTest/ets/test、04-BusinessBase/AccountManager/src/main/ets/data/model、04-BusinessBase/AccountManager/src/main/ets/domain/service、01-Product/Phone/src/main/ets/pages（21 个文件）</summary>

```text
├── 01-Product/Phone/src/main/ets/pages/
│   └── index.ets
├── 02-Feature/WalletMain/src/
│   ├── main/
│   │   ├── ets/
│   │   │   ├── data/
│   │   │   │   ├── model/
│   │   │   │   │   ├── BankCardCandidate.ets
│   │   │   │   │   ├── BankCardRecord.ets
│   │   │   │   │   └── BankInfo.ets
│   │   │   │   └── repository/
│   │   │   │       ├── BankCardRepository.ets
│   │   │   │       └── BankRepository.ets
│   │   │   ├── domain/flow/
│   │   │   │   └── BankCardOpeningSession.ets
│   │   │   ├── index.ets
│   │   │   └── presentation/
│   │   │       ├── components/
│   │   │       │   ├── OtpVerificationSheet.ets
│   │   │       │   └── SelectBankCardTypeSheet.ets
│   │   │       └── pages/
│   │   │           ├── AddBankCardPage.ets
│   │   │           ├── AllBanksPage.ets
│   │   │           ├── BankCardResultPage.ets
│   │   │           └── BankCardSelectionPage.ets
│   │   └── resources/base/
│   │       ├── element/
│   │       │   ├── color.json
│   │       │   ├── float.json
│   │       │   └── string.json
│   │       └── media/
│   │           └── bank_card_result_guide.png
│   └── ohosTest/ets/test/
│       └── bank_open_card_2_ut.test.ets
└── 04-BusinessBase/AccountManager/src/main/ets/
    ├── data/model/
    │   └── UserProfile.ets
    └── domain/service/
        └── AccountService.ets
```

</details>

[文件声明 · wallet-bank-card-flow-ui](./component-blueprint.yaml#L816)

### 接口摘要（4 个类，11 个方法）

#### BankCardOpeningSession

- [getInstance](./component-blueprint.yaml#L876) · 返回进程内唯一开卡会话。
- [start](./component-blueprint.yaml#L877) · 初始化一次流程与 Repository；已有活动会话时拒绝重复启动。
- [subscribe](./component-blueprint.yaml#L884) · 订阅不可变流程快照并立即回放当前状态。
- [unsubscribe](./component-blueprint.yaml#L890) · 页面离开时解除订阅。
- [finish](./component-blueprint.yaml#L896) · 只生成不含卡号的成功/失败导航命令；不清理会话，清栈成功后由调用方执行 reset。
- [reset](./component-blueprint.yaml#L897) · 取消或完成后停止定时器、清空监听与完整卡号/验证码。

#### BankRepository

- [getCards](./component-blueprint.yaml#L903) · 按银行和卡类型返回一至两张 mock 卡；未知银行或不支持类型返回空数组。

#### BankCardRepository

- [getInstance](./component-blueprint.yaml#L915) · 绑定应用 Context 并复用单一懒加载 RDB 连接。
- [saveCard](./component-blueprint.yaml#L921) · 幂等初始化 RDB/表并插入卡片；重复同记录调和为成功。
- [getCard](./component-blueprint.yaml#L927) · 按完整卡号读取已提交记录，供重启读回与重复提交调和。

#### AccountService

- [getUserProfile](./component-blueprint.yaml#L938) · 返回含 mock 手机号的账号资料。

### 组件选型

| 目标 | 选择 | 已有资产 | 理由 |
| --- | --- | --- | --- |
| [wallet-bank-entry-pages](./component-blueprint.yaml#L1113 "selection-existing-bank-entry") | 兼容演进共享定义 | WalletMain/src/main/ets/presentation/pages/AddBankCardPage.ets#buildAddBankCardPage | 既有 AddBankCardPage 与 AllBanksPage 已是权威银行列表入口，只替换点击行为并接入统一半模态，不复制银行列表页面。 |
| [wallet-bank-card-flow-ui](./component-blueprint.yaml#L1129 "selection-new-bank-flow-ui") | 自定义实现 |  | 组件索引中没有等价的卡类型选择、银行卡选择、验证码与不可返回结果页组合；新 UI 仍复用项目资源、NavPathContext 与既有页面视觉语言。 |

## 6 装在哪、跑在哪（部署）

同一应用进程内由 Phone 注册页面、WalletMain 管理端侧 RDB；不依赖网络或后台服务。

- [on-device-wallet-runtime](./component-blueprint.yaml#L1029) · Phone 只负责根 Navigation 与路由 builder 注册。；WalletMain 负责流程、资源和 RDB 生命周期。 · RDB 失败只影响本次卡片添加，既有卡片与旧路由仍可使用。

bank\_cards；WalletMainBankCardStore；应用沙箱内普通 RDB；本需求不声明额外加密，完整卡号禁止日志与界面直出。

## 7 怎么拆着做

### implement-bank-card-opening

在既有 WalletMain 添卡入口上一次性交付银行卡类型选择、具体卡片选择、验证码、RDB 持久化、结果页与导航栈收口，并补齐账号 mock 手机号和 Phone 路由登记。

- 交付 · 用户可从两个既有银行入口完成 mock 银行卡添加，得到可持久化读回的结果，并按成功或失败精确清理开卡页面栈。
- 安全中间态 · 单个 CU 内先落模型、Repository 与 Session 并保持旧入口可编译，再接四段 UI 与 Phone 路由；最终闭环前旧银行列表仍可启动，失败路径不会写入伪成功记录。
- [CU 明细 · implement-bank-card-opening](../implement-bank-card-opening/change-unit.yaml)

## 8 怎么算做完

### bank-card-opening-capability

- [AC-1](./component-blueprint.yaml#L428) · 半模态展示银行信息与该银行支持的卡类型，且一次只能选择一种。
- [AC-2](./component-blueprint.yaml#L437) · 页面标题为银行名称，展示 1 至 2 张相应类型卡片并保持完整卡号在业务对象中。
- [AC-3](./component-blueprint.yaml#L446) · 手机号来自账号 mock 数据并脱敏，倒计时重置为 60 秒。
- [AC-4](./component-blueprint.yaml#L455) · 输入控件只接收最多六位数字，非数字不进入状态；恰好六位数字时下一步启用。
- [AC-5](./component-blueprint.yaml#L464) · 结果携带完整卡号与真实写入结果；成功记录字段完整且可跨 Repository 实例读回，失败不产生成功记录。
- [AC-6](./component-blueprint.yaml#L473) · 返回和左滑均被拦截；完成后清除本轮开卡栈。
- [AC-7](./component-blueprint.yaml#L481) · 页面栈只保留规定落点及其之前页面。
- [BD-1](./component-blueprint.yaml#L491) · 关闭当前半模态，保留其下方页面与已完成选择，不写数据库。
- [BD-2](./component-blueprint.yaml#L502) · 进入失败结果页；完整卡号仅用于结果流转，不记录到日志。
- [BD-3](./component-blueprint.yaml#L513) · Repository 读取既有记录；关键字段一致时返回幂等成功，不一致时失败且不覆盖已有记录。
- [BD-4](./component-blueprint.yaml#L523) · 不恢复未完成开卡草稿；已确认成功写入的记录仍可从 RDB 读取。
- [BD-5](./component-blueprint.yaml#L534) · 验证码半模态不进入可提交态，关闭半模态并提示账号资料暂不可用，不触发 RDB 写入。
- [BD-6](./component-blueprint.yaml#L545) · 保留结果页并提示重试；不允许系统返回绕开清理，已持久化结果保持不变。

- [打开设计原件](./component-blueprint.yaml)
