# 更新日志

## 1.5.0（2026-11-29）

- **新增：TTS / ASR 计费（DeepSeek 语音 API 计入每日成本）**。DSH 0.2.3 起默认挂载朗读（`read-aloud` → `textToSpeech`，provider `deepseek-tts`）与语音输入（`speechToText`，`autoOrder: [deepseek-asr, sensevoice-local]`），**这两条路径不写会话事件、服务也没有用量统计**，插件改为**在宿主侧包装服务方法**计数：
  - `textToSpeech.synthesize(spec)`：按 `spec.text` 长度计字符（**产出首个音频块**才计一次成功请求，失败/未产出不计）；
  - `speechToText.transcribe(spec)`：成功后按 `Transcript.audioSeconds` 计秒。
  - **只对 DeepSeek 云 provider 计费**（`deepseek-tts` / `deepseek-asr`），本地 provider（如 sensevoice）只计用量、不计费；
  - 单价用官方限时 5 折价：**TTS 1.5 元/万字符**（刊例 3）、**ASR 0.39 元/小时**（刊例 0.78），常数可改；
  - 包装幂等，并在服务晚挂载/重载后自动补包装（立即 + 2s + 10s + 每 30s + `app-boot/config-reload`）。
- `/state` 新增 `voice = {tts:{chars,calls,paidChars,costCny}, asr:{seconds,calls,paidSeconds,costCny}, unit, costCny}`；`totals` 增加 `voiceCostCny`（`costAllCny` = 模型 + Search/Fetch + 语音）。
- 卡片：环形图新增「语音」段（有成本时），悬停显示 TTS 字符数/ASR 秒数；明细行新增「语音 TTS N 字符 · ASR M 秒 · ¥X」，本地 provider 标注（未计费）。
- **文案/口径随本次一并更新**（此前攒着的 4 项）：服务端工具灰字改为「工具调用不计费，结果按模型 Token 计费（已含在 token 成本中）」；中心 tooltip 同步；`serverTool` 判定纳入「未配置/自动」并新增 `searchAuto` 字段；README 更新 QPS（Search 100 / Fetch 25）、服务端工具口径与图片搜索说明；`billingStartAt` 保留在 `/state` 仅作历史参考。
- 验证：宿主语音计数 6 场景（云 TTS 10 字符/本地 6 字符/失败、云 ASR 12.5s/本地 12.5s/失败）→ `chars 16 · paidChars 10 · 秒 25 · paidSeconds 12.5`，成本 ¥0.0015 + ¥0.00135 正确；UI 无头渲染 7 项（4 段含语音、图例、语音明细、语音 tooltip、空态、server-tool 新文案）全部通过。

## 1.4.4（2026-11-01）

- **DSH 0.2.2-alpha.2 兼容核对：无需改代码**（仍用 npm 两版本 tarball 逐包 diff，17 个包）。已装版本逐项核对：`session/event`:63、`TokenUsage.inputTokens`:168、`webServer.register`:375、`credentials.resolve/readRecord/listRecords`:480/527/542、`sessionPersistence.root`:2434、`dshHomePath`:4585、客户端平台门禁 `platform !== "web"`:788、兼容门禁 `unmetRequirements`:401（**与上一版逐字节相同**）；会话日志仍 `session.v4.jsonl.zstd`（格式版本 4）；`web_search`/`web_fetch` 工具名、`arguments.queries`/`url`、`No results found.` 文案、`tool/result.error` 均未变；搜索仍**一查询一请求**、无重试无缓存；适配器**仍不处理 `server_tool_use`**（服务端工具路径依旧不可精确计数）。在产实测：插件加载正常、首页注入 1 处、bundle 200（30,290 B）、今日 61 步 / 25.2M tokens / ¥3.2014、价源 official、回填 `mode=mtime`。
- **DSH 0.2.2-alpha.2 的新变化**（与本插件无关，仅记录）：base 新增 `tool-executor-native` / `tool-executor-ptc` 执行器；web-app 新增 `message-quotes`、`ui-file-drag`、`deliverable-file-references`、`entry-customization`；各包新增 de/es/fr/ja/pt/ru 等 `locale/` 目录（宿主侧文案本地化）；客户端 manifest 新增包资源钩子（`resolveAsset` / `ClientBundleRequire.asset`）。
- **界面：服务端工具路径的灰字改为日期感知**——今天（2026-11-01）起该路径开始收费，文案由「11-01 起收费」改为「**11-01 起已按次收费**，次数不可精确统计」；中心 tooltip 同步为「服务端工具，已计费但次数不可知」。
- 官方价格核对（2026-11-01 抓取）：`deepseek-flash` 0.02/1/4、`deepseek-v4-pro` 0.15/4.5/13.5（空闲）、高峰窗口与节假日规则、Search/Fetch 5 元/1000 次 —— **与内置价一致，无漂移**。
- 验证：UI 无头渲染 4 组（多模型+web、单模型整圈、服务端工具灰字、本地抓取、空态）全部通过。

