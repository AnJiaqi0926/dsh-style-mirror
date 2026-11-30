/**
 * 状态、素材库与提示词缓存。
 *
 * 开关、参考库路径、强度、场景锁定保存在 $DSH_HOME/plugin-data/dsh-style-mirror/state.json；
 * 参考库按子文件夹切成「场景风格集」，每个集单独统计文风；文本抽取结果按文件大小与
 * 修改时间缓存在同目录的 cache/ 下，重启后不必重新解析 PDF。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { extractFile, isSupported, makeDocument, findPdfToText } from './extract.js'
import { analyse, buildPrompt, buildRoutingBody, buildRoutingHeader, buildSceneHeader, INTENSITIES, summarise } from './style.js'
import { detectGenre, genreLabel, resolveScene } from './scene.js'
import { latestUserMessage, sessionIdOf } from './session.js'

const STATE_VERSION = 3
/** 抽取/分析算法有改动时+1，让文本缓存与统计缓存一起失效。 */
const ALGO_VERSION = 3
const MAX_SCAN_FILES = 4000
const MAX_FILES_PER_SET = 80
const MAX_TOTAL_FILES = 900
const MAX_SETS = 12
const MAX_DEPTH = 5
const SKIP_DIRECTORIES = new Set(['node_modules', '.git', '.svn', '.idea', '.vscode', '__pycache__', '$recycle.bin', 'system volume information'])

export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv
  return path.join(homedir(), '.dsh')
}

export function dataDir() {
  return path.join(dshHome(), 'plugin-data', 'dsh-style-mirror')
}

export function statePath() {
  return path.join(dataDir(), 'state.json')
}

export function cacheDir() {
  return path.join(dataDir(), 'cache')
}

function blankState() {
  return {
    version: STATE_VERSION,
    enabled: false,
    materialsDir: null,
    intensity: 'standard',
    scene: 'auto',
    sessions: {},
    updatedAt: null,
  }
}

function readSessions(value) {
  const out = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  let count = 0
  for (const [key, id] of Object.entries(value)) {
    if (count >= 60) break
    if (typeof key !== 'string' || !key || typeof id !== 'string' || !id.trim()) continue
    out[key] = id.trim()
    count += 1
  }
  return out
}

async function readState() {
  try {
    const raw = await readFile(statePath(), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return blankState()
    return {
      ...blankState(),
      enabled: parsed.enabled === true,
      materialsDir: typeof parsed.materialsDir === 'string' && parsed.materialsDir.trim() ? parsed.materialsDir.trim() : null,
      intensity: INTENSITIES.includes(parsed.intensity) ? parsed.intensity : 'standard',
      scene: typeof parsed.scene === 'string' && parsed.scene.trim() ? parsed.scene.trim() : 'auto',
      sessions: readSessions(parsed.sessions),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    }
  } catch {
    return blankState()
  }
}

async function writeState(state) {
  await mkdir(dataDir(), { recursive: true })
  const payload = { ...state, version: STATE_VERSION, updatedAt: new Date().toISOString() }
  await writeFile(statePath(), JSON.stringify(payload, null, 2), 'utf8')
  return payload
}

function messageOf(error) {
  return error && error.message ? error.message : String(error)
}

function hashKey(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 32)
}

/* ------------------------------------------------------------------ */
/* 目录扫描                                                            */
/* ------------------------------------------------------------------ */

async function collectFiles(dir) {
  const output = []
  const walk = async (current, depth) => {
    if (depth > MAX_DEPTH || output.length >= MAX_SCAN_FILES) return
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch (error) {
      throw new Error(`无法读取文件夹：${current}（${error && error.code ? error.code : String(error)}）`)
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    for (const entry of entries) {
      if (output.length >= MAX_SCAN_FILES) return
      if (entry.name.startsWith('.')) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name.toLowerCase())) continue
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (!isSupported(entry.name)) continue
      output.push({ abs: full, rel: path.relative(dir, full) })
    }
  }
  await walk(dir, 0)
  return output
}

