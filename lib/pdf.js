/**
 * PDF 文本抽取（纯 Node 内置模块，无第三方依赖）。
 *
 * 思路：不读 xref 表（不少生成器写的 xref 并不准），直接扫描文件里的
 * "N G obj ... endobj"，按需解压 FlateDecode 等流，再逐个页面解析内容流里的
 * BT/ET、Tf、Td、Tm、Tj、TJ 等文本算子，配合 ToUnicode CMap / 字体编码
 * 把字节码还原成 Unicode。
 *
 * 能处理：标准字体（WinAnsi/MacRoman/Standard + Differences）、Type0/CID 字体
 * （靠 ToUnicode）、对象流（ObjStm）、内容流位于 Form XObject 里的情形。
 * 不处理：加密 PDF、扫描件（无文字层）、缺 ToUnicode 的 CID 字体（输出为空）。
 */

import { inflateRawSync, inflateSync } from 'node:zlib'

const OBJ_PATTERN = /(\d{1,9})\s+(\d{1,5})\s+obj\b/g
const WHITESPACE = new Set(['\u0000', '\t', '\n', '\f', '\r', ' '])

/* ------------------------------------------------------------------ */
/* 基础词法：解析 PDF 值                                               */
/* ------------------------------------------------------------------ */

function skipSpace(text, pos) {
  let index = pos
  while (index < text.length && WHITESPACE.has(text[index])) index += 1
  // 注释行
  if (text[index] === '%') {
    while (index < text.length && text[index] !== '\n' && text[index] !== '\r') index += 1
    return skipSpace(text, index)
  }
  return index
}

function isDelimiter(char) {
  return char === undefined || char === '(' || char === ')' || char === '<' || char === '>' ||
    char === '[' || char === ']' || char === '{' || char === '}' || char === '/' || char === '%'
}

function readLiteralString(text, pos) {
  // pos 指向 '('
  let index = pos + 1
  let depth = 1
  let out = ''
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      const next = text[index + 1]
      index += 2
      if (next === 'n') out += '\n'
      else if (next === 'r') out += '\r'
      else if (next === 't') out += '\t'
      else if (next === 'b') out += '\b'
      else if (next === 'f') out += '\f'
      else if (next === '\n') out += ''
      else if (next === '\r') {
        if (text[index] === '\n') index += 1
      } else if (next >= '0' && next <= '7') {
        let code = next
        for (let step = 0; step < 2 && text[index] >= '0' && text[index] <= '7'; step += 1) {
          code += text[index]
          index += 1
        }
        out += String.fromCharCode(parseInt(code, 8) & 0xff)
      } else out += next
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') {
      depth -= 1
      if (depth === 0) return { value: out, end: index + 1 }
    }
    out += char
    index += 1
  }
  return { value: out, end: index }
}

function readHexString(text, pos) {
  const end = text.indexOf('>', pos + 1)
  if (end < 0) return { value: '', end: text.length }
  let raw = text.slice(pos + 1, end).replace(/[^0-9A-Fa-f]/g, '')
  if (raw.length % 2 === 1) raw += '0'
  let out = ''
  for (let i = 0; i < raw.length; i += 2) out += String.fromCharCode(parseInt(raw.slice(i, i + 2), 16))
  return { value: out, end: end + 1 }
}

function readName(text, pos) {
  let index = pos + 1
  let name = ''
  while (index < text.length && !isDelimiter(text[index]) && !WHITESPACE.has(text[index])) {
    if (text[index] === '#' && /[0-9A-Fa-f]{2}/.test(text.slice(index + 1, index + 3))) {
      name += String.fromCharCode(parseInt(text.slice(index + 1, index + 3), 16))
      index += 3
      continue
    }
    name += text[index]
    index += 1
  }
  return { value: { type: 'name', name }, end: index }
}

function readNumberToken(text, pos) {
  let index = pos
  while (index < text.length && /[-+.\d]/.test(text[index])) index += 1
  const value = Number(text.slice(pos, index))
  return { value: Number.isFinite(value) ? value : 0, end: index }
}

/** 解析任意 PDF 值；返回 { value, end }。 */
export function parseValue(text, pos) {
  const start = skipSpace(text, pos)
  const char = text[start]
  if (char === undefined) return { value: null, end: start }

  if (char === '<' && text[start + 1] === '<') {
    const dict = Object.create(null)
    let index = start + 2
    while (index < text.length) {
      index = skipSpace(text, index)
      if (text[index] === '>' && text[index + 1] === '>') return { value: { type: 'dict', dict }, end: index + 2 }
      const key = readName(text, index)
      if (key.value === null || typeof key.value !== 'object') {
        index += 1
        continue
      }
      const value = parseValue(text, key.end)
      dict[key.value.name] = value.value
      index = value.end
    }
    return { value: { type: 'dict', dict }, end: index }
  }
  if (char === '<') return readHexString(text, start)
  if (char === '(') return readLiteralString(text, start)
  if (char === '[') {
    const array = []
    let index = start + 1
    while (index < text.length) {
      index = skipSpace(text, index)
      if (text[index] === ']') return { value: array, end: index + 1 }
      const value = parseValue(text, index)
      if (value.end <= index) {
        index += 1
        continue
      }
      array.push(value.value)
      index = value.end
    }
    return { value: array, end: index }
  }
  if (char === '/') return readName(text, start)
  if (char === '+' || char === '-' || char === '.' || (char >= '0' && char <= '9')) {
    const number = readNumberToken(text, start)
    // 可能是间接引用 "12 0 R"
    if (Number.isInteger(number.value)) {
      let index = skipSpace(text, number.end)
      if (text[index] >= '0' && text[index] <= '9') {
        const generation = readNumberToken(text, index)
        if (Number.isInteger(generation.value)) {
          const after = skipSpace(text, generation.end)
          if (text[after] === 'R' && (after + 1 >= text.length || WHITESPACE.has(text[after + 1]) || isDelimiter(text[after + 1]))) {
            return { value: { type: 'ref', num: number.value, gen: generation.value }, end: after + 1 }
          }
        }
      }
    }
    return { value: number.value, end: number.end }
  }
  if (text.startsWith('true', start)) return { value: true, end: start + 4 }
  if (text.startsWith('false', start)) return { value: false, end: start + 5 }
  if (text.startsWith('null', start)) return { value: null, end: start + 4 }

  // 未知记号：跳过这个词
  let index = start + 1
  while (index < text.length && !WHITESPACE.has(text[index]) && !isDelimiter(text[index])) index += 1
  return { value: null, end: index }
}

