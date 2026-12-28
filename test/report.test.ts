import assert from 'node:assert/strict'
import test from 'node:test'
import { renderHTML, renderMarkdown } from '../src/report.ts'
import type { Report, SourcePart, SourceReview } from '../src/types.ts'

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

const part: SourcePart = {
  start: 12, end: 19, status: 'adjust', lines: [13, 15], contextLines: [4],
  reason: '字段名称与约定不一致。', suggestion: '统一字段名称并验证格式。',
}
const source: SourceReview = {
  title: '审计日志', control: 'audit', standard: '统一审计事件字段', expectation: '记录订单变更',
  target: { path: 'src/orders.ts', start: 12, end: 29, version: 'v1' },
  context: { path: 'src/fields.ts', start: 3, end: 6, version: 'v2' },
  redacted: 2,
  parts: [part, { ...part, start: 20, end: 29, status: 'aligned', lines: [22], contextLines: [],
    reason: '字段名称符合约定。', suggestion: '核对回归测试。' }],
}

test('source reports show the business requirement, code references and actionable advice', () => {
  for (const render of [renderMarkdown, renderHTML]) {
    const output = render({ ...report, source })
    for (const text of [
      '源码规范复核', '单段结论不代表整个功能或仓库', '业务要求', source.expectation, source.standard,
      'src/orders.ts:12-29', 'src/fields.ts:3-6', 'src/orders.ts:13', 'src/orders.ts:15', 'src/fields.ts:4',
      '建议调整', '符合约定', '判断依据', part.reason, '修复建议', part.suggestion, '验证建议', '脱敏行数',
    ]) assert.ok(output.includes(text), text)
    assert.doesNotMatch(output, /未覆盖|已记录证据|权限规范|回归用例/)
  }
})

test('source reports distinguish pending, changed and incomplete parts, and escape untrusted text', () => {
  const text = '<script>test</script>\n## ![img](https://example.org/a)'
  const parts = (['pending', 'failed', 'changed', 'unclear'] as const).map((status, i) => ({
    ...part, start: 12 + i, end: 12 + i, status, reason: text, suggestion: text,
    lines: status === 'changed' ? [14] : [], contextLines: [],
  }))
  for (const render of [renderMarkdown, renderHTML]) {
    const output = render({ ...report, source: { ...source, context: undefined, expectation: text, parts } })
    for (const label of ['待复核', '复核失败', '版本已变化', '依据不足', '&lt;script&gt;']) assert.ok(output.includes(label))
    assert.doesNotMatch(output, /<script>|<img\b|关联文件|src\/orders\.ts:14/)
    if (render === renderMarkdown) assert.doesNotMatch(output, /!\[img\]|\n## !|https:\/\//)
    assert.match(output, /未完成或失效(?: \*\*|<\/dt><dd>)3/)
  }
})