function groupByDirectory(dir, files) {
  const groups = new Map()
  for (const file of files) {
    const dirRel = path.dirname(file.rel)
    const key = dirRel === '.' ? '.' : dirRel.split(path.sep).join('/')
    if (!groups.has(key)) groups.set(key, { id: key, files: [], dirRel })
    groups.get(key).files.push(file)
  }
  const list = [...groups.values()]
  for (const group of list) {
    group.files.sort((a, b) => a.rel.localeCompare(b.rel, 'zh'))
    if (group.files.length > MAX_FILES_PER_SET) group.files = sampleEvenly(group.files, MAX_FILES_PER_SET)
  }
  // 文件多的集优先，避免参考库里零散的小目录挤掉主场景
  list.sort((a, b) => b.files.length - a.files.length || a.id.localeCompare(b.id, 'zh'))
  const chosen = list.slice(0, MAX_SETS)
  // 总量兜底：每个集已经限额，这里只防止集多时整体太慢
  let total = 0
  for (const group of chosen) {
    const room = MAX_TOTAL_FILES - total
    if (room <= 0) {
      group.files = []
      continue
    }
    if (group.files.length > room) group.files = group.files.slice(0, room)
    total += group.files.length
  }
  return chosen.filter((group) => group.files.length > 0)
}

function setLabel(id) {
  if (id === '.') return '根目录素材'
  return id.split('/').join(' / ')
}

/* ------------------------------------------------------------------ */
/* 素材库                                                              */
/* ------------------------------------------------------------------ */

export class StyleStore {
  constructor(config = {}) {
    this.config = config && typeof config === 'object' ? config : {}
    this.state = blankState()
    this.signature = ''
    this.built = null
    this.building = null
    this.lastError = null
    this.builtErrors = []
    this.lastScene = null
    this.lastPrompt = ''
    this.lastPromptSessionId = ''
    this.lastSessionId = ''
    this.autoScenes = new Map()
    this.consumers = new Set()
  }

  get configDir() {
    const value = this.config.materialsDir
    return typeof value === 'string' && value.trim() ? value.trim() : null
  }

  get intensity() {
    return INTENSITIES.includes(this.state.intensity) ? this.state.intensity : 'standard'
  }

  get maxPromptChars() {
    const value = Number(this.config.maxPromptChars)
    return Number.isFinite(value) && value > 800 ? value : 7000
  }

  get pdfMaxPages() {
    const value = Number(this.config.pdfMaxPages)
    return Number.isFinite(value) && value > 0 ? Math.min(400, Math.round(value)) : 40
  }

  get pdfTool() {
    const value = this.config.pdfTool
    return typeof value === 'string' && value.trim() ? value.trim() : 'auto'
  }

  /** 当前生效的素材库文件夹：界面里选过的优先，其次 patch 里的默认值。 */
  get materialsDir() {
    return this.state.materialsDir || this.configDir || ''
  }

  async init() {
    this.state = await readState()
    if (!this.state.materialsDir && this.configDir) this.state.materialsDir = this.configDir
    if (this.config.enabledOnFirstUse === true && this.state.updatedAt === null) this.state.enabled = true
    await this.rebuild(false).catch(() => {})
  }

  subscribe(listener) {
    this.consumers.add(listener)
    return () => this.consumers.delete(listener)
  }

  notify() {
    for (const listener of this.consumers) {
      try {
        listener()
      } catch {
        /* 忽略 */
      }
    }
  }

  async setEnabled(enabled) {
    this.state.enabled = Boolean(enabled)
    if (this.state.enabled) await this.rebuild(false)
    else this.lastError = null
    await writeState(this.state)
    return this.snapshot()
  }

  async setMaterialsDir(dir) {
    const next = typeof dir === 'string' && dir.trim() ? dir.trim() : ''
    this.state.materialsDir = next
    this.state.scene = 'auto'
    this.state.sessions = {}
    await writeState(this.state)
    await this.rebuild(true)
    return this.snapshot()
  }

  async setIntensity(intensity) {
    if (INTENSITIES.includes(intensity)) this.state.intensity = intensity
    await writeState(this.state)
    await this.rebuild(true)
    return this.snapshot()
  }

