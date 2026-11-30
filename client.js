window.__ModuleLoader__.load({
  id: 'dsh-style-mirror',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const BASE = '/dsh-style-mirror'
    const INTENSITIES = ['lite', 'standard', 'strict']

    const DICT = {
      zh: {
        title: '文风镜像',
        subtitle: '按素材文风写作，减少 AI 腔',
        pill: '文风',
        pillOn: '文风·开',
        pillTitle: '文风镜像：开（点击关闭）',
        pillTitleOff: '文风镜像：关（点击开启）',
        more: '文风镜像设置',
        close: '关闭',
        switchLabel: '按素材文风回答',
        switchHint: '开启后，此后的所有回答与写作都按素材的文风与语体进行。',
        folder: '参考库文件夹',
        change: '更改…',
        custom: '手动输入路径',
        confirm: '确定',
        cancel: '取消',
        reload: '重新读取',
        preview: '预览',
        previewHide: '收起预览',
        intensity: '强度',
        lite: '轻度',
        standard: '标准',
        strict: '严格',
        loading: '读取中…',
        ready: '已载入',
        files: '个文件',
        chars: '字',
        builtAt: '载入于',
        noDir: '还没有指定参考库文件夹',
        noDirHint:
          '点"更改…"选择存放素材的文件夹。直接选参考库根目录（里面分场景子文件夹）时，每个子文件夹算一个场景，开启后按你的消息自动选用；.pdf / .docx / .doc / .wps / .txt / .md 都会读取。',
        enabling: '正在读取素材…',
        on: '已开启',
        off: '已关闭',
        failed: '操作失败',
        warnings: '部分文件未能读取',
        words: '常用词：',
        sentence: '平均句长',
        scene: '场景',
        sceneAuto: '自动',
        sceneLocked: '已锁定',
        sceneDetected: '自动识别',
        scenePending: '等待首轮消息后自动识别',
        sceneScoped: '仅当前对话',
        sceneUnmatched: '本轮未匹配场景（不套用素材，只给场景对照表）',
        sceneHint: '点某个场景可固定使用；点"自动"恢复按消息识别。',
        scenes: '个场景',
        confidenceHigh: '把握大',
        confidenceMedium: '较有把握',
        confidenceLow: '把握不大',
        genreLabel: '文风类型',
        pdfPoppler: 'PDF：pdftotext',
        pdfBuiltin: 'PDF：内置解析器',
        waiting: '等待识别',
      },
      en: {
        title: 'Style Mirror',
        subtitle: 'Write in your corpus style, less AI voice',
        pill: 'Style',
        pillOn: 'Style·On',
        pillTitle: 'Style Mirror: on (click to turn off)',
        pillTitleOff: 'Style Mirror: off (click to turn on)',
        more: 'Style Mirror settings',
        close: 'Close',
        switchLabel: 'Answer in corpus style',
        switchHint: 'While on, every reply and piece of writing follows the corpus style.',
        folder: 'Corpus folder',
        change: 'Change…',
        custom: 'Type a path',
        confirm: 'OK',
        cancel: 'Cancel',
        reload: 'Reload',
        preview: 'Preview',
        previewHide: 'Hide preview',
        intensity: 'Strength',
        lite: 'Light',
        standard: 'Standard',
        strict: 'Strict',
        loading: 'Loading…',
        ready: 'Loaded',
        files: 'files',
        chars: 'chars',
        builtAt: 'loaded at',
        noDir: 'No corpus folder yet',
        noDirHint:
          'Click "Change…" and pick the folder holding your writing samples. Pointing at a library root (one subfolder per scene) makes each subfolder a scene, chosen automatically from your message. .pdf/.docx/.doc/.wps/.txt/.md are read.',
        enabling: 'Reading corpus…',
        on: 'On',
        off: 'Off',
        failed: 'Failed',
        warnings: 'Some files could not be read',
        words: 'Common words: ',
        sentence: 'avg sentence',
        scene: 'Scene',
        sceneAuto: 'Auto',
        sceneLocked: 'Pinned',
        sceneDetected: 'Detected',
        scenePending: 'Waiting for the first message',
        sceneScoped: 'this chat only',
        sceneUnmatched: 'No scene matched this turn (index only, no corpus samples)',
        sceneHint: 'Click a scene to pin it; "Auto" restores detection.',
        scenes: 'scenes',
        confidenceHigh: 'high confidence',
        confidenceMedium: 'medium confidence',
        confidenceLow: 'low confidence',
        genreLabel: 'Genre',
        pdfPoppler: 'PDF: pdftotext',
        pdfBuiltin: 'PDF: built-in parser',
        waiting: 'waiting',
      },
    }

    function detectLang(ctx) {
      try {
        const locale = ctx && ctx.get ? ctx.get('locale') : null
        const snapshot = locale && typeof locale.getLocale === 'function' ? locale.getLocale() : null
        const id = snapshot && (snapshot.id || snapshot.locale || snapshot.language)
        if (typeof id === 'string' && id.toLowerCase().startsWith('en')) return 'en'
        if (typeof id === 'string') return 'zh'
      } catch {
        /* 忽略 */
      }
      try {
        if (typeof navigator !== 'undefined' && /^en/i.test(String(navigator.language || ''))) return 'en'
      } catch {
        /* 忽略 */
      }
      return 'zh'
    }

    const CSS = `
      .dsm-root { display: inline-flex; align-items: center; }
      .dsm-wrap { display: inline-flex; align-items: center; position: relative; }
      .dsm-pill {
        display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px;
        border: 1px solid transparent; border-radius: 8px; background: transparent;
        color: var(--dsw-alias-label-secondary, #9aa0a6); font: inherit; font-size: 12px;
        cursor: pointer; white-space: nowrap; transition: background 120ms ease, color 120ms ease;
      }
      .dsm-pill:hover { background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.07)); color: var(--dsw-alias-label-primary, #e8eaed); }
      .dsm-pill[data-on="true"] {
        color: var(--dsw-alias-brand-primary, #4c8dff);
        background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 14%, transparent);
      }
      .dsm-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary, #6b7280); flex: none; }
      .dsm-pill[data-on="true"] .dsm-dot { background: var(--dsw-alias-brand-primary, #4c8dff); }
      .dsm-caret {
        display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 22px;
        border: 0; background: transparent; color: var(--dsw-alias-label-secondary, #9aa0a6);
        cursor: pointer; font-size: 9px; padding: 0; border-radius: 6px;
      }
      .dsm-caret:hover { color: var(--dsw-alias-label-primary, #e8eaed); background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.07)); }
      .dsm-panel {
        position: fixed; z-index: 1300; width: 352px; max-width: calc(100vw - 24px);
        background: var(--dsw-alias-bg-overlay, #1b1c1f); color: var(--dsw-alias-label-primary, #e8eaed);
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.12)); border-radius: 14px;
        box-shadow: 0 16px 44px rgba(0,0,0,.32), 0 2px 8px rgba(0,0,0,.2);
        padding: 12px 12px 10px; font-size: 12.5px; line-height: 1.5;
        max-height: calc(100vh - 32px); overflow: auto;
      }
      .dsm-head { display: flex; align-items: flex-start; gap: 8px; }
      .dsm-title { font-size: 13.5px; font-weight: 600; }
      .dsm-sub { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #9aa0a6); margin-top: 1px; }
      .dsm-x {
        margin-left: auto; width: 24px; height: 24px; flex: none; border: 0; border-radius: 7px;
        background: transparent; color: var(--dsw-alias-label-secondary, #9aa0a6); cursor: pointer; font-size: 15px; line-height: 1;
      }
      .dsm-x:hover { background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.07)); color: var(--dsw-alias-label-primary, #fff); }
      .dsm-switchrow {
        display: flex; align-items: center; gap: 9px; margin-top: 10px; padding: 8px 9px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.1)); border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,.03)); cursor: pointer;
      }
      .dsm-switch {
        flex: none; width: 34px; height: 20px; border-radius: 999px; border: 0; padding: 0; cursor: pointer;
        background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.14)); position: relative; transition: background 150ms ease;
      }
      .dsm-switch[data-on="true"] { background: var(--dsw-alias-brand-primary, #4c8dff); }
      .dsm-knob {
        position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
        background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.32); transition: transform 160ms cubic-bezier(.2,.8,.25,1);
      }
      .dsm-switch[data-on="true"] .dsm-knob { transform: translateX(14px); }
      .dsm-switchtext { min-width: 0; }
      .dsm-switchlabel { font-size: 12.5px; }
      .dsm-switchhint { font-size: 11px; color: var(--dsw-alias-label-secondary, #9aa0a6); margin-top: 1px; }
      .dsm-row { margin-top: 10px; }
      .dsm-rowhead { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #9aa0a6); }
      .dsm-path {
        margin-top: 4px; padding: 6px 8px; border-radius: 8px; font-size: 11.5px; word-break: break-all;
        background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,.03));
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.1));
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      .dsm-status { margin-top: 6px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #9aa0a6); }
      .dsm-status[data-ok="true"] { color: var(--dsw-alias-state-success-primary, #3ecf8e); }
      .dsm-status[data-bad="true"] { color: var(--dsw-alias-state-error-primary, #ef5b5b); }
      .dsm-actions { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; align-items: center; }
      .dsm-btn {
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14)); background: transparent;
        color: var(--dsw-alias-label-primary, #e8eaed); border-radius: 8px; padding: 3px 9px;
        font: inherit; font-size: 11.5px; cursor: pointer;
      }
      .dsm-btn:hover { background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.07)); }
      .dsm-btn[data-kind="primary"] { color: var(--dsw-alias-brand-primary, #4c8dff); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary,#4c8dff) 45%, transparent); }
      .dsm-btn:disabled { opacity: .5; cursor: default; }
      .dsm-input {
        flex: 1; min-width: 0; box-sizing: border-box; padding: 5px 8px; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14));
        background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.05)); color: inherit; font: inherit; font-size: 11.5px;
        outline: none;
      }
      .dsm-input:focus { border-color: var(--dsw-alias-brand-primary, #4c8dff); }
      .dsm-chips { display: flex; gap: 6px; margin-top: 5px; flex-wrap: wrap; }
      .dsm-scenes {
        display: flex; gap: 5px; margin-top: 5px; flex-wrap: nowrap; overflow-x: auto; padding-bottom: 2px;
        scrollbar-width: thin;
      }
      .dsm-chip {
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14)); background: transparent;
        color: var(--dsw-alias-label-secondary, #9aa0a6); border-radius: 999px; padding: 2px 10px;
        font: inherit; font-size: 11.5px; cursor: pointer; white-space: nowrap;
      }
      .dsm-chip:hover { color: var(--dsw-alias-label-primary, #e8eaed); }
      .dsm-chip[data-active="true"] {
        color: var(--dsw-alias-brand-primary, #4c8dff);
        border-color: color-mix(in srgb, var(--dsw-alias-brand-primary,#4c8dff) 55%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-brand-primary,#4c8dff) 12%, transparent);
      }
      .dsm-scene-chip { max-width: 210px; overflow: hidden; text-overflow: ellipsis; }
      .dsm-scene-state { margin-top: 6px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #9aa0a6); word-break: break-word; }
      .dsm-badge {
        display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 999px; font-size: 10.5px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14));
        color: var(--dsw-alias-label-secondary, #9aa0a6);
      }
      .dsm-badge[data-level="high"] { color: var(--dsw-alias-state-success-primary, #3ecf8e); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary,#3ecf8e) 45%, transparent); }
      .dsm-badge[data-level="low"] { color: var(--dsw-alias-state-warn-primary, #e0a93b); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary,#e0a93b) 45%, transparent); }
      .dsm-preview {
        margin-top: 8px; max-height: 240px; overflow: auto; padding: 8px 9px; border-radius: 9px;
        background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,.03));
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.1));
        white-space: pre-wrap; word-break: break-word; font-size: 11px; line-height: 1.55;
        color: var(--dsw-alias-label-secondary, #b6bcc4);
      }
      .dsm-note { margin-top: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary, #9aa0a6); }
      .dsm-errs { margin-top: 6px; font-size: 11px; color: var(--dsw-alias-state-warn-primary, #e0a93b); }
      .dsm-toast {
        position: absolute; left: 50%; transform: translateX(-50%); bottom: calc(100% + 6px);
        background: var(--dsw-alias-bg-overlay, #26282c); color: var(--dsw-alias-label-primary, #fff);
        border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14));
        padding: 4px 10px; border-radius: 999px; font-size: 11.5px; white-space: nowrap;
        box-shadow: 0 6px 18px rgba(0,0,0,.28); pointer-events: none;
      }
    `

    async function call(path, body) {
      const response = await fetch(location.origin + BASE + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'content-type': 'application/json', 'x-style-mirror': '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok) {
        const error = new Error((data && (data.message || data.error)) || 'HTTP ' + response.status)
        error.payload = data
        throw error
      }
      return data
    }

    function formatNumber(value) {
      const number = Number(value) || 0
      if (number >= 10000) return (number / 10000).toFixed(1) + ' 万'
      return String(number)
    }

    function formatTime(iso) {
      if (!iso) return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (value) => String(value).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function pickDirectory(ctx) {
      try {
        const workspace = ctx && ctx.get ? ctx.get('uiWorkspace') : null
        if (workspace && typeof workspace.pickDirectory === 'function') return workspace.pickDirectory()
      } catch {
        /* 忽略 */
      }
      return Promise.resolve(null)
    }

    function StyleMirror(props) {
      const t = props.dict
      const ctx = props.ctx
      const sessionId = (() => {
        const value = props.sessionId
        if (typeof value === 'string') return value
        if (value && typeof value === 'object') {
          if (typeof value.sessionId === 'string') return value.sessionId
          if (typeof value.id === 'string') return value.id
        }
        return ''
      })()
      const sessionQuery = sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : ''
      const initial = props.initial || {}
      const [state, setState] = React.useState(initial.state || null)
      const [open, setOpen] = React.useState(Boolean(initial.open))
      const [busy, setBusy] = React.useState(false)
      const [editing, setEditing] = React.useState(Boolean(initial.editing))
      const [draftPath, setDraftPath] = React.useState(initial.draftPath || '')
      const [preview, setPreview] = React.useState(initial.preview || null)
      const [message, setMessage] = React.useState('')
      const [anchor, setAnchor] = React.useState(initial.anchor || null)
      const wrapRef = React.useRef(null)

      const refresh = React.useCallback(async () => {
        try {
          const data = await call('/state' + sessionQuery)
          setState(data)
          return data
        } catch (error) {
          setMessage(t.failed + '：' + (error && error.message ? error.message : error))
          return null
        }
      }, [t, sessionQuery])

      React.useEffect(() => {
        refresh()
      }, [refresh])

      React.useEffect(() => {
        if (!message) return undefined
        const timer = setTimeout(() => setMessage(''), 2600)
        return () => clearTimeout(timer)
      }, [message])

      React.useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          const node = wrapRef.current
          if (node && !node.contains(event.target)) {
            const panel = document.getElementById('dsm-panel-root')
            if (panel && panel.contains(event.target)) return
            setOpen(false)
          }
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      const measure = React.useCallback(() => {
        const node = wrapRef.current
        if (!node) return
        const rect = node.getBoundingClientRect()
        setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 364)), bottom: window.innerHeight - rect.top + 8 })
      }, [])

      React.useEffect(() => {
        if (!open) return undefined
        measure()
        const onResize = () => measure()
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [open, measure])

      const enabled = Boolean(state && state.enabled)

      const toggle = async (next) => {
        if (busy) return
        setBusy(true)
        setState((current) => (current ? { ...current, enabled: next } : current))
        try {
          const data = await call('/toggle', { enabled: next, sessionId })
          setState(data)
          if (next && data && !data.ready) setOpen(true)
          setMessage(next ? (data && data.ready ? t.on : t.enabling) : t.off)
        } catch (error) {
          setState((current) => (current ? { ...current, enabled: !next } : current))
          setMessage(t.failed + '：' + (error && error.message ? error.message : error))
        } finally {
          setBusy(false)
        }
      }

      const applyDir = async (dir) => {
        if (!dir || !dir.trim()) return
        setBusy(true)
        try {
          const data = await call('/config', { materialsDir: dir.trim(), sessionId })
          setState(data)
          setEditing(false)
          setMessage(data && data.ready ? t.ready : t.failed)
          setPreview(null)
        } catch (error) {
          setMessage(t.failed + '：' + (error && error.message ? error.message : error))
        } finally {
          setBusy(false)
        }
      }

      const chooseDir = async () => {
        let canPick = false
        try {
          const workspace = ctx && ctx.get ? ctx.get('uiWorkspace') : null
          canPick = Boolean(workspace && typeof workspace.pickDirectory === 'function')
        } catch {
          canPick = false
        }
        if (!canPick) {
          setEditing(true)
          setDraftPath(state && state.materialsDir ? state.materialsDir : '')
          return
        }
        const picked = await pickDirectory(ctx)
        if (picked) await applyDir(picked)
      }

      const reload = async () => {
        setBusy(true)
        try {
          const data = await call('/rebuild', { sessionId })
          setState(data)
          setMessage(data && data.ready ? t.ready : t.failed)
        } catch (error) {
          setMessage(t.failed + '：' + (error && error.message ? error.message : error))
        } finally {
          setBusy(false)
        }
      }

      const setIntensity = async (intensity) => {
        setBusy(true)
        try {
          const data = await call('/intensity', { intensity, sessionId })
          setState(data)
          setPreview(null)
        } catch (error) {
          setMessage(t.failed + '：' + (error && error.message ? error.message : error))
        } finally {
          setBusy(false)
        }
      }

      const setScene = async (mode) => {
        if (busy) return
        setBusy(true)
        try {
          const data = await call('/scene', { mode, sessionId })
          setState(data)
          setPreview(null)
        } catch (error) {
          setMessage(t.failed + '：' + (error && error.message ? error.message : error))
        } finally {
          setBusy(false)
        }
      }

      const togglePreview = async () => {
        if (preview) {
          setPreview(null)
          return
        }
        try {
          const data = await call('/preview' + sessionQuery)
          setPreview(data && data.prompt ? data.prompt : (data && data.error) || '')
        } catch (error) {
          setPreview(t.failed + '：' + (error && error.message ? error.message : error))
        }
      }

      const summary = state && state.summary
      const scenes = (state && state.scenes) || []
      const pinned = state && state.scene && state.scene !== 'auto' ? state.scene : null
      const detected = state && state.lastScene
      const activeId = (state && state.activeSceneId) || (detected && detected.id) || null
      const activeScene = scenes.find((scene) => scene.id === activeId) || null
      const activeLabel = activeScene ? activeScene.label : detected && detected.label ? detected.label : ''

      const confidenceText = (level) => (level === 'high' ? t.confidenceHigh : level === 'low' ? t.confidenceLow : t.confidenceMedium)

      const sceneStateText = (() => {
        if (!state || !state.ready) return ''
        if (pinned) return `${t.sceneLocked}：${activeLabel || pinned}`
        if (!detected) return t.scenePending
        if (detected.matched === false) {
          return t.sceneUnmatched + (detected.reason ? `（${detected.reason}）` : '')
        }
        const reason = detected.reason ? `（${detected.reason}）` : ''
        return `${t.sceneDetected}：${activeLabel || detected.label}${reason}`
      })()

      const statusText = (() => {
        if (!state) return t.loading
        if (!state.materialsDir) return t.noDir
        if (!state.ready) return state.error || t.noDir
        const unit = (summary && summary.unit) || t.chars
        const parts = [
          scenes.length > 0 ? `${scenes.length} ${t.scenes}` : `${(state.files || []).length} ${t.files}`,
          summary ? `${formatNumber(summary.chars)}${unit}` : '',
        ].filter(Boolean)
        if (state.builtAt) parts.push(`${t.builtAt} ${formatTime(state.builtAt)}`)
        return t.ready + ' · ' + parts.join(' · ')
      })()

      const pill = h('div', { className: 'dsm-wrap', ref: wrapRef },        h('button', {
          type: 'button',
          className: 'dsm-pill',
          'data-on': enabled ? 'true' : 'false',
          role: 'switch',
          'aria-checked': enabled,
          title: enabled ? t.pillTitle : t.pillTitleOff,
          onClick: () => toggle(!enabled),
        },
          h('span', { className: 'dsm-dot' }),
          h('span', null, enabled ? t.pillOn : t.pill),
        ),
        h('button', {
          type: 'button',
          className: 'dsm-caret',
          title: t.more,
          'aria-label': t.more,
          'aria-expanded': open,
          onClick: () => {
            if (!open) measure()
            setOpen(!open)
            if (!open) refresh()
          },
        }, '▾'),
        message ? h('div', { className: 'dsm-toast' }, message) : null,
      )

      const styleElement = h('style', null, CSS)
      if (!open || !anchor) return h('span', { className: 'dsm-root' }, styleElement, pill)

      const panel = h('div', {
        id: 'dsm-panel-root',
        className: 'dsm-panel',
        role: 'dialog',
        'aria-label': t.title,
        style: { left: anchor.left + 'px', bottom: anchor.bottom + 'px' },
      },
        h('div', { className: 'dsm-head' },
          h('div', null,
            h('div', { className: 'dsm-title' }, t.title),
            h('div', { className: 'dsm-sub' }, t.subtitle),
          ),
          h('button', { type: 'button', className: 'dsm-x', 'aria-label': t.close, onClick: () => setOpen(false) }, '×'),
        ),
        h('div', {
          className: 'dsm-switchrow',
          role: 'switch',
          'aria-checked': enabled,
          tabIndex: 0,
          onClick: () => toggle(!enabled),
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggle(!enabled)
            }
          },
        },
          h('button', {
            type: 'button',
            className: 'dsm-switch',
            'data-on': enabled ? 'true' : 'false',
            'aria-label': t.switchLabel,
            tabIndex: -1,
          }, h('span', { className: 'dsm-knob' })),
          h('div', { className: 'dsm-switchtext' },
            h('div', { className: 'dsm-switchlabel' }, t.switchLabel),
            h('div', { className: 'dsm-switchhint' }, t.switchHint),
          ),
        ),
        h('div', { className: 'dsm-row' },
          h('div', { className: 'dsm-rowhead' },
            h('span', null, t.folder),
            h('button', {
              type: 'button',
              className: 'dsm-btn',
              style: { marginLeft: 'auto' },
              disabled: busy,
              onClick: chooseDir,
            }, t.change),
          ),
          h('div', { className: 'dsm-path' }, (state && state.materialsDir) || t.noDir),
          editing
            ? h('div', { className: 'dsm-actions' },
                h('input', {
                  className: 'dsm-input',
                  value: draftPath,
                  placeholder: 'H:\\语料参考库',
                  autoFocus: true,
                  onChange: (event) => setDraftPath(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') applyDir(draftPath)
                    if (event.key === 'Escape') setEditing(false)
                  },
                }),
                h('button', { type: 'button', className: 'dsm-btn', 'data-kind': 'primary', disabled: busy, onClick: () => applyDir(draftPath) }, t.confirm),
                h('button', { type: 'button', className: 'dsm-btn', onClick: () => setEditing(false) }, t.cancel),
              )
            : null,
          h('div', {
            className: 'dsm-status',
            'data-ok': state && state.ready && !state.error ? 'true' : 'false',
            'data-bad': state && Boolean(state.error) ? 'true' : 'false',
            title: (state && state.error) || '',
          }, busy ? t.loading : statusText),
        ),
        scenes.length > 1
          ? h('div', { className: 'dsm-row' },
              h('div', { className: 'dsm-rowhead' }, h('span', null, t.scene)),
              h('div', { className: 'dsm-scenes' },
                h('button', {
                  type: 'button',
                  className: 'dsm-chip',
                  'data-active': pinned ? 'false' : 'true',
                  disabled: busy,
                  onClick: () => setScene('auto'),
                }, t.sceneAuto),
                ...scenes.map((scene) => h('button', {
                  key: scene.id,
                  type: 'button',
                  className: 'dsm-chip dsm-scene-chip',
                  'data-active': pinned === scene.id ? 'true' : 'false',
                  disabled: busy,
                  title: `${scene.label}\n${t.genreLabel}：${scene.genreLabel}（${scene.language === 'en' ? 'en' : scene.language === 'mixed' ? 'zh+en' : 'zh'}）· ${scene.documents} ${t.files}`,
                  onClick: () => setScene(scene.id),
                }, scene.label)),
              ),
              h('div', { className: 'dsm-scene-state' },
                sceneStateText,
                detected && detected.confidence && detected.matched !== false && !pinned
                  ? h('span', { className: 'dsm-badge', 'data-level': detected.confidence }, confidenceText(detected.confidence))
                  : null,
                detected && detected.matched === false && !pinned
                  ? h('span', { className: 'dsm-badge', 'data-level': 'low' }, t.waiting)
                  : null,
                sessionId
                  ? h('span', { className: 'dsm-badge' }, t.sceneScoped)
                  : null,
                activeScene && activeScene.genreLabel
                  ? h('span', { className: 'dsm-badge' }, activeScene.genreLabel)
                  : null,
              ),
            )
          : null,
        summary && summary.terms && summary.terms.length > 0
          ? h('div', { className: 'dsm-status' },
              `${t.words}${summary.terms.slice(0, 6).join('、')}` +
                (summary.avgSentence ? `　·　${t.sentence} ${summary.avgSentence} ${summary.unit || t.chars}` : ''),
            )
          : null,
        h('div', { className: 'dsm-actions' },
          h('button', { type: 'button', className: 'dsm-btn', disabled: busy, onClick: reload }, t.reload),
          h('button', { type: 'button', className: 'dsm-btn', disabled: !(state && state.ready), onClick: togglePreview }, preview ? t.previewHide : t.preview),
          h('button', {
            type: 'button',
            className: 'dsm-btn',
            style: { marginLeft: 'auto' },
            onClick: () => {
              setEditing(true)
              setDraftPath((state && state.materialsDir) || '')
            },
          }, t.custom),
        ),
        state && (state.errors || []).length > 0
          ? h('div', { className: 'dsm-errs' },
              `${t.warnings}（${state.errors.length}）：` +
                state.errors.slice(0, 2).map((item) => `${item.file || ''} ${item.message || ''}`.trim()).join('；'),
            )
          : null,
        preview ? h('div', { className: 'dsm-preview' }, preview) : null,
        h('div', { className: 'dsm-row' },
          h('div', { className: 'dsm-rowhead' }, h('span', null, t.intensity)),
          h('div', { className: 'dsm-chips' },
            ...INTENSITIES.map((value) => h('button', {
              key: value,
              type: 'button',
              className: 'dsm-chip',
              'data-active': state && state.intensity === value ? 'true' : 'false',
              disabled: busy,
              onClick: () => setIntensity(value),
            }, t[value])),
          ),
        ),
        !state || !state.ready
          ? h('div', { className: 'dsm-note' }, t.noDirHint)
          : h('div', { className: 'dsm-note' },
              (state.pdf ? (state.pdf.tool ? t.pdfPoppler : t.pdfBuiltin) : '') +
                (scenes.length > 1 ? `　·　${t.sceneHint}` : ''),
            ),
      )

      return h('span', { className: 'dsm-root' }, styleElement, pill, panel)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const dict = DICT[detectLang(ctx)] || DICT.zh
        const Bound = (props) => h(StyleMirror, {
          dict,
          ctx,
          initial: props && props.initial,
          sessionId: props && props.sessionId,
        })
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'style-mirror',
          order: 40,
          label: dict.title,
          inject: (sessionId) => ({ sessionId }),
        }, Bound))
      },
    }
  },
})
