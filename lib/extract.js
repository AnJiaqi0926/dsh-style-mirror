/**
 * 素材文本提取：把文件夹里的文档转成纯文本段落。
 *
 * 支持：.pdf（内置解析器；若系统里有 pdftotext 则优先用它）、
 * .docx / .docm（Zip + OpenXML）、.doc / .wps（OLE 复合文档 / Word 97 二进制）、
 * .txt / .md / .csv / .json（纯文本）、.html / .htm（去标签）。
 * 只用 Node 内置模块，不引入任何依赖，方便拷到别的电脑直接用。
 */

import { execFile, spawnSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'
import path from 'node:path'

import { extractPdfText, pdfTextQuality } from './pdf.js'

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.csv', '.json', '.yml', '.yaml', '.log'])
const HTML_EXTENSIONS = new Set(['.html', '.htm', '.xhtml'])
const DOCX_EXTENSIONS = new Set(['.docx', '.docm', '.dotx'])
const OLE_EXTENSIONS = new Set(['.doc', '.wps', '.wpt', '.dot'])
const PDF_EXTENSIONS = new Set(['.pdf'])

export const SUPPORTED_EXTENSIONS = [
  ...PDF_EXTENSIONS,
  ...DOCX_EXTENSIONS,
  ...OLE_EXTENSIONS,
  ...TEXT_EXTENSIONS,
  ...HTML_EXTENSIONS,
]

const MAX_DOCUMENT_CHARS = 400000

export function isSupported(fileName) {
  return SUPPORTED_EXTENSIONS.includes(path.extname(String(fileName || '')).toLowerCase())
}

/** 一份素材文件的提取结果。 */
export function makeDocument(name, text, extra) {
  const paragraphs = normaliseParagraphs(text)
  return {
    name,
    paragraphs,
    chars: paragraphs.reduce((sum, item) => sum + item.length, 0),
    ...(extra && typeof extra === 'object' ? extra : {}),
  }
}

export async function extractFile(absolutePath, options = {}) {
  const name = path.basename(absolutePath)
  const ext = path.extname(name).toLowerCase()
  const bytes = await readFile(absolutePath)
  if (bytes.length === 0) throw new Error('空文件（0 字节）')

  let text = ''
  let warnings = []
  // 扩展名不可靠：.docx 里可能是老 Word 的 OLE 容器，.doc 里也可能其实是 zip。
  const isPdfMagic = bytes.length > 4 && bytes.subarray(0, 5).toString('latin1') === '%PDF-'
  const isZipMagic = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  const isOleMagic = bytes.length > 8 && bytes.readUInt32LE(0) === 0xe011cfd0 && bytes.readUInt32LE(4) === 0xe11ab1a1
  if (isPdfMagic || (PDF_EXTENSIONS.has(ext) && !isZipMagic && !isOleMagic)) {
    const result = await extractPdf(name, absolutePath, bytes, options)
    text = result.text
    warnings = result.warnings
  } else if (isZipMagic) text = extractDocx(bytes)
  else if (isOleMagic) text = extractOleWord(bytes)
  else if (DOCX_EXTENSIONS.has(ext)) text = extractDocx(bytes)
  else if (OLE_EXTENSIONS.has(ext)) text = extractOleWord(bytes)
  else if (HTML_EXTENSIONS.has(ext)) text = stripHtml(bytes.toString('utf8'))
  else if (TEXT_EXTENSIONS.has(ext)) text = decodeText(bytes)
  else throw new Error(`不支持的文件类型：${ext || '(无扩展名)'}`)

  if (text.length > MAX_DOCUMENT_CHARS) text = text.slice(0, MAX_DOCUMENT_CHARS)
  if (/仅WPS能打开|此文件为私密文档|请使用WPS Office打开/.test(text)) {
    throw new Error('这是 WPS 加密/受限文档，读不到正文（请在 WPS 里另存为普通 Word 文件）')
  }
  return makeDocument(name, text, { warnings })
}

/* ------------------------------------------------------------------ */
/* PDF                                                                 */
/* ------------------------------------------------------------------ */

let pdftotextBinary /** @type {string|null|undefined} */

/**
 * 找系统里的 pdftotext（TeX Live / poppler 自带）。
 * 有就用它——它对字体编码、中文 CID 字体的处理比内置解析器更稳；
 * 找不到时退回内置解析器，保证换电脑也能读。
 */
export function findPdfToText() {
  if (pdftotextBinary !== undefined) return pdftotextBinary
  const candidates = []
  const fromEnv = process.env.DSM_PDFTOTEXT
  if (typeof fromEnv === 'string' && fromEnv.trim()) candidates.push(fromEnv.trim())
  candidates.push('pdftotext')
  if (process.platform === 'win32') {
    for (const root of ['C:\\texlive', 'C:\\Program Files\\poppler', 'C:\\poppler', 'C:\\Program Files\\poppler-24.02.0\\Library\\bin']) {
      try {
        const years = readdirSync(root)
        for (const year of years) candidates.push(path.join(root, year, 'bin', 'windows', 'pdftotext.exe'))
      } catch {
        /* 忽略 */
      }
      candidates.push(path.join(root, 'bin', 'pdftotext.exe'))
    }
  }
  for (const candidate of candidates) {
    try {
      if (candidate !== 'pdftotext' && !isFile(candidate)) continue
      const probe = spawnSync(candidate, ['-v'], { timeout: 4000, windowsHide: true })
      if (probe && (probe.status === 0 || probe.status === 99 || probe.error === undefined)) {
        pdftotextBinary = candidate
        return candidate
      }
    } catch {
      /* 继续试下一个 */
    }
  }
  pdftotextBinary = null
  return null
}

function isFile(candidate) {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

async function extractPdf(name, absolutePath, bytes, options) {
  const maxPages = clampInt(options.pdfMaxPages, 5, 400, 60)
  const mode = typeof options.pdfTool === 'string' ? options.pdfTool : 'auto'
  const warnings = []
  const attempts = []

  if (mode !== 'builtin' && mode !== 'off') {
    const binary = findPdfToText()
    if (binary) {
      const started = Date.now()
      try {
        const execFileAsync = promisify(execFile)
        const result = await execFileAsync(binary, ['-q', '-enc', 'UTF-8', '-nopgbrk', '-f', '1', '-l', String(maxPages), absolutePath, '-'], {
          timeout: 120000,
          windowsHide: true,
          maxBuffer: 96 * 1024 * 1024,
          encoding: 'utf8',
        })
        const text = result && typeof result.stdout === 'string' ? result.stdout : ''
        if (text.trim()) attempts.push({ tool: 'pdftotext', text, quality: pdfTextQuality(text), ms: Date.now() - started })
      } catch (error) {
        warnings.push('pdftotext 调用失败：' + messageOf(error))
      }
    }
  }

  if (mode !== 'off') {
    const started = Date.now()
    try {
      const result = extractPdfText(bytes, { maxPages })
      if (result.text.trim()) {
        attempts.push({ tool: 'builtin', text: result.text, quality: pdfTextQuality(result.text), ms: Date.now() - started })
      }
      if (result.warnings && result.warnings.length > 0) warnings.push(...result.warnings.slice(0, 2))
    } catch (error) {
      warnings.push('内置 PDF 解析失败：' + messageOf(error))
    }
  }

  if (attempts.length === 0) {
    throw new Error(warnings.length > 0 ? warnings[0] : `PDF 没有提取到文字：${name}`)
  }
  const poppler = attempts.find((item) => item.tool === 'pdftotext')
  const builtin = attempts.find((item) => item.tool === 'builtin')
  const best = poppler && poppler.quality >= 0.55 && poppler.text.trim().length >= 200 ? poppler : builtin || poppler
  if (best.quality < 0.5 || best.text.trim().length < 80) {
    throw new Error(`PDF 里没有可用的文字层（可能是扫描件或图片型 PDF）：${name}`)
  }
  return { text: reflowParagraphs(best.text), warnings }
}

/** PDF 抽出来的是一行一行，先按段落重新拼回去（换行不等于分段）。 */
function reflowParagraphs(text) {
  const lines = String(text || '').split(/\r?\n/)
  const paragraphs = []
  let buffer = ''
  const flush = () => {
    if (buffer.trim()) paragraphs.push(buffer.replace(/\s+/g, ' ').trim())
    buffer = ''
  }
  for (const rawLine of lines) {
    const line = rawLine.replace(/[ \t]+/g, ' ').trim()
    if (!line) {
      flush()
      continue
    }
    if (isHeadingLine(line)) {
      flush()
      paragraphs.push(line)
      continue
    }
    if (!buffer) {
      buffer = line
      continue
    }
    const endsTerminal = /[。！？!?；;：:…]["'”’）)]?$/.test(buffer) || /[.]["'”’）)]?$/.test(buffer)
    const startsLower = /^[a-z(（"“'‘[]/.test(line)
    if (!endsTerminal || startsLower) {
      buffer += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]$/.test(buffer) ? line : ' ' + line
    } else {
      flush()
      buffer = line
    }
  }
  flush()
  return paragraphs.join('\n\n')
}

function isHeadingLine(line) {
  if (line.length > 60) return false
  if (/^(\d+(?:\.\d+)*[.、)\s]|第[一二三四五六七八九十百]+[章节篇部]|[一二三四五六七八九十]{1,3}、|（[一二三四五六七八九十]{1,3}）)/.test(line)) return true
  if (/^(chapter|section|appendix|part)\s+[0-9ivxlc]+/i.test(line)) return true
  if (/^[A-Z0-9\s.,:&-]{6,50}$/.test(line) && /[A-Z]{2,}/.test(line)) return true
  return false
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/* ------------------------------------------------------------------ */
/* 段落与清洗                                                          */
/* ------------------------------------------------------------------ */

const CJK = '\u4e00-\u9fff\u3400-\u4dbf'
const KEEP_PUNCT = '，。、；：？！“”‘’（）《》〈〉—…·「」【】〔〕％%－-'

function normaliseParagraphs(raw) {
  const cleaned = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u000b/g, '\n')
    .replace(/\u000c/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, ' ')

  const paragraphs = []
  for (const block of cleaned.split(/\n+/)) {
    const line = block
      .replace(/[ \t]+/g, ' ')
      .trim()
    if (!line) continue
    // 只保留有实际内容的行：含汉字、字母或数字
    if (!new RegExp(`[${CJK}A-Za-z0-9]`).test(line)) continue
    if (line.length < 2) continue
    paragraphs.push(line)
  }
  return paragraphs
}

function decodeText(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString('utf8')
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString('utf16le')
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2))
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  const utf8 = bytes.toString('utf8')
  if (utf8.includes('\ufffd')) {
    // 非法 UTF-8 时按 GB18030 粗解（Node 支持 gb18030 解码需要 ICU，失败就退回 utf8）
    try {
      const gb = new TextDecoder('gb18030').decode(bytes)
      if (gb && !gb.includes('\ufffd')) return gb
    } catch {
      /* 忽略 */
    }
  }
  return utf8
}

function stripHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
}

