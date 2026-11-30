/**
 * 文风镜像 Host 半：素材索引 + 系统提示注入 + 面板接口。
 *
 * 注入点：ctx.systemPrompt.section()，text 是一个"每次组装提示词时才求值"的函数，
 * 因此界面上的开关一点即生效，无需重启，也无需重新注册。
 *
 * 面板接口（同源，POST 需带 x-style-mirror: 1）：
 *   GET  /dsh-style-mirror/state      -> 当前开关、素材目录、统计摘要
 *   GET  /dsh-style-mirror/preview    -> 实际注入的整段文字
 *   GET  /dsh-style-mirror/assembly   -> 当前提示词各段的名称/顺序/长度（排查用）
 *   GET  /dsh-style-mirror/list-dir   -> 浏览目录（选择文件夹的后备通道）
 *   POST /dsh-style-mirror/toggle     -> { enabled }
 *   POST /dsh-style-mirror/config     -> { materialsDir, pdfMaxPages? }
 *   POST /dsh-style-mirror/intensity  -> { intensity }
 *   POST /dsh-style-mirror/scene      -> { mode: 'auto' | <风格集 id> }
 *   POST /dsh-style-mirror/rebuild    -> 重新读取素材
 */

import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'

import { StyleStore, dshHome, statePath } from './lib/store.js'

const BASE = '/dsh-style-mirror'
const SECTION_NAME = 'style-mirror'
const SECTION_ORDER = 850

export const inject = ['webServer', 'systemPrompt']