  /** 某个会话的固定场景：界面里选过的只影响当前会话。 */
  pinFor(sessionId) {
    const sid = typeof sessionId === 'string' ? sessionId : ''
    if (sid && this.state.sessions && Object.prototype.hasOwnProperty.call(this.state.sessions, sid)) return this.state.sessions[sid]
    return this.state.scene || 'auto'
  }

  sceneMode(sessionId) {
    return this.pinFor(sessionId)
  }

  pruneSessions() {
    const keys = Object.keys(this.state.sessions || {})
    while (keys.length > 60) {
      const oldest = keys.shift()
      delete this.state.sessions[oldest]
    }
  }

  /**
   * mode: 'auto' 或某个风格集的 id。传 sessionId 时只影响该会话，
   * 不传时退回全局默认（保持旧行为）。
   */
  async setScene(mode, sessionId) {
    const value = typeof mode === 'string' ? mode.trim() : ''
    const next = value && value !== 'auto' && this.built && this.built.sets.some((set) => set.id === value) ? value : 'auto'
    const sid = (typeof sessionId === 'string' && sessionId.trim()) || this.lastSessionId || ''
    if (sid) {
      if (next === 'auto') delete this.state.sessions[sid]
      else this.state.sessions[sid] = next
      this.pruneSessions()
    } else {
      this.state.scene = next
    }
    await writeState(this.state)
    return this.snapshot(sid)
  }

  /* ---------------- 构建 ---------------- */

  async rebuild(force) {
    const dir = this.materialsDir
    if (!dir) {
      this.built = null
      this.signature = ''
      this.lastError = '尚未指定素材文件夹'
      return this.snapshot()
    }
    const now = Date.now()
    if (!force && this.built && now - (this.checkedAt || 0) < 3000) return this.snapshot()
    const signature = await this.computeSignature(dir)
    this.checkedAt = now
    if (!force && this.built && this.signature === signature && this.built.intensity === this.intensity) return this.snapshot()
    if (this.building) return this.building
    this.building = this.buildLibrary(dir, signature)
    try {
      return await this.building
    } finally {
      this.building = null
      this.notify()
    }
  }

  async buildLibrary(dir, signature) {
    try {
      const files = await collectFiles(dir)
      if (files.length === 0) {
        this.built = null
        this.signature = ''
        this.builtErrors = []
        this.lastError = `参考库里没有可用的文件（支持 .pdf/.docx/.doc/.wps/.txt/.md 等）：${dir}`
        return this.snapshot()
      }
      const groups = groupByDirectory(dir, files)
      const errors = []
      const sets = []
      for (const group of groups) {
        const documents = []
        const loaded = await mapLimit(group.files, 3, (file) => this.loadDocument(file.abs).then(
          (doc) => ({ doc, file }),
          (error) => ({ error, file }),
        ))
        for (const item of loaded) {
          if (item.error) {
            errors.push({ file: item.file.rel, message: messageOf(item.error) })
            continue
          }
          if (item.doc.paragraphs.length > 0) documents.push(item.doc)
          else errors.push({ file: item.file.rel, message: '未提取到文字（可能是扫描件、纯图片或空文件）' })
        }
        const chars = documents.reduce((sum, doc) => sum + doc.chars, 0)
        if (documents.length === 0) continue
        if (chars < 120) {
          errors.push({ file: group.id, message: `文字太少（${chars} 字），不足以统计文风` })
          continue
        }
        const metrics = analyse(documents)
        const sample = documents.slice(0, 3).map((doc) => doc.paragraphs.slice(0, 20).join('\n')).join('\n').slice(0, 12000)
        const genreInfo = detectGenre(sample, setLabel(group.id), metrics)
        sets.push({
          id: group.id,
          label: setLabel(group.id),
          pathLabel: group.id === '.' ? '' : group.id,
          genre: genreInfo.genre,
          genreConfidence: genreInfo.confidence,
          metrics,
          documents,
          files: documents.map((doc) => ({ name: doc.name, chars: doc.chars, paragraphs: doc.paragraphs.length })),
        })
      }

      if (sets.length === 0) {
        this.built = null
        this.signature = ''
        this.builtErrors = errors
        this.lastError = `参考库里没有可用的文字（支持 .pdf/.docx/.doc/.wps/.txt/.md 等）：${dir}`
        return this.snapshot()
      }

      sets.sort((a, b) => {
        if (a.id === '.') return 1
        if (b.id === '.') return -1
        return a.label.localeCompare(b.label, 'zh')
      })
      for (const set of sets) set.isDefault = set.id === '.'

      const others = sets.map((set) => ({
        id: set.id,
        label: set.label,
        genre: set.genre,
        metrics: {
          language: set.metrics.language,
          unit: set.metrics.unit,
          avgSentence: set.metrics.avgSentence,
          shortRatio: set.metrics.shortRatio,
          longRatio: set.metrics.longRatio,
        },
        excerpt: pickScenarioExcerpt(set.documents, set.metrics.language),
      }))

      for (const set of sets) {
        const result = buildPrompt(set.metrics, {
          intensity: this.intensity,
          maxPromptChars: Math.max(1600, this.maxPromptChars - 700),
          dirName: path.basename(dir) || '素材',
          documents: set.documents,
          set: { label: set.label, genre: set.genre },
          others: others.filter((item) => item.id !== set.id),
          scene: {},
        })
        set.body = result.body
        set.excerpts = result.excerpts
      }

      this.built = {
        root: dir,
        sets,
        routingBody: buildRoutingBody(others, { maxPromptChars: this.maxPromptChars }),
        routingEntries: others,
        errors,
        builtAt: new Date().toISOString(),
        signature,
        intensity: this.intensity,
        maxPromptChars: this.maxPromptChars,
      }
      this.builtErrors = errors
      this.signature = signature
      this.lastError = null
      this.lastPrompt = ''
      this.lastPromptSessionId = ''
      this.lastScene = null
      this.autoScenes.clear()
      return this.snapshot()
    } catch (error) {
      this.built = null
      this.signature = ''
      this.builtErrors = []
      this.lastError = messageOf(error)
      return this.snapshot()
    }
  }

