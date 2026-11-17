/**
 * 文风分析：把素材文本折算成可写进系统提示的「文风指纹」+ 风格样例。
 *
 * 全部是本地确定性统计，不调用任何模型，因此换电脑、断网也能用，
 * 且同一条素材每次得到同样的结果。
 *
 * v1.1：按素材语言（中文 / 英文 / 混合）分别取统计口径——中文按字、英文按词，
 * 并按场景（学术论文、机关文书、小说叙事、口语对话、新闻、技术文档）调整写作规则。
 */

const SENTENCE_END_CJK = /[。！？]/
const HEADING = /^\s*(?:[一二三四五六七八九十]{1,3}、|（[一二三四五六七八九十]{1,3}）|\([一二三四五六七八九十]{1,3}\)|\d{1,2}(?:\.\d+)*[.、．\s]|第[一二三四五六七八九十]{1,3}[章节部分]|(?:chapter|section|appendix|part)\s+[0-9ivxlc]+)/i
const ITEM_MARK = /^\s*(?:一是|二是|三是|四是|五是|六是|其一|其二|此外|同时|另外)/

const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'et al', 'al', 'fig', 'figs', 'eq', 'eqs', 'ref', 'refs', 'vs', 'cf', 'sec', 'secs',
  'chap', 'ch', 'pp', 'p', 'vol', 'no', 'dr', 'mr', 'mrs', 'ms', 'prof', 'st', 'approx', 'ca', 'resp',
  'phys', 'rev', 'lett', 'nat', 'sci', 'adv', 'comm', 'appl', 'j', 'a', 'b', 'c', 'd', 'ed', 'eds', 'etc',
])

const LINK_WORDS_ZH = [
  '根据', '按照', '依据', '为进一步', '现将', '现就', '有关', '其中', '同时', '因此',
  '确保', '进一步', '切实', '有效', '结合', '针对', '通过', '分别', '累计', '予以',
  '特此', '报送', '要求', '加强对', '推进', '落实', '发挥', '提升', '规范', '健全',
  '统筹', '聚焦', '着力', '坚持', '围绕', '服务', '推动', '强化', '完善', '严格',
]

const LINK_WORDS_EN = [
  'however', 'therefore', 'thus', 'moreover', 'furthermore', 'in addition', 'consequently',
  'respectively', 'whereas', 'while', 'because', 'although', 'in contrast', 'as a result',
  'for instance', 'in particular', 'on the other hand', 'we find', 'we show', 'we propose',
  'this suggests', 'it follows', 'note that', 'in this work', 'namely', 'overall',
]

const STOP_TERMS = new Set([
  '我们', '他们', '可以', '以及', '进行', '有关', '相关', '工作', '问题', '情况',
  '要求', '其中', '同时', '按照', '根据', '对于', '由于', '因此', '但是', '而且',
  '并且', '或者', '如果', '虽然', '已经', '正在', '没有', '不是', '就是', '这些',
  '那些', '这个', '那个', '一个', '一种', '第一', '第二', '第三', '一是', '二是',
  '三是', '十分', '非常', '目前', '以来', '期间', '方面', '内容', '主要', '重要',
  '不断', '继续', '全面', '认真', '积极', '各项',
])

const STOP_WORDS_EN = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was', 'one',
  'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now', 'old', 'see', 'two',
  'way', 'who', 'boy', 'did', 'its', 'let', 'put', 'say', 'she', 'too', 'use', 'that', 'with', 'have',
  'this', 'will', 'your', 'from', 'they', 'know', 'want', 'been', 'good', 'much', 'some', 'time',
  'very', 'when', 'come', 'here', 'just', 'like', 'long', 'make', 'many', 'more', 'only', 'over',
  'such', 'take', 'than', 'them', 'well', 'were', 'what', 'would', 'there', 'their', 'about',
  'which', 'could', 'other', 'these', 'those', 'then', 'into', 'also', 'each', 'both', 'after',
  'where', 'being', 'under', 'same', 'even', 'most', 'find', 'show', 'used', 'using', 'based',
  'result', 'results', 'figure', 'table', 'section', 'however', 'therefore', 'thus', 'fig',
])

const STOP_CHARS = new Set('的了着过和与及或在是有为以对于把被让使就都也还很更最不没这那某个些种样么呢吗吧啊上下中'.split(''))

const PUNCT_KEYS = [
  [['，', ','], '逗号'],
  [['、'], '顿号'],
  [['；', ';'], '分号'],
  [['：', ':'], '冒号'],
  [['（', '('], '括号'],
  [['“', '”', '「', '"'], '引号'],
  [['《'], '书名号'],
  [['—', '–'], '破折号'],
  [['！', '!'], '感叹号'],
  [['？', '?'], '问号'],
]

export const INTENSITIES = ['lite', 'standard', 'strict']

export const UNIT_ZH = '字'
export const UNIT_EN = '词'

/* ------------------------------------------------------------------ */
/* 基础统计                                                            */
/* ------------------------------------------------------------------ */

function countUnits(text) {
  const source = String(text || '')
  const cjk = source.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)
  const words = source.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)
  return (cjk ? cjk.length : 0) + (words ? words.length : 0)
}

