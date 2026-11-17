/**
 * 场景识别：把参考库里的子文件夹当成「场景风格集」，在每次组装提示词时
 * 按当前用户消息判断该用哪一套——不必手动切换文件夹。
 *
 * 判定只用本地词表与统计（不调用模型）：用户消息里出现的场景词、文件夹名、
 * 该风格集的常用词，各自计分，取最高者；分数接近或为 0 时降低置信度，
 * 提示词里会附上「场景对照表」，由模型在明显不符时自行改用。
 */

import { GENRE_LABELS } from './style.js'

export const GENRE_CUES = {
  academic: [
    '论文', '摘要', '关键词', '引言', '参考文献', '文献综述', '学术', '期刊', '投稿', '审稿', '同行评议',
    '实验', '定理', '证明', '模型', '公式', '数据集', '消融', '基线', '方法论', '讨论', '结论', '致谢',
    'abstract', 'paper', 'manuscript', 'journal', 'citation', 'reference', 'et al', 'arxiv', 'doi',
    'theorem', 'lemma', 'experiment', 'dataset', 'baseline', 'methodology', 'lat', 'introduction', 'related work',
  ],
  official: [
    '公文', '通知', '通报', '请示', '批复', '报告', '总结', '方案', '意见', '函', '纪要', '部署', '落实',
    '报送', '印发', '督查', '考核', '工作要求', '各单位', '特此', '现将', '有关', '机关', '材料',
  ],
  fiction: [
    '小说', '故事', '剧情', '角色', '人物', '对话', '场景', '章节', '正文', '续写', '改写', '描写',
    '开头', '结尾', '伏笔', '情节', '叙事', '第一人称', '第三人称', '念白', '旁白',
    '世界观', '设定', '人设', '剧情', '主线', '支线',
    'novel', 'story', 'chapter', 'character', 'scene', 'narrative', 'plot', 'dialogue', 'fiction',
  ],
  chat: [
    '聊天', '聊天记录', '对话记录', '口语', '口语化', '回复', '客服', '微信', '短信', '邮件', '语气',
    '朋友圈', '评论', '回帖', '问一句', '怎么说', '帮我回', 'chat', 'reply', 'message', 'email', 'casual',
  ],
  news: [
    '新闻', '报道', '消息', '导语', '标题', '采访', '发布会', '记者', '据悉', '新华社', '时评',
    'news', 'report', 'press release', 'headline', 'journalism', 'interview',
  ],
  tech: [
    '代码', '函数', '接口', '部署', '配置', '脚本', '注释', '文档', '报错', '日志', '编译', '调试',
    '安装', '命令', '参数', '版本', '仓库', 'readme', 'api', 'bug', 'json', 'yaml', 'docker', 'git',
  ],
  general: [],
}

const LABEL_CUES = [
  ['academic', /论文|paper|学术|期刊|文献|科研|arxiv|journal|research/i],
  ['official', /公文|机关|报告|材料|总结|方案|通知|政务|government|official/i],
  ['fiction', /小说|故事|文学|叙事|剧本|设定|世界观|策划|novel|fiction|story|screenplay/i],
  ['chat', /对话|聊天|口语|微信|邮件|客服|chat|conversation|email|casual/i],
  ['news', /新闻|报道|时评|通讯|news|press|journalis/i],
  ['tech', /技术|代码|文档|开发|工程|tech|code|dev|api|docs/i],
]

