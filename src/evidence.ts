import { hash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type { Check, Evidence, Report } from './types.ts'

export const controls = [
  ['authn', '身份认证', '明确哪些操作要求登录，以及如何确认用户身份。', /身份认证|登录验证|用户认证|\b(authn|authentication|sign in|login)\b/],
  ['authz', '权限校验', '写明角色或资源权限的授权规则，并用不同角色的用例记录预期。', /权限(校验|控制|检查|验证)|访问控制|鉴权|授权策略|\b(authz|authori[sz]ation|access control|permission checks?|rbac)\b/],
  ['validation', '输入校验', '约定输入的类型和范围，并记录边界值的预期处理。', /(输入|参数|请求)(校验|验证)|\b((input|request|parameter) validation|validate (input|request|parameters?))\b/],
  ['redaction', '日志脱敏', '约定日志中需要隐藏的字段，并记录脱敏后的预期。', /日志脱敏|敏感(信息|数据|字段)脱敏|\b(log (redaction|masking)|redact(s|ed)? (logs?|sensitive data))\b/],
  ['audit', '审计日志', '写明需要留痕的业务操作和审计记录的必要字段。', /审计(日志|记录|事件)|操作审计|\baudit (logs?|trail|events?|logging)\b/],
] as const

export const languages = new Map<string, string>()
for (const [language, extensions] of Object.entries({
  TypeScript: 'ts mts cts tsx', JavaScript: 'js cjs mjs jsx', Python: 'py', Go: 'go',
  Java: 'java', Kotlin: 'kt kts', Scala: 'scala', Rust: 'rs', 'C#': 'cs', PHP: 'php',
  Ruby: 'rb', Swift: 'swift', C: 'c h', 'C++': 'cpp cc cxx hpp', Dart: 'dart', Shell: 'sh',
})) {
  for (const extension of extensions.split(' ')) languages.set('.' + extension, language)
}
const ignored = new Set([
  'node_modules', 'vendor', 'third_party', 'third-party', 'venv', '__pycache__',
  'target', 'dist', 'out', 'bin', 'obj', 'build', 'coverage', 'generated', 'pods',
])
export const privateName = /(^|[._-])(env|secret[s]?|credentials?|private[-_]?key|id_rsa|keystore|passwords?)([._-]|$)/i
const testPath = /(^|[/_.-])(__tests__|tests?|specs?)([/_.-]|$)|(?:Tests?|Spec)\.\w+$|(?:^|\/)Test[A-Z][^/]*\.\w+$/

function testName(line: string, previous: string): string | undefined {
  const title = /^(?:(?:Deno|Bun)\.)?(?:test|it|specify|t\.Run)\s*\(?\s*['"]([^'"]+)['"]/.exec(line)?.[1]
  if (title) return title
  const method = /^(?:(?:public|internal|protected|static|async)\s+)*(?:void|Task|function|def|func|fun|fn)\s+([\p{L}\w]+)/u.exec(line)?.[1]
  if (method && (/^test(?:_|[A-Z])/.test(method) || /^Test[A-Z]/.test(method) ||
    /^(?:@(?:Test|ParameterizedTest)\b|#?\[(?:test|Test|Fact|Theory)\])/.test(previous))) return method
}

function words(label: string) {
  return label.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()
}

// Keep only plain short names. Complex names still have a local file and line reference.
function shareable(label: string) {
  return /^[a-zA-Z\p{Script=Han} _-]{1,64}$/u.test(label)
    && !/[a-zA-Z]{28}|password|token|secret|credential|api ?key|private ?key|密码|密钥|凭据|令牌/.test(words(label))
}

function inspect(path: string, text: string, doc: boolean, checks: Check[]) {
  const test = !doc && testPath.test(path)
  let version: string | undefined
  let fence = ''
  const lines = text.split(/\r?\n/)
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (doc && /^(?:\x60{3}|~{3})/.test(line)) {
      if (!fence) fence = line[0]
      else if (line[0] === fence) fence = ''
      continue
    }
    if (fence || !line || line.length > 512) continue
    const name = doc ? /^#{1,6}\s+(.+)/.exec(line)?.[1] : test ? testName(line, lines[index - 1]?.trim() ?? '') : undefined
    const marker = !doc && !test && /^(?:\/\/|#|\/\*+|\*)\s*@security-control\s+([a-z]+)\s*(?:\*\/)?$/.exec(line)?.[1]
    if (!marker && !name) continue
    const kind = doc ? 'doc' : test ? 'test' : 'implementation'
    const title = name && words(name)
    for (const [i, [id, , , pattern]] of controls.entries()) {
      if (marker !== id && (!title || !pattern.test(title))) continue
      const evidence = checks[i].evidence
      if (evidence.filter(item => item.kind === kind).length >= 3) continue
      version ??= hash('sha256', text)
      const item: Evidence = { id: '', path, line: index + 1, kind, version }
      if (name && shareable(name)) item.label = name
      evidence.push(item)
    }
  }
}

export async function collect(root: string, signal: AbortSignal): Promise<Pick<Report, 'files' | 'skipped' | 'languages' | 'checks'>> {
  signal.throwIfAborted()
  root = resolve(root)
  if (!(await lstat(root)).isDirectory()) throw new Error('请指定实际目录，不能使用符号链接')
  const checks: Check[] = controls.map(([id, title, requirement]) => ({
    id, title, requirement, evidence: [], status: 'missing', next: '',
  }))
  const skipped: Record<string, number> = {}
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1 }
  const seen = new Set<string>()
  const directories = ['']
  let files = 0, entries = 0, bytes = 0
  const buffer = Buffer.alloc(512 * 1024)
  walk: for (const directory of directories) {
    signal.throwIfAborted()
    let dir
    try {
      dir = await opendir(join(root, directory))
    } catch (error) {
      if (!directory) throw error
      skip('读取失败')
      continue
    }
    for await (const entry of dir) {
      signal.throwIfAborted()
      if (++entries > 50_000) { skip('范围到达上限'); break walk }
      const name = entry.name
      if (entry.isSymbolicLink()) { skip('符号链接'); continue }
      if (name.startsWith('.') || privateName.test(name)) { skip('隐藏或私密项'); continue }
      const path = join(directory, name)
      if (entry.isDirectory()) {
        if (ignored.has(name.toLowerCase())) skip('依赖或构建目录')
        else directories.push(path)
        continue
      }
      const ext = extname(name).toLowerCase()
      const doc = ['.md', '.markdown', '.mdx'].includes(ext)
      const language = languages.get(ext)
      if (!entry.isFile() || (!doc && !language) || /\.(?:min|generated|gen|pb|d)\.\w+$/i.test(name)) {
        skip('其他文件')
        continue
      }
      let content: string
      try {
        await using file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        const stat = await file.stat()
        if (!stat.isFile()) { skip('其他文件'); continue }
        if (stat.size > buffer.length) { skip('过大文件'); continue }
        if (bytes + stat.size > 64 * 1024 * 1024) { skip('范围到达上限'); break walk }
        const { bytesRead } = await file.read(buffer, 0, stat.size, 0)
        bytes += bytesRead
        if (bytesRead !== stat.size) { skip('读取失败'); continue }
        content = buffer.toString('utf8', 0, bytesRead)
      } catch {
        skip('读取失败')
        continue
      }
      signal.throwIfAborted()
      if (/[\0\ufffd]/.test(content)) { skip('二进制或非 UTF-8'); continue }
      files++
      if (language) seen.add(language)
      inspect(path, content, doc, checks)
    }
  }
  signal.throwIfAborted()
  let sequence = 0
  for (const check of checks) {
    check.evidence.sort((a, b) => a.path.localeCompare(b.path, 'en') || a.line - b.line)
    const kinds = new Set(check.evidence.map(item => item.kind))
    for (const item of check.evidence) item.id = 'E' + (++sequence)
    if (kinds.has('doc') && kinds.has('test')) {
      check.status = 'documented'
      check.next = '对照规范核实测试断言，并确认最近一次执行结果。'
    } else {
      if (kinds.size) check.status = 'partial'
      check.next = '请核对或补充' + [!kinds.has('doc') && '规范标题', !kinds.has('test') && '回归用例'].filter(Boolean).join('和') + '。'
    }
  }
  return { files, skipped, languages: [...seen].sort(), checks }
}