function countChars(text) {
  return [...String(text || '')].filter((char) => !/\s/.test(char)).length
}

function isAbbreviationBefore(buffer) {
  const match = /([A-Za-z][A-Za-z.]*)$/.exec(buffer.slice(0, -1))
  if (!match) return false
  const word = match[1].toLowerCase()
  if (ABBREVIATIONS.has(word)) return true
  return /^[a-z]$/.test(word)
}

export function splitSentences(paragraph) {
  const text = String(paragraph || '')
  const parts = []
  let buffer = ''
  const chars = [...text]
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]
    buffer += char
    if (SENTENCE_END_CJK.test(char)) {
      if (buffer.trim()) parts.push(buffer.trim())
      buffer = ''
      continue
    }
    if (char === '.' || char === '!' || char === '?') {
      const next = chars[index + 1]
      const atEnd = next === undefined || /\s/.test(next) || /["'”’)\]】]/.test(next)
      if (char === '.' && !atEnd) continue
      if (!atEnd) continue
      if (char === '.' && index >= 2 && /\d/.test(chars[index - 1]) && /\d/.test(chars[index - 2])) continue
      if (char === '.' && isAbbreviationBefore(buffer)) continue
      if (buffer.trim()) parts.push(buffer.trim())
      buffer = ''
    }
  }
  if (buffer.trim()) parts.push(buffer.trim())
  return parts
}

function percentile(sorted, ratio) {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)))
  return sorted[index]
}

