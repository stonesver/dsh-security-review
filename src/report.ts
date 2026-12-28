import type { Report, Selection, SourceReview } from './types.ts'

const run = { running: '进行中', completed: '已完成', partial: '部分完成', cancelled: '已取消', failed: '执行失败' }
const coverage = { documented: '已记录证据', partial: '需人工确认', missing: '未覆盖' }
const kind = { doc: '文档', test: '测试', implementation: '代码标注' }
const review = { reviewed: 'AI 已复核', unclear: 'AI 无法确认', failed: 'AI 复核中断' }
const scope = '已记录证据表示同时找到文档和测试，需人工确认表示材料不全，未覆盖表示本次未收集到材料。仅凭这些记录无法判断代码是否安全。'
const sourceScope = '每段仅核对指定的业务要求与编码约定。单段结论不代表整个功能或仓库。行号经过校验，判断和建议仍需人工复核。'
const sourceStatus = {
  aligned: '符合约定', adjust: '建议调整', unclear: '依据不足',
  pending: '待复核', failed: '复核失败', changed: '版本已变化',
}

function totals(report: Report) {
  if (report.source) {
    const { parts } = report.source
    const counts = { aligned: 0, adjust: 0, unclear: 0, pending: 0, failed: 0, changed: 0 }
    for (const part of parts) counts[part.status]++
    return [
      [sourceStatus.aligned, counts.aligned],
      [sourceStatus.adjust, counts.adjust],
      [sourceStatus.unclear, counts.unclear],
      ['未完成或失效', counts.pending + counts.failed + counts.changed],
    ] as const
  }
  const counts = { documented: 0, partial: 0, missing: 0 }
  for (const check of report.checks) counts[check.status]++
  return [
    ['已读文件', report.files],
    [coverage.documented, counts.documented],
    [coverage.partial, counts.partial],
    [coverage.missing, counts.missing],
  ] as const
}

function location(file: Selection) {
  return file.path + ':' + file.start + '-' + file.end
}

function metadata(report: Report) {
  const skipped = Object.entries(report.skipped).map(([reason, n]) => `${reason} ${n}`)
  const fields: [string, string][] = []
  const source = report.source
  if (source) {
    fields.push(
      ['复核项', source.title + ' · ' + source.control],
      ['业务要求', source.expectation],
      ['编码约定', source.standard],
      ['指定实现', location(source.target)],
    )
    if (source.context) fields.push(['关联文件', location(source.context)])
    fields.push(['脱敏行数', String(source.redacted)])
  }
  fields.push(
    ['语言', report.languages.join('、') || '未识别'],
    ['跳过', skipped.join('、') || '无'],
    ['AI 复核', report.model || '未启用'],
    ['报告编号', report.id],
  )
  if (report.previous) fields.push(['上次报告', report.previous])
  return fields
}

function sourceSections(source: SourceReview) {
  return source.parts.map(part => {
    const heading = '第 ' + (part.start === part.end ? part.start : part.start + '–' + part.end) + ' 行'
    const refs = part.lines.map(n => source.target.path + ':' + n)
    const context = source.context
    if (context) refs.push(...part.contextLines.map(n => context.path + ':' + n))
    const fields: [string, string][] = []
    if (part.status !== 'changed' && refs.length) fields.push(['代码位置', refs.join('、')])
    if (part.reason) fields.push(['判断依据', part.reason])
    if (part.suggestion) fields.push([part.status === 'adjust' ? '修复建议' : '验证建议', part.suggestion])
    return { heading, status: sourceStatus[part.status], fields }
  })
}

function html(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// All variable content stays in text nodes. In Markdown keep it on one line
// and escape both inline markup and automatic links.
function md(value: string) {
  return html(value).replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\`*_\[\]~|!#$^]/g, '\\$&')
    .replaceAll('@', '&#64;').replaceAll('://', '&#58;//').replace(/(www)\./gi, '$1&#46;')
}

export function renderMarkdown(report: Report): string {
  const lines = [
    `# ${report.source ? '源码规范复核' : '安全规范审查'} · ${md(report.project)}`, '',
    `${run[report.status]} · ${md(report.createdAt)}`, '',
    totals(report).map(([name, n]) => `${name} **${n}**`).join('　'), '',
    report.source ? sourceScope : scope, '',
    ...metadata(report).map(([name, value]) => `- **${name}**　${md(value)}`), '',
  ]
  if (report.note) lines.push(`> ${md(report.note)}`, '')
  if (report.source) {
    for (const { heading, status, fields } of sourceSections(report.source)) {
      lines.push(`## ${heading} · ${status}`, '')
      for (const [label, value] of fields) lines.push(`**${label}**　${md(value)}`, '')
    }
    return lines.join('\n')
  }
  if (!report.checks.length) lines.push('暂无审查记录。', '')
  for (const check of report.checks) {
    lines.push(`## ${md(check.title)} · ${coverage[check.status]}`, '', `**要求**　${md(check.requirement)}`, '')
    for (const item of check.evidence) {
      lines.push(`- ${md(item.id)} · ${kind[item.kind]} · ${md(item.path)}:${item.line}`)
    }
    if (check.evidence.length) lines.push('')
    const ai = check.ai
    if (ai) lines.push(`**${review[ai.status]}**　${md(ai.summary)}　${md(ai.refs.join('、'))}`.trimEnd(), '')
    lines.push(`**下一步**　${md(check.next)}`, '')
  }
  return lines.join('\n')
}