  async computeSignature(dir) {
    try {
      const list = await collectFiles(dir)
      const parts = [dir, String(this.intensity), String(this.maxPromptChars), String(this.pdfMaxPages), this.pdfTool, String(ALGO_VERSION)]
      for (const file of list) {
        try {
          const info = await stat(file.abs)
          parts.push(`${file.rel}:${info.size}:${Math.floor(info.mtimeMs)}`)
        } catch {
          parts.push(`${file.rel}:?`)
        }
      }
      return parts.join('|')
    } catch {
      return 'missing:' + dir
    }
  }

  /** 读一份素材：先看缓存，未命中再抽取并写回缓存。 */
  async loadDocument(absolutePath) {
    let info = null
    try {
      info = await stat(absolutePath)
    } catch {
      /* 忽略 */
    }
    const stamp = info ? `${info.size}:${Math.floor(info.mtimeMs)}` : '?'
    const key = hashKey(`${absolutePath}|${stamp}|${this.pdfMaxPages}|${this.pdfTool}|${ALGO_VERSION}`)
    const cachedPath = path.join(cacheDir(), `${key}.txt`)
    try {
      const cached = await readFile(cachedPath, 'utf8')
      if (cached.trim()) return makeDocument(path.basename(absolutePath), cached)
    } catch {
      /* 未命中 */
    }
    const doc = await extractFile(absolutePath, { pdfMaxPages: this.pdfMaxPages, pdfTool: this.pdfTool })
    if (doc.paragraphs.length > 0 && doc.chars > 40) {
      try {
        await mkdir(cacheDir(), { recursive: true })
        await writeFile(cachedPath, doc.paragraphs.join('\n'), 'utf8')
      } catch {
        /* 缓存失败不影响主流程 */
      }
    }
    return doc
  }

  /* ---------------- 场景与提示词 ---------------- */