function average(values) {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function round(value, digits = 0) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function countAny(text, chars) {
  let count = 0
  for (const char of text) if (chars.includes(char)) count += 1
  return count
}

const BOUNDARY = '\u0000'

function entropy(neighbourCounts) {
  let total = 0
  for (const count of neighbourCounts.values()) total += count
  if (total === 0) return 0
  let value = 0
  for (const count of neighbourCounts.values()) {
    const p = count / total
    value -= p * Math.log(p)
  }
  return value
}

/**
 * 用左右邻字熵找「像一个词」的片段：真正的词两头接的字五花八门（熵高），
 * 从词中间截出来的片段永远接着同一个字（熵接近 0），这样就能自动剔除
 * "业农村""农村部"这类跨词片段，不需要中文分词词典。
 */
function termFrequency(documents) {
  const stats = new Map()
  for (const doc of documents) {
    for (const paragraph of doc.paragraphs) {
      for (const run of paragraph.match(/[\u4e00-\u9fff]+/g) || []) {
        for (let size = 2; size <= 4; size += 1) {
          for (let i = 0; i + size <= run.length; i += 1) {
            const term = run.slice(i, i + size)
            if (STOP_TERMS.has(term)) continue
            if (STOP_CHARS.has(term[0]) || STOP_CHARS.has(term[term.length - 1])) continue
            let entry = stats.get(term)
            if (!entry) {
              entry = { term, count: 0, left: new Map(), right: new Map() }
              stats.set(term, entry)
            }
            entry.count += 1
            const left = i > 0 ? run[i - 1] : BOUNDARY
            const right = i + size < run.length ? run[i + size] : BOUNDARY
            entry.left.set(left, (entry.left.get(left) || 0) + 1)
            entry.right.set(right, (entry.right.get(right) || 0) + 1)
          }
        }
      }
    }
  }

  const scored = []
  for (const entry of stats.values()) {
    if (entry.count < 2) continue
    const left = entropy(entry.left)
    const right = entropy(entry.right)
    const boundary = Math.min(left, right)
    if (boundary < 0.55) continue
    scored.push({
      term: entry.term,
      count: entry.count,
      score: Math.log(entry.count + 1) * (boundary + 0.35) + (entry.term.length - 2) * 0.25,
    })
  }
  scored.sort((a, b) => b.score - a.score || b.count - a.count)

  const pick = (minLength, maxLength, limit) => {
    const chosen = []
    for (const item of scored) {
      if (item.term.length < minLength || item.term.length > maxLength) continue
      if (chosen.some((other) => other.term.includes(item.term) || item.term.includes(other.term))) continue
      chosen.push(item)
      if (chosen.length >= limit) break
    }
    return chosen.map((item) => ({ term: item.term, count: item.count }))
  }

  return {
    bigrams: pick(2, 2, 14),
    phrases: pick(3, 5, 10),
  }
}

const REFERENCES_NOISE = new Set([
  'phys', 'rev', 'lett', 'fig', 'figs', 'eq', 'eqs', 'table', 'arxiv', 'nat', 'sci', 'adv', 'commun',
  'appl', 'vol', 'pp', 'doi', 'http', 'https', 'university', 'college', 'department', 'institute',
  'email', 'wang', 'zhang', 'liu', 'yang', 'chen', 'zhou', 'huang', 'zhao', 'wu', 'lin', 'xu', 'sun',
  'li', 'gao', 'guo', 'luo', 'song', 'tang', 'deng', 'feng', 'cao', 'peng', 'jiang', 'shen', 'han',
])

/** 英文常用词（去掉功能词、参考文献缩写与专有名词）。 */
function englishTerms(documents, limit = 14) {
  const counts = new Map()
  const lowercaseCounts = new Map()
  for (const doc of documents) {
    for (const paragraph of doc.paragraphs) {
      const words = paragraph.match(/[A-Za-z][A-Za-z'-]{2,}/g) || []
      for (const raw of words) {
        const word = raw.toLowerCase()
        if (STOP_WORDS_EN.has(word)) continue
        if (REFERENCES_NOISE.has(word)) continue
        counts.set(word, (counts.get(word) || 0) + 1)
        if (/^[a-z]/.test(raw)) lowercaseCounts.set(word, (lowercaseCounts.get(word) || 0) + 1)
      }
    }
  }
  return [...counts.entries()]
    .filter(([word, count]) => count >= 2 && (lowercaseCounts.get(word) || 0) / count >= 0.4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }))
}

/** 英文常见两词组合（如 "we find"、"band structure"）。 */
function englishPhrases(documents, limit = 8) {
  const counts = new Map()
  for (const doc of documents) {
    for (const paragraph of doc.paragraphs) {
      const words = paragraph.match(/[A-Za-z][A-Za-z'-]+/g) || []
      for (let i = 0; i + 1 < words.length; i += 1) {
        const first = words[i].toLowerCase()
        const second = words[i + 1].toLowerCase()
        if (STOP_WORDS_EN.has(first) || STOP_WORDS_EN.has(second)) continue
        if (REFERENCES_NOISE.has(first) || REFERENCES_NOISE.has(second)) continue
        if (first.length < 3 || second.length < 3) continue
        const phrase = `${first} ${second}`
        counts.set(phrase, (counts.get(phrase) || 0) + 1)
      }
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }))
}

export function detectLanguage(text) {
  const sample = String(text || '')
  let cjk = 0
  let latin = 0
  for (const char of sample.slice(0, 20000)) {
    if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(char)) cjk += 1
    else if (/[A-Za-z]/.test(char)) latin += 1
  }
  const total = cjk + latin
  const cjkRatio = total === 0 ? 0 : cjk / total
  if (cjkRatio >= 0.55) return { language: 'zh', cjkRatio }
  if (cjkRatio <= 0.15) return { language: 'en', cjkRatio }
  return { language: 'mixed', cjkRatio }
}

/**
 * 统计一份素材集合的文风特征。
 * @param {{name:string, paragraphs:string[], chars:number}[]} documents
 */
/** 统计只取一部分文字（均匀抽样），几十万字的库也能秒出结果。 */
function sampleForStats(documents, budget = 160000) {
  if (documents.length === 0) return documents
  const perDoc = Math.max(1500, Math.floor(budget / documents.length))
  return documents.map((doc) => {
    let used = 0
    const paragraphs = []
    const total = doc.paragraphs.length
    const target = Math.max(12, Math.ceil(perDoc / 50))
    const step = Math.max(1, Math.floor(total / target))
    for (let index = 0; index < total && used < perDoc; index += step) {
      const paragraph = doc.paragraphs[index]
      paragraphs.push(paragraph)
      used += paragraph.length
    }
    return { name: doc.name, paragraphs, chars: used }
  })
}

export function analyse(documents) {
  const source = documents.filter((doc) => doc.paragraphs.length > 0)
  // 总量按全部素材算，统计细节按抽样算（几十万字的库也能秒出结果）
  const totals = { chars: 0, charCount: 0, paragraphs: 0 }
  for (const doc of source) {
    for (const paragraph of doc.paragraphs) {
      totals.chars += countUnits(paragraph)
      totals.charCount += paragraph.replace(/\s/g, '').length
      totals.paragraphs += 1
    }
  }
  const usable = sampleForStats(source)
  const allText = usable.map((doc) => doc.paragraphs.join('\n')).join('\n')
  const languageInfo = detectLanguage(allText)
  const language = languageInfo.language
  const unit = language === 'en' ? UNIT_EN : UNIT_ZH
  const paragraphs = usable.flatMap((doc) => doc.paragraphs.map((text) => ({ text, doc: doc.name })))

  const thresholds = language === 'en'
    ? { short: 12, long: 35, veryLong: 45 }
    : { short: 15, long: 60, veryLong: 80 }

  const sentences = []
  for (const paragraph of paragraphs) {
    for (const sentence of splitSentences(paragraph.text)) {
      const length = countUnits(sentence)
      if (length >= (language === 'en' ? 3 : 4)) sentences.push({ text: sentence, length, doc: paragraph.doc })
    }
  }
  const lengths = sentences.map((item) => item.length).sort((a, b) => a - b)
  const paragraphLengths = paragraphs
    .map((item) => countUnits(item.text))
    .filter((value) => value >= 10)
    .sort((a, b) => a - b)

  const shortCount = sentenceCount(lengths, (value) => value <= thresholds.short)
  const longCount = sentenceCount(lengths, (value) => value >= thresholds.long)
  const myCount = sentenceCount(lengths, (value) => value >= thresholds.veryLong)

  const headingParagraphs = paragraphs.filter((item) => HEADING.test(item.text))
  const itemMarkParagraphs = paragraphs.filter((item) => ITEM_MARK.test(item.text))

  const punctuation = {}
  for (const [chars, label] of PUNCT_KEYS) {
    punctuation[label] = countAny(allText, chars)
  }
  const charCount = Math.max(1, countChars(allText))
  for (const label of Object.keys(punctuation)) {
    punctuation[label] = round((punctuation[label] / charCount) * 1000, 1)
  }

  const linkSource = language === 'en' ? LINK_WORDS_EN : LINK_WORDS_ZH
  const linkCounts = linkSource
    .map((word) => ({ word, count: allText.toLowerCase().split(word.toLowerCase()).length - 1 }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)

  const headingLevels = []
  if (paragraphs.some((item) => /^\s*[一二三四五六七八九十]{1,3}、/.test(item.text))) headingLevels.push('一、')
  if (paragraphs.some((item) => /^\s*（[一二三四五六七八九十]{1,3}）/.test(item.text))) headingLevels.push('（一）')
  if (paragraphs.some((item) => /^\s*\d{1,2}(?:\.\d+)*[.、．]/.test(item.text))) headingLevels.push('1.')
  if (paragraphs.some((item) => /^(?:chapter|chapter\s+\d+|section\s+\d+)/i.test(item.text))) headingLevels.push('Chapter/Section')

  const termStats = language === 'en' ? { bigrams: englishTerms(usable), phrases: englishPhrases(usable) } : termFrequency(usable)

  const metrics = {
    documents: source.length,
    paragraphs: totals.paragraphs,
    chars: totals.chars,
    charCount: totals.charCount,
    unit,
    language,
    cjkRatio: round(languageInfo.cjkRatio, 2),
    thresholds,
    sentences: lengths.length,
    avgSentence: round(average(lengths), 1),
    medianSentence: percentile(lengths, 0.5),
    p25Sentence: percentile(lengths, 0.25),
    p75Sentence: percentile(lengths, 0.75),
    shortRatio: lengths.length ? round((shortCount / lengths.length) * 100) : 0,
    longRatio: lengths.length ? round((longCount / lengths.length) * 100) : 0,
    veryLongRatio: lengths.length ? round((myCount / lengths.length) * 100) : 0,
    avgParagraph: round(average(paragraphLengths), 1),
    medianParagraph: percentile(paragraphLengths, 0.5),
    headingRatio: paragraphs.length ? round((headingParagraphs.length / paragraphs.length) * 100) : 0,
    itemMarkRatio: paragraphs.length ? round((itemMarkParagraphs.length / paragraphs.length) * 100) : 0,
    headingLevels,
    punctuation,
    linkWords: linkCounts,
    terms: termStats.bigrams,
    phrases: termStats.phrases,
    yearMentions: (allText.match(/\d{4}年/g) || []).length,
    percentMentions: (allText.match(/％|%/g) || []).length,
    sampleNames: usable.map((doc) => doc.name).slice(0, 8),
  }

  return metrics
}

function sentenceCount(sorted, predicate) {
  let count = 0
  for (const value of sorted) if (predicate(value)) count += 1
  return count
}

/* ------------------------------------------------------------------ */
/* 场景（体裁）规则                                                    */
/* ------------------------------------------------------------------ */

export const GENRES = ['academic', 'official', 'fiction', 'chat', 'news', 'tech', 'general']

export const GENRE_LABELS = {
  academic: '学术论文',
  official: '机关文书',
  fiction: '小说叙事',
  chat: '口语对话',
  news: '新闻资讯',
  tech: '技术文档',
  general: '通用书面语',
}

const RULES_ACADEMIC = `### 一、语体与写法
1. 语体：学术论文体，准确、克制、书面化；以论证推进，先给结论或判断，再给依据、条件与适用范围。
2. 结构：按素材的章节与编号习惯组织（如 引言—方法—结果—讨论），小节标题用名词短语，不写口号式标题。
3. 术语：同一概念全程用同一个术语，首次出现给全称与缩写；公式、变量、单位、引用编号（如 [12]、式(3)、图 2）按素材格式书写。
4. 表述：给出量化结果与成立条件（在何种假设、参数、边界条件下），不确定的结论写明局限；不用“众所周知”“不言而喻”“显然”。
5. 语言：素材若为英文，输出语言以用户当次要求为准（用户用中文提问就用中文写同等学术语体），不整段照搬英文原句。`

const RULES_OFFICIAL = `### 一、语体与写法
1. 语体：规范、平实、流畅的现代汉语书面语，以机关文书、工作情况报告的口吻行文；陈述事实、交代做法、说明依据与结果，不渲染、不抒情、不铺陈。
2. 称呼与视角：直接给结论和内容，不称呼读者、不寒暄、不预告“我将从几个方面说明”、不复述用户的问题。
3. 结构与序号：确需分条时按素材的层级习惯使用“一、”“（一）”“1.”；层级不超过三级；每条标题下要有实质内容，不设空转的小标题。
4. 用词：以素材中的常用词为准，同一概念前后用同一个词；数字、时间、单位、机构名称、文件名按素材写法书写（文件名用书名号，引语用全角引号）。
5. 段落：自然成段，长短错落，不强行每段三点、不追求段落等长；信息密度高，删掉可以删的句子。`

const RULES_FICTION = `### 一、语体与写法
1. 语体：叙事体，用场景、动作、对话与感官细节推进；不概括、不总结、不替人物解释心理。
2. 视角：人称与时态跟素材一致；同一场景内不跳视角、不突然全知。
3. 句子：句长按素材的节奏，长短相间；对话独立成段，叙述与对话交替，提示语克制，不堆“他冷冷地说”“仿佛在诉说什么”。
4. 细节：用具体名词与动作代替形容词评价；环境描写服务于动作和情绪，不写与情节无关的景物堆叠。
5. 对话：口语化、有信息量，不复述书面语腔的对白；不写总结性的收尾抒发。`

const RULES_CHAT = `### 一、语体与写法
1. 语体：口语、直接、短句；先回应对方的话，再补充信息，不写成小作文。
2. 不铺垫、不客套，不用“首先/其次/最后”，该一句话就一句话。
3. 语气词、标点、表情按素材的使用频率，素材少用感叹号就不用感叹号。
4. 称呼与口头禅按素材的习惯，但不刻意模仿个别人名与真实身份。`

const RULES_NEWS = `### 一、语体与写法
1. 语体：新闻体，倒金字塔；首段给出最重要的事实（谁、何时、何地、何事、结果）。
2. 客观陈述，引语标明来源；不用第一人称评论，不堆“据悉”“值得一提的是”。
3. 段落短，一句一事；数字、单位、机构全称按素材写法。`

const RULES_TECH = `### 一、语体与写法
1. 语体：技术文档体，先给做法与结论，再给原因与细节；句子短，术语用素材原词。
2. 步骤用编号；命令、代码、路径、参数原样保留，不翻译、不改写。
3. 说明为什么这样做、出问题怎么查；不写营销式形容词。`

const RULES_GENERAL = `### 一、语体与写法
1. 语体：规范、平实、流畅的现代汉语书面语；陈述事实、交代做法、说明依据与结果，不渲染、不抒情、不铺陈。
2. 称呼与视角：直接给结论和内容，不称呼读者、不寒暄、不预告“我将从几个方面说明”、不复述用户的问题。
3. 结构与序号：确需分条时按素材的层级习惯使用“一、”“（一）”“1.”；层级不超过三级。
4. 用词：以素材中的常用词为准，同一概念前后用同一个词；数字、时间、单位、机构名称按素材写法书写。
5. 段落：自然成段，长短错落，不强行每段三点、不追求段落等长；信息密度高，删掉可以删的句子。`

const GENRE_RULES = {
  academic: RULES_ACADEMIC,
  official: RULES_OFFICIAL,
  fiction: RULES_FICTION,
  chat: RULES_CHAT,
  news: RULES_NEWS,
  tech: RULES_TECH,
  general: RULES_GENERAL,
}

const RULES_BAN = `### 二、必须避开的“AI 腔”
1. 不用“首先、其次、再次、最后”“总之、综上所述、由此可见、不难看出、值得注意的是、需要强调的是”这类套话开头与过渡。
2. 不用“不仅……更是……”“既是……也是……”“如同……一般”“犹如”“宛若”等比喻、拟人与对偶修辞。
3. 不堆砌“赋能、抓手、闭环、生态、底层逻辑、组合拳、注入新动能、焕新升级”一类空转词。
4. 不用破折号引出抒情式补充，不用“其实、说实话、简单来说、大家可以理解为”等口语插入语（素材本身如此则除外）。
5. 不写空洞的收尾段，不写“希望这些内容对你有帮助”“如需进一步了解请告知”之类客套；需要时只给下一步的具体事项。
6. 不为了好看而排比、不为了整齐而三点式罗列；不确定的地方直说依据不足，不用“可能、也许、或许”层层叠加以求稳妥。
7. 不使用表情符号、花哨符号、无意义的加粗标题。`

const RULES_STRICT_EXTRA = `### 三、更严的约束
1. 句长向素材靠拢：以中长句为主，一句话讲完一件事，句内以逗号、顿号分层，少用短句连击。
2. 每段开头直入事实或判断，不用“随着……”“在当今……”“众所周知”起句。
3. 复核全篇：删去所有形容词性的评价与情绪词，只留事实、依据、做法、结论；删去与其他段落重复的判断。
4. 若用户只要一段或一句话，就只给一段或一句话，不加导语与总结。`

const LITE_EXTRA = '（本次为轻度模式：只调整语体与句式，保留必要的说明性文字。）'

const DISCIPLINE = [
  '### 使用纪律',
  '1. 上面所有样例只用于学习笔法与语感，严禁复述、改写、引用其中的具体案件、单位、人名、数据；素材内容不得当作事实写进回答。',
  '2. 素材与本次任务无关时，只借鉴语言习惯与结构习惯。',
  '3. 用户当次指令与本段冲突时，以用户当次指令为准；用户明确要求另一种文风或语言时，按用户要求。',
].join('\n')

/* ------------------------------------------------------------------ */
/* 提示词组装                                                          */
/* ------------------------------------------------------------------ */

function formatPercent(value) {
  return `${value}%`
}

function describeMetrics(metrics) {
  const unit = metrics.unit || UNIT_ZH
  const lines = []
  if (metrics.sentences > 0) {
    lines.push(
      `- 句长：平均 ${metrics.avgSentence} ${unit}，中位 ${metrics.medianSentence} ${unit}；` +
        `短句（≤${metrics.thresholds ? metrics.thresholds.short : 15} ${unit}）占 ${formatPercent(metrics.shortRatio)}，` +
        `长句（≥${metrics.thresholds ? metrics.thresholds.long : 60} ${unit}）占 ${formatPercent(metrics.longRatio)}。`,
    )
  }
  if (metrics.paragraphs > 0) {
    lines.push(
      `- 段落：平均 ${metrics.avgParagraph} ${unit}，中位 ${metrics.medianParagraph} ${unit}；` +
        (metrics.headingRatio > 0
          ? `带序号的段落占 ${formatPercent(metrics.headingRatio)}，`
          : '几乎不用序号标题，') +
        (metrics.itemMarkRatio > 0 ? `“一是/二是”式并列占 ${formatPercent(metrics.itemMarkRatio)}。` : '少用“一是/二是”式并列。'),
    )
  }
  if (metrics.headingLevels.length > 0) {
    lines.push(`- 层级习惯：${metrics.headingLevels.join(' → ')}，不超过三级。`)
  } else {
    lines.push('- 层级习惯：素材基本不设序号标题，连续行文为主。')
  }
  const punctParts = []
  for (const [label, per] of Object.entries(metrics.punctuation)) {
    if (per >= 0.5) punctParts.push(`${label} ${per}‰`)
  }
  if (punctParts.length > 0) lines.push(`- 标点密度（每千${unit}）：${punctParts.join('，')}。`)
  const rare = []
  if ((metrics.punctuation.感叹号 || 0) < 0.5) rare.push('感叹号')
  if ((metrics.punctuation.问号 || 0) < 0.5) rare.push('问号')
  if ((metrics.punctuation.破折号 || 0) < 0.5) rare.push('破折号')
  if (rare.length > 0) lines.push(`- 素材几乎不用：${rare.join('、')}。`)
  if (metrics.linkWords.length > 0) {
    lines.push(`- 高频衔接与惯用语：${metrics.linkWords.map((item) => `${item.word}(${item.count})`).join('、')}。`)
  }
  if (metrics.terms.length > 0) {
    lines.push(`- 常用词（用词以此为准）：${metrics.terms.map((item) => item.term).join('、')}。`)
  }
  if (metrics.phrases && metrics.phrases.length > 0) {
    lines.push(`- 常见词组（同一事务按这些说法称呼）：${metrics.phrases.map((item) => item.term).join('、')}。`)
  }
  if (metrics.language === 'en') {
    lines.push('- 数字与单位：数字用阿拉伯数字，单位、符号、缩写按素材原样；句间衔接用素材里的连接词，不用中译英的句式。')
  } else if (metrics.yearMentions > 0 || metrics.percentMentions > 0) {
    lines.push('- 数字写法：年份写“2024年”式，数量用阿拉伯数字，比例用“%”，计量单位用汉字（起、件、个、人次、万元）。')
  }
  return lines
}

function looksLikeProse(text) {
  const value = String(text || '')
  if (/^\[\d+\]/.test(value)) return false
  if (/^\s*(?:doi|https?:\/\/|arxiv)/i.test(value)) return false
  if (/arXiv|University|College|Department|Institute|E-?mail|@\w+\./i.test(value)) return false
  if ((value.match(/\b[A-Z][a-z]{1,12},/g) || []).length >= 3) return false
  const digits = (value.match(/[0-9]/g) || []).length
  const brackets = (value.match(/[[\]（）()]/g) || []).length
  if (digits / Math.max(1, value.length) > 0.12) return false
  if (brackets / Math.max(1, value.length) > 0.1) return false
  if (/(?:fig\.|table|eq\.)\s*\d/i.test(value) && value.length < 120) return false
  return true
}

function cjkRatioOf(text) {
  const value = String(text || '')
  let cjk = 0
  let total = 0
  for (const char of value) {
    if (/\s/.test(char)) continue
    total += 1
    if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(char)) cjk += 1
  }
  return total === 0 ? 0 : cjk / total
}

const QUESTION_START = /^(?:如何|怎么|怎样|为什么|能不能|是否|请问|有没有|可以|要不要|帮我|请帮|what|how|why|can you|could you|is it|are there)/i

function pickExcerpts(documents, limit, maxCharsEach, options = {}) {
  const genre = options.genre
  const language = options.language
  const candidates = []
  const seen = new Set()
  for (const doc of documents) {
    for (const paragraph of doc.paragraphs) {
      const length = countUnits(paragraph)
      if (length < 40 || length > 620) continue
      if (HEADING.test(paragraph) && length < 60) continue
      if (!looksLikeProse(paragraph)) continue
      if (/^#{1,6}\s/.test(paragraph)) continue
      // 素材语言与样例语言要一致（中英混排的库里别混入另一种语言的句子）
      const ratio = cjkRatioOf(paragraph)
      if (language === 'zh' && ratio < 0.25) continue
      if (language === 'en' && ratio > 0.2) continue
      // 对话场景学的是“怎么答”，不要拿提问当样例
      if (genre === 'chat') {
        if (/[?？]\s*$/.test(paragraph)) continue
        if (QUESTION_START.test(paragraph)) continue
        if (length < 70) continue
      }
      const key = paragraph.slice(0, 24)
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ doc: doc.name, text: paragraph })
    }
  }
  // 按文档轮转取，保证样例来自不同文书
  const byDoc = new Map()
  for (const item of candidates) {
    if (!byDoc.has(item.doc)) byDoc.set(item.doc, [])
    byDoc.get(item.doc).push(item)
  }
  const queues = [...byDoc.values()]
  const picked = []
  let guard = 0
  while (picked.length < limit && queues.some((queue) => queue.length > 0) && guard < 2000) {
    guard += 1
    for (const queue of queues) {
      if (picked.length >= limit) break
      const next = queue.shift()
      if (!next) continue
      picked.push({ doc: next.doc, text: truncateAtSentence(next.text, maxCharsEach) })
    }
  }
  return picked
}

