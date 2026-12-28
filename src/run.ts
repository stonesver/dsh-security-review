import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, parse, resolve, sep } from 'node:path'
import { collect } from './evidence.ts'
import { review, reviewPart, type Ask } from './model.ts'
import { renderHTML, renderMarkdown } from './report.ts'
import { unchanged, type SourceInput } from './source.ts'
import { ReviewError, type Check, type Report } from './types.ts'

export type Model = { name: string; ask: Ask }
export type Run = { dir: string; root: string; report: Report }
export { ReviewError }

export function reportsDir() {
  return resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'security-review')
}

// Resolve existing parents before writing anything, even on the first launch.
async function destination(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    return join(await destination(resolve(path, '..')), basename(path))
  }
}

export async function createRun(path: string, owner: string, model?: Model, previous?: string, inputSource?: SourceInput): Promise<Run> {
  const input = resolve(path)
  if (!(await lstat(input).catch(() => undefined))?.isDirectory()) {
    throw new ReviewError('请输入本机可读的真实目录，不能使用文件或符号链接。')
  }
  const root = await realpath(input)
  const parent = await destination(reportsDir())
  if (root === parse(root).root || root === parent || parent.startsWith(root + sep) || root.startsWith(parent + sep)) {
    throw new ReviewError('请指定单独的项目目录，审查范围不能和报告目录重叠。')
  }
  const id = 'R' + randomUUID().replaceAll('-', '').slice(0, 16)
  const dir = join(parent, id)
  const report: Report = {
    id, project: basename(root), createdAt: new Date().toISOString(), status: 'running',
    files: 0, skipped: {}, languages: [], checks: [], previous, model: model?.name,
  }
  if (inputSource) {
    report.source = inputSource.source
    report.languages = inputSource.languages
    const { target, context } = report.source
    report.files = context && context.path !== target.path ? 2 : 1
  }
  await mkdir(parent, { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, 'local.json'), JSON.stringify({ root, owner }), { flag: 'wx', mode: 0o600 })
  await save(dir, report)
  return { dir, root, report }
}

export async function loadRun(id: string, owner: string): Promise<Run> {
  const missing = new ReviewError('本会话找不到该报告，请检查运行编号。')
  if (!/^R[a-f0-9]{16}$/.test(id)) throw missing
  const dir = join(reportsDir(), id)
  try {
    const local = JSON.parse(await readFile(join(dir, 'local.json'), 'utf8'))
    if (local.owner !== owner) throw missing
    const report: Report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))
    return { dir, root: local.root, report }
  } catch {
    throw missing
  }
}

// Titles are transient model inputs. Keep references and file versions only.
function serialize(value: unknown) {
  return JSON.stringify(value, (key, v) => key === 'label' ? undefined : v, 2)
}

async function save(dir: string, report: Report) {
  // JSON is the checkpoint. Publish each view by rename, and the checkpoint last.
  for (const [file, data] of [
    ['report.html', renderHTML(report)], ['report.md', renderMarkdown(report)], ['report.json', serialize(report)],
  ]) {
    const path = join(dir, file)
    await writeFile(path + '.tmp', data, { mode: 0o600 })
    await rename(path + '.tmp', path)
  }
}

function reusable(check: Check, previous?: Report) {
  const old = previous?.checks.find(c => c.id === check.id)
  if (old?.ai?.status !== 'reviewed' || old.requirement !== check.requirement) return
  if (serialize(old.evidence) === serialize(check.evidence)) return old.ai
}

export async function executeSource(run: Run, input: SourceInput, model: Model, signal: AbortSignal) {
  const { dir, root, report } = run
  const { source } = input
  try {
    for (const [i, part] of source.parts.entries()) {
      signal.throwIfAborted()
      if (part.status !== 'pending') continue
      source.parts[i] = await reviewPart(input, part, model.ask, signal)
      await save(dir, report)
    }
    signal.throwIfAborted()
    const incomplete = source.parts.some(part => part.status === 'failed')
    report.status = incomplete ? 'partial' : 'completed'
    if (incomplete) report.note = '模型有未完成的分段，可通过 resume-ai 继续。'
  } catch {
    report.status = signal.aborted ? 'cancelled' : 'failed'
    report.note = signal.aborted ? '已取消，保留已完成的分段。' : '复核中断，请检查报告目录权限。'
  }
  if (!await unchanged(root, source)) {
    report.status = 'partial'
    report.note = '源码在复核期间变化或已不可读，结论已失效。请重新选择源码。'
    source.parts = source.parts.map(({ start, end }) => ({
      start, end, status: 'changed', lines: [], contextLines: [], reason: '', suggestion: '',
    }))
  }
  await save(dir, report)
  return report
}

export async function execute(run: Run, signal: AbortSignal, model?: Model, resume?: Report) {
  const { dir, root, report } = run
  try {
    Object.assign(report, await collect(root, signal))
    if (model) {
      await save(dir, report)
      for (const check of report.checks) {
        signal.throwIfAborted()
        const cached = model.name === resume?.model ? reusable(check, resume) : undefined
        check.ai = cached ?? await review(check, model.ask, signal)
        await save(dir, report)
      }
    }
    signal.throwIfAborted()
    const notes = []
    if (!report.files) notes.push('未读到支持的文本文件。')
    if (report.skipped['范围到达上限']) notes.push('已达读取上限，请缩小目录范围。')
    if (report.skipped['读取失败']) notes.push('部分目录或文件无法读取。')
    if (report.skipped['过大文件']) notes.push('已跳过超过单文件限制的材料。')
    if (report.checks.some(c => c.ai?.status === 'failed')) notes.push('部分模型复核未完成，已保留本地记录。')
    report.status = notes.length ? 'partial' : 'completed'
    report.note = notes.join('') || undefined
  } catch {
    report.status = signal.aborted ? 'cancelled' : 'failed'
    report.note = signal.aborted ? '已停止，保留已收集的记录。' : '未能完成审查，请检查目录读取及报告写入权限。'
  }
  await save(dir, report)
  return report
}

export function summary(report: Report) {
  const state = { running: '进行中', completed: '已完成', partial: '部分完成', cancelled: '已取消', failed: '执行失败' }
  if (report.source) {
    const { parts, redacted, title } = report.source
    return [
      report.id + ' · ' + state[report.status] + ' · ' + title,
      '源码复核 ' + parts.filter(p => p.status !== 'pending').length + '/' + parts.length
        + ' 段 · 建议调整 ' + parts.filter(p => p.status === 'adjust').length
        + ' · 依据不足 ' + parts.filter(p => p.status === 'unclear').length,
      redacted && '隐私过滤已排除 ' + redacted + ' 行',
      report.note,
    ].filter(Boolean).join('\n')
  }
  const count = (status: Check['status']) => report.checks.filter(c => c.status === status).length
  const ai = report.model ? ' · AI 已处理 ' + report.checks.filter(c => c.ai).length + '/' + report.checks.length : ''
  return [
    report.id + ' · ' + state[report.status] + ai,
    report.checks.length && '已读 ' + report.files + ' 份文件 · 文档及测试齐备 ' + count('documented')
      + ' · 材料不全 ' + count('partial') + ' · 未覆盖 ' + count('missing'),
    report.note,
  ].filter(Boolean).join('\n')
}