## 1.4.3（2026-10-19）

- **修正计费口径（C 2026-10-19 用控制台证据纠正）**：DeepSeek 控制台显示 **tool-fetch 已被计费** → 独立 Search/Fetch API（`deepseek-search-api` / `deepseek-fetch-api`）是**按价格表立即计费**，不是从 11-01 起。11-01 00:00 只针对「**服务端工具**」路径（`deepseek-official`），且该路径的搜索次数被适配器丢弃（DSH 拿不到），本插件对它**只计数、不估算费用**。
- 因此：`billingActive` = 是否走独立 API（立即计费）；`billingReason ∈ {paid-api, server-tool, free-provider}`；`billingStartAt` 改为"服务端工具路径的收费起始日"（仅作提示）；新增 `serverTool` 标记；**移除 `DSH_WEB_BILLING_START` 环境变量**（不再需要假设）。
- 卡片文案按路径区分：走独立 API → 显示次数与计费数；服务端工具 → 灰字「11-01 起收费，次数不可精确统计」；本地抓取 → 「本地抓取，不计费」。
- 验证：宿主 3/3（独立 API 立即计费 ¥0.015（2 查询成功+1 无结果+1 失败+抓取 1 成 1 败）；默认路径不计费；环境变量 provider 兜底 ¥0.005）；UI 无头渲染 5 项通过（含服务端工具/本地抓取两种灰字）。
- 附：今天（10-19）按事件时间统计为 **0 次搜索 / 1 次抓取**，与插件一致；此前"3 搜索/9 抓取"是我临时脚本没按事件时间过滤导致的误算。

## 1.4.2（2026-10-18）

- **tooltip 改为与面板同一显示风格**：背景 `--dsw-alias-bg-overlay`（与浮窗/卡片同一表面色）、文字 `--dsw-alias-label-primary`、标签行 `--dsw-alias-label-secondary`、边框 `--dsw-alias-border-l2`、阴影浮起——不再用深底白字，跟随 DSH 明暗主题。
- 已核对所用变量均有定义：`bg-overlay`（浅 `bluish-150` / 深 `bluish-700`）、`border-l2`（`#0000001a` / `#ffffff1f`）、`label-primary/secondary`。
- 无头渲染 4 组用例仍通过。

## 1.4.1（2026-10-18）

- **修：环形图悬停 tooltip 看不清（深底黑字）**。原因是 `color` 用了 `--dsw-alias-tooltip-label`——该变量在主题里**并不存在**，声明失效后颜色继承卡片自身的 `--dsw-alias-label-primary`（浅色主题下是近黑色），而 tooltip 背景是深灰（`--dsw-alias-tooltip-bg` = `#2c2c2e`/`#43454a`），于是黑字黑底。现改为 tooltip **自带配色**（与 DSH 自身 tooltip 一致）：深底 + 白字、标签行 `rgba(255,255,255,.62)`、加 1px 半透明边框；背景仍优先取 `--dsw-alias-tooltip-bg`，取不到时兜底 `#2c2c2e`。
- 其余新配色均确认存在：`--dsw-alias-interactive-bg-hover`、`--dsw-alias-label-primary/secondary`、`--dsw-alias-border-l1`（主题文件 `dsh-client-ui-theme/lib/client.js` 内有定义）；环形图分段用固定调色板，不依赖主题。