function truncateAtSentence(text, maxChars) {
  if (text.length <= maxChars) return text
  const slice = text.slice(0, maxChars)
  const cut = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('；'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('. '),
    slice.lastIndexOf('; '),
  )
  if (cut > maxChars * 0.5) return slice.slice(0, cut + 1)
  return slice + '……'
}

function intensitySettings(intensity) {
  if (intensity === 'lite') return { excerpts: 2, excerptChars: 220, includeStrict: false, includeLite: true }
  if (intensity === 'strict') return { excerpts: 6, excerptChars: 320, includeStrict: true, includeLite: false }
  return { excerpts: 4, excerptChars: 280, includeStrict: false, includeLite: false }
}

function scenarioLine(entry) {
  const metrics = entry.metrics || {}
  const parts = []
  parts.push(`${GENRE_LABELS[entry.genre] || '通用书面语'}`)
  parts.push(metrics.language === 'en' ? '英文' : metrics.language === 'mixed' ? '中英混合' : '中文')
  if (metrics.avgSentence) parts.push(`平均句长 ${metrics.avgSentence} ${metrics.unit || UNIT_ZH}`)
  if (metrics.shortRatio >= 35) parts.push('短句多')
  else if (metrics.longRatio >= 25) parts.push('长句多')
  if (entry.excerpt) parts.push(`样例片段：“${truncateAtSentence(String(entry.excerpt).replace(/\s+/g, ' '), 70)}”`)
  return `- ${entry.label}（${parts.join('，')}）`
}