/* ------------------------------------------------------------------ */
/* .docx：最小 Zip 读取 + word/document.xml 抽取                       */
/* ------------------------------------------------------------------ */

function readZipEntries(buffer) {
  const eocdMin = Math.max(0, buffer.length - 65557)
  let eocd = -1
  for (let i = buffer.length - 22; i >= eocdMin; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 docx（找不到 Zip 目录）')

  const total = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = new Map()

  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    entries.set(name, { method, compressedSize, localOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return { buffer, entries }
}

function readZipEntry(zip, name) {
  const entry = zip.entries.get(name)
  if (!entry) return undefined
  const buffer = zip.buffer
  const local = entry.localOffset
  if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`Zip 条目损坏：${name}`)
  const nameLength = buffer.readUInt16LE(local + 26)
  const extraLength = buffer.readUInt16LE(local + 28)
  const start = local + 30 + nameLength + extraLength
  const raw = buffer.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return raw
  if (entry.method === 8) return inflateRawSync(raw)
  throw new Error(`不支持的 Zip 压缩方式：${entry.method}`)
}

function xmlToText(xml) {
  const withoutControls = String(xml)
    .replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:delText[\s\S]*?<\/w:delText>/g, '')

  let output = ''
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>|<\/w:p>|<w:p(?:\s[^>]*)?\/>|<\/w:tc>|<w:noBreakHyphen\s*\/>/g
  let match
  while ((match = token.exec(withoutControls)) !== null) {
    const [raw, text] = match
    if (text !== undefined) output += decodeXmlEntities(text)
    else if (raw.startsWith('<w:tab')) output += ' '
    else if (raw.startsWith('</w:p') || raw.startsWith('<w:p')) output += '\n'
    else if (raw.startsWith('</w:tc')) output += ' '
    else if (raw.startsWith('<w:br') || raw.startsWith('<w:cr')) output += '\n'
    else if (raw.startsWith('<w:noBreakHyphen')) output += '-'
  }
  return output
}

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
}