## 1.4.0（2026-10-18）

- **界面：今日消耗改为「成本占比环形图」**（原先是 4~6 行文字，信息密度低）：
  - **中心**：今日总成本（¥，含 Search/Fetch）+ 一行 tokens 小字；
  - **外环**：按**成本占比**分段（不是 token 占比——缓存命中单价是未命中的 1/50，token 占比会严重失真：今天命中占 94.5% 的 token 但只占 22% 的成本）；段间 2px 间隙，单模型时为整圈；
  - **右侧图例**：色点 + 短名 + `金额 · 占比`，最多 4 项，其余合并为「其他 n 个」；悬停图例与环段双向联动；
  - **悬停 tooltip**：环段/图例显示占比、成本、tokens、消息步数；中心显示「模型 / Search-Fetch / 未计价」拆分；
  - **Search/Fetch**：有成本时作为独立环段（紫色）；免费期不进环，图例末行灰字显示成功次数与计费起始日期；
  - **未计价模型**不进入环（避免占比失真），显示「另有 N 步未计价」；
  - 保留一行「共 N 步 · 高峰 X · 空闲 Y」；收起态摘要改用含 Search/Fetch 的合计成本。
- 实现：纯内联 SVG（`strokeDasharray` 分段），**无新增依赖**；`/state` 无改动（数据已足够）。
- 验证：无头渲染 4 组用例通过——① 双模型 + Search/Fetch 成本（3 段、中心 ¥4.02/1.7K、图例 3 项、悬停占比与明细正确）② 单模型（整圈、无间隙）③ 空态（灰环、中心 `—`、「今日暂无消耗」）④ 免费期灰字（显示 11-01 计费起始）。旧的多行文字与逐模型明细行已移除。

## 1.3.1（2026-10-18）

- **计费起始改为 2026-11-01 00:00（北京时间）**：官方只在「Server 端工具调用」路径上写明了"目前未计费、2026-11-01 00:00 起按次收费"，独立 Search/Fetch API 的价格表未给生效日期。为避免把尚未实际扣到的钱算进当日成本，默认按 **11-01 起计入**；免费期内仍如实**计数**但计费为 0，卡片标注「计费 0（2026-11-01 00:00 起按 ¥5/1000 次成功请求计费）」。如需按"现在就在计费"处理，设环境变量 `DSH_WEB_BILLING_START`（如 `2026-10-01T00:00:00+08:00`）即可覆盖。
- `/state.websearch` 新增 `billingActive` / `billingStartAt` / `billingReason`（`free-period` / `paid-api` / `free-provider`）。
- 验证两模式：① 默认（免费期）→ `billable=false`、`billingReason=free-period`、`costCny=0`、`billingStartAt=2026-10-31T16:00:00Z`（=北京 11-01 00:00）；② 设 `DSH_WEB_BILLING_START=2020-01-01` → 计费 ¥0.015。

## 1.3.0（2026-10-18）

- **新增：Search / Fetch 计费**（官方价格页：各 **5 元 / 1000 次成功请求** = ¥0.005/次，**固定单价、不乘峰谷倍率**）。
  - 计数口径：`web_search` 一次可带多条查询，`dsh-tool-web` 对**每条查询单独发一次 provider 请求** → 按 `arguments.queries` 条数计；`web_fetch` 只收单个 URL → 每次调用计 1。provider 内部**无重试**、工具层**无结果缓存**，故"调用数 = 请求数"。
  - 成功判定：`tool/result` 带 **`error` 字段**=失败（官方不计费）；成功但无结果的工具输出固定为 **"No results found."**（官方也不计费）；其余计为成功。用 `callId` ↔ `message.toolCallId` 配对。
  - **provider 感知**：仅当 `web.config.searchProvider === "deepseek-search-api"` 且 `fetchProvider === "deepseek-fetch-api"`（独立 API）时计费；默认组合 `deepseek-official`（服务端工具，2026-11-01 前免费）+ `http`（本地抓取，免费）时**只计数不计费**，卡片标注口径。provider 读 `ctx.get('web').config`，回退环境变量 `DSH_WEB_SEARCH_PROVIDER` / `DSH_WEB_FETCH_PROVIDER`。
  - 展示：卡片新增两行（次数与计费数、成本与 provider 口径），「成本」行改为「模型 + Search/Fetch」合计；`/state.websearch` 暴露 `search{queries,ok,empty,error}` / `fetch{calls,ok,error}` / `unitCny` / `billable` / `providers` / `costCny`，`totals` 增加 `webCostCny` 与 `costAllCny`。
  - 回填同样折叠 `tool/call` + `tool/result`（复用 mtime 预筛）。