/* ------------------------------------------------------------------ */
/* 流的解码                                                            */
/* ------------------------------------------------------------------ */

const NAME_CACHE = new Map()

function nameOf(value) {
  if (value && typeof value === 'object' && value.type === 'name') return value.name
  if (typeof value === 'string') return value
  return undefined
}

function filterNames(value) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value.map(nameOf).filter(Boolean)
  const single = nameOf(value)
  return single ? [single] : []
}

function decodeAsciiHex(data) {
  const text = data.toString('latin1')
  const raw = text.replace(/[^0-9A-Fa-f]/g, '')
  const bytes = []
  for (let i = 0; i < raw.length; i += 2) bytes.push(parseInt(raw.slice(i, i + 2).padEnd(2, '0'), 16))
  return Buffer.from(bytes)
}

function decodeAscii85(data) {
  const text = data.toString('latin1').replace(/^<~/, '').replace(/~>$/, '').replace(/\s+/g, '')
  const out = []
  let chunk = ''
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === 'z' && chunk === '') {
      out.push(0, 0, 0, 0)
      continue
    }
    chunk += char
    if (chunk.length === 5) {
      let value = 0
      for (const item of chunk) value = value * 85 + (item.charCodeAt(0) - 33)
      out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
      chunk = ''
    }
  }
  if (chunk) {
    const pad = 5 - chunk.length
    let value = 0
    for (const item of (chunk + 'u'.repeat(pad))) value = value * 85 + (item.charCodeAt(0) - 33)
    const bytes = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
    out.push(...bytes.slice(0, 4 - pad))
  }
  return Buffer.from(out)
}

function decodeRunLength(data) {
  const out = []
  let index = 0
  while (index < data.length) {
    const length = data[index]
    index += 1
    if (length === 128) break
    if (length < 128) {
      for (let i = 0; i <= length && index < data.length; i += 1) out.push(data[index + i])
      index += length + 1
    } else {
      const byte = data[index]
      index += 1
      for (let i = 0; i < 257 - length; i += 1) out.push(byte)
    }
  }
  return Buffer.from(out)
}

function decodeLzw(data, earlyChange = 1) {
  const out = []
  let dict = []
  const reset = () => {
    dict = []
    for (let i = 0; i < 256; i += 1) dict.push(Buffer.from([i]))
    dict.push(null) // 256 clear
    dict.push(null) // 257 eod
  }
  reset()
  let codeLength = 9
  let bitBuffer = 0
  let bitCount = 0
  let previous = null
  for (let i = 0; i < data.length; i += 1) {
    bitBuffer = (bitBuffer << 8) | data[i]
    bitCount += 8
    while (bitCount >= codeLength) {
      const code = (bitBuffer >>> (bitCount - codeLength)) & ((1 << codeLength) - 1)
      bitCount -= codeLength
      bitBuffer &= (1 << bitCount) - 1
      if (code === 256) {
        reset()
        codeLength = 9
        previous = null
        continue
      }
      if (code === 257) return Buffer.from(Buffer.concat(out))
      let entry
      if (code < dict.length && dict[code]) entry = dict[code]
      else if (previous) entry = Buffer.concat([previous, previous.subarray(0, 1)])
      else return Buffer.from(Buffer.concat(out))
      out.push(entry)
      if (previous) dict.push(Buffer.concat([previous, entry.subarray(0, 1)]))
      previous = entry
      const limit = dict.length + earlyChange
      if (limit >= 4096) codeLength = 12
      else if (limit >= 2048) codeLength = 12
      else if (limit >= 1024) codeLength = 11
      else if (limit >= 512) codeLength = 10
    }
  }
  return Buffer.from(Buffer.concat(out))
}