/**
 * 生成“文风镜像”段落的开头说明（随场景判定变化的部分，每次组装时重算）。
 */
export function buildSceneHeader(metrics, options = {}) {
  const set = options.set || {}
  const scene = options.scene || {}
  const genre = GENRES.includes(set.genre) ? set.genre : 'general'
  const dirLabel = options.dirName || '素材文件夹'
  const othersCount = Number(options.othersCount) || 0
  const header = ['## 文风镜像（已开启）']
  const languageNote = metrics.language === 'en' ? '英文素材' : metrics.language === 'mixed' ? '中英混合素材' : '中文素材'
  if (othersCount > 0) {
    const label = set.label ? `「${set.label}」` : '默认风格集'
    header.push(
      `本次按素材文风书写。参考库《${dirLabel}》识别到 ${othersCount + 1} 个场景，本次采用${label}：` +
        `${metrics.documents} 份、约 ${metrics.chars} ${metrics.unit}，判定为${GENRE_LABELS[genre]}（${languageNote}）。` +
        (scene.reason ? `判定依据：${scene.reason}。` : ''),
    )
    if (scene.confidence === 'low') {
      header.push('注意：场景判定把握不大，若本次任务明显属于下面“场景对照表”中的其他场景，按该场景的行文习惯写，不要混用两种风格。')
    }
  } else {
    header.push(
      `本次回答按用户提供的素材文风书写。素材来自《${dirLabel}》，共 ${metrics.documents} 份文书、` +
        `约 ${metrics.chars} ${metrics.unit}，判定为${GENRE_LABELS[genre]}（${languageNote}），以下为统计结果与笔法样例，全部来自该素材。`,
    )
  }
  return header.join('\n')
}