- **已知边界**：① 多查询调用里**任一查询失败会整体中止**（源码 "A failed search aborts its siblings"），已成功的查询已被计费却无法从事件得知条数 → 该情形**少计**（偏保守）；② 若切回服务端工具路径（`deepseek-official`），2026-11-01 起其收费**无法精确计数**（响应里的 `web_search_tool_result` 块数被适配器丢弃、DSH 不回报次数）；③ API 本身 QPS 5，并发多查询可能 429（失败不计费）。
- 离线验证 4/4：① 独立 API 路径（2 查询成功 + 1 无结果 + 1 失败 + 抓取 1 成 1 败 → 计费 3 次 ¥0.015）② 默认免费路径（计数但不计费）③ 环境变量兜底 ④ 回填（3 查询 + 1 抓取 → ¥0.02，token 与 web 合计正确）。

## 1.2.4（2026-10-18）

- **DSH 0.2.1-rc.2 兼容核对：无需改代码**。仍用「两版本 npm tarball 逐包 diff」核对（alpha.1 → rc.2，15 个相关包）：本插件依赖的接口**全部未变**——`session/event(session,event)`:61、`TokenUsage`（`inputTokens` 等）:161、`webServer.register`:326、`credentials.resolve/readRecord/listRecords`:480/527/542、`sessionPersistence.root`:2434、`dshHomePath`:4526、客户端平台门禁 `platform !== "web"`:733、bundle 路由与 `shell.overlay`；会话日志布局实测仍为 `…/<会话id>/session.v4.jsonl.zstd`。
- **兼容门禁语义更新（重要）**：0.2.1-rc.2 起优先按 `engines.dsh` 判定（**声明了就忽略 peerDependencies**），没有才回落 peerDependencies，**两者都没有则放行**（`unmetRequirements`，结果字段 `peers`→`requirements`）。本插件只有 `engines.node` + 无 DSH peers → 放行；README 增补"若将来要用 `engines.dsh`，请用纯下界范围并实测"的说明。
- **客户端新增 release 门禁**：客户端模块图携带 `WebBootRelease {version, commit}`，与当前 Host 版本不一致的图不会被应用、更新暂停至页面重载 → **DSH 升级后需刷新已打开的页面**；插件侧无需声明（字段由 Host 图携带）。
- 其他与本插件无关的变化（已记录以备将来）：新增 `job/*`、`working-directory/change` 事件类型；新增 `remote-access`、`working-directory`、`tool-working-directory` 服务行；账号平台对 bonus 元数据放宽、`getBalance` 形状不变（`/api/v0/users/get_user_summary` → `value: normal_wallets`、`bonusWallets: bonus_wallets`）；凭据来源顺序改为 `$DSH_HOME/.credentials.yaml` 优先；新增实验性 bundle（plugin-market / ralph / session-search / session-titles / terminal / tool-worktree / cot-translation / badge-skill），移除 webhook 与 hooks-* 包；CLI 新增 `--from-default-profile <template>`。
- 在产验证（0.2.1-rc.2）：插件 v1.2.3 加载正常、`keyState.mode=api-key`、余额 ¥20.77、今日 15,416,050 tokens / ¥2.6615 / 39 条、`pricedAll=true`、回填 `mode=mtime`（2/390、13 事件）、价源 `official`、节假日 `sync`（2026/2027、33 天）、`dayType=weekend`。

## 1.2.3（2026-10-04）