function applyPredictor(data, parms) {
  if (!parms || typeof parms !== 'object' || parms.type !== 'dict') return data
  const predictor = Number(parms.dict.Predictor || 1)
  if (!(predictor >= 10)) return data
  const colors = Number(parms.dict.Colors || 1)
  const bits = Number(parms.dict.BitsPerComponent || 8)
  const columns = Number(parms.dict.Columns || 1)
  const bpp = Math.max(1, Math.ceil((colors * bits) / 8))
  const rowLength = Math.ceil((colors * bits * columns) / 8)
  const rows = Math.floor(data.length / (rowLength + 1))
  const out = Buffer.alloc(rows * rowLength)
  let previous = Buffer.alloc(rowLength)
  for (let row = 0; row < rows; row += 1) {
    const offset = row * (rowLength + 1)
    const type = data[offset]
    const line = data.subarray(offset + 1, offset + 1 + rowLength)
    const current = Buffer.alloc(rowLength)
    for (let i = 0; i < rowLength; i += 1) {
      const left = i >= bpp ? current[i - bpp] : 0
      const up = previous[i]
      const upLeft = i >= bpp ? previous[i - bpp] : 0
      let value = line[i]
      if (type === 1) value += left
      else if (type === 2) value += up
      else if (type === 3) value += Math.floor((left + up) / 2)
      else if (type === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      current[i] = value & 0xff
    }
    current.copy(out, row * rowLength)
    previous = current
  }
  return out
}

function inflate(data) {
  try {
    return inflateSync(data)
  } catch {
    /* 继续尝试 */
  }
  try {
    return inflateRawSync(data)
  } catch {
    /* 继续尝试 */
  }
  // 有些流前面多了几个垃圾字节，跳过 1~2 字节再试
  for (let offset = 1; offset <= 2; offset += 1) {
    try {
      return inflateSync(data.subarray(offset))
    } catch {
      /* 继续 */
    }
  }
  throw new Error('FlateDecode 失败')
}

function decodeStreamData(data, filters, parmsList) {
  let result = data
  filters.forEach((filter, index) => {
    const parms = parmsList[index]
    if (filter === 'FlateDecode' || filter === 'Fl') result = applyPredictor(inflate(result), parms)
    else if (filter === 'ASCIIHexDecode' || filter === 'AHx') result = decodeAsciiHex(result)
    else if (filter === 'ASCII85Decode' || filter === 'A85') result = decodeAscii85(result)
    else if (filter === 'RunLengthDecode' || filter === 'RL') result = decodeRunLength(result)
    else if (filter === 'LZWDecode' || filter === 'LZW') {
      const early = parms && parms.type === 'dict' && parms.dict.EarlyChange !== undefined ? Number(parms.dict.EarlyChange) : 1
      result = decodeLzw(result, early)
    } else if (filter === 'Crypt') {
      /* 未加密文件里不会有实际意义，忽略 */
    } else {
      throw new Error(`不支持的过滤器：${filter}`)
    }
  })
  return result
}

/* ------------------------------------------------------------------ */
/* 文档：对象扫描与访问                                                */
/* ------------------------------------------------------------------ */

export class PdfDocument {
  constructor(buffer) {
    this.buffer = buffer
    this.latin = buffer.toString('latin1')
    this.objects = new Map()
    this.trailer = Object.create(null)
    this.warnings = []
    this.scan()
    this.extractTrailer()
    this.readObjectStreams()
  }

  scan() {
    const text = this.latin
    let match
    OBJ_PATTERN.lastIndex = 0
    while ((match = OBJ_PATTERN.exec(text)) !== null) {
      const num = Number(match[1])
      const gen = Number(match[2])
      const valueStart = match.index + match[0].length
      const parsed = parseValue(text, valueStart)
      let end = parsed.end
      let stream = null
      let cursor = skipSpace(text, end)
      if (text.startsWith('stream', cursor)) {
        cursor += 6
        if (text[cursor] === '\r') cursor += 1
        if (text[cursor] === '\n') cursor += 1
        stream = { start: cursor, length: Number(parsed.value && parsed.value.type === 'dict' ? parsed.value.dict.Length : NaN) }
        if (!Number.isFinite(stream.length) || stream.length < 0) {
          const endstream = text.indexOf('endstream', cursor)
          stream.length = endstream > cursor ? endstream - cursor : text.length - cursor
        }
        end = cursor + stream.length
      }
      this.objects.set(num, { num, gen, value: parsed.value, stream })
      // 跳过大流内容，避免正则回溯
      if (stream) OBJ_PATTERN.lastIndex = Math.min(text.length, end)
      else OBJ_PATTERN.lastIndex = Math.max(OBJ_PATTERN.lastIndex, parsed.end)
    }
  }

  extractTrailer() {
    const text = this.latin
    const rootMatch = /\/Root\s+(\d+)\s+(\d+)\s+R/.exec(text)
    if (rootMatch) this.trailer.Root = { type: 'ref', num: Number(rootMatch[1]), gen: Number(rootMatch[2]) }
    if (/\/Encrypt\s/.test(text)) this.trailer.Encrypt = true
    // Info 等字段用不上，忽略
  }

  readObjectStreams() {
    for (const entry of [...this.objects.values()]) {
      const dict = entry.value && entry.value.type === 'dict' ? entry.value.dict : null
      if (!dict || nameOf(dict.Type) !== 'ObjStm') continue
      try {
        const data = this.streamData(entry).toString('latin1')
        const count = Number(dict.N || 0)
        const first = Number(dict.First || 0)
        const header = data.slice(0, first).trim().split(/\s+/).map(Number)
        for (let i = 0; i < count; i += 1) {
          const num = header[i * 2]
          const offset = header[i * 2 + 1]
          if (!Number.isFinite(num) || !Number.isFinite(offset)) break
          const parsed = parseValue(data, first + offset)
          if (!this.objects.has(num)) this.objects.set(num, { num, gen: 0, value: parsed.value, stream: null })
        }
      } catch (error) {
        this.warnings.push('对象流解析失败：' + messageOf(error))
      }
    }
  }

  resolve(value, depth = 0) {
    if (!value || typeof value !== 'object' || value.type !== 'ref' || depth > 8) return value
    const entry = this.objects.get(value.num)
    if (!entry) return null
    return this.resolve(entry.value, depth + 1)
  }

  dict(value) {
    const resolved = this.resolve(value)
    return resolved && resolved.type === 'dict' ? resolved.dict : null
  }

  array(value) {
    const resolved = this.resolve(value)
    return Array.isArray(resolved) ? resolved : null
  }

  streamData(entry) {
    if (!entry || !entry.stream) throw new Error('对象没有流数据')
    const dict = entry.value && entry.value.type === 'dict' ? entry.value.dict : {}
    let start = entry.stream.start
    let length = entry.stream.length
    if (length > this.buffer.length - start) length = this.buffer.length - start
    const data = this.buffer.subarray(start, start + length)
    const filters = filterNames(dict.Filter)
    if (filters.length === 0) return data
    let parms = this.resolve(dict.DecodeParms)
    let parmsList = filters.map(() => null)
    if (Array.isArray(parms)) parmsList = filters.map((_, index) => this.resolve(parms[index]))
    else if (parms) parmsList = filters.map(() => parms)
    return decodeStreamData(data, filters, parmsList)
  }

  /** 页面对象列表（按阅读顺序）。 */
  pages() {
    const catalog = this.resolve(this.trailer.Root)
    const pagesDict = catalog && catalog.type === 'dict' ? this.resolve(catalog.dict.Pages) : null
    const result = []
    const seen = new Set()
    const visit = (node, depth) => {
      if (!node || node.type !== 'dict' || depth > 32) return
      const type = nameOf(node.dict.Type)
      if (type === 'Page') {
        result.push(node.dict)
        return
      }
      const kids = this.array(node.dict.Kids)
      if (!kids) return
      for (const kid of kids) {
        const num = kid && kid.type === 'ref' ? kid.num : null
        if (num !== null) {
          if (seen.has(num)) continue
          seen.add(num)
        }
        visit(this.resolve(kid), depth + 1)
      }
    }
    visit(pagesDict, 0)
    if (result.length > 0) return result

    // 兜底：按对象号顺序收集所有 /Type /Page
    for (const entry of [...this.objects.values()].sort((a, b) => a.num - b.num)) {
      if (entry.value && entry.value.type === 'dict' && nameOf(entry.value.dict.Type) === 'Page') result.push(entry.value.dict)
    }
    return result
  }

  inherited(page, key, depth = 0) {
    if (!page || depth > 16) return null
    if (page[key] !== undefined) return page[key]
    const parent = this.resolve(page.Parent)
    if (parent && parent.type === 'dict') return this.inherited(parent.dict, key, depth + 1)
    return null
  }

  pageFonts(page) {
    const resources = this.dict(this.inherited(page, 'Resources'))
    if (!resources) return new Map()
    const fonts = this.dict(resources.Font)
    const map = new Map()
    if (!fonts) return map
    for (const [name, value] of Object.entries(fonts)) {
      const fontDict = this.dict(value)
      if (fontDict) map.set(name, this.buildFont(fontDict))
    }
    return map
  }

  buildFont(fontDict) {
    const subtype = nameOf(fontDict.Subtype)
    const toUnicodeRef = fontDict.ToUnicode
    const cmap = this.buildCMap(toUnicodeRef)
    if (subtype === 'Type0') return { twoByte: true, codes: cmap, table: null, name: nameOf(fontDict.BaseFont) || 'cid' }
    const table = cmap ? null : this.simpleEncoding(fontDict)
    return { twoByte: false, codes: cmap, table, name: nameOf(fontDict.BaseFont) || 'simple' }
  }

  buildCMap(ref) {
    if (!ref) return null
    const entry = ref && ref.type === 'ref' ? this.objects.get(ref.num) : null
    if (!entry || !entry.stream) return null
    let text
    try {
      text = this.streamData(entry).toString('latin1')
    } catch {
      return null
    }
    const map = new Map()
    // bfchar
    const charBlocks = text.match(/beginbfchar[\s\S]*?endbfchar/g) || []
    for (const block of charBlocks) {
      const pair = /<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]*)>|\/([^\s/<>[\]]+))/g
      let match
      while ((match = pair.exec(block)) !== null) {
        const code = parseInt(match[1], 16)
        if (match[2] !== undefined && match[2] !== '') map.set(code, hexToUnicode(match[2]))
        else if (match[3]) map.set(code, glyphToUnicode(match[3]) || '')
      }
    }
    // bfrange
    const rangeBlocks = text.match(/beginbfrange[\s\S]*?endbfrange/g) || []
    for (const block of rangeBlocks) {
      const head = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*/g
      let match
      let cursor = 0
      while ((match = head.exec(block)) !== null) {
        const low = parseInt(match[1], 16)
        const high = parseInt(match[2], 16)
        cursor = head.lastIndex
        if (high - low > 0xffff) continue
        if (block[cursor] === '[') {
          const close = block.indexOf(']', cursor)
          const items = block.slice(cursor + 1, close).match(/<([0-9A-Fa-f]*)>/g) || []
          items.forEach((item, index) => {
            const hex = item.slice(1, -1)
            map.set(low + index, hexToUnicode(hex))
          })
          head.lastIndex = close + 1
        } else {
          const dest = /^<([0-9A-Fa-f]+)>/.exec(block.slice(cursor))
          if (!dest) continue
          const baseHex = dest[1]
          const width = baseHex.length
          const base = parseInt(baseHex, 16)
          for (let code = low; code <= high; code += 1) {
            const value = base + (code - low)
            const hex = value.toString(16).padStart(width, '0')
            map.set(code, hexToUnicode(hex))
          }
          head.lastIndex = cursor + dest[0].length
        }
      }
    }
    return map.size > 0 ? map : null
  }

  simpleEncoding(fontDict) {
    const table = new Map()
    let base = null
    let differences = null
    const encoding = this.resolve(fontDict.Encoding)
    if (encoding && encoding.type === 'name') base = encoding.name
    else if (encoding && encoding.type === 'dict') {
      base = nameOf(encoding.dict.BaseEncoding)
      const diffs = this.array(encoding.dict.Differences)
      if (diffs) differences = diffs
    }
    const baseTable = BASE_ENCODINGS[base] || BASE_ENCODINGS.WinAnsiEncoding
    for (let code = 0; code < 256; code += 1) {
      const char = baseTable[code]
      table.set(code, char || (code >= 32 && code < 127 ? String.fromCharCode(code) : ''))
    }
    if (differences) {
      let code = 0
      for (const item of differences) {
        if (typeof item === 'number') {
          code = item
          continue
        }
        const name = nameOf(item)
        if (name === undefined) continue
        table.set(code, glyphToUnicode(name) || '')
        code += 1
      }
    }
    // 字体里没有 Encoding 时，至少按 ASCII 兜底
    for (let code = 32; code < 127; code += 1) {
      const current = table.get(code)
      if (!current) table.set(code, String.fromCharCode(code))
    }
    return table
  }

  decode(code, font) {
    if (!font) return ''
    if (font.codes) {
      const mapped = font.codes.get(code)
      if (mapped !== undefined) return mapped
      return ''
    }
    if (font.table) {
      const mapped = font.table.get(code)
      if (mapped !== undefined) return mapped
      return ''
    }
    return ''
  }
}