const STRUCTURE_CUES = [
  ['academic', /\[[0-9]{1,3}\]|\((?:19|20)\d{2}\)|\bdoi\b|et al\.|fig\.\s*\d|\bwe\s+(?:show|find|propose|study)\b/i],
  ['official', /^\s*[一二三四五六七八九十]{1,3}、|（[一二三四五六七八九十]{1,3}）|现将|特此|各单位/m],
  ['fiction', /[「『“][^」』”]{2,40}[」』”]|(?:他|她)(?:说|问|答|笑|道)|said\s+[A-Z]|“/g],
  ['news', /记者|通讯员|本报讯|据悉|据.{2,6}报道/],
  ['tech', /```|`[a-z_]+\(|npm\s|git\s|http[s]?:\/\/|\bAPI\b/],
  ['chat', /【用户】|【ChatGPT】|【助手】|You said|ChatGPT said|User:|Assistant:/g],
]

export function detectGenre(text, label, metrics) {
  const sample = String(text || '')
  const scores = new Map()
  const bump = (genre, value) => scores.set(genre, (scores.get(genre) || 0) + value)

  const labelText = String(label || '')
  for (const [genre, pattern] of LABEL_CUES) {
    if (pattern.test(labelText)) bump(genre, 6)
  }
  if (sample) {
    for (const [genre, cues] of Object.entries(GENRE_CUES)) {
      let hits = 0
      for (const cue of cues) {
        const count = sample.toLowerCase().split(cue.toLowerCase()).length - 1
        if (count > 0) hits += Math.min(4, count)
      }
      if (hits > 0) bump(genre, Math.min(18, hits * 0.8))
    }
    for (const [genre, pattern] of STRUCTURE_CUES) {
      const matches = sample.match(pattern)
      if (matches) bump(genre, Math.min(6, matches.length * 0.6))
    }
  }

  // 结构特征（统计指标）作为弱信号
  if (metrics) {
    if (metrics.headingRatio >= 3 && (metrics.headingLevels || []).some((level) => level === '一、' || level === '（一）')) bump('official', 3)
    if (metrics.avgSentence >= 28 && metrics.longRatio >= 20) bump('academic', 2)
    if (metrics.avgSentence <= 14 && metrics.shortRatio >= 55) bump('chat', 2)
    if (metrics.avgParagraph <= 25 && metrics.headingRatio < 2) bump('fiction', 1.5)
    if (metrics.terms && metrics.terms.some((item) => /^(theorem|lemma|fig|eq|table)$/i.test(item.term))) bump('academic', 1.5)
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1])
  const top = ranked[0]
  if (!top || top[1] < 3) return { genre: 'general', score: top ? top[1] : 0, confidence: 'low' }
  const margin = ranked.length > 1 ? top[1] - ranked[1][1] : top[1]
  return {
    genre: top[0],
    score: Math.round(top[1] * 10) / 10,
    confidence: margin >= 6 ? 'high' : margin >= 2.5 ? 'medium' : 'low',
  }
}

function tokensOf(value) {
  return String(value || '')
    .split(/[\\/\s·_\-—,，。.;；:：()（）[\]【】]+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2)
}

/**
 * 先判断消息属于哪个场景（体裁），再在该场景的素材集里选一个。
 * 这样「论文摘要」不会落到同属学术类的杂项素材上。
 */
export function genreScores(message) {
  const lower = String(message || '').toLowerCase()
  const scored = []
  for (const [genre, cues] of Object.entries(GENRE_CUES)) {
    if (cues.length === 0) continue
    const hits = []
    for (const cue of cues) {
      if (cue.length >= 2 && lower.includes(cue.toLowerCase())) hits.push(cue)
    }
    if (hits.length > 0) scored.push({ genre, hits, score: Math.min(15, hits.length * 2.2) })
  }
  scored.sort((a, b) => b.score - a.score)
  if (scored.length === 0) return { genre: null, hits: [], score: 0, margin: 0, ranked: [] }
  const margin = scored.length > 1 ? scored[0].score - scored[1].score : scored[0].score
  return { ...scored[0], margin, ranked: scored }
}


/** 每个风格集的得分（面板与排查用）。 */
export function scoreSets(sets, message) {
  const text = String(message || '')
  const lower = text.toLowerCase()
  const scored = genreScores(text)
  const results = []
  for (const set of sets) {
    let score = 0
    const reasons = []
    const pathLabel = set.pathLabel || set.label || ''
    if (pathLabel && lower.includes(String(pathLabel).toLowerCase())) {
      score += 100
      reasons.push(`消息提到「${pathLabel}」`)
    } else {
      for (const token of tokensOf(pathLabel)) {
        if (lower.includes(token.toLowerCase())) {
          score += 40
          reasons.push(`消息提到「${token}」`)
        }
      }
    }
    if (scored.genre && scored.genre === set.genre) {
      score += scored.score
      reasons.push(`${GENRE_LABELS[set.genre] || '场景'}词：${scored.hits.slice(0, 3).join('、')}`)
    }
    const terms = Array.isArray(set.terms) ? set.terms : (set.metrics && set.metrics.terms ? set.metrics.terms.map((item) => item.term) : [])
    const termHits = []
    for (const term of terms.slice(0, 12)) {
      if (term && term.length >= 2 && lower.includes(term.toLowerCase())) termHits.push(term)
    }
    if (termHits.length > 0) {
      score += Math.min(6, termHits.length * 0.8)
      reasons.push(`素材常用词：${termHits.slice(0, 3).join('、')}`)
    }
    const documents = set.metrics && set.metrics.documents ? set.metrics.documents : 1
    score += Math.min(1.5, Math.log10(1 + documents) * 0.5)
    results.push({ id: set.id, label: set.label, genre: set.genre, score: Math.round(score * 10) / 10, reasons })
  }
  results.sort((a, b) => b.score - a.score)
  return results
}