- **DSH 0.2.1-alpha.1 兼容核对：无需改代码**。仍用「两版本 npm tarball 逐包 diff」核对变更面：新增 `@deepseek-ai/dsh-schedule`（`schedule` 行进入 web-app 组合，提供定时任务/提醒）与 **`dsh web --public-url`**（对外公布 URL，新增 `public-url-*.js`）；其余为内部清理/注释（账号平台错误码 `network`→`no-response`、credentials 的 invariant 伴生文件内联、`refresh()` 不再向队列抛错、app-boot 引入 `ProfileRuntimeResolution`）。**我们依赖的接口全部未变**：`session/event(session,event)`、`TokenUsage` 字段、`webServer.register`、`credentials.resolve/readRecord/listRecords`、`sessionPersistence.root`、`dshHomePath`、客户端 `__ModuleLoader__`/`shell.overlay`、bundle 路由、会话日志布局；**兼容门禁函数逐字节相同**（`evaluatePluginCompatibility`/`preflight`/`readProfileCompatibility` md5 一致），插件仍以"不声明 peerDependencies"放行。
- **修复：回填不再在"今日无人写日志"时退化成全量扫描**。此前只要 mtime 预筛无候选就落到全量兜底（日志可见 `回填今日用量：全量选 332/332 个`，等于把几百个会话全部重放校验）。现在区分「布局不可识别」（保留全量兜底）与「**布局已识别但今日无会话日志写入**」（今日不可能有已落库事件 → 直接跳过、零读取）。新增 `/state.backfill.skippedEmpty`，卡片显示「回填 今日无会话日志写入，无需回填（已跳过全量扫描）」。
- 离线验证 3/3：① 今日有写入 → `mode=mtime` 候选 1、只读该会话；② 今日无写入 → `mode=mtime` 候选 0、**读取 0**、`skippedEmpty=true`；③ 布局不可识别 → `mode=all` 候选 2、读 2。余额通道回归 4/4（账号 metadata 的 `version` 已自动跟到 `0.2.1-alpha.1`）。
- 另注（无需改动）：对外入口（manager 3080 与 nginx/tailnet）是**全路径转发**（`/app/proxy` 仅 3 个 PUBLIC_PATHS 免鉴权，其余 Basic 鉴权后一律转 3079）→ `/plugins/*` 天然可达；客户端用相对路径取数，`--public-url` 不影响本插件。

## 1.2.2（2026-09-29）

- 文档：README「已验证 DSH 版本」加入 **0.2.0-rc.2**（附注 rc.2 的变更面经 npm tarball 逐包 diff 核对＝仅 CLI 启动器与类型 + README，其余包只有版本号）
- 文档：**桌面端（Electron）段落重写为实测结论**——能正常加载（宿主+客户端半身均生效）、余额走官方账号通道（v1.2.0 起，实测正常）；外部 CLI 仍拒绝 `desktop` profile，但 **0.2.0-rc.2 起由 Desktop 应用内置命令运行时管理其插件操作**；新增⚠️**「更新插件后必须重启桌面应用」**（桌面端无热更新，不重启会继续跑旧代码，典型现象＝更新了却报旧版提示）与排障顺序（先看卡片页脚插件版本号 → 再看启动日志有无 `[deepseek-stats]` 行 → 再查兼容门禁跳过）
- 无代码改动、无需重启

## 1.2.1（2026-09-28）

- **修正账号通道的 client 元数据**：`x-client-version` 改为传**运行版本**（取自 `profileContext.installAnchor` 下 dsh 包的 `package.json`，本机实测得到 `0.2.0-rc.1`；取不到才退回插件版本）。此前传的是插件版本 `1.2.0`，与官方 UI 的 `accountClientMetadata(locale, "0.2.0-rc.1")` 不一致，平台侧若按 `x-client-version` 校验会被拒。
- **新增余额诊断**（用于定位「桌面端已登录却报未登录」）：失败时写日志 `[deepseek-stats] 余额通道诊断: {...}`，并随 `/state.balanceDiag` 暴露，卡片在告警下方多显示一行「诊断：账号服务 可见/不可见 · 账号登录态 … · 宿主账号凭据 有/无 · Key 有/无 · client版本 …」。
  - `accountVisible` = `ctx.get('deepseekAccount')` 且有 `getBalance`；
  - `accountState` = `getState().status`（`signed-out` / `credential-stored`）；
  - `accountCredential` = `credentials.listRecords()` 中是否存在键名含 `deepseek-account-platform` 的记录（官方账号平台把登录凭据写在这里），用来区分「服务不可见」与「宿主凭据库里确实没有登录凭据」。
