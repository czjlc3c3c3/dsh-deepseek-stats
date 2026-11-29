// dsh-deepseek-stats — host half: official DeepSeek balance + today usage +
// peak/valley CNY costing with official-price auto sync (every 6h).
//
// Serves same-origin JSON:
//   GET /plugins/deepseek-stats/state    — full snapshot (15s balance cache)
//   GET /plugins/deepseek-stats/refresh  — force balance refresh (2s cooldown)
//
// Costs: (inputMiss + cacheWrite) × miss + cacheRead × hit + output × out,
// per 1M tokens, × window factor (peak = official factor, default 2).
// Peak windows: Beijing Mon–Fri 09:00-12:00 / 14:00-18:00; else idle ×1.

import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

// 供官方账号通道作为 x-client-version 使用（就是本插件自身版本，随 package.json 走）
const PLUGIN_VERSION = (() => {
  try { return JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version || '0.0.0' } catch { return '0.0.0' }
})()

const NAME = 'deepseek-stats'
const BALANCE_URL = 'https://api.deepseek.com/user/balance'
const PRICING_URL = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'
const SYNC_INTERVAL_MS = 6 * 3600000
const BJ_OFFSET = 8 * 3600000
const DAY_MS = 86400000

// Builtin fallback prices (CNY per 1M tokens, idle; peak = ×factor)
// 2026-09-10 官方页：deepseek-flash（DeepSeek-V4.1-Flash）0.02 / 1 / 4；
// deepseek-v4-pro（DeepSeek-V4-Pro-0813）0.15 / 4.5 / 13.5
const BUILTIN_PRICES = {
  'deepseek-flash': { hit: 0.02, miss: 1, out: 4 },
  'deepseek-v4-pro': { hit: 0.15, miss: 4.5, out: 13.5 },
}
// 旧名/实验名 → 现行官方模型名。官方说明：旧名 deepseek-v4-flash、
// deepseek-v4-flash-vision-exp 仍可调用，但已由 V4.1 Flash 提供服务并按其价格计费；
// 实验模型名 deepseek-v4.1-flash-expires-on-0910 已转正为 deepseek-flash。
const PRICE_ALIASES = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
  'deepseek-v4.1-flash-expires-on-0910': 'deepseek-flash',
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-v4-pro',
  'deepseek-v3': 'deepseek-v4-pro',
}

// 中国法定节假日（内置兜底，2026 全年；来源 holiday-cn，口径=国务院公告）。
// 官方峰谷规则（2026-09 官方页脚注）：北京时间周一至周五「不含中国法定节假日」
// 09:00-12:00 / 14:00-18:00 为高峰；其余时段（含周末与法定节假日全天）为空闲。
// 调休上班日都落在周末 → 按周末规则仍为空闲，故 work 仅作界面展示，不参与计价。
const BUILTIN_HOLIDAYS = {
  2026: {
    '元旦': ['2026-01-01', '2026-01-02', '2026-01-03'],
    '春节': ['2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23'],
    '清明节': ['2026-04-04', '2026-04-05', '2026-04-06'],
    '劳动节': ['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05'],
    '端午节': ['2026-06-19', '2026-06-20', '2026-06-21'],
    '中秋节': ['2026-09-25', '2026-09-26', '2026-09-27'],
    '国庆节': ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07'],
    work: ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10'],
  },
}
const HOLIDAY_SYNC_INTERVAL_MS = 24 * 3600000
// 启动回填的会话上限（仅在 mtime 预筛不可用时的全量兜底路径生效）
const BACKFILL_MAX_SESSIONS = 500
// 节假日表同步源（按序尝试）：holiday-cn 是社区维护的国务院公告镜像，含法定节假日与调休上班日
const HOLIDAY_URLS = [
  (y) => 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/' + y + '.json',
  (y) => 'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/' + y + '.json',
]

export const inject = ['webServer']