function extractDocx(bytes) {
  const zip = readZipEntries(bytes)
  if (zip.entries.has('xl/workbook.xml') || zip.entries.has('xl/sharedStrings.xml')) {
    throw new Error('这是 Excel 表格（.xlsx），暂不支持作为文风素材')
  }
  const main = readZipEntry(zip, 'word/document.xml')
  if (!main) throw new Error('docx 缺少 word/document.xml')
  let text = xmlToText(main.toString('utf8'))

  // 脚注、尾注里的文字也算素材（可选，失败不影响主流程）
  for (const extra of ['word/footnotes.xml', 'word/endnotes.xml']) {
    try {
      const entry = readZipEntry(zip, extra)
      if (entry) text += '\n' + xmlToText(entry.toString('utf8'))
    } catch {
      /* 忽略 */
    }
  }
  return text
}

/* ------------------------------------------------------------------ */
/* .doc / .wps：OLE 复合文档 + Word 97 文本片段                        */
/* ------------------------------------------------------------------ */

function extractOleWord(bytes) {
  try {
    const cfb = readCompoundFile(bytes)
    if (cfb.stream('Workbook') || cfb.stream('Book')) throw new Error('这是 Excel 表格（.xls），暂不支持作为文风素材')
    const word = cfb.stream('WordDocument')
    if (!word) throw new Error('缺少 WordDocument 流')

    const flags = word.readUInt16LE(0x000a)
    const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table'
    const table = cfb.stream(tableName) || cfb.stream('1Table') || cfb.stream('0Table')

    if (table) {
      const text = wordTextFromFib(word, table)
      if (text && text.trim()) return text
    }
    return heuristicWordText(word)
  } catch (error) {
    const fallback = heuristicUtf16Scan(bytes)
    if (fallback.trim()) return fallback
    throw new Error(`WPS/DOC 解析失败：${error && error.message ? error.message : String(error)}`)
  }
}

