/**
 * 只读一次：从当前会话里取「最近一条用户消息」。
 *
 * 系统提示段的文字函数会拿到 assemble 的上下文（{ agent, scope, signal }），
 * agent 上是当前会话对象；会话的日志里保留着每一条用户消息（包括本轮刚发出的），
 * 因此不需要自己做事件监听，也不需要客户端配合。
 *
 * 任何一步拿不到都返回空串，让上层退回「场景对照表 + 默认场景」，不影响出字。
 */

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block) continue
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'input_text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function messageText(message) {
  if (!message || typeof message !== 'object') return ''
  if (typeof message.role === 'string' && message.role !== 'user') return ''
  const source = message.source && typeof message.source === 'object' ? message.source : null
  if (source && typeof source.kind === 'string' && source.kind !== 'user') return ''
  const text = textOfContent(message.content)
  return text
}

function isUserAuthored(message) {
  if (!message || typeof message !== 'object') return false
  const source = message.source && typeof message.source === 'object' ? message.source : null
  if (!source) return typeof message.role === 'string' && message.role === 'user'
  return source.kind === 'user'
}

/** 从一个会话事件里取出用户消息文本（没有则空串）。 */
function textFromEvent(event) {
  if (!event || typeof event !== 'object') return ''
  const data = event.data && typeof event.data === 'object' ? event.data : null
  if (!data) return ''
  if (event.type === 'agent/inbox/spliced') {
    const inserted = Array.isArray(data.inserted) ? data.inserted : []
    for (let index = inserted.length - 1; index >= 0; index -= 1) {
      const message = inserted[index]
      if (!isUserAuthored(message)) continue
      const text = messageText(message)
      if (text) return text
    }
    return ''
  }
  if (event.type === 'user/message') {
    const message = data.message && typeof data.message === 'object' ? data.message : data
    if (!isUserAuthored(message)) return ''
    return messageText(message)
  }
  return ''
}

function sessionOf(context) {
  const agent = context && typeof context === 'object' ? context.agent || context.scope : null
  if (!agent || typeof agent !== 'object') return null
  const session = agent.session && typeof agent.session === 'object' ? agent.session : null
  return session
}

/**
 * 读最近一条用户消息。
 * @param {object} context assemble 上下文
 * @returns {{text:string, seq:number}}
 */
export function latestUserMessage(context) {
  try {
    const session = sessionOf(context)
    if (!session) return { text: '', seq: -1 }
    const log = Array.isArray(session.log) ? session.log : null
    if (log) {
      const floor = Math.max(0, log.length - 600)
      for (let index = log.length - 1; index >= floor; index -= 1) {
        const event = log[index]
        const text = textFromEvent(event)
        if (text) return { text, seq: typeof event.seq === 'number' ? event.seq : index }
      }
    }
    const surface = session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : null
    if (surface && typeof session.eventAt === 'function') {
      for (let index = surface.length - 1; index >= Math.max(0, surface.length - 200); index -= 1) {
        const event = session.eventAt(surface[index])
        const text = textFromEvent(event)
        if (text) return { text, seq: surface[index] }
      }
    }
    return { text: '', seq: -1 }
  } catch {
    return { text: '', seq: -1 }
  }
}

/** 组装上下文里的会话 id；拿不到时返回空串。 */
export function sessionIdOf(context) {
  try {
    const agent = context && typeof context === 'object' ? context.agent || context.scope : null
    const id = agent && agent.session && agent.session.id
    return typeof id === 'string' ? id : ''
  } catch {
    return ''
  }
}