function hexToUnicode(hex) {
  let out = ''
  const clean = String(hex || '').replace(/[^0-9A-Fa-f]/g, '')
  for (let i = 0; i + 4 <= clean.length; i += 4) out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16))
  if (clean.length === 2) out = String.fromCharCode(parseInt(clean, 16))
  return out
}

/* ------------------------------------------------------------------ */
/* 字体编码与字形名                                                    */
/* ------------------------------------------------------------------ */

const WIN_ANSI = (() => {
  const table = new Array(256).fill('')
  for (let code = 32; code < 127; code += 1) table[code] = String.fromCharCode(code)
  const extra = {
    0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ',
    0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“',
    0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›',
    0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ', 0xa0: ' ', 0xa1: '¡', 0xa2: '¢', 0xa3: '£', 0xa4: '¤',
    0xa5: '¥', 0xa6: '¦', 0xa7: '§', 0xa8: '¨', 0xa9: '©', 0xaa: 'ª', 0xab: '«', 0xac: '¬',
    0xad: '-', 0xae: '®', 0xaf: '¯', 0xb0: '°', 0xb1: '±', 0xb2: '²', 0xb3: '³', 0xb4: '´',
    0xb5: 'µ', 0xb6: '¶', 0xb7: '·', 0xb8: '¸', 0xb9: '¹', 0xba: 'º', 0xbb: '»', 0xbc: '¼',
    0xbd: '½', 0xbe: '¾', 0xbf: '¿', 0xc0: 'À', 0xc1: 'Á', 0xc2: 'Â', 0xc3: 'Ã', 0xc4: 'Ä',
    0xc5: 'Å', 0xc6: 'Æ', 0xc7: 'Ç', 0xc8: 'È', 0xc9: 'É', 0xca: 'Ê', 0xcb: 'Ë', 0xcc: 'Ì',
    0xcd: 'Í', 0xce: 'Î', 0xcf: 'Ï', 0xd0: 'Ð', 0xd1: 'Ñ', 0xd2: 'Ò', 0xd3: 'Ó', 0xd4: 'Ô',
    0xd5: 'Õ', 0xd6: 'Ö', 0xd7: '×', 0xd8: 'Ø', 0xd9: 'Ù', 0xda: 'Ú', 0xdb: 'Û', 0xdc: 'Ü',
    0xdd: 'Ý', 0xde: 'Þ', 0xdf: 'ß', 0xe0: 'à', 0xe1: 'á', 0xe2: 'â', 0xe3: 'ã', 0xe4: 'ä',
    0xe5: 'å', 0xe6: 'æ', 0xe7: 'ç', 0xe8: 'è', 0xe9: 'é', 0xea: 'ê', 0xeb: 'ë', 0xec: 'ì',
    0xed: 'í', 0xee: 'î', 0xef: 'ï', 0xf0: 'ð', 0xf1: 'ñ', 0xf2: 'ò', 0xf3: 'ó', 0xf4: 'ô',
    0xf5: 'õ', 0xf6: 'ö', 0xf7: '÷', 0xf8: 'ø', 0xf9: 'ù', 0xfa: 'ú', 0xfb: 'û', 0xfc: 'ü',
    0xfd: 'ý', 0xfe: 'þ', 0xff: 'ÿ',
  }
  for (const [code, char] of Object.entries(extra)) table[Number(code)] = char
  return table
})()