function wordTextFromFib(word, table) {
  const fcClx = word.readUInt32LE(0x01a2)
  const lcbClx = word.readUInt32LE(0x01a6)
  if (!fcClx || !lcbClx || fcClx + lcbClx > table.length) return ''

  let offset = fcClx
  const end = fcClx + lcbClx
  let plc = null
  while (offset < end) {
    const kind = table[offset]
    if (kind === 0x01) {
      const cb = table.readUInt16LE(offset + 1)
      offset += 3 + cb
      continue
    }
    if (kind === 0x02) {
      const lcb = table.readUInt32LE(offset + 1)
      plc = table.subarray(offset + 5, offset + 5 + lcb)
      break
    }
    break
  }
  if (!plc || plc.length < 16) return ''

  const pieces = Math.floor((plc.length - 4) / 12)
  if (pieces <= 0) return ''
  const cpCount = pieces + 1
  const cps = []
  for (let i = 0; i < cpCount; i += 1) cps.push(plc.readUInt32LE(i * 4))

  let output = ''
  for (let i = 0; i < pieces; i += 1) {
    const pcdOffset = 4 * cpCount + i * 8
    if (pcdOffset + 8 > plc.length) break
    const rawFc = plc.readUInt32LE(pcdOffset + 2)
    const length = cps[i + 1] - cps[i]
    if (length <= 0) continue
    const compressed = (rawFc & 0x40000000) !== 0
    const fc = rawFc & 0x3fffffff
    if (compressed) {
      const start = Math.floor(fc / 2)
      const chunk = word.subarray(start, start + length)
      output += chunk.toString('latin1')
    } else {
      const chunk = word.subarray(fc, fc + length * 2)
      output += chunk.toString('utf16le')
    }
  }
  return cleanWordControlChars(output)
}

function heuristicWordText(word) {
  return cleanWordControlChars(heuristicUtf16Scan(word))
}

function cleanWordControlChars(text) {
  return String(text)
    // 域代码（PAGE / MERGEFORMAT 之类）只保留域结果，丢掉指令部分
    .replace(/\u0013[\s\S]*?\u0014/g, '')
    .replace(/[\u0014\u0015]/g, '')
    .replace(/\u0007/g, '\t')
    .replace(/[\u0001-\u0006\u0008\u000e-\u001f]/g, ' ')
}

/** 兜底：在二进制里扫出连续的 UTF-16LE 可读片段。 */
function heuristicUtf16Scan(bytes) {
  const out = []
  let run = []
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8)
    const readable =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x20 && code <= 0x7e) ||
      code === 0x000d ||
      code === 0x000a
    if (readable) run.push(code)
    else {
      if (run.length >= 12) out.push(String.fromCharCode(...run))
      run = []
    }
  }
  if (run.length >= 12) out.push(String.fromCharCode(...run))
  return out.join('\n')
}