/**
 * 生成注入系统提示的整段文字。
 * @param {object} metrics 选中文风集的统计
 * @param {object} options { intensity, maxPromptChars, dirName, documents, set, scene, others }
 * @returns {{prompt:string, header:string, body:string, intensity:string, excerpts:number}}
 */
export function buildPrompt(metrics, options) {
  const intensity = INTENSITIES.includes(options.intensity) ? options.intensity : 'standard'
  const settings = intensitySettings(intensity)
  const maxChars = Number.isFinite(options.maxPromptChars) && options.maxPromptChars > 800
    ? options.maxPromptChars
    : 7000

  const set = options.set || {}
  const genre = GENRES.includes(set.genre) ? set.genre : 'general'
  const otherSets = Array.isArray(options.others) ? options.others : []
  const header = buildSceneHeader(metrics, { ...options, othersCount: otherSets.length })
  const bodyBudget = Math.max(900, maxChars - header.length - 2)

  const rules = [GENRE_RULES[genre] || RULES_GENERAL, RULES_BAN]
  if (settings.includeStrict) rules.push(RULES_STRICT_EXTRA)
  const ruleText = rules.join('\n\n') + (settings.includeLite ? `\n\n${LITE_EXTRA}` : '')

  const styleBlock = ['### ' + (settings.includeStrict ? '四' : '三') + '、本场景素材文风特征（统计结果）', ...describeMetrics(metrics)].join('\n')

  const footer = DISCIPLINE

  const compose = (excerpts, extraSets, budgetExtra) => {
    const parts = [ruleText, styleBlock]
    if (excerpts.length > 0) {
      const block = [
        '### ' + (settings.includeStrict ? '五' : '四') + '、风格样例（只学笔法，不得复述内容）',
        ...excerpts.map((item, index) => `【样例${index + 1}】${item.text}`),
      ].join('\n\n')
      parts.push(block)
    }
    if (extraSets.length > 0) {
      parts.push(
        [
          '### 场景对照表（仅当上面的场景判定有误时改用；一次只用一个场景的风格）',
          ...extraSets.map((entry) => scenarioLine(entry)),
        ].join('\n'),
      )
    }
    parts.push(footer)
    if (budgetExtra) parts.push(budgetExtra)
    return parts.join('\n\n')
  }

  let excerpts = pickExcerpts(
    (options.documents || []).map((doc) => ({ name: doc.name, paragraphs: doc.paragraphs })),
    settings.excerpts,
    settings.excerptChars,
    { genre, language: metrics.language },
  )
  let extraSets = otherSets.slice(0, 6)
  let body = compose(excerpts, extraSets, '')

  // 超预算：先裁样例，再裁场景对照表，最后硬截断
  while (body.length > bodyBudget && excerpts.length > 0) {
    excerpts = excerpts.slice(0, -1)
    body = compose(excerpts, extraSets, '')
  }
  while (body.length > bodyBudget && extraSets.length > 1) {
    extraSets = extraSets.slice(0, -1)
    body = compose(excerpts, extraSets, '')
  }
  if (body.length > bodyBudget) {
    body = Array.from(body).slice(0, bodyBudget).join('') + '\n\n（文风文件已按长度上限截断）'
  }
  return {
    prompt: header + '\n\n' + body,
    header,
    body,
    intensity,
    excerpts: excerpts.length,
  }
}

