import assert from 'node:assert/strict'
import test from 'node:test'
import { renderHTML, renderMarkdown } from '../src/report.ts'
import type { Report } from '../src/types.ts'

const report: Report = {
  id: 'r2', previous: 'r1', project: '示例', createdAt: '2026-01-01T12:00:00Z',
  status: 'partial', model: 'local', note: '已保留本地记录',
  files: 11, languages: ['TypeScript', 'Python'], skipped: { 超出大小限制: 3 },
  checks: [
    {
      id: 'A', title: '权限规范', requirement: '记录权限边界', status: 'documented',
      evidence: [
        { id: 'E1', kind: 'doc', path: 'docs/access.md', line: 10 },
        { id: 'E2', kind: 'test', path: 'tests/access.py', line: 23 },
      ],
      next: '确认测试范围',
      ai: { status: 'reviewed', summary: '包含权限说明', refs: ['E1', 'E2'] },
    },
    {
      id: 'B', title: '日志规范', requirement: '记录脱敏要求', status: 'partial',
      evidence: [{ id: 'E3', kind: 'implementation', path: 'src/log.ts', line: 9 }],
      next: '补充测试', ai: { status: 'failed', summary: '响应超时', refs: [] },
    },
    { id: 'C', title: '变更流程', requirement: '保留审查记录', status: 'missing', evidence: [], next: '补充文档' },
  ],
}

test('both reports distinguish coverage from the outcome of AI review', () => {
  const md = renderMarkdown(report)
  const html = renderHTML(report)
  for (const output of [md, html]) {
    for (const text of [
      '部分完成', '超出大小限制 3', 'TypeScript、Python', '已保留本地记录',
      'docs/access.md:10', 'tests/access.py:23', '代码标注', 'src/log.ts:9',
      'AI 已复核', 'E1、E2', 'AI 复核中断', '响应超时', '补充测试', '补充文档',
    ]) assert.ok(output.includes(text), text)
  }
  for (const status of ['已记录证据', '需人工确认', '未覆盖']) {
    assert.ok(md.includes(`${status} **1**`))
    assert.ok(html.includes(`${status}</dt><dd>1`))
  }
})

test('report with no records or model is explicit about both', () => {
  const { model, ...rest } = report
  for (const render of [renderMarkdown, renderHTML]) {
    const output = render({ ...rest, status: 'cancelled', checks: [] })
    assert.match(output, /未启用/)
    assert.match(output, /已取消/)
    assert.match(output, /暂无审查记录/)
  }
})

test('repository names, paths and model text stay inert in both formats', () => {
  const text = '</title><script>alert(1)</script>\n## ![image](https://example.org/a) & `x`'
  const unsafe: Report = {
    ...report, project: text,
    checks: [{
      ...report.checks[0]!,
      evidence: [{ id: 'E1', kind: 'doc', path: '<img src=x>.md', line: 2 }],
      ai: { status: 'unclear', summary: text, refs: ['E1'] },
    }],
  }
  const html = renderHTML(unsafe)
  assert.match(html, /default-src 'none'/)
  assert.doesNotMatch(html, /<(script|img|link|iframe)\b|@import|url\(/i)
  const md = renderMarkdown(unsafe)
  assert.doesNotMatch(md, /!\[image\]|\n## !|https:\/\/|`x`/)
  for (const result of [html, md]) {
    assert.ok(result.includes('&lt;img src=x&gt;.md:2'))
    assert.ok(result.includes('&lt;script&gt;'))
    assert.ok(result.includes('AI 无法确认'))
  }
})