- 卡片页脚新增**插件版本号**（`插件 v1.2.1`），用于确认桌面端是否真的热更到了新版本。
- 离线验证仍 4/4 通过；另验证诊断字段在「账号未登录」「服务不可见」两种情形下取值正确、`clientVersion` 解析为运行版本。

## 1.2.0（2026-09-28）

- **新增：余额双通道，支持 DSH 桌面端（官方账号登录，无需 API Key）**。桌面端登录官方账号后，插件原先只认 `DEEPSEEK_API_KEY`，会误报「未配置 KEY」；现改为：
  1. 先走 API Key 通道（Web/自建部署）：`credentials.resolve('DEEPSEEK_API_KEY')` → `api.deepseek.com/user/balance`；
  2. 未命中则回落到**官方账号通道**：`ctx.get('deepseekAccount').getBalance({version, locale, timezoneOffsetSeconds})` —— 语义按官方实现映射：`balance.value` = **充值余额**、`balance.bonusWallets` = **赠金余额**（与官方设置页「充值余额 / 赠金余额」文案一致），展示的总额 = 两者之和。
- `keyState` 新增 `mode`：`api-key` / `account` / `account-signed-out` / `none`；卡片按模式给出准确提示（账号未登录就提示去登录、两者皆无才提示配置 Key），并在「价源」行附带「余额源 API Key / 官方账号」。
- 账号服务经 `ctx.get('deepseekAccount')` **动态获取**，缺失时安全回落——因此**不新增任何 `@deepseek-ai/*` 依赖**，仍不声明 peerDependencies，兼容门禁照旧放行。
- 离线验证 4/4 通过：① 仅 Key（解析 total/granted/topped）② 无 Key + 账号已登录（充值 123.45 + 赠金 6.55 → 130，client metadata 含 version/locale/tz）③ 账号未登录（提示登录）④ 两者皆无（提示配置 Key）。

## 1.1.3（2026-09-28）

- **新增：0.2.0 插件兼容门禁说明（本插件安全通过）**。DSH 0.2.0 起 profile 组装会校验 bundle 的 `@deepseek-ai/dsh*` peerDependencies 与运行时版本；**不匹配即整包跳过**（`dsh: skipping profile bundle …`）。本机实测：`dsh-mnemon@0.5.13`、`dsh-zotero@0.10.1`、`dsh-plugin-writing-guard@2.0.1` 均被跳过（后者已在 web profile 的 `compatibility.json` 中按精确版本豁免）；**`dsh-deepseek-stats` 未在跳过名单**——因为它不声明任何 `@deepseek-ai/*` peerDependencies，门禁 `if (!Object.hasOwn(fields, "peerDependencies")) return undefined` 直接放行
- README 增补该门禁的判定规则、自查命令与豁免逃生口，并写入**维护不变量：不要添加 `@deepseek-ai/dsh-*` peerDependencies**（一旦声明就会开始被校验，范围写窄将在 DSH 升级后被静默跳过）；桌面端同样受此门禁约束，且豁免需在桌面端侧授予
- 无代码改动（纯文档 + 版本号）

## 1.1.2（2026-09-28）