const STANDARD = (() => {
  const table = WIN_ANSI.slice()
  table[0x27] = '’'
  table[0x60] = '‘'
  return table
})()

const BASE_ENCODINGS = {
  WinAnsiEncoding: WIN_ANSI,
  StandardEncoding: STANDARD,
  MacRomanEncoding: WIN_ANSI,
  PDFDocEncoding: WIN_ANSI,
}

const GLYPH_NAMES = (() => {
  const map = Object.create(null)
  const add = (value, name) => {
    for (const item of String(name).split(' ')) if (item) map[item] = value
  }
  add(' ', 'space')
  add('-', 'hyphen minus')
  add('–', 'endash')
  add('—', 'emdash')
  add('‘', 'quoteleft')
  add('’', 'quoteright')
  add('“', 'quotedblleft')
  add('”', 'quotedblright')
  add('‚', 'quotesinglbase')
  add('„', 'quotedblbase')
  add('«', 'guillemotleft')
  add('»', 'guillemotright')
  add('′', 'prime')
  add('″', 'second')
  add('…', 'ellipsis')
  add('•', 'bullet')
  add('·', 'periodcentered middot')
  add('†', 'dagger')
  add('‡', 'daggerdbl')
  add('§', 'section')
  add('¶', 'paragraph')
  add('©', 'copyright')
  add('®', 'registered')
  add('™', 'trademark')
  add('°', 'degree')
  add('±', 'plusminus')
  add('×', 'multiply')
  add('÷', 'divide')
  add('≠', 'notequal')
  add('≤', 'lessequal')
  add('≥', 'greaterequal')
  add('≈', 'approxequal')
  add('∞', 'infinity')
  add('∑', 'summation')
  add('∏', 'product')
  add('√', 'radical')
  add('∫', 'integral')
  add('∂', 'partialdiff')
  add('∇', 'nabla')
  add('−', 'uni2212')
  add('→', 'arrowright')
  add('←', 'arrowleft')
  add('↔', 'arrowboth')
  add('↑', 'arrowup')
  add('↓', 'arrowdown')
  add('α', 'alpha')
  add('β', 'beta')
  add('γ', 'gamma')
  add('δ', 'delta')
  add('ε', 'epsilon')
  add('ζ', 'zeta')
  add('η', 'eta')
  add('θ', 'theta')
  add('ι', 'iota')
  add('κ', 'kappa')
  add('λ', 'lambda')
  add('μ', 'mu')
  add('ν', 'nu')
  add('ξ', 'xi')
  add('π', 'pi')
  add('ρ', 'rho')
  add('σ', 'sigma')
  add('ς', 'sigma1')
  add('τ', 'tau')
  add('υ', 'upsilon')
  add('φ', 'phi')
  add('χ', 'chi')
  add('ψ', 'psi')
  add('ω', 'omega')
  add('Γ', 'Gamma')
  add('Δ', 'Delta')
  add('Θ', 'Theta')
  add('Λ', 'Lambda')
  add('Ξ', 'Xi')
  add('Π', 'Pi')
  add('Σ', 'Sigma')
  add('Υ', 'Upsilon')
  add('Φ', 'Phi')
  add('Ψ', 'Psi')
  add('Ω', 'Omega')
  add('ﬁ', 'fi')
  add('ﬂ', 'fl')
  add('ﬀ', 'ff')
  add('ﬃ', 'ffi')
  add('ﬄ', 'ffl')
  add('–', 'figuredash')
  add('†', 'dagger')
  // 常见标点别名
  add('"', 'quotedbl')
  add("'", 'quotesingle')
  add('&', 'ampersand')
  add('<', 'less')
  add('>', 'greater')
  add('=', 'equal')
  add('/', 'slash')
  add('\\', 'backslash')
  add('|', 'bar')
  add('_', 'underscore')
  add('~', 'asciitilde')
  add('^', 'asciicircum')
  add('`', 'grave')
  add('{', 'braceleft')
  add('}', 'braceright')
  add('[', 'bracketleft')
  add(']', 'bracketright')
  add('(', 'parenleft')
  add(')', 'parenright')
  add('#', 'numbersign')
  add('$', 'dollar')
  add('%', 'percent')
  add('@', 'at')
  add('*', 'asterisk')
  add('+', 'plus')
  add(',', 'comma')
  add('.', 'period')
  add(':', 'colon')
  add(';', 'semicolon')
  add('?', 'question')
  add('!', 'exclam')
  return map
})()