  activeSet(sessionId) {
    if (!this.built || this.built.sets.length === 0) return null
    const sets = this.built.sets
    const sid = typeof sessionId === 'string' ? sessionId : ''
    const pin = this.sceneMode(sid)
    if (pin !== 'auto') {
      const pinned = sets.find((set) => set.id === pin)
      if (pinned) return pinned
    }
    if (this.lastScene && (!sid || this.lastScene.sessionId === sid)) {
      const last = sets.find((set) => set.id === this.lastScene.id)
      if (last) return last
    }
    return sets[0]
  }

  resolveFor(message, sessionId) {
    if (!this.built) return null
    const scene = resolveScene(this.built.sets, message, this.pinFor(sessionId))
    const set = (scene.id ? this.built.sets.find((item) => item.id === scene.id) : null) || this.built.sets[0]
    return { scene, set }
  }

  /** 系统提示里真正注入的文字；关闭、未建好或出错时返回空串。 */
  currentPrompt(context) {
    if (!this.state.enabled) {
      this.lastPrompt = ''
      return ''
    }
    const built = this.built
    if (!built) {
      if (!this.building) this.rebuild(false).catch(() => {})
      return ''
    }
    if (built.root !== this.materialsDir) {
      this.rebuild(false).catch(() => {})
      return ''
    }
    const sessionId = sessionIdOf(context)
    this.lastSessionId = sessionId
    const message = latestUserMessage(context)
    const resolved = this.resolveFor(message.text, sessionId)
    if (!resolved) return ''
    let scene = resolved.scene
    let set = resolved.set
    // 本会话没有明显场景词时，沿用本会话上一次识别到的场景
    if (!scene.matched && scene.reasonCode === 'none' && sessionId) {
      const carried = this.autoScenes.get(sessionId)
      const picked = carried ? built.sets.find((item) => item.id === carried) : null
      if (picked) {
        set = picked
        scene = {
          ...scene,
          id: picked.id,
          label: picked.label,
          source: 'carry',
          confidence: 'low',
          matched: true,
          reason: '沿用本会话上次识别的场景',
        }
      }
    }
    if (scene.matched && scene.reasonCode !== 'single') this.autoScenes.set(sessionId, scene.id)
    this.lastScene = {
      id: scene.id,
      label: scene.label,
      source: scene.source,
      confidence: scene.confidence,
      reason: scene.reason,
      matched: scene.matched,
      sessionId,
      at: new Date().toISOString(),
      seq: message.seq,
      preview: String(message.text || '').replace(/\s+/g, ' ').slice(0, 80),
    }
    const dirName = path.basename(built.root) || '素材'
    let prompt
    if (!scene.matched) {
      // 没认出场景：只给对照表和 AI 腔清单，不拿错素材的统计与样例
      const header = buildRoutingHeader(built.routingEntries, { dirName, reason: scene.reason })
      prompt = this.fit(header, built.routingBody)
    } else {
      const header = buildSceneHeader(set.metrics, {
        dirName,
        set: { label: set.label, genre: set.genre },
        scene,
        othersCount: built.sets.length - 1,
      })
      prompt = this.fit(header, set.body)
    }
    this.lastPrompt = prompt
    this.lastPromptSessionId = sessionId
    return prompt
  }

  fit(header, body) {
    const max = this.maxPromptChars
    const total = header.length + 2 + body.length
    if (total <= max) return header + '\n\n' + body
    const remain = max - header.length - 60
    if (remain < 400) return (header + '\n\n' + body).slice(0, max) + '\n\n（文风文件已按长度上限截断）'
    return header + '\n\n' + body.slice(0, remain) + '\n\n（文风文件已按长度上限截断）'
  }