- **DSH 0.2.0-rc.1 兼容性核对：无需改代码**。宿主侧 `session/event`（`(session, event)`）、`TokenUsage` 字段、`webServer.register`、`credentials.resolve`、`sessionPersistence.root`、`dshHomePath`；客户端侧 `__ModuleLoader__` 协议、`shell.overlay` 槽位、bundle 路由 `plugins/??<id>/client.js&rev=…` 均未变。生产实测：`/state` 正常（回填 `mode=mtime`）、客户端 bundle 200（18.5 KB，注入 5 处、widget 标记齐全）
- **用量口径复核**：DSH 里只有 `assistant/message` 携带 `usage`；`assistant/attempt`（失败/重试/取消的尝试）**按类型无 usage 字段**，本机历史 71 条 attempt 亦未见用量记录；14,157/14,178 条 `assistant/message` 带 usage → 按 `assistant/message` 折叠即为完整
- **桌面端（Electron）说明入 README**：0.2.0 起桌面端使用保留 profile 名 `desktop`，CLI 明确拒绝管理（`profile "desktop" is managed exclusively by the Electron application`），安装须由桌面应用自身完成；随附 Web 宿主的客户端插件表硬编码只接受 `dsh.client.platform === "web"`，桌面端是否可直接加载本插件需在桌面实机验证（另需宿主挂载 `webServer` 且界面同源，客户端才取得到数据）。附排障判据：看桌面端启动日志里有无本插件 `[deepseek-stats]` 行
- 参考（未采纳）：0.2.0 新增官方 `tokenMeter` 服务与 `usage-projection`/`turn-usage` 折叠，但它们给出的是**会话生命周期总量/上下文占用量**，不含"按日"切分，无法直接替代本插件的当日统计

## 1.1.1（2026-09-25）

- **修复：启动回填漏会话导致「今日用量」系统性少算**。原实现 `listSessions().slice(0, 40)` 取的是**按创建时间**最新的 40 个会话，长寿命会话（如创建于 08-26 的本会话）永远排不进窗口 → 它们"启动前活跃、启动后不活跃"的当日用量既没被回填、也收不到实时事件，直接丢失
  - 实测（2026-09-25）：插件报 51,090,406 tokens，日志全量为 89,037,789 → **少算 37,947,383（43%）**；
  - 缺口逐笔对齐：`session-6dd5a9de` 26,795,240 + `session-4f48857a` 8,324,627 + `session-906ea654` 2,827,516 = **37,947,383**（三会话启动前用量之和，分毫不差）
- **改法**：回填改为**按会话日志 mtime 预筛「今日活跃会话」**（根目录优先问 `sessionPersistence.root`，其次 `dshHomePath('sessions')`，最后按 `DSH_HOME` 约定；目录名与会话 id 做 `session-` 前缀归一化匹配），识别不到布局或筛不出任何会话时**回退全量**（上限 500）
- 新增 `/state.backfill` 诊断（`mode`/`sessions`/`candidates`/`scanned`/`events`），卡片新增「回填」覆盖行；「今日总计」标注（全部署），README 明确该口径=全部署所有会话（含子代理）
- 研究结论（不改代码）：**不使用 `TokenUsage.totalTokens`**。它是同一公式的另一写法（适配器 `usage.totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens`），且在本会话 247 条事件中**缺失 87 条（35%）**、存在时与插件公式**零不一致**

## 1.1.0（2026-09-25）

- **新增：中国法定节假日感知（修正峰谷判定）**。官方 2026-09 页脚注明确：高峰 = 北京时间**周一至周五（不含中国法定节假日）**09:00–12:00 / 14:00–18:00，其余时段**包括周末与法定节假日全天**均为空闲。此前插件只看「星期几 + 钟点」，在法定节假日（如 2026-09-25 中秋节）会误判为高峰 → 成本翻倍高估
- 新增节假日表：**内置 2026 全年**（元旦/春节/清明/劳动/端午/中秋/国庆共 33 天休假日 + 6 个调休上班日），并按日从 `holiday-cn`（国务院公告口径数据集，jsDelivr → GitHub raw 双源）同步当年与次年安排；同步失败保留内置表，界面标注「节假日源 官方数据集/内置」
- 调休上班日（均落在周末）按官方规则仍计空闲，界面单独标注，不参与计价
- 时段环/备注改为区分 高峰 / 空闲（法定节假日、周末、调休上班、夜间），并显示下一个高峰；`window` 新增 `dayType`、`holidayName` 字段
- 兼容性复核：在 DSH 0.1.7-rc.2 上确认 `session/event` 载荷、`credentials.resolve`、`webServer.register` 与客户端 bundle 注入均未变（用法依旧可用；DSH 新增的 `TokenUsage.totalTokens` 不影响计价）