/** 字形名 → Unicode。支持 uniXXXX / uXXXXXX / 标准字形名 / 单字符。 */
export function glyphToUnicode(name) {
  if (!name) return ''
  const clean = String(name).replace(/^(?:[A-Z]{6}\+)/, '')
  if (clean.length === 1) return clean
  if (GLYPH_NAMES[clean]) return GLYPH_NAMES[clean]
  const uni = /^uni([0-9A-Fa-f]{4})+$/.exec(clean)
  if (uni) {
    let out = ''
    const body = clean.slice(3)
    for (let i = 0; i + 4 <= body.length; i += 4) out += String.fromCharCode(parseInt(body.slice(i, i + 4), 16))
    return out
  }
  const u = /^u([0-9A-Fa-f]{4,6})$/.exec(clean)
  if (u) {
    const code = parseInt(u[1], 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }
  // 去掉 .sc / .oldstyle 之类的后缀再试
  const dot = clean.indexOf('.')
  if (dot > 0) return glyphToUnicode(clean.slice(0, dot))
  // 字母 + 重音名（如 eacute）
  const composed = ACCENT_NAMES[clean]
  if (composed) return composed
  return ''
}

const ACCENTS = {
  grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', dieresis: '\u0308',
  ring: '\u030a', cedilla: '\u0327', caron: '\u030c', macron: '\u0304', breve: '\u0306',
}

const ACCENT_NAMES = (() => {
  const map = Object.create(null)
  const pairs = [
    ['aacute', 'a'], ['agrave', 'a'], ['acircumflex', 'a'], ['atilde', 'a'], ['adieresis', 'a'], ['aring', 'a'],
    ['eacute', 'e'], ['egrave', 'e'], ['ecircumflex', 'e'], ['edieresis', 'e'],
    ['iacute', 'i'], ['igrave', 'i'], ['icircumflex', 'i'], ['idieresis', 'i'],
    ['oacute', 'o'], ['ograve', 'o'], ['ocircumflex', 'o'], ['otilde', 'o'], ['odieresis', 'o'], ['oslash', 'o'],
    ['uacute', 'u'], ['ugrave', 'u'], ['ucircumflex', 'u'], ['udieresis', 'u'],
    ['ntilde', 'n'], ['ccedilla', 'c'], ['yacute', 'y'], ['ydieresis', 'y'], ['szlig', 'ss'],
    ['AE', 'AE'], ['ae', 'ae'], ['OE', 'OE'], ['oe', 'oe'], ['Oslash', 'O'], ['Lslash', 'L'], ['lslash', 'l'],
  ]
  for (const [name, base] of pairs) map[name] = base === 'ss' ? 'ß' : base === 'AE' ? 'Æ' : base === 'ae' ? 'æ' : base === 'OE' ? 'Œ' : base === 'oe' ? 'œ' : base === 'O' ? 'Ø' : base === 'L' ? 'Ł' : base === 'l' ? 'ł' : name
  return map
})()

/* ------------------------------------------------------------------ */
/* 内容流解析                                                          */
/* ------------------------------------------------------------------ */

const CONTENT_TOKEN = /\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/<>[\]{}()%]*|[-+]?\d*\.?\d+|[A-Za-z'"*][A-Za-z0-9'"*]*/g

const THOUSAND = 0.001

function decodeTextString(raw, font, doc) {
  if (!font) return ''
  let out = ''
  if (font.twoByte || (font.codes && font.codes.size > 0 && font.twoByte)) {
    for (let i = 0; i + 1 < raw.length; i += 2) out += doc.decode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1), font)
    if (raw.length % 2 === 1) out += doc.decode(raw.charCodeAt(raw.length - 1), font)
    return out
  }
  if (font.twoByte) {
    for (let i = 0; i + 1 < raw.length; i += 2) out += doc.decode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1), font)
    return out
  }
  for (let i = 0; i < raw.length; i += 1) out += doc.decode(raw.charCodeAt(i) & 0xff, font)
  return out
}