  snapshot(sessionId) {
    const built = this.built
    const sid = (typeof sessionId === 'string' && sessionId) || this.lastSessionId || ''
    const pdfTool = findPdfToText()
    const base = {
      enabled: this.state.enabled,
      materialsDir: this.materialsDir,
      defaultDir: this.configDir,
      intensity: this.intensity,
      scene: this.sceneMode(sid),
      sessionId: sid || null,
      error: this.lastError,
      statePath: statePath(),
      cacheDir: cacheDir(),
      pdf: {
        tool: pdfTool ? path.basename(String(pdfTool)) : null,
        maxPages: this.pdfMaxPages,
        mode: this.pdfTool,
      },
    }
    if (!built) {
      return {
        ...base,
        ready: false,
        scenes: [],
        files: [],
        errors: this.builtErrors || [],
        builtAt: null,
        summary: null,
        promptChars: 0,
        lastScene: this.lastScene && (!sid || this.lastScene.sessionId === sid) ? this.lastScene : null,
        activeSceneId: null,
      }
    }
    const active = this.activeSet(sid)
    return {
      ...base,
      ready: true,
      scenes: built.sets.map((set) => ({
        id: set.id,
        label: set.label,
        genre: set.genre,
        genreLabel: genreLabel(set.genre),
        language: set.metrics.language,
        unit: set.metrics.unit,
        documents: set.metrics.documents,
        chars: set.metrics.chars,
        paragraphs: set.metrics.paragraphs,
        terms: set.metrics.terms.slice(0, 4).map((item) => item.term),
        files: set.files.length,
        active: active ? set.id === active.id : false,
      })),
      files: active ? active.files : [],
      errors: built.errors,
      builtAt: built.builtAt,
      promptChars: this.lastPrompt.length > 0 && (!sid || this.lastPromptSessionId === sid) ? this.lastPrompt.length : (active ? active.body.length + 320 : 0),
      excerptCount: active ? active.excerpts : 0,
      summary: active
        ? {
            ...summarise(active.metrics),
            genre: active.genre,
            genreLabel: genreLabel(active.genre),
            setLabel: active.label,
            sceneConfidence: active.genreConfidence,
          }
        : null,
      lastScene: this.lastScene && (!sid || this.lastScene.sessionId === sid) ? this.lastScene : null,
      activeSceneId: active ? active.id : null,
    }
  }

  preview(limit = 9000, sessionId) {
    if (!this.built) return { prompt: '', chars: 0, error: this.lastError || '素材尚未载入' }
    const sid = (typeof sessionId === 'string' && sessionId) || this.lastSessionId || ''
    if (this.sceneMode(sid) === 'auto' && this.lastPrompt && (!sid || this.lastPromptSessionId === sid)) {
      return {
        prompt: this.lastPrompt.length > limit ? this.lastPrompt.slice(0, limit) + '\n\n……（预览已截断）' : this.lastPrompt,
        chars: this.lastPrompt.length,
        intensity: this.intensity,
        scene: this.lastScene,
      }
    }
    const active = this.activeSet(sid)
    if (!active) return { prompt: '', chars: 0, error: '素材尚未载入' }
    const scene = { id: active.id, label: active.label, source: 'default', confidence: 'low', reason: '预览（尚未读取本轮消息）' }
    const header = buildSceneHeader(active.metrics, {
      dirName: path.basename(this.built.root) || '素材',
      set: { label: active.label, genre: active.genre },
      scene,
      othersCount: this.built.sets.length - 1,
    })
    const text = this.fit(header, active.body)
    return {
      prompt: text.length > limit ? text.slice(0, limit) + '\n\n……（预览已截断）' : text,
      chars: text.length,
      intensity: this.intensity,
      scene,
    }
  }
}

/* ------------------------------------------------------------------ */

function sampleEvenly(items, limit) {
  if (items.length <= limit) return items.slice()
  const step = items.length / limit
  const chosen = []
  for (let i = 0; i < limit; i += 1) chosen.push(items[Math.floor(i * step)])
  return chosen
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const runners = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

function pickScenarioExcerpt(documents, language) {
  for (const doc of documents) {
    for (const paragraph of doc.paragraphs) {
      const value = String(paragraph).trim()
      if (value.length < 60 || value.length > 260) continue
      let cjk = 0
      for (const char of value) if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(char)) cjk += 1
      const ratio = cjk / Math.max(1, value.length)
      if (language === 'zh' && ratio < 0.25) continue
      if (language === 'en' && ratio > 0.2) continue
      if (/^[\d\s.,;:()[\]-]+$/.test(value)) continue
      if (/^\[?\d+\]?$/.test(value)) continue
      return value
    }
  }
  const first = documents[0]
  if (first && first.paragraphs.length > 0) return String(first.paragraphs[0]).slice(0, 160)
  return ''
}
