import { describe, expect, it } from 'vitest'
import { byteCount, entry, entryError, localPaths, manifestError, modified, pathError, previewImage, readHeader,
  rebaseFiles, renderMarkdown, scriptType, template, toInput, updateHeader, type DraftFile } from '../src/skillFiles'
import type { SkillFile } from '../src/skills'

const source = '---\nname: 周报\ndescription: 整理进度\n# 保留说明\ncustom:\n  tags: [周报, 汇总]\n---\n\n# 本周工作\n'
function file(path: string, hash = 'abc'): SkillFile {
  return { path, kind: path === entry ? 'ENTRY' : 'ASSET', editable: path === entry, sizeBytes: 3, sha256: hash, mediaType: 'text/plain' }
}

describe('技能源码和表单', () => {
  it('按字段更新 YAML，保留未知字段、注释、Windows 换行和正文', () => {
    const first = updateHeader(source.replaceAll('\n', '\r\n'), 'name', 'Data-周报_01')
    const second = updateHeader(first, 'description', '范围: 进度\n排除: #保密')
    const result = readHeader(second)
    expect(result.name).toBe('Data-周报_01')
    expect(result.description).toBe('范围: 进度\n排除: #保密')
    expect(result.body).toBe('\r\n# 本周工作\r\n')
    expect(result.doc?.getIn(['custom', 'tags', 1])).toBe('汇总')
    expect(second).toContain('# 保留说明')
    expect(entryError(second)).toBe('')
  })
  it('无效文件头需先修复源码，不覆盖原稿', () => {
    for (const invalid of ['正文\n' + source, '---\nname: [\n---\n正文', '---\nname: v1\nname: v2\n---\n正文', '# 无头']) {
      expect(readHeader(invalid).error).not.toBe('')
      expect(updateHeader(invalid, 'name', '新名')).toBe(invalid)
    }
  })
  it('校验名称、说明长度和非空正文，表单可填写数字名称', () => {
    for (const name of ['a-1', '中_文', '123', 'ＡＩ-周报', 'a'.repeat(64)]) {
      expect(entryError(updateHeader(source, 'name', name))).toBe('')
    }
    for (const name of ['x'.repeat(65), '', '_a', 'a-', '含 空格', 'a/b']) {
      expect(entryError(updateHeader(source, 'name', name))).toContain('名称')
    }
    expect(entryError(updateHeader(source, 'description', 'a'.repeat(1025)))).toContain('说明')
    expect(entryError(source.split('# 本周')[0])).toContain('正文')
    expect(entryError(template)).toContain('名称')
  })
  it('按 P7 正式契约先规范化全角，再将文字范围限制为汉字及 ASCII 字母数字', () => {
    expect(entryError(updateHeader(source, 'name', 'ＡＩ－周报＿０１'))).toBe('')
    for (const name of ['Résumé', 'サンプル', 'abc١', '＿周报', '周报－']) {
      expect(entryError(updateHeader(source, 'name', name))).toContain('名称')
    }
  })
})

describe('完整目录及内容保护', () => {
  it('Windows 相对路径和大小写冲突按全量清单检查', () => {
    for (const path of ['../a', 'D:/a', 'folder/../b', 'a\\b', '/abs', 'a//b', 'a/nul.txt', 'COM2', 'a.', 'b ', 'a:stream']) {
      expect(pathError(path), path).not.toBe('')
    }
    const rows = (...paths: string[]) => paths.map(path => ({ path }))
    expect(manifestError(rows('skill.md'))).toContain('SKILL.md')
    expect(manifestError(rows(entry, 'skill.md'))).toContain('同名')
    expect(manifestError(rows(entry, 'Refs', 'refs/b.md'))).toContain('占用')
    expect(manifestError(rows(entry, 'refs/a.md', 'refs'))).not.toBe('')
    expect(manifestError(rows(entry, 'references/格式 #1.md', 'scripts/整理.py', 'assets/pic.png'))).toBe('')
  })
  it('未打开的附件和未改的文本使用 keepPath，删除与重命名不会漏记', async () => {
    const main = file(entry), asset = file('assets/a.png'), old = file('old')
    const files: DraftFile[] = [{ path: entry, original: main, originalText: source, text: source },
      { path: 'assets/b.png', original: asset }, { path: 'new.md', text: '中文' }]
    expect(modified(files[0])).toBeFalsy()
    expect(byteCount(files[2])).toBe(6)
    expect(localPaths([main, asset, old], files)).toEqual(new Set(['assets/a.png', 'assets/b.png', 'old', 'new.md']))
    expect(await Promise.all(files.map(toInput))).toEqual([{ path: entry, keepPath: entry },
      { path: 'assets/b.png', keepPath: 'assets/a.png' }, { path: 'new.md', text: '中文' }])
    await expect(toInput({ path: 'missing' })).rejects.toThrow('重新选择')
  })
  it('显式合并只保留用户选择的修改，未触及的文件跟随新基准', async () => {
    const rows = [{ path: entry, text: '草稿', original: file(entry), originalText: source }]
    const latest = [file(entry, 'new'), file('assets/外部新增.png')]
    const local = rebaseFiles(latest, rows, new Set([entry]))
    expect(await Promise.all(local.map(toInput))).toContainEqual({ path: entry, text: '草稿' })
    expect(await Promise.all(local.map(toInput))).toContainEqual({ path: latest[1].path, keepPath: latest[1].path })
    expect(rebaseFiles(latest, rows, new Set()).every(row => !modified(row))).toBe(true)
    expect(rows[0].text).toBe('草稿')
  })
})

describe('技能预览', () => {
  it('仅保留清单内的可交互引用，缺失文件和越界路径均有提示', () => {
    const md = '[模板](../references/说明.md) [缺失](no.md) [越界](../../other.md)'
    const preview = renderMarkdown('references/README.md', md, ['references/说明.md'])
    expect(preview.html).toContain('data-skill-file="references/说明.md"')
    expect(preview.missing).toEqual(['references/no.md', '../other.md'])
  })
  it('不执行 HTML、脚本和远程加载，脚本环境只按扩展名提示', () => {
    const preview = renderMarkdown(entry, source + '<script>x()</script>\n![图](https://example.com/x) [外链](https://example.com)', [entry])
    expect(preview.html).toContain('&lt;script&gt;')
    expect(preview.html).not.toMatch(/<script|<img| href=| src=|data-skill-file|description:/)
    expect(previewImage({ path: 'assets/a.svg' })).toBe(false)
    expect(previewImage({ path: 'assets/a.PNG' })).toBe(true)
    expect(['x.py', 'x.ps1', 'x.sh', 'x.cmd'].map(scriptType)).toEqual(['PYTHON', 'POWERSHELL', 'SHELL', ''])
  })
})