function parseContent(stream, fonts, doc, depth, resources, out, budget, formPath) {
  if (depth > 5) return
  const tokens = budget || { left: 300000 }
  const visitedForms = formPath || new Set()
  const text = stream
  const stack = []
  let font = null
  let fontSize = 10
  let lastX = null
  let lastY = null
  let inlineDepth = 0
  CONTENT_TOKEN.lastIndex = 0
  let match

  const pushText = (value, isSpace) => {
    if (!value) return
    out.push(isSpace && out.length > 0 ? ' ' + value : value)
  }

  while ((match = CONTENT_TOKEN.exec(text)) !== null) {
    if (tokens.left-- <= 0) break
    const token = match[0]
    const first = token[0]
    if (first === '(') {
      stack.push(decodeTextString(readLiteralString(text, match.index).value, font, doc))
      continue
    }
    if (first === '<' && token !== '<<' && !token.startsWith('<<')) {
      if (token === '<' || token === '>') continue
      stack.push(decodeTextString(readHexString(text, match.index).value, font, doc))
      continue
    }
    if (first === '[') {
      const items = []
      const inner = /\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|[-+]?\d*\.?\d+/g
      let piece
      while ((piece = inner.exec(token)) !== null) {
        if (piece[0][0] === '(') items.push({ text: decodeTextString(readLiteralString(piece[0], 0).value, font, doc) })
        else if (piece[0][0] === '<') items.push({ text: decodeTextString(readHexString(piece[0], 0).value, font, doc) })
        else items.push({ adjust: Number(piece[0]) })
      }
      stack.push({ tj: items })
      continue
    }
    if (first === '/' || (first >= '0' && first <= '9') || first === '-' || first === '+' || first === '.') {
      if (first === '/') stack.push({ name: token.slice(1) })
      else stack.push(Number(token))
      continue
    }

    // 算子
    const op = token
    if (op === 'Tf') {
      const size = stack.length >= 1 ? stack[stack.length - 1] : 0
      const nameValue = stack.length >= 2 ? stack[stack.length - 2] : null
      const name = nameValue && nameValue.name ? nameValue.name : null
      font = name ? fonts.get(name) || null : null
      if (typeof size === 'number' && size > 0) fontSize = size
    } else if (op === 'Td' || op === 'TD') {
      const ty = stack.length >= 1 ? stack[stack.length - 1] : 0
      const tx = stack.length >= 2 ? stack[stack.length - 2] : 0
      if (typeof ty === 'number' && typeof tx === 'number') {
        if (Math.abs(ty) > fontSize * 0.45) {
          out.push('\n')
          lastX = null
          lastY = typeof lastY === 'number' ? lastY + ty : ty
        } else if (tx > 0 && lastX !== null) {
          out.push(' ')
          lastX += tx
        }
      }
    } else if (op === 'Tm') {
      const values = stack.slice(-6)
      if (values.length === 6 && values.every((item) => typeof item === 'number')) {
        const newY = values[5]
        if (lastY !== null && Math.abs(newY - lastY) > fontSize * 0.45) out.push('\n')
        lastX = values[4]
        lastY = newY
      }
    } else if (op === 'T*') {
      out.push('\n')
      lastX = null
    } else if (op === 'BT') {
      lastX = null
      lastY = null
    } else if (op === 'ET') {
      out.push('\n')
      lastX = null
      lastY = null
    } else if (op === 'Tj' || op === "'" || op === '"') {
      const value = stack.length >= 1 ? stack[stack.length - 1] : ''
      if (typeof value === 'string') pushText(value, false)
    } else if (op === 'TJ') {
      const value = stack.length >= 1 ? stack[stack.length - 1] : null
      if (value && value.tj) {
        let chunk = ''
        for (const item of value.tj) {
          if (item.text !== undefined) chunk += item.text
          else if (item.adjust !== undefined && item.adjust <= -180) chunk += ' '
        }
        pushText(chunk, false)
      }
    } else if (op === 'Do') {
      const nameValue = stack.length >= 1 ? stack[stack.length - 1] : null
      const name = nameValue && nameValue.name ? nameValue.name : null
      if (name && resources) {
        const xobjects = doc.dict(resources.XObject)
        const target = xobjects && xobjects[name]
        const entry = target && target.type === 'ref' ? doc.objects.get(target.num) : null
        if (entry && entry.stream && !visitedForms.has(entry.num)) {
          const dict = entry.value && entry.value.type === 'dict' ? entry.value.dict : {}
          if (nameOf(dict.Subtype) === 'Form') {
            try {
              const formFonts = buildFonts(doc, doc.dict(dict.Resources))
              const nextPath = new Set(visitedForms)
              nextPath.add(entry.num)
              parseContent(doc.streamData(entry).toString('latin1'), formFonts, doc, depth + 1, doc.dict(dict.Resources), out, tokens, nextPath)
              out.push('\n')
            } catch {
              /* 忽略单个表单 */
            }
          }
        }
      }
    } else if (op === 'BI') {
      inlineDepth += 1
    } else if (op === 'EI') {
      inlineDepth = Math.max(0, inlineDepth - 1)
    }
    void inlineDepth
    stack.length = 0
  }
  void THOUSAND
}