/** “本轮没认出场景”时用的提示：只给对照表与 AI 腔清单，不套用具体素材。 */
export function buildRoutingHeader(sets, options = {}) {
  const dirLabel = options.dirName || '参考库'
  const reason = options.reason || ''
  const header = ['## 文风镜像（已开启，本轮未确定场景）']
  header.push(
    `参考库《${dirLabel}》里有 ${sets.length} 个场景风格集；本轮没从消息里认出该用哪一类` +
      (reason ? `（${reason}）` : '') +
      '，所以不套用具体素材的统计与样例，只把各场景的笔法特征列在下面。',
  )
  return header.join('\n')
}

/** 场景未定时提示的固定部分（对照表 + AI 腔清单 + 使用纪律）。 */
export function buildRoutingBody(sets, options = {}) {
  const maxChars = Number.isFinite(options.maxPromptChars) && options.maxPromptChars > 800
    ? options.maxPromptChars
    : 7000
  const table = [
    '### 场景对照表（本次任务若属于其中一类，就按那一类的行文习惯写；不属于就不套用）',
    ...sets.slice(0, 8).map((entry) => scenarioLine(entry)),
    ...(sets.length > 8 ? [`- 另有 ${sets.length - 8} 个场景未列出。`] : []),
  ].join('\n')
  const parts = [table, RULES_BAN.replace('### 二、必须避开的', '### 必须避开的'), DISCIPLINE]
  let body = parts.join('\n\n')
  if (body.length > maxChars) body = Array.from(body).slice(0, maxChars).join('') + '\n\n（已按长度上限截断）'
  return body
}

/** 面板上显示的一行摘要。 */
export function summarise(metrics) {
  return {
    documents: metrics.documents,
    chars: metrics.chars,
    unit: metrics.unit || UNIT_ZH,
    language: metrics.language || 'zh',
    paragraphs: metrics.paragraphs,
    sentences: metrics.sentences,
    avgSentence: metrics.avgSentence,
    avgParagraph: metrics.avgParagraph,
    shortRatio: metrics.shortRatio,
    terms: metrics.terms.slice(0, 6).map((item) => item.term),
    names: metrics.sampleNames,
  }
}