/** OLE 复合文档（CFB）最小读取器。 */
function readCompoundFile(buffer) {
  if (buffer.length < 512 || buffer.readUInt32LE(0) !== 0xe011cfd0 || buffer.readUInt32LE(4) !== 0xe11ab1a1) {
    throw new Error('不是 OLE 复合文档')
  }
  const sectorShift = buffer.readUInt16LE(30)
  const sectorSize = 1 << sectorShift
  const miniSectorSize = 1 << buffer.readUInt16LE(32)
  const numFatSectors = buffer.readUInt32LE(44)
  const dirStart = buffer.readUInt32LE(48)
  const miniCutoff = buffer.readUInt32LE(56)
  const miniFatStart = buffer.readUInt32LE(60)
  const numMiniFatSectors = buffer.readUInt32LE(64)
  const difatStart = buffer.readUInt32LE(68)
  const numDifatSectors = buffer.readUInt32LE(72)

  const sectorOffset = (sector) => (sector + 1) * sectorSize

  const fatSectors = []
  for (let i = 0; i < 109; i += 1) {
    const sector = buffer.readUInt32LE(76 + i * 4)
    if (sector === 0xffffffff) break
    fatSectors.push(sector)
  }
  let difatSector = difatStart
  let guard = 0
  while (difatSector !== 0xffffffff && difatSector !== 0xfffffffe && guard < numDifatSectors + 8) {
    guard += 1
    const base = sectorOffset(difatSector)
    const perSector = sectorSize / 4 - 1
    for (let i = 0; i < perSector; i += 1) {
      const sector = buffer.readUInt32LE(base + i * 4)
      if (sector !== 0xffffffff) fatSectors.push(sector)
    }
    difatSector = buffer.readUInt32LE(base + perSector * 4)
  }
  const fat = []
  for (const sector of fatSectors.slice(0, Math.max(numFatSectors, fatSectors.length))) {
    const base = sectorOffset(sector)
    if (base + sectorSize > buffer.length) continue
    for (let i = 0; i < sectorSize / 4; i += 1) fat.push(buffer.readUInt32LE(base + i * 4))
  }

  const chain = (start) => {
    const sectors = []
    let current = start
    let hops = 0
    while (current !== 0xfffffffe && current !== 0xffffffff && hops < fat.length + 8) {
      if (current >= fat.length) break
      sectors.push(current)
      current = fat[current]
      hops += 1
    }
    return sectors
  }

  const readChain = (start, size) => {
    const sectors = chain(start)
    const chunks = sectors.map((sector) => {
      const base = sectorOffset(sector)
      return buffer.subarray(base, Math.min(base + sectorSize, buffer.length))
    })
    const joined = Buffer.concat(chunks)
    return size === undefined ? joined : joined.subarray(0, size)
  }

  const directory = readChain(dirStart)
  const entries = []
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const nameLength = directory.readUInt16LE(offset + 64)
    const type = directory[offset + 66]
    if (!nameLength || type === 0) continue
    const name = directory.toString('utf16le', offset, offset + Math.max(0, nameLength - 2))
    const startSector = directory.readUInt32LE(offset + 116)
    const sizeLow = directory.readUInt32LE(offset + 120)
    const sizeHigh = directory.readUInt32LE(offset + 124)
    entries.push({ name, type, startSector, size: sizeLow + sizeHigh * 0x100000000 })
  }

  const root = entries.find((entry) => entry.type === 5)
  let miniStream = null
  const miniFat = []
  if (root && numMiniFatSectors > 0) {
    const miniFatRaw = readChain(miniFatStart)
    for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(miniFatRaw.readUInt32LE(i))
    miniStream = readChain(root.startSector, root.size)
  }

  const readMini = (start, size) => {
    const chunks = []
    let current = start
    let hops = 0
    while (current !== 0xfffffffe && current !== 0xffffffff && hops < miniFat.length + 8) {
      if (current >= miniFat.length) break
      const base = current * miniSectorSize
      if (!miniStream || base >= miniStream.length) break
      chunks.push(miniStream.subarray(base, Math.min(base + miniSectorSize, miniStream.length)))
      current = miniFat[current]
      hops += 1
    }
    const joined = Buffer.concat(chunks)
    return size === undefined ? joined : joined.subarray(0, size)
  }

  return {
    entries,
    stream(name) {
      const entry = entries.find((item) => item.type === 2 && item.name === name)
      if (!entry) return undefined
      return entry.size < miniCutoff ? readMini(entry.startSector, entry.size) : readChain(entry.startSector, entry.size)
    },
  }
}

function messageOf(error) {
  return error && error.message ? error.message : String(error)
}