const style = `
*{box-sizing:border-box}
body{margin:0;background:#f9f9f5;color:#192d27;font:16px/1.75 "PingFang SC","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main{max-width:960px;margin:auto;padding:3rem 5% 5rem}
header,footer,h2{display:flex;gap:1rem;justify-content:space-between;align-items:baseline;flex-wrap:wrap}
header{border-top:5px solid #135441;padding-top:.8rem;color:#135441;font-weight:700}
h1,h2,p,dl,dd,ul{margin:0}
h1,h2{font-family:"Songti SC","Noto Serif CJK SC",serif}
h1{font-size:clamp(2rem,6vw,3.6rem);line-height:1.2;margin:2rem 0 .75rem}
h2{font-size:1.45rem;gap:.35rem}
code,time,small{font:14px/1.65 ui-monospace,Menlo,monospace}
time,dt,.scope,footer,small{color:#51625a}
time,.scope,dt,footer,aside{font-size:.875rem}
.counts{display:grid;grid-template-columns:repeat(4,1fr);background:#135441;color:#fff;margin:1.7rem 0 1rem;padding:1.2rem 0;row-gap:1.3rem}
.counts div{display:flex;flex-direction:column-reverse;align-items:center}
.counts div+div{border-left:1px solid #ffffff55}
.counts dt{color:inherit}
.counts dd{font:2.2rem/1.15 Georgia,serif;font-variant-numeric:tabular-nums}
.meta{display:grid;grid-template-columns:auto 1fr;gap:.18rem 1.5rem;margin:1.2rem 0;font-size:.875rem}
article,footer{border-top:1px solid #cdd7d0;padding:1.65rem 0}
article{display:grid;grid-template-columns:auto minmax(0,1fr);gap:1.4rem}
small{padding-top:.6rem}
h2 span{font:600 .9rem/1.5 "PingFang SC",sans-serif;color:#135441}
article p{margin-top:.5rem}
ul{list-style:none;padding:0;margin:1rem 0}
li{display:grid;grid-template-columns:9em 1fr;gap:.5rem;padding:.35rem 0;font-size:.875rem;color:#51625a}
li+li{border-top:1px dotted #cdd7d0}
code{color:#192d27;white-space:pre-wrap}
aside{margin:1rem 0;padding:.65rem 1rem;background:#e9f0eb;border-left:3px solid #135441}
b{margin-right:.7rem;color:#135441}
@media(max-width:570px){
  main{padding:1.5rem 5%}
  .counts{grid-template-columns:repeat(2,1fr)}
  .counts div:nth-child(3){border:0}
  article,li{display:block}
  code{display:block}
}
@media print{
  body{background:white;font-size:11pt}
  main{padding:0}
  .counts{background:none;color:inherit;border-block:1px solid}
  article,li,aside{break-inside:avoid}
}
`

export function renderHTML(report: Report): string {
  const title = report.source ? '源码规范复核' : '安全规范审查'
  const sections = report.source ? sourceSections(report.source).map(({ heading, status, fields }, index) =>
    `<article><small>${String(index + 1).padStart(2, '0')}</small><div>
      <h2>${heading}<span>${status}</span></h2>
      ${fields.map(([label, value]) => `<p><b>${label}</b>${html(value)}</p>`).join('')}
    </div></article>`
  ) : report.checks.map((check, index) => {
    const items = check.evidence.map(item =>
      `<li><span>${html(item.id)} · ${kind[item.kind]}</span><code>${html(item.path)}:${item.line}</code></li>`
    ).join('')
    const ai = check.ai
    return `<article><small>${String(index + 1).padStart(2, '0')}</small><div>
      <h2>${html(check.title)}<span>${coverage[check.status]}</span></h2>
      <p>${html(check.requirement)}</p>
      ${items ? `<ul>${items}</ul>` : ''}
      ${ai ? `<aside><b>${review[ai.status]}</b>${html(ai.summary)}　${html(ai.refs.join('、'))}</aside>` : ''}
      <p><b>下一步</b>${html(check.next)}</p>
    </div></article>`
  })
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${html(report.project)}</title><style>${style}</style></head>
<body><main>
<header><span>DSH　/　${title}</span><span>${run[report.status]}</span></header>
<h1>${html(report.project)}</h1><time>${html(report.createdAt)}</time>
<dl class="counts">${totals(report).map(([label, n]) => `<div><dt>${label}</dt><dd>${n}</dd></div>`).join('')}</dl>
<p class="scope">${report.source ? sourceScope : scope}</p>
<dl class="meta">${metadata(report).map(([label, value]) => `<dt>${label}</dt><dd>${html(value)}</dd>`).join('')}</dl>
${report.note ? `<aside>${html(report.note)}</aside>` : ''}
${sections.join('\n') || '<p>暂无审查记录。</p>'}
<footer>DSH　/　本地审查记录</footer>
</main></body></html>`
}