## 1.0.4（2026-09-12）

- 跟进官方 2026-09-12 页面说明：官方**撤销**原定 2026-09-14 的 `deepseek-v4-pro` 下线/改由 V4.1 Flash 计费计划，该日期之后继续提供 V4 Pro API 服务、计费方式不变
- 计价逻辑无需改动（按 pro 价目计算即为正确，也无需按时间分支）；本次仅修正 README「已知边界」里已作废的下线提示，避免据此误判成本
- 模型名与价格与 v1.0.3 一致：flash 0.02 / 1 / 4、pro 0.15 / 4.5 / 13.5（元/百万 tokens，空闲时段；高峰 ×2）

## 1.0.3（2026-09-10）

- 跟随官方 2026-09-10 改版：现行模型名为 **`deepseek-flash`**（DeepSeek-V4.1-Flash，实验名 `deepseek-v4.1-flash-expires-on-0910` 已转正）与 `deepseek-v4-pro`；内置价更新为 flash **hit 0.02 / miss 1 / out 4**、pro 0.15 / 4.5 / 13.5（元/百万 tokens，空闲时段）
- 修复：官方价目页由 3 列改为 2 列后，解析函数写死的「取 m[0]/m[1]/m[2]」第三列取到 `undefined`，被数值校验挡下 → 同步整体失败、长期回退旧内置价。现改为**列数自适应**：列名从表头「模型 … BASE URL」提取、按列序映射，官方增删模型都不再需要改代码；表头与列数不一致时保守回退内置价
- 旧名兼容：`deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 按官方说明映射到 `deepseek-flash` 计价（官方：旧名仍可调用，但由 V4.1 Flash 提供服务并按其价格计费）
- 兜底匹配改为 `pro` / `flash` 关键字（`deepseek-chat` 等旧名同样走 flash 价）

## 1.0.2（2026-09-08）

- 新增：内置价目加入实验模型 `deepseek-v4.1-flash-expires-on-0910`（官方价目页未列出，当前与 `deepseek-v4-flash` 同价）
- 修复：官方价目同步不再整体覆盖价表——官方页未列出的内置模型（如上述实验模型）保留内置价，不会被同步「丢掉」
- 增强：模型匹配兜底由 `v4-flash` 放宽为 `flash`，`v4.1-flash-*` 等未来实验/新变体自动按 flash 计价（不再显示未计价）
- 初始价表改为直接从内置表派生，新增模型时不会漏登记

## 1.0.1（2026-08-26）

- 修复：启动回填仅折叠北京时区当日事件，历史日事件不再重置「今日用量」统计（此前回填会把今日已落库用量清零）
- 修复：宿主定时器（价格同步/退避重试）与路由注册随插件生命周期清理，热更新/卸载不再泄漏
- 文档：README 去除本机绝对路径；安装改为 `#semver:^1.0.0` 版本锁定；卸载改用 `pnpm remove`
- CI：新增最小语法检查工作流（`.github/workflows/check.yml`）

## 1.0.0（2026-08-24）

首个正式版本。

- 官方余额：直连 `api.deepseek.com/user/balance`（Key 走 DSH 凭据通道，不进浏览器），15s 缓存 + ⟳ 强制刷新（2s 冷却、旋转反馈）
- 今日用量：监听 `session/event` 的 `assistant/message`（含 `usage`）实时折叠，启动回填当日事件，北京时间午夜滚动
- 峰谷计价：高峰 = 北京周一至周五 09:00–12:00 / 14:00–18:00（×官方倍率，默认 2），其余 ×1；按消息发起时刻计价；缓存命中/未命中/缓存写/输出分档；未知模型不计价并标注
- 官方价目自动同步：启动 + 每 6h 抓取解析，失败回落内置价并退避重试（30s → 2min → 8min）
- 时段进度环：绿（空闲）/红（高峰）动态圆环，按当前时段剩余时间收缩，悬停显示倍率与剩余时长
- 交互：可拖拽、▾ 收起为一行摘要、▸ 展开全详情、10s 轮询
- 包名：dsh-deepseek-stats（语义化命名，路由 `/plugins/deepseek-stats/*`）