export function apply(ctx) {
  // 初始价表直接从内置表派生，避免新增模型时漏登记
  let activePrices = {}
  for (const key of Object.keys(BUILTIN_PRICES)) activePrices[key] = { ...BUILTIN_PRICES[key] }
  let priceState = { source: 'builtin', at: 0, factor: 2, error: null }

  // ---- 法定节假日表（决定高峰/空闲；内置兜底 + 每日同步） ----
  let holidayOff = new Map()   // 'YYYY-MM-DD' -> 节假日名（全天空闲）
  let holidayWork = new Set()  // 'YYYY-MM-DD' 调休上班日（均落周末，仍按空闲；仅界面展示）
  let holidayState = { source: 'builtin', at: 0, error: null, years: [], count: 0 }
  for (const table of Object.values(BUILTIN_HOLIDAYS)) {
    for (const [name, dates] of Object.entries(table)) {
      if (name === 'work') { for (const d of dates) holidayWork.add(d); continue }
      for (const d of dates) holidayOff.set(d, name)
    }
  }
  holidayState = { source: 'builtin', at: Date.now(), error: null, years: Object.keys(BUILTIN_HOLIDAYS).map(Number), count: holidayOff.size }

  async function syncHolidays() {
    const year = bjParts(Date.now()).y
    const years = [year, year + 1]
    const off = new Map(holidayOff)
    const work = new Set(holidayWork)
    const okYears = []
    let lastErr = null
    for (const y of years) {
      let data = null
      for (const mk of HOLIDAY_URLS) {
        try {
          const res = await fetch(mk(y), { signal: AbortSignal.timeout(15000) })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const json = await res.json()
          if (!json || !Array.isArray(json.days)) throw new Error('结构不符')
          data = json
          break
        } catch (e) { lastErr = String((e && e.message) || e) }
      }
      if (!data) continue
      okYears.push(y)
      for (const day of data.days) {
        if (!day || typeof day.date !== 'string') continue
        if (day.isOffDay) off.set(day.date, day.name || '节假日')
        else work.add(day.date)
      }
    }
    if (okYears.length > 0) {
      holidayOff = off
      holidayWork = work
      holidayState = { source: 'sync', at: Date.now(), error: null, years: okYears, count: off.size }
      console.log('[deepseek-stats] 节假日表同步成功：' + okYears.join('/') + '，法定休假日 ' + off.size + ' 天')
    } else {
      holidayState = { source: 'builtin', at: Date.now(), error: lastErr || '同步失败', years: Object.keys(BUILTIN_HOLIDAYS).map(Number), count: holidayOff.size }
      console.error('[deepseek-stats] 节假日表同步失败（使用内置表）: ' + holidayState.error)
    }
  }

  function holidayNameAt(ms) { return holidayOff.get(dayKey(ms)) || null }

  // ---- Beijing time helpers ----
  function pad2(n) { return String(n).padStart(2, '0') }
  function bjParts(ms) {
    const d = new Date(ms + BJ_OFFSET)
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay(), h: d.getUTCHours(), m: d.getUTCMinutes() }
  }
  function dayKey(ms) { const p = bjParts(ms); return p.y + '-' + pad2(p.mo) + '-' + pad2(p.d) }
  function factorAt(ms) {
    const p = bjParts(ms)
    if (p.dow < 1 || p.dow > 5) return 1
    if (holidayOff.has(dayKey(ms))) return 1   // 中国法定节假日：全天按空闲计费
    const t = p.h * 60 + p.m
    if ((t >= 540 && t < 720) || (t >= 840 && t < 1080)) return priceState.factor || 1
    return 1
  }
  const WEEK_NAMES = ['日', '一', '二', '三', '四', '五', '六']
  function windowInfo(ms) {
    const isPeak = factorAt(ms) === (priceState.factor || 2)
    const key = dayKey(ms)
    const p0 = bjParts(ms)
    const offName = holidayOff.get(key) || null
    const dayType = offName ? 'holiday' : (p0.dow === 0 || p0.dow === 6 ? (holidayWork.has(key) ? 'makeup' : 'weekend') : 'workday')
    let lead = null
    let next = null
    for (let d = -14; d <= 14; d++) {
      for (const edge of [540, 720, 840, 1080]) {
        const dayStartShift = Math.floor((ms + BJ_OFFSET) / DAY_MS) * DAY_MS + d * DAY_MS
        const candMs = dayStartShift + edge * 60000 - BJ_OFFSET
        const p = bjParts(candMs)
        if (p.dow < 1 || p.dow > 5) continue
        if (holidayOff.has(dayKey(candMs))) continue   // 节假日内没有高峰边界
        if (candMs <= ms) { if (lead === null || candMs > lead.ms) lead = { ms: candMs, p: p } }
        else if (next === null || candMs < next.ms) next = { ms: candMs, p: p }
      }
    }
    const startAt = lead ? lead.ms : null
    const endAt = next ? next.ms : null
    let nextLabel = null
    if (next) {
      const nowP = bjParts(ms)
      const isToday = next.p.y === nowP.y && next.p.mo === nowP.mo && next.p.d === nowP.d
      nextLabel = (isToday ? '' : '周' + WEEK_NAMES[next.p.dow] + ' ') + pad2(next.p.h) + ':' + pad2(next.p.m)
    }
    return { isPeak: isPeak, factor: isPeak ? (priceState.factor || 2) : 1, startAt: startAt, endAt: endAt, nextLabel: nextLabel, nextAt: endAt, msUntil: endAt === null ? null : Math.max(0, endAt - ms), dayType: dayType, holidayName: offName }
  }

  // ---- pricing ----
  function priceOf(model) {
    let m = String(model || '').toLowerCase().trim()
    if (PRICE_ALIASES[m]) m = PRICE_ALIASES[m]
    if (activePrices[m]) return activePrices[m]
    if (m.indexOf('pro') >= 0) return activePrices['deepseek-v4-pro'] || null
    // 宽松兜底：flash 系列（含旧名 v4-flash、v4.1-flash-*、实验/新变体）按 flash 计价
    if (m.indexOf('flash') >= 0) return activePrices['deepseek-flash'] || null
    return null
  }
  function costCny(model, inMiss, inHit, inWrite, out, factor) {
    const p = priceOf(model)
    if (!p) return null
    return ((inMiss + inWrite) * p.miss + inHit * p.hit + out * p.out) / 1e6 * factor
  }

  // ---- official price sync: at startup + every 6h; fall back to builtin ----
  function parsePricingHtml(html) {
    const text = String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&#x27;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
    function nums(seg) {
      return (seg.match(/\d+(?:\.\d+)?/g) || []).map(Number)
    }
    function block(from, to) {
      const s = text.indexOf(from)
      if (s < 0) return null
      const t = to ? text.indexOf(to, s + from.length) : text.length
      if (to && t < 0) return null
      const seg = text.slice(s + from.length, t)
      const pos = seg.indexOf('高峰时段')
      if (pos < 0) return null
      return { idle: nums(seg.slice(0, pos)), peak: nums(seg.slice(pos)) }
    }
    const hit = block('缓存命中', '缓存未命中')
    const miss = block('缓存未命中', '百万tokens输出')
    const out = block('百万tokens输出', '并发限制')
    if (!hit || !miss || !out) return null
    // 列名取自官方表头「模型 <id> (n) <id> (n) … BASE URL」，列序即价格列序。
    // 官方 2026-09-10 起为 2 列（deepseek-flash / deepseek-v4-pro），此前为 3 列：
    // 这里不再硬编码列数，官方增删模型都能跟着走。
    const at = text.indexOf('BASE URL')
    const head = at > 0 ? text.slice(Math.max(0, at - 200), at) : ''
    const columns = []
    for (const name of (head.match(/deepseek[0-9a-z.\-]*/gi) || [])) {
      const id = name.toLowerCase()
      if (columns.indexOf(id) < 0) columns.push(id)
    }
    const width = Math.min(hit.idle.length, hit.peak.length, miss.idle.length, miss.peak.length, out.idle.length, out.peak.length)
    // 表头模型数必须与价格列数一致，否则宁可保守回退内置价，也不猜列名
    if (width < 1 || columns.length !== width) return null
    const tables = {}
    for (let i = 0; i < width; i++) {
      const row = { hit: hit.idle[i], miss: miss.idle[i], out: out.idle[i] }
      for (const v of [row.hit, row.miss, row.out, hit.peak[i], miss.peak[i], out.peak[i]]) {
        if (!(v > 0) || !isFinite(v)) return null
      }
      tables[columns[i]] = row
    }
    const f = miss.peak[0] / miss.idle[0]
    if (!(f > 1.1)) return null
    return { tables: tables, factor: Math.round(f * 100) / 100 }
  }

  async function syncPrices() {
    try {
      const res = await fetch(PRICING_URL, { signal: AbortSignal.timeout(20000) })
      if (!res.ok) throw new Error('官方页 HTTP ' + res.status)
      const html = await res.text()
      const parsed = parsePricingHtml(html)
      if (!parsed) throw new Error('价目解析失败（页面结构可能已变化）')
      const official = parsed.tables
      // 内置表打底：官方页未列出的（旧名/实验模型）继续用内置价，不被整体覆盖丢掉
      const merged = {}
      for (const key of Object.keys(BUILTIN_PRICES)) merged[key] = official[key] ? { ...official[key] } : { ...BUILTIN_PRICES[key] }
      for (const key of Object.keys(official)) if (!merged[key]) merged[key] = { ...official[key] }
      activePrices = merged
      priceState = { source: 'official', at: Date.now(), factor: parsed.factor, error: null }
      console.log('[deepseek-stats] 官方价目同步成功：高峰 ×' + parsed.factor + '，模型 ' + Object.keys(official).join(' / '))
    } catch (e) {
      priceState = { source: 'builtin', at: Date.now(), factor: priceState.factor || 2, error: String((e && e.message) || e) }
      console.error('[deepseek-stats] 官方价目同步失败（使用内置价目）: ' + priceState.error)
    }
  }
  syncPrices()
  const priceSyncTimer = setInterval(syncPrices, SYNC_INTERVAL_MS)
  // 节假日表：启动同步一次 + 每 24h 刷新（失败保留内置表；次年安排公布后自动补上）
  syncHolidays()
  const holidaySyncTimer = setInterval(syncHolidays, HOLIDAY_SYNC_INTERVAL_MS)
  const retryTimers = new Set()
  // 启动后前几次失败多为网络未就绪的瞬时故障：30s → 2min → 8min 退避重试，成功后停止
  function schedulePriceRetry(delay) {
    if (delay > 600000) return
    const id = setTimeout(() => {
      retryTimers.delete(id)
      if (priceState.source !== 'official') {
        syncPrices()
        schedulePriceRetry(delay * 4)
      }
    }, delay)
    retryTimers.add(id)
  }
  schedulePriceRetry(30000)
  ctx.effect(() => () => {
    clearInterval(priceSyncTimer)
    clearInterval(holidaySyncTimer)
    for (const id of retryTimers) clearTimeout(id)
    retryTimers.clear()
  })

  // ---- today usage (local fold, Beijing midnight rollover) ----
  // Search / Fetch 计费：官方价格页「各 5 元 / 1000 次成功请求」= 固定单价、不乘峰谷。
  // 只有 provider 是独立 API（deepseek-search-api / deepseek-fetch-api）时才计费；
  // 默认组合（deepseek-official 服务端工具 + http 本地抓取）目前免费，2026-11-01 起服务端工具才收费。
  const WEB_PRICE_PER_1000_CNY = 5
  const WEB_UNIT_CNY = WEB_PRICE_PER_1000_CNY / 1000
  // 语音计费（2026-11 官方价格页）：TTS 3 元/万字符、ASR 0.78 元/小时；均有限时 5 折，
  // 这里用折后价（实际扣费）：TTS 1.5、ASR 0.39。只对 DeepSeek 云 provider 计费，本地推理不计。
  const TTS_CNY_PER_10K_CHARS = 1.5
  const ASR_CNY_PER_HOUR = 0.39
  const TTS_PROVIDER_ID = 'deepseek-tts'
  const ASR_PROVIDER_ID = 'deepseek-asr'
  const SEARCH_API_PROVIDER_ID = 'deepseek-search-api'
  const FETCH_API_PROVIDER_ID = 'deepseek-fetch-api'
  // 计费规则（2026-10-19 由 C 的控制台证据修正）：
  // ① 独立 Search/Fetch API（deepseek-search-api / deepseek-fetch-api）——价格表即现价，**立即按次计费**；
  // ② 服务端工具路径（deepseek-official）——官方写明"目前未计费，2026-11-01 00:00（北京）起按次收费"，
  //    而且该路径的次数被适配器丢弃（DSH 拿不到），故本插件对它只计数、不估算费用；
  // ③ 本地抓取（http）——不计费。
  const SERVER_TOOL_BILLING_START_MS = Date.UTC(2026, 10, 1) - BJ_OFFSET
  const pendingWebCalls = new Map()   // callId -> {name, n}：把 tool/call 与 tool/result 配对
  function emptyWeb() {
    return { search: { queries: 0, ok: 0, empty: 0, error: 0 }, fetch: { calls: 0, ok: 0, error: 0 } }
  }
  // 语音：总用量 + 计费用量（本地 provider 只计用量、不计费）
  function emptyVoice() {
    return { tts: { chars: 0, calls: 0, paidChars: 0 }, asr: { seconds: 0, calls: 0, paidSeconds: 0 } }
  }
  let anchor = { day: null, models: {}, lastModel: null, unknownCount: 0, peakTokens: 0, idleTokens: 0, count: 0, web: emptyWeb(), voice: emptyVoice() }
  function rollDay(ms) {
    const key = dayKey(ms)
    if (anchor.day !== key) {
      anchor = { day: key, models: {}, lastModel: null, unknownCount: 0, peakTokens: 0, idleTokens: 0, count: 0, web: emptyWeb(), voice: emptyVoice() }
      pendingWebCalls.clear()
    }
  }
  rollDay(Date.now())

  function foldUsage(ev, ts) {
    const data = ev.data || {}
    const usage = data.usage
    const source = data.message && data.message.source
    if (!usage || !source) return
    rollDay(ts)
    const model = source.model || source.provider || 'unknown'
    const inMiss = usage.inputTokens || 0
    const inHit = usage.cacheReadTokens || 0
    const inWrite = usage.cacheWriteTokens || 0
    const out = usage.outputTokens || 0
    const t = inMiss + inHit + inWrite + out
    let rec = anchor.models[model]
    if (!rec) rec = anchor.models[model] = { inMiss: 0, inHit: 0, inWrite: 0, out: 0, reasoning: 0, costCny: 0, priced: true, count: 0 }
    rec.inMiss += inMiss
    rec.inHit += inHit
    rec.inWrite += inWrite
    rec.out += out
    rec.reasoning += usage.reasoningTokens || 0
    rec.count += 1
    const cost = costCny(model, inMiss, inHit, inWrite, out, factorAt(ts))
    rec.costCny += cost || 0
    if (cost === null) { rec.priced = false; anchor.unknownCount += 1 }
    if (factorAt(ts) === (priceState.factor || 2)) anchor.peakTokens += t; else anchor.idleTokens += t
    anchor.count += 1
    anchor.lastModel = model
  }

  // best-effort backfill of today's already-persisted usage events
  const startMs = Date.now()
  const startDay = dayKey(startMs)
  const startDayStartMs = (() => { const p = bjParts(startMs); return Date.UTC(p.y, p.mo - 1, p.d) - BJ_OFFSET })()
  let backfillState = { at: 0, mode: 'none', sessions: 0, candidates: 0, scanned: 0, events: 0 }

  // 会话日志根目录：优先问持久化服务，其次 dshHomePath('sessions')，最后按 DSH_HOME 约定
  function sessionsRoot() {
    const persistence = ctx.get('sessionPersistence')
    if (persistence && typeof persistence.root === 'string' && persistence.root) return persistence.root
    const homePath = ctx.get('dshHomePath')
    if (typeof homePath === 'function') { try { return homePath('sessions') } catch { /* 落到约定路径 */ } }
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    return join(home, 'sessions')
  }

  // 今日被写过的会话目录名（= 会话 id）。失败返回 null，调用方退回全量。
  // 返回 { ids, recognized }：ids = 今日被写过的会话目录名；recognized = 确实读到了会话日志布局
  // （与"今天有没有写过"无关）——用它区分「布局不可识别→全量兜底」与「今日无人写日志→无事可做」
  function activeSessionDirs(root, dayStartMs) {
    const ids = new Set()
    let sawLog = false
    const walk = (dir, depth) => {
      if (depth > 3) return
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        const p = join(dir, e.name)
        if (e.isDirectory()) { walk(p, depth + 1); continue }
        if (!/^session(\.v\d+)?\.jsonl\.zstd$/.test(e.name)) continue
        sawLog = true
        let st
        try { st = statSync(p) } catch { continue }
        if (st.mtimeMs >= dayStartMs) ids.add(basename(dir))
      }
    }
    try { walk(root, 0) } catch { return null }
    return { ids: ids, recognized: sawLog }
  }

  function backfillToday() {
    const sessionQuery = ctx.get('sessionQuery')
    if (!sessionQuery) return
    backfillState = { at: Date.now(), mode: 'none', sessions: 0, candidates: 0, scanned: 0, events: 0 }
    Promise.resolve()
      .then(() => sessionQuery.listSessions())
      .then((all) => {
        const headers = (all || []).filter((s) => s && s.header && s.header.id)
        const normalize = (v) => String(v).replace(/^session-/, '')
        const byId = new Map(headers.map((s) => [s.header.id, s.header.id]))
        const byNorm = new Map(headers.map((s) => [normalize(s.header.id), s.header.id]))
        let mode = 'all'
        let ids = []
        let skippedEmpty = false
        const probe = activeSessionDirs(sessionsRoot(), startDayStartMs)
        if (probe && probe.recognized) {
          // 布局已识别：只回填今天被写过的会话；若今天一个日志都没写过，说明今天不可能有已落库
          // 事件 → 直接跳过（避免退化成把几百个会话全部重放校验一遍）
          mode = 'mtime'
          for (const dir of probe.ids) {
            const hit = byId.get(dir) || byNorm.get(normalize(dir))
            if (hit) ids.push(hit)
          }
          if (ids.length === 0) skippedEmpty = true
        } else {
          // 布局不可识别（或根目录读不到）：保守全量兜底
          mode = 'all'
          ids = headers.map((s) => s.header.id)
        }
        if (ids.length > BACKFILL_MAX_SESSIONS) ids = ids.slice(0, BACKFILL_MAX_SESSIONS)
        backfillState = { at: Date.now(), mode: mode, sessions: headers.length, candidates: ids.length, scanned: 0, events: 0, skippedEmpty: skippedEmpty }
        if (skippedEmpty) return []
        return Promise.all(ids.map((id) => sessionQuery.readSession(id).catch(() => null)))
      })
      .then((snaps) => {
        let folded = 0
        let scanned = 0
        for (const snap of snaps || []) {
          if (!snap || !snap.events) continue
          scanned++
          for (const ev of snap.events) {
            if (!ev) continue
            if (ev.time >= startMs) continue
            if (dayKey(ev.time) !== startDay) continue
            if (ev.type === 'assistant/message') { foldUsage(ev, ev.time); folded++; continue }
            if (ev.type === 'tool/call') { if (foldToolCall(ev, ev.time)) folded++; continue }
            if (ev.type === 'tool/result') { if (foldToolResult(ev, ev.time)) folded++ }
          }
        }
        backfillState.scanned = scanned
        backfillState.events = folded
        const how = backfillState.mode === 'mtime'
          ? (backfillState.skippedEmpty ? '今日无会话日志写入，跳过全量扫描' : '按今日活跃会话')
          : '全量兜底（未识别会话存储布局）'
        console.log('[deepseek-stats] 回填今日用量：' + how + '，候选 ' + backfillState.candidates + '/' + backfillState.sessions + ' 个，成功 ' + scanned + '，折叠 ' + folded + ' 条')
      })
      .catch((e) => console.error('[deepseek-stats] 回填失败（忽略）: ' + String((e && e.message) || e)))
  }
  backfillToday()
  // ---- Search / Fetch 计费折叠 ----
  // 当前生效的 web provider（独立 Search/Fetch API 才按次计费）。配置在后，环境变量垫底。
  function webProviders() {
    let search = null
    let fetch = null
    try {
      const web = ctx.get('web')
      const cfg = web && web.config
      if (cfg && cfg.searchProvider && typeof cfg.searchProvider.get === 'function') search = cfg.searchProvider.get()
      if (cfg && cfg.fetchProvider && typeof cfg.fetchProvider.get === 'function') fetch = cfg.fetchProvider.get()
    } catch { /* 服务未挂载或内部结构变化：退回环境变量 */ }
    if (!search) search = process.env.DSH_WEB_SEARCH_PROVIDER || null
    if (!fetch) fetch = process.env.DSH_WEB_FETCH_PROVIDER || null
    return { search: search, fetch: fetch }
  }

  // tool/call：web_search 按 queries 条数记请求数（每条查询=一次 HTTP=一次计费候选）；web_fetch 一条 URL=一次
  function foldToolCall(ev, ts) {
    const d = ev.data || {}
    if (d.name !== 'web_search' && d.name !== 'web_fetch') return false
    rollDay(ts)
    let n = 1
    if (d.name === 'web_search') {
      let args = null
      try { args = JSON.parse(d.arguments || '{}') } catch { args = null }
      n = args && Array.isArray(args.queries) ? args.queries.length : 1
      if (n < 1) n = 1
      anchor.web.search.queries += n
    } else {
      anchor.web.fetch.calls += 1
    }
    if (d.callId) {
      pendingWebCalls.set(d.callId, { name: d.name, n: n })
      if (pendingWebCalls.size > 2000) { pendingWebCalls.delete(pendingWebCalls.keys().next().value) }
    }
    return true
  }

  // tool/result：data.error 存在=失败（不计费）；成功但无结果时工具输出固定为 "No results found."（官方规则也不计费）
  function foldToolResult(ev, ts) {
    const d = ev.data || {}
    const id = (d.message && d.message.toolCallId) || d.toolCallId || (d.message && d.message.source && d.message.source.callId)
    if (!id) return false
    const pending = pendingWebCalls.get(id)
    if (!pending) return false
    pendingWebCalls.delete(id)
    rollDay(ts)
    const failed = d.error !== undefined
    const text = ((d.message && d.message.content) || []).map((c) => (c && typeof c.text === 'string' ? c.text : '')).join(' ')
    if (pending.name === 'web_search') {
      if (failed) anchor.web.search.error += pending.n
      else if (/No results found\./.test(text)) anchor.web.search.empty += pending.n
      else anchor.web.search.ok += pending.n
    } else {
      if (failed) anchor.web.fetch.error += 1
      else anchor.web.fetch.ok += 1
    }
    return true
  }

  function webCostSummary() {
    const providers = webProviders()
    const searchBillable = providers.search === SEARCH_API_PROVIDER_ID
    const fetchBillable = providers.fetch === FETCH_API_PROVIDER_ID
    const searchAuto = providers.search == null
    const searchServerTool = providers.search === 'deepseek-official' || searchAuto
    const searchCost = searchBillable ? anchor.web.search.ok * WEB_UNIT_CNY : 0
    const fetchCost = fetchBillable ? anchor.web.fetch.ok * WEB_UNIT_CNY : 0
    return {
      active: searchBillable || fetchBillable,
      searchBillable: searchBillable,
      fetchBillable: fetchBillable,
      serverTool: searchServerTool,
      searchAuto: searchAuto,
      searchCost: searchCost,
      fetchCost: fetchCost,
      cost: searchCost + fetchCost,
      providers: providers,
      reason: (searchBillable || fetchBillable) ? 'paid-api' : (searchServerTool ? 'server-tool' : 'free-provider'),
    }
  }

  // ---- 语音计费（TTS / ASR）----
  // 这两条路径不写会话事件（readAloud 明写 append no Session event），只能包装宿主服务的方法来计数：
  //   textToSpeech.synthesize(spec) → spec.text 字符数（产出首个音频块才算一次成功请求）
  //   speechToText.transcribe(spec) → Transcript.audioSeconds（成功后计秒）
  // 只对 DeepSeek 云 provider 计费；本地 provider（如 sensevoice）只计用量、不计费。
  function recordTts(chars, providerId) {
    rollDay(Date.now())
    anchor.voice.tts.calls += 1
    anchor.voice.tts.chars += chars
    if (providerId === TTS_PROVIDER_ID) anchor.voice.tts.paidChars += chars
  }
  function recordAsr(seconds, providerId) {
    rollDay(Date.now())
    anchor.voice.asr.calls += 1
    anchor.voice.asr.seconds += seconds
    if (providerId === ASR_PROVIDER_ID) anchor.voice.asr.paidSeconds += seconds
  }
  function voiceCostSummary() {
    const ttsCost = (anchor.voice.tts.paidChars / 10000) * TTS_CNY_PER_10K_CHARS
    const asrCost = (anchor.voice.asr.paidSeconds / 3600) * ASR_CNY_PER_HOUR
    return { ttsCost: ttsCost, asrCost: asrCost, cost: ttsCost + asrCost }
  }
  function wrapTts(tts) {
    if (!tts || typeof tts.synthesize !== 'function') return false
    const orig = tts.synthesize
    if (orig && orig.__dsbalWrapped) return true
    const wrapper = function (spec) {
      const providerId = spec && spec.provider && spec.provider.info ? String(spec.provider.info.id) : ''
      const chars = spec && typeof spec.text === 'string' ? spec.text.length : 0
      const iterable = orig.apply(this, arguments)
      return (async function* () {
        let counted = false
        for await (const chunk of iterable) {
          if (!counted) { counted = true; recordTts(chars, providerId) }
          yield chunk
        }
      })()
    }
    try {
      wrapper.__dsbalWrapped = true
      Object.defineProperty(tts, 'synthesize', { value: wrapper, configurable: true, writable: true })
      return true
    } catch { return false }
  }
  function wrapAsr(stt) {
    if (!stt || typeof stt.transcribe !== 'function') return false
    const orig = stt.transcribe
    if (orig && orig.__dsbalWrapped) return true
    const wrapper = function (spec) {
      const providerId = spec && spec.provider && spec.provider.info ? String(spec.provider.info.id) : ''
      return Promise.resolve(orig.apply(this, arguments)).then((t) => {
        const secs = t && typeof t.audioSeconds === 'number' && Number.isFinite(t.audioSeconds) ? Math.max(0, t.audioSeconds) : 0
        recordAsr(secs, providerId)
        return t
      })
    }
    try {
      wrapper.__dsbalWrapped = true
      Object.defineProperty(stt, 'transcribe', { value: wrapper, configurable: true, writable: true })
      return true
    } catch { return false }
  }
  function ensureVoiceWrappers() {
    try { wrapTts(ctx.get('textToSpeech')) } catch { /* 服务未挂载 */ }
    try { wrapAsr(ctx.get('speechToText')) } catch { /* 服务未挂载 */ }
  }
  ensureVoiceWrappers()
  // 服务可能晚于本插件挂载或被重载（配置变更/插件更新）→ 补包装：立即 + 2s/10s + 每 30s + 配置热重载（幂等）
  ctx.effect(() => {
    const t1 = setTimeout(ensureVoiceWrappers, 2000)
    const t2 = setTimeout(ensureVoiceWrappers, 10000)
    const timer = setInterval(ensureVoiceWrappers, 30000)
    const off = ctx.on('app-boot/config-reload', () => ensureVoiceWrappers())
    return () => { off(); clearTimeout(t1); clearTimeout(t2); clearInterval(timer) }
  })

  ctx.on('session/event', (session, ev) => {
    if (!ev) return
    const ts = ev.time || Date.now()
    if (ev.type === 'assistant/message') { foldUsage(ev, ts); return }
    if (ev.type === 'tool/call') { foldToolCall(ev, ts); return }
    if (ev.type === 'tool/result') { foldToolResult(ev, ts) }
  })

  // ---- balance：两条通道 ----
  // ① API Key（Web/自建部署）：credentials.resolve('DEEPSEEK_API_KEY') → api.deepseek.com/user/balance
  // ② 官方账号（桌面端/平台登录）：ctx.deepseekAccount.getBalance(client) → value=充值余额、bonusWallets=赠金余额
  let balanceState = null
  let balanceAt = 0
  let balanceError = null
  let keyState = { ok: false, source: null, mode: null }
  let balanceBusy = null
  let lastForceRefresh = 0
  // 诊断：桌面端「登录了却报未登录」这类问题靠它定位（随 /state 暴露、失败时写日志）
  let balanceDiag = { keyPresent: null, accountVisible: null, accountState: null, accountError: null, accountCredential: null, checkedAt: 0 }

  // 官方 UI 传给账号服务的 x-client-version 是「运行版本」（如 0.2.0-rc.1），不是插件版本；
  // 这里优先取 profileContext.installAnchor 下 dsh 包的版本，取不到才退回插件版本。
  let cachedRuntimeVersion = null
  function runtimeVersion() {
    if (cachedRuntimeVersion) return cachedRuntimeVersion
    const anchor = (() => { try { return ctx.get('profileContext')?.installAnchor } catch { return undefined } })()
    if (typeof anchor === 'string' && anchor) {
      for (const p of [join(anchor, 'package.json'), join(anchor, '..', 'package.json')]) {
        try {
          const v = JSON.parse(readFileSync(p, 'utf8')).version
          if (typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v)) { cachedRuntimeVersion = v; return v }
        } catch { /* 试下一个 */ }
      }
    }
    cachedRuntimeVersion = PLUGIN_VERSION
    return cachedRuntimeVersion
  }

  function accountClientMeta() {
    return { version: runtimeVersion(), locale: 'zh_CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 }
  }

  async function balanceFromApiKey(resolved) {
    const res = await fetch(BALANCE_URL, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + resolved.value, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    })
    const text = await res.text()
    let json
    try { json = JSON.parse(text) } catch { throw new Error('余额响应解析失败 HTTP ' + res.status) }
    if (!res.ok || (json && json.error)) {
      throw new Error('HTTP ' + res.status + ' ' + String((json && json.error && (json.error.message || json.error.type)) || ''))
    }
    const infos = json && json.balance_infos
    let info = null
    for (const b of infos || []) { if (b.currency === 'CNY') { info = b; break } }
    if (!info && infos && infos[0]) info = infos[0]
    if (!info) throw new Error('余额响应缺少 balance_infos')
    keyState = { ok: true, source: resolved.source, mode: 'api-key' }
    return {
      currency: info.currency,
      total: Number(info.total_balance) || 0,
      granted: Number(info.granted_balance) || 0,
      topped: Number(info.topped_up_balance) || 0,
      at: Date.now(),
    }
  }

  async function balanceFromAccount() {
    const account = ctx.get('deepseekAccount')
    if (!account || typeof account.getBalance !== 'function') {
      balanceDiag.accountVisible = false
      return null
    }
    balanceDiag.accountVisible = true
    if (typeof account.getState === 'function') {
      const view = await account.getState().catch((e) => ({ error: String((e && e.message) || e) }))
      balanceDiag.accountState = view ? (view.status || ('error:' + (view.error || 'unknown'))) : null
      if (view && view.status === 'signed-out') {
        keyState = { ok: false, source: null, mode: 'account-signed-out' }
        throw new Error('官方账号未登录（桌面端请在设置里登录账号）')
      }
    } else {
      balanceDiag.accountState = 'no-getState'
    }
    const detail = await account.getBalance(accountClientMeta())
    if (!detail) {
      keyState = { ok: false, source: null, mode: 'account' }
      throw new Error('官方账号余额查询无结果（凭据缺失或已失效，请重新登录）')
    }
    if (detail.status === 'failed') {
      keyState = { ok: false, source: null, mode: 'account' }
      throw new Error('官方账号余额查询失败（平台返回 failed；见 /state 的 balanceDiag）')
    }
    const pick = (wallets) => {
      const list = wallets || []
      let w = null
      for (const x of list) { if (x && x.currency === 'CNY') { w = x; break } }
      if (!w && list[0]) w = list[0]
      return w ? { currency: w.currency, value: Number(w.balance) || 0 } : null
    }
    const topped = pick(detail.value)
    const granted = pick(detail.bonusWallets)
    if (!topped && !granted) throw new Error('官方账号余额为空响应')
    const toppedVal = topped ? topped.value : 0
    const grantedVal = granted ? granted.value : 0
    keyState = { ok: true, source: 'account', mode: 'account' }
    return {
      currency: (topped || granted).currency,
      total: toppedVal + grantedVal,   // 平台把充值余额与赠金余额分开返回，这里按合计展示
      granted: grantedVal,
      topped: toppedVal,
      at: Date.now(),
    }
  }

  async function fetchBalance(force) {
    if (!force && balanceState && Date.now() - balanceAt < 15000) return balanceState
    if (balanceBusy) return balanceBusy
    balanceBusy = (async () => {
      const credentials = ctx.get('credentials')
      balanceDiag = { keyPresent: null, accountVisible: null, accountState: null, accountError: null, accountCredential: null, checkedAt: Date.now() }
      let resolved = null
      try { resolved = credentials ? await credentials.resolve('DEEPSEEK_API_KEY') : null } catch { resolved = null }
      balanceDiag.keyPresent = !!resolved
      // 官方账号的登录凭据由账号平台写进 credentials（记录键含 deepseek-account-platform）；
      // 用它判断「宿主凭据库里到底有没有登录凭据」，区分"服务不可见"与"确实未登录"
      if (credentials && typeof credentials.listRecords === 'function') {
        try {
          const records = await credentials.listRecords()
          balanceDiag.accountCredential = Array.isArray(records)
            ? records.some((r) => String((r && r.key) || '').indexOf('deepseek-account-platform') >= 0)
            : null
        } catch { balanceDiag.accountCredential = null }
      }
      try {
        // ① 先走 API Key 通道（自建/Web 部署的常规路径）
        if (resolved) {
          const viaKey = await balanceFromApiKey(resolved)
          if (viaKey) { balanceState = viaKey; balanceAt = Date.now(); balanceError = null; return balanceState }
        }
        // ② 回落到官方账号通道（桌面端登录官方账号，无 API Key）
        const viaAccount = await balanceFromAccount()
        if (viaAccount) { balanceState = viaAccount; balanceAt = Date.now(); balanceError = null; return balanceState }
        keyState = { ok: false, source: null, mode: 'none' }
        throw new Error('两条余额通道都不可用：未找到 DEEPSEEK_API_KEY，且本部署未挂载官方账号服务（ctx.deepseekAccount）')
      } catch (e) {
        balanceDiag.clientVersion = accountClientMeta().version
        balanceDiag.accountError = String((e && e.message) || e)
        console.log('[deepseek-stats] 余额通道诊断: ' + JSON.stringify(balanceDiag))
        throw e
      }
    })().finally(() => { balanceBusy = null })
    return balanceBusy
  }

  function snapshot() {
    rollDay(Date.now())
    const rows = []
    let tokens = 0, cost = 0, count = 0, pricedAll = true
    for (const m of Object.keys(anchor.models)) {
      const r = anchor.models[m]
      const t = r.inMiss + r.inHit + r.inWrite + r.out
      tokens += t
      count += r.count
      if (!r.priced) pricedAll = false
      cost += r.costCny || 0
      rows.push({ model: m, tokens: t, inMiss: r.inMiss, inHit: r.inHit, inWrite: r.inWrite, output: r.out, reasoning: r.reasoning, costCny: r.priced ? r.costCny : null, count: r.count, priced: r.priced })
    }
    rows.sort((a, b) => b.tokens - a.tokens)
    const webSum = webCostSummary()
    const voiceSum = voiceCostSummary()
    return {
      day: anchor.day,
      rows,
      totals: {
        tokens,
        costCny: rows.length ? cost : null,
        count,
        pricedAll,
        webCostCny: webSum.cost,
        voiceCostCny: voiceSum.cost,
        costAllCny: (rows.length > 0 || webSum.cost > 0 || voiceSum.cost > 0) ? cost + webSum.cost + voiceSum.cost : null,
      },
      voice: {
        tts: { chars: anchor.voice.tts.chars, calls: anchor.voice.tts.calls, paidChars: anchor.voice.tts.paidChars, costCny: voiceSum.ttsCost },
        asr: { seconds: anchor.voice.asr.seconds, calls: anchor.voice.asr.calls, paidSeconds: anchor.voice.asr.paidSeconds, costCny: voiceSum.asrCost },
        unit: { ttsPer10kCny: TTS_CNY_PER_10K_CHARS, asrPerHourCny: ASR_CNY_PER_HOUR },
        costCny: voiceSum.cost,
      },
      websearch: {
        day: anchor.day,
        search: { queries: anchor.web.search.queries, ok: anchor.web.search.ok, empty: anchor.web.search.empty, error: anchor.web.search.error },
        fetch: { calls: anchor.web.fetch.calls, ok: anchor.web.fetch.ok, error: anchor.web.fetch.error },
        unitCny: WEB_UNIT_CNY,
        pricePer1000Cny: WEB_PRICE_PER_1000_CNY,
        providers: webSum.providers,
        billable: { search: webSum.searchBillable, fetch: webSum.fetchBillable },
        billingActive: webSum.active,
        billingStartAt: SERVER_TOOL_BILLING_START_MS,
        billingReason: webSum.reason,
        serverTool: webSum.serverTool,
        searchAuto: webSum.searchAuto,
        costCny: webSum.cost,
      },
      lastModel: anchor.lastModel,
      unknownCount: anchor.unknownCount,
      peakTokens: anchor.peakTokens,
      idleTokens: anchor.idleTokens,
      window: windowInfo(Date.now()),
      price: { source: priceState.source, at: priceState.at, factor: priceState.factor, error: priceState.error },
      holiday: { source: holidayState.source, at: holidayState.at, years: holidayState.years, count: holidayState.count, error: holidayState.error },
      backfill: { at: backfillState.at, mode: backfillState.mode, sessions: backfillState.sessions, candidates: backfillState.candidates, scanned: backfillState.scanned, events: backfillState.events, skippedEmpty: !!backfillState.skippedEmpty },
      keyState: { ok: keyState.ok, source: keyState.source, mode: keyState.mode },
      version: PLUGIN_VERSION,
      balanceDiag: balanceDiag,
      balance: balanceState ? { currency: balanceState.currency, total: balanceState.total, granted: balanceState.granted, topped: balanceState.topped, at: balanceState.at } : null,
      balanceError,
      gen: Date.now(),
    }
  }

  function writeJson(res, data) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }

  const stateRoute = ctx.webServer.register({
    kind: 'exact',
    path: '/plugins/deepseek-stats/state',
    handler: async (req, res) => {
      try {
        await fetchBalance(false)
      } catch (e) { balanceError = String((e && e.message) || e) }
      writeJson(res, snapshot())
    },
  })
  const refreshRoute = ctx.webServer.register({
    kind: 'exact',
    path: '/plugins/deepseek-stats/refresh',
    handler: async (req, res) => {
      const now = Date.now()
      if (now - lastForceRefresh >= 2000) {
        lastForceRefresh = now
        try { await fetchBalance(true) } catch (e) { balanceError = String((e && e.message) || e) }
      }
      writeJson(res, snapshot())
    },
  })
  ctx.effect(() => () => { stateRoute(); refreshRoute() })
}
