import MarkdownIt from 'markdown-it'
import { isMap, parseDocument } from 'yaml'
import type { SkillFile, SkillInput } from './skills'

export const entry = 'SKILL.md'
export const template = '---\nname: ""\ndescription: ""\n---\n\n# 工作方法\n\n'

// 保留原条目和原文，可区分未打开、已打开未改、替换、改名及新建的文件。
export interface DraftFile {
  path: string
  original?: SkillFile
  originalText?: string
  text?: string
  blob?: Blob
  replaced?: boolean
}

export function readHeader(source: string) {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(source)
  if (!match || match.index) return { error: '第 1 行起需要用独立的 --- 包围 YAML 文件头。', name: '', description: '', body: source }
  const doc = parseDocument(match[1])
  const issue = doc.errors[0]
  const error = issue ? '文件头第 ' + ((issue.linePos?.[0].line ?? 1) + 1) + ' 行格式有误，请检查 YAML。'
    : !isMap(doc.contents) ? '文件头应包含 name 和 description 两个字段。' : ''
  const field = (key: string) => {
    const value = doc.get(key)
    return typeof value === 'string' ? value : ''
  }
  return { doc, name: field('name'), description: field('description'), body: source.slice(match[0].length), error }
}

// 只更新指定字段。解析失败时禁止用表单覆盖正在修订的源码，未知的合法 YAML 字段及注释由文档节点保留。
export function updateHeader(source: string, key: 'name' | 'description', value: string) {
  const { doc, body, error } = readHeader(source)
  if (!doc || error) return source
  doc.set(key, value)
  const header = '---\n' + doc.toString({ lineWidth: 0 }) + '---\n'
  return (source.includes('\r\n') ? header.replaceAll('\n', '\r\n') : header) + body
}

export function entryError(source: string) {
  const { name, description, body, error } = readHeader(source)
  if (error) return error
  const normalized = name.normalize('NFKC')
  if (name.length < 1 || name.length > 64 || !/^[\p{Script=Han}a-zA-Z0-9_-]+$/u.test(normalized) || /^[-_]|[-_]$/.test(normalized)) {
    return '名称需为 1–64 个字符，仅支持汉字、英文字母、数字、下划线和短横线，首尾不能用下划线或短横线。'
  }
  if (!description.trim() || description.length > 1024) return '说明需为 1–1,024 个字符。'
  return body.trim() ? '' : '请填写 SKILL.md 文件头之后的正文。'
}

// 只接收技能内相对路径。真实目录身份、链接和访问权限仍由后端逐项核验。
export function pathError(path: string) {
  for (const part of path.split('/')) {
    if (!part || /[\u0000-\u001f<>:"\\|?*]|[ .]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) return '请使用有效的相对路径，目录之间用 / 分隔。'
  }
  return ''
}

export function manifestError(files: DraftFile[]) {
  if (files.filter(file => file.path === entry).length !== 1) return '根目录必须恰有一份 SKILL.md。'
  const names = new Set<string>()
  const dirs = new Set<string>()
  for (const { path } of files) {
    const error = pathError(path)
    if (error) return path + ' · ' + error
    const key = path.toLowerCase()
    if (names.has(key) || dirs.has(key)) return '目录或文件同名：' + path
    names.add(key)
    const parts = key.split('/')
    while (parts.length > 1) {
      parts.pop()
      const folder = parts.join('/')
      if (names.has(folder)) return '此路径已被文件占用：' + folder
      dirs.add(folder)
    }
  }
  return ''
}

export function modified(file: DraftFile) {
  return !file.original || file.replaced || file.path !== file.original.path || file.text !== file.originalText
}

export function byteCount(file: DraftFile) {
  if (file.text !== undefined && modified(file)) return new TextEncoder().encode(file.text).byteLength
  return file.blob?.size ?? file.original?.sizeBytes ?? 0
}

export function scriptType(path: string) {
  const extension = path.toLowerCase().split('.').at(-1)
  return extension === 'py' ? 'PYTHON' : extension === 'ps1' ? 'POWERSHELL' : extension === 'sh' ? 'SHELL' : ''
}

export function previewImage(file: DraftFile) {
  const extension = file.path.toLowerCase().split('.').at(-1)
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'].includes(extension ?? '')
}

export function uploadAsText(path: string) {
  return /\.(?:md|markdown|txt|csv|tsv|json|toml|ini|ya?ml|xml|html?|css|js|ts|py|ps1|sh|bat|cmd|sql)$/i.test(path)
}

// EDIT 必须包含所有文件，未打开的素材直接引用基准版，不能因懒加载而被当成删除。
export async function toInput(file: DraftFile): Promise<SkillInput> {
  const { path, original, text, originalText, blob } = file
  if (original && !file.replaced && text === originalText) return { path, keepPath: original.path }
  if (text !== undefined) return { path, text }
  if (!blob) throw new Error('请重新选择文件：' + path)
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('读取附件失败：' + path))
    reader.readAsDataURL(blob)
  })
  return { path, base64 }
}