export function apply(ctx, config) {
  const store = new StyleStore(config || {})
  const ready = store.init().catch((error) => {
    ctx.logger?.warn?.('[style-mirror] 素材初始化失败：' + (error && error.message ? error.message : error))
  })

  const promptService = ctx.get?.('systemPrompt') ?? ctx.systemPrompt
  if (promptService && typeof promptService.section === 'function') {
    ctx.effect(() => promptService.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      text: (context) => store.currentPrompt(context),
    }))
  }

  const server = ctx.get?.('webServer') ?? ctx.webServer
  if (!server || typeof server.register !== 'function') return

  const readSessionId = (req, body) => {
    try {
      if (body && typeof body.sessionId === 'string') return body.sessionId.trim()
      const url = new URL(req.url || '/', 'http://localhost')
      const value = url.searchParams.get('sessionId')
      return typeof value === 'string' ? value.trim() : ''
    } catch {
      return ''
    }
  }

  const guard = (req, res, method) => {
    if (req.method !== method) {
      sendJson(res, 405, { error: 'method-not-allowed' })
      return false
    }
    if (method === 'POST' && req.headers['x-style-mirror'] !== '1') {
      sendJson(res, 403, { error: 'forbidden' })
      return false
    }
    return true
  }

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/state`,
    handler: async (req, res) => {
      if (!guard(req, res, 'GET')) return
      try {
        await ready
        await store.rebuild(false).catch(() => {})
        sendJson(res, 200, store.snapshot(readSessionId(req)))
      } catch (error) {
        sendJson(res, 500, { error: 'state-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/preview`,
    handler: async (req, res) => {
      if (!guard(req, res, 'GET')) return
      try {
        await ready
        sendJson(res, 200, store.preview(9000, readSessionId(req)))
      } catch (error) {
        sendJson(res, 500, { error: 'preview-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/assembly`,
    handler: async (req, res) => {
      if (!guard(req, res, 'GET')) return
      try {
        const assembly = promptService && typeof promptService.assemble === 'function'
          ? await promptService.assemble({})
          : null
        sendJson(res, 200, {
          enabled: store.state.enabled,
          injectedChars: store.currentPrompt().length,
          sections: (assembly?.sections || []).map((section) => ({
            name: section.name,
            order: section.order,
            chars: typeof section.text === 'string' ? section.text.length : 0,
          })),
        })
      } catch (error) {
        sendJson(res, 500, { error: 'assembly-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/list-dir`,
    handler: async (req, res) => {
      if (!guard(req, res, 'GET')) return
      try {
        const target = resolveRequestedDir(req)
        if (!target) return sendJson(res, 400, { error: 'bad-path' })
        const entries = await readdir(target, { withFileTypes: true })
        const directories = []
        let files = 0
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue
          if (entry.isDirectory()) directories.push(entry.name)
          else if (entry.isFile()) files += 1
        }
        directories.sort((a, b) => a.localeCompare(b, 'zh'))
        const parent = path.dirname(target)
        sendJson(res, 200, {
          path: target,
          parent: parent === target ? null : parent,
          directories: directories.slice(0, 500),
          files,
          home: dshHome(),
        })
      } catch (error) {
        sendJson(res, 400, { error: 'list-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/toggle`,
    handler: async (req, res) => {
      if (!guard(req, res, 'POST')) return
      const body = await readJson(req)
      if (!body || typeof body.enabled !== 'boolean') return sendJson(res, 400, { error: 'bad-request' })
      try {
        await ready
        await store.setEnabled(body.enabled)
        sendJson(res, 200, store.snapshot(readSessionId(req, body)))
      } catch (error) {
        sendJson(res, 500, { error: 'toggle-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/config`,
    handler: async (req, res) => {
      if (!guard(req, res, 'POST')) return
      const body = await readJson(req)
      if (!body || typeof body.materialsDir !== 'string' || !body.materialsDir.trim()) {
        return sendJson(res, 400, { error: 'bad-request' })
      }
      if (body.pdfMaxPages !== undefined) {
        const pages = Number(body.pdfMaxPages)
        if (Number.isFinite(pages) && pages > 0) store.config.pdfMaxPages = Math.min(400, Math.round(pages))
      }
      if (typeof body.pdfTool === 'string' && body.pdfTool.trim()) store.config.pdfTool = body.pdfTool.trim()
      try {
        await ready
        const target = path.resolve(body.materialsDir.trim())
        const info = await stat(target).catch(() => null)
        if (!info || !info.isDirectory()) {
          return sendJson(res, 400, { error: 'not-a-directory', message: `这个路径不是文件夹：${target}` })
        }
        await store.setMaterialsDir(target)
        const snapshot = store.snapshot(readSessionId(req, body))
        if (snapshot && snapshot.error) sendJson(res, 200, { ...snapshot, warning: snapshot.error })
        else sendJson(res, 200, snapshot)
      } catch (error) {
        sendJson(res, 500, { error: 'config-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/intensity`,
    handler: async (req, res) => {
      if (!guard(req, res, 'POST')) return
      const body = await readJson(req)
      if (!body || typeof body.intensity !== 'string') return sendJson(res, 400, { error: 'bad-request' })
      try {
        await ready
        await store.setIntensity(body.intensity)
        sendJson(res, 200, store.snapshot(readSessionId(req, body)))
      } catch (error) {
        sendJson(res, 500, { error: 'intensity-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/scene`,
    handler: async (req, res) => {
      if (!guard(req, res, 'POST')) return
      const body = await readJson(req)
      if (!body || typeof body.mode !== 'string') return sendJson(res, 400, { error: 'bad-request' })
      try {
        await ready
        sendJson(res, 200, await store.setScene(body.mode, readSessionId(req, body)))
      } catch (error) {
        sendJson(res, 500, { error: 'scene-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${BASE}/rebuild`,
    handler: async (req, res) => {
      if (!guard(req, res, 'POST')) return
      try {
        await ready
        await store.rebuild(true)
        sendJson(res, 200, store.snapshot(readSessionId(req)))
      } catch (error) {
        sendJson(res, 500, { error: 'rebuild-failed', message: messageOf(error) })
      }
    },
  }))

  ctx.logger?.info?.(`[style-mirror] 已启用，状态文件：${statePath()}`)
}

/* ------------------------------------------------------------------ */

function messageOf(error) {
  return error && error.message ? error.message : String(error)
}

function resolveRequestedDir(req) {
  try {
    const url = new URL(req.url || '', 'http://localhost')
    const raw = url.searchParams.get('path')
    if (!raw) return process.cwd()
    return path.resolve(raw)
  } catch {
    return null
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJson(req, limit = 256 * 1024) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.destroy()
        resolve(undefined)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        resolve(text ? JSON.parse(text) : undefined)
      } catch {
        resolve(undefined)
      }
    })
    req.on('error', () => resolve(undefined))
  })
}