function buildFonts(doc, resourcesDict) {
  const map = new Map()
  if (!resourcesDict) return map
  const fontDicts = doc.dict(resourcesDict.Font)
  if (!fontDicts) return map
  for (const [name, value] of Object.entries(fontDicts)) {
    const dict = doc.dict(value)
    if (dict) map.set(name, doc.buildFont(dict))
  }
  return map
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                            */
/* ------------------------------------------------------------------ */

function messageOf(error) {
  return error && error.message ? error.message : String(error)
}

/**
 * 抽取 PDF 文本。
 * @param {Buffer} buffer 文件内容
 * @param {{maxPages?:number}} options
 * @returns {{text:string, pages:number, totalPages:number, warnings:string[]}}
 */
export function extractPdfText(buffer, options = {}) {
  const maxPages = Number.isFinite(options.maxPages) && options.maxPages > 0 ? options.maxPages : 60
  const doc = new PdfDocument(buffer)
  if (doc.trailer.Encrypt) throw new Error('PDF 已加密，无法读取文字')

  const pages = doc.pages()
  if (pages.length === 0) throw new Error('PDF 里没有找到页面')

  const warnings = []
  const chunks = []
  const limit = Math.min(pages.length, maxPages)
  for (let index = 0; index < limit; index += 1) {
    const page = pages[index]
    try {
      const resources = doc.dict(doc.inherited(page, 'Resources'))
      const fonts = buildFonts(doc, resources)
      const contents = doc.resolve(page.Contents)
      const streams = []
      if (contents && contents.type === 'ref') {
        const entry = doc.objects.get(contents.num)
        if (entry && entry.stream) streams.push(doc.streamData(entry))
      } else if (Array.isArray(contents)) {
        for (const item of contents) {
          const resolved = item && item.type === 'ref' ? doc.objects.get(item.num) : null
          if (resolved && resolved.stream) streams.push(doc.streamData(resolved))
        }
      } else if (contents && contents.type === 'dict' && page.Contents && page.Contents.type === 'ref') {
        const entry = doc.objects.get(page.Contents.num)
        if (entry && entry.stream) streams.push(doc.streamData(entry))
      }
      if (streams.length === 0) continue
      const out = []
      const merged = Buffer.concat(streams.map((stream) => Buffer.concat([stream, Buffer.from('\n')]))).toString('latin1')
      parseContent(merged, fonts, doc, 0, resources, out, { left: 400000 }, new Set())
      const pageText = cleanPageText(out.join(''))
      if (pageText) chunks.push(pageText)
    } catch (error) {
      warnings.push(`第 ${index + 1} 页解析失败：${messageOf(error)}`)
    }
  }

  return {
    text: chunks.join('\n\n'),
    pages: chunks.length,
    totalPages: pages.length,
    warnings,
  }
}

function cleanPageText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u0008\u000b\u000e-\u001f]/g, ' ')

    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    // 行尾连字符：exam-\nple -> example
    .replace(/([A-Za-z\u00c0-\u024f])-\n([a-z\u00e0-\u024f])/g, '$1$2')
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .trim()
}

/** 提取质量评分：正文可比字符占全部字符的比例（0~1）。 */
export function pdfTextQuality(text) {
  const sample = String(text || '')
  if (!sample) return 0
  let good = 0
  let total = 0
  for (const char of sample.slice(0, 40000)) {
    total += 1
    if (char === '\n' || char === ' ' || char === '\t') {
      good += 1
      continue
    }
    const code = char.codePointAt(0)
    if (code >= 0x20 && code <= 0x7e) good += /[A-Za-z0-9]/.test(char) ? 1 : 0.85
    else if (code >= 0x4e00 && code <= 0x9fff) good += 1
    else if (code >= 0x3000 && code <= 0x303f) good += 0.9
    else if (code >= 0xff00 && code <= 0xffef) good += 0.9
    else if (code >= 0xa0 && code <= 0x24f) good += 0.9
    else if (code >= 0x370 && code <= 0x3ff) good += 0.8
    else good += 0.1
  }
  return total === 0 ? 0 : good / total
}