// 重读新版时先保留另一窗口的新增与修改，只将本窗口实际改动的路径带入待核对集合。
export function localPaths(base: SkillFile[], files: DraftFile[]) {
  const changed = new Set(files.filter(modified).map(file => file.path))
  const retained = new Set(files.map(file => file.path))
  for (const file of base) if (!retained.has(file.path)) changed.add(file.path)
  return changed
}

export function rebaseFiles(latest: SkillFile[], files: DraftFile[], keepLocal: Set<string>) {
  const incoming = new Map(latest.map(file => [file.path, file]))
  const result: DraftFile[] = latest.filter(file => !keepLocal.has(file.path)).map(original => ({ original, path: original.path }))
  for (const file of files) {
    if (!keepLocal.has(file.path)) continue
    // 原文件在新基准已改变，不能继续用旧 keepPath 引用新版的字节。
    if (file.original && incoming.get(file.original.path)?.sha256 !== file.original.sha256) {
      result.push({ ...file, original: incoming.get(file.path), replaced: true })
    } else result.push({ ...file })
  }
  return result
}

const markdown = new MarkdownIt({ html: false, linkify: false })

// 链接和图片均渲染成惰性文字，仅清单内的相对路径可回到文件树。预览时不发起外部请求。
function localPath(source: string, target: string) {
  if (!target || /^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(target)) return ''
  const parts = source.split('/').slice(0, -1)
  let decoded: string
  try { decoded = decodeURIComponent(target.split(/[?#]/)[0]) } catch { return target }
  for (const segment of decoded.split('/')) {
    if (segment === '.') continue
    if (segment === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else parts.push(segment)
  }
  return parts.join('/')
}

type PreviewContext = { source: string, paths: string[], missing: Set<string> }
function reference(target: string, context: PreviewContext) {
  const path = localPath(context.source, target)
  if (!path) return '<span>'
  const file = context.paths.find(item => item.toLowerCase() === path.toLowerCase())
  if (file) return '<span role="button" tabindex="0" data-skill-file="' + markdown.utils.escapeHtml(file) + '">'
  context.missing.add(path)
  return '<span class="sf-missing">'
}
markdown.renderer.rules.link_open = (tokens, i, _options, env) => reference(String(tokens[i].attrGet('href') ?? ''), env as PreviewContext)
markdown.renderer.rules.link_close = () => '</span>'
markdown.renderer.rules.image = (tokens, i, _options, env) =>
  reference(String(tokens[i].attrGet('src') ?? ''), env as PreviewContext) + markdown.utils.escapeHtml(tokens[i].content || '图片') + '</span>'

export function renderMarkdown(source: string, text: string, paths: string[]) {
  const context: PreviewContext = { source, paths, missing: new Set() }
  const html = markdown.render(source === entry ? readHeader(text).body : text, context)
  return { html, missing: [...context.missing] }
}
