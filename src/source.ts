import { hash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { controls, languages, privateName } from './evidence.ts'
import { ReviewError, type Selection, type SourcePart, type SourceReview } from './types.ts'

const standards: Record<string, string> = {
  authn: '按已约定的身份来源确认当前操作者，区分已认证与未认证状态。',
  authz: '按明确的角色、资源范围和业务操作作出授权决定，未授予的操作默认拒绝。',
  validation: '在使用业务数据前按约定核对类型、范围及边界值，明确不合格输入的处理方式。',
  redaction: '日志仅记录业务允许的字段，对约定为敏感的信息先脱敏再记录。',
  audit: '按业务约定记录操作人、操作对象、结果和时间，避免记录无关的个人信息。',
}

type Row = { line: number; text: string }
type Material = { file: Selection; language: string; rows: Row[]; redacted: number }
export type SourceInput = {
  root: string; source: SourceReview; languages: string[]
  rows: Row[]; extra: Row[]
}

// Exclude whole lines, including values embedded in comments. This is a best-effort privacy filter.
export const privateText = /(?:password|passwd|secret|api[_-]?key|access[_-]?key|token|cookie|authorization|密钥|口令|密码)\s*["']?\s*[:=]|bearer\s+\S+|\b[\w.+-]+@[\w.-]+\.\w+|(?:https?|ssh|file):\/\/|(?:\/(?:Users|home|private|var|opt|tmp)\/|[a-z]:\\)|[\w+/=-]{32,}|-----\w+ .*KEY-----/i

function request(input: string, cwd: string) {
  const text = input.trim().replace(/^(["'])(.+)\1$/, '$2')
  const match = /^(.+?)(?::([1-9]\d*)-([1-9]\d*))?$/u.exec(text)
  if (!match) throw new ReviewError('请指定源文件和有效的行段，如 order.ts:1-12。')
  const [, value, first, last] = match
  const path = value.startsWith('~/') ? resolve(homedir(), value.slice(2)) : resolve(cwd, value)
  return { path, start: Number(first || 1), end: last ? Number(last) : undefined }
}

async function readSource(path: string) {
  if (!languages.has(extname(path).toLowerCase()) || privateName.test(basename(path)) ||
      path.split(sep).some(part => part.startsWith('.') || part === 'node_modules' || part === 'vendor')) {
    throw new ReviewError('只支持普通源码文件，不读取隐藏目录、凭据文件或第三方依赖。')
  }
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const stat = await file.stat()
  if (!stat.isFile() || stat.size > 512 * 1024) throw new ReviewError('需要不超过 512 KiB 的常规源码文件。')
  const text = await file.readFile('utf8')
  if (/[\0\ufffd]/.test(text) || /-----BEGIN [^\n]*PRIVATE KEY-----/.test(text)) {
    throw new ReviewError('文件包含非 UTF-8 内容或私密材料，未发给模型。')
  }
  return { text, version: hash('sha256', text) }
}

async function select(root: string, range: ReturnType<typeof request>, limit: number): Promise<Material> {
  const { path, start } = range
  const { text, version } = await readSource(path)
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
  const end = range.end ?? lines.length
  if (!text || start > end || end > lines.length || end - start + 1 > limit) {
    throw new ReviewError('行段超出文件或长度限制。请明确指定范围，主文件最多 144 行，关联文件最多 16 行。')
  }
  let redacted = 0
  const rows = lines.slice(start - 1, end).flatMap((line, i) => {
    if (privateText.test(line)) { redacted++; return [] }
    return line.trim() ? [{ line: start + i, text: line.trimEnd() }] : []
  })
  if (!rows.length) throw new ReviewError('选中范围经隐私过滤后没有可用代码。')
  return { rows, redacted, file: { path: relative(root, path), start, end, version }, language: languages.get(extname(path).toLowerCase())! }
}

function split(rows: Row[]) {
  const parts: SourcePart[] = []
  let size = 0
  for (const row of rows) {
    const length = row.text.length + 12
    if (length > 1800) throw new ReviewError('单行过长，请选择更小的业务实现。')
    const last = parts.at(-1)
    if (!last || row.line - last.start >= 24 || size + length > 1800) {
      parts.push({ start: row.line, end: row.line, status: 'pending', lines: [], contextLines: [], reason: '', suggestion: '' })
      size = 0
    } else {
      last.end = row.line
    }
    size += length
  }
  if (parts.length > 8) throw new ReviewError('选中内容超过八段，请缩小范围。')
  return parts
}

export async function prepareSource(arg: string, cwd: string): Promise<SourceInput> {
  const [spec, expectation, other, ...trailing] = arg.split('|').map(s => s.trim())
  const [control, target] = spec.split(/\s+(.*)/s)
  const entry = controls.find(([id]) => id === control)
  if (!entry || !target || !expectation || expectation.length > 240 || trailing.length || other === '') {
    throw new ReviewError('用法  /security-review source-ai authz order.ts:1-12 | 仅管理员可编辑订单。可选项 authn、authz、validation、redaction、audit。')
  }
  if (privateText.test(expectation) || /[\r\n]/.test(expectation)) throw new ReviewError('请提供不含敏感信息的单行业务验收要求。')
  const main = request(target, cwd)
  const extra = other ? request(other, cwd) : undefined
  // Only the two named files can be selected. No scanning of imports or adjacent directories.
  let root = dirname(main.path)
  if (extra && !extra.path.startsWith(root + sep)) {
    root = resolve(cwd)
    if (![main, extra].every(r => r.path.startsWith(root + sep))) {
      throw new ReviewError('请在同一工作区指定两个文件，或在主文件目录下选择关联文件。')
    }
  }
  try {
    const canonical = await realpath(root)
    for (const r of [main, extra]) {
      if (r && await realpath(dirname(r.path)) !== resolve(canonical, relative(root, dirname(r.path)))) {
        throw new ReviewError('范围包含符号链接目录，未读取。')
      }
    }
    const a = await select(root, main, 144)
    const b = extra && await select(root, extra, 16)
    if (b && b.rows.reduce((n, r) => n + r.text.length, 0) > 900) throw new ReviewError('关联内容超过 900 字符，请缩小范围。')
    return {
      root: canonical, languages: [...new Set(b ? [a.language, b.language] : [a.language])],
      rows: a.rows, extra: b?.rows ?? [],
      source: {
        control, title: entry[1], standard: standards[control], expectation,
        target: a.file, context: b?.file, redacted: a.redacted + (b?.redacted ?? 0), parts: split(a.rows),
      },
    }
  } catch (error) {
    if (error instanceof ReviewError) throw error
    throw new ReviewError('无法读取指定的源文件，请检查路径、权限和符号链接。')
  }
}

export async function unchanged(root: string, source: SourceReview) {
  try {
    for (const item of [source.target, source.context]) {
      if (!item) continue
      const path = join(root, item.path)
      if (!path.startsWith(root + sep) || await realpath(path) !== path ||
          (await readSource(path)).version !== item.version) return false
    }
    return true
  } catch {
    return false
  }
}

// A resume can only send the same content previously selected for this model.
export async function resumeSource(root: string, previous: SourceReview) {
  const spec = (item: Selection) => item.path + ':' + item.start + '-' + item.end
  const arg = [previous.control + ' ' + spec(previous.target), previous.expectation]
  if (previous.context) arg.push(spec(previous.context))
  const input = await prepareSource(arg.join(' | '), root)
  const { source } = input
  if (source.target.version !== previous.target.version || source.context?.version !== previous.context?.version
    || source.standard !== previous.standard) throw new ReviewError('源码或约定已变化，请重新指定 source-ai 范围。')
  source.parts = source.parts.map(part => previous.parts.find(old =>
    old.start === part.start && old.end === part.end && (old.status === 'aligned' || old.status === 'adjust')) ?? part)
  return input
}