/**
 * 选出本次要用的风格集。
 * @returns {{id:string, label:string, source:'manual'|'message'|'default', confidence:'high'|'medium'|'low', reason:string, ranked:object[]}}
 */
export function resolveScene(sets, message, pinnedId) {
  if (!Array.isArray(sets) || sets.length === 0) {
    return { id: null, label: '', source: 'default', confidence: 'low', reason: '', ranked: [], matched: false }
  }
  if (pinnedId && pinnedId !== 'auto') {
    const found = sets.find((set) => set.id === pinnedId)
    if (found) {
      return { id: found.id, label: found.label, source: 'manual', confidence: 'high', reason: `手动指定「${found.label}」`, ranked: [], matched: true }
    }
  }
  if (sets.length === 1) {
    const only = sets[0]
    return { id: only.id, label: only.label, source: 'default', confidence: 'high', reason: '', ranked: [], matched: true }
  }
  const text = String(message || '')
  if (!text.trim()) {
    const first = sets[0]
    return {
      id: first.id,
      label: first.label,
      source: 'default',
      confidence: 'low',
      reason: '尚未读取到本轮用户消息',
      ranked: [],
      matched: false,
    }
  }

  const lower = text.toLowerCase()

  // 1. 消息里点名了某个素材集（文件夹名、子文件夹名）
  for (const set of sets) {
    const pathLabel = set.pathLabel || set.label || ''
    if (pathLabel && lower.includes(String(pathLabel).toLowerCase())) {
      return { id: set.id, label: set.label, source: 'message', confidence: 'high', reason: `消息提到「${pathLabel}」`, ranked: [], matched: true }
    }
  }
  for (const set of sets) {
    for (const token of tokensOf(set.pathLabel || set.label || '')) {
      if (token.length >= 3 && lower.includes(token.toLowerCase())) {
        return { id: set.id, label: set.label, source: 'message', confidence: 'high', reason: `消息提到「${token}」`, ranked: [], matched: true }
      }
    }
  }

  // 2. 按场景（体裁）路由
  const scored = genreScores(text)
  if (scored.genre && scored.score >= 2.2) {
    const candidates = sets.filter((set) => set.genre === scored.genre)
    if (candidates.length > 0) {
      candidates.sort((a, b) => (b.metrics ? b.metrics.documents : 0) - (a.metrics ? a.metrics.documents : 0))
      const chosen = candidates[0]
      const reasons = [`${GENRE_LABELS[scored.genre] || '场景'}词：${scored.hits.slice(0, 3).join('、')}`]
      if (candidates.length > 1) reasons.push(`同类共 ${candidates.length} 个集，取素材最多的`)
      const confidence = scored.score >= 6.4 && scored.margin >= 2 ? 'high' : scored.score >= 4.2 ? 'medium' : 'low'
      return { id: chosen.id, label: chosen.label, source: 'message', confidence, reason: reasons.join('；'), ranked: candidates, matched: true }
    }
    // 消息场景在素材库里没有对应集：退到素材最多的集，并降低把握
    const fallback = [...sets].sort((a, b) => (b.metrics ? b.metrics.documents : 0) - (a.metrics ? a.metrics.documents : 0))[0]
    return {
      id: fallback.id,
      label: fallback.label,
      source: 'default',
      confidence: 'low',
      reason: `消息像「${GENRE_LABELS[scored.genre] || scored.genre}」，但素材库里没有这类素材`,
      ranked: [],
      matched: false,
    }
  }

  // 3. 没有明显场景词：取素材最多的集，交给提示词里的场景对照表兜底
  const fallback = [...sets].sort((a, b) => (b.metrics ? b.metrics.documents : 0) - (a.metrics ? a.metrics.documents : 0))[0]
  return {
    id: fallback.id,
    label: fallback.label,
    source: 'default',
    confidence: 'low',
    reason: '消息里没有明显的场景词',
    ranked: scoreSets(sets, text),
    matched: false,
  }
}

export function genreLabel(genre) {
  return GENRE_LABELS[genre] || GENRE_LABELS.general
}
