import assert from 'node:assert/strict'
import test from 'node:test'
import { review } from '../src/model.ts'
import type { Check } from '../src/types.ts'

const check: Check = {
  id: 'authz', title: '权限校验', requirement: '按角色校验订单权限', status: 'documented', next: '人工核对',
  evidence: [
    { id: 'E1', kind: 'doc', path: 'private/docs.md', line: 1, label: '订单权限校验' },
    { id: 'E2', kind: 'test', path: 'private/test.py', line: 2, label: 'test_order_authorization' },
    { id: 'E3', kind: 'implementation', path: 'private/order.py', line: 3 },
    { id: 'E4', kind: 'doc', path: 'private/docs.md', line: 4, label: 'Bearer test' },
  ],
}
const valid = { status: 'reviewed', summary: '文档和测试标题都涉及订单权限。', refs: ['E1', 'E2'] }
const signal = new AbortController().signal

test('仅发送当前要求和可用标题，不引入程序结论。无可用标题时跳过调用', async () => {
  const result = await review(check, async prompt => {
    assert.match(prompt, /订单权限校验/)
    assert.match(prompt, /test_order_authorization/)
    assert.doesNotMatch(prompt, /private|Bearer|E3|E4|documented|人工核对/)
    return '```json\n' + JSON.stringify(valid) + '\n```'
  }, signal)
  assert.deepEqual(result, valid)
  let calls = 0
  const empty = await review({ ...check, evidence: check.evidence.slice(2) }, async () => {
    calls++
    return ''
  }, signal)
  assert.equal(calls, 0)
  assert.equal(empty.status, 'unclear')
})

test('坏格式仅纠正一次，拒绝串项、无依据结论和不安全的展示内容', async () => {
  for (const invalid of [
    '', 'not json', JSON.stringify({ ...valid, refs: ['E1'] }),
    JSON.stringify({ ...valid, refs: ['E1', 'E2', 'E3'] }),
    JSON.stringify({ ...valid, summary: 'example.com' }),
    JSON.stringify({ ...valid, summary: '<script>' }),
    JSON.stringify({ ...valid, more: true }),
  ]) {
    let calls = 0
    const result = await review(check, async () => (++calls === 1 ? invalid : JSON.stringify(valid)), signal)
    assert.equal(calls, 2)
    assert.deepEqual(result, valid)
  }
  const bad = await review(check, async () => '{}', signal)
  assert.equal(bad.status, 'failed')
  const unclear = { status: 'unclear', summary: '标题语义不明确', refs: ['E2'] }
  assert.deepEqual(await review(check, async () => JSON.stringify(unclear), signal), unclear)
})

test('非正常结束与超时不重试，不保存服务原文，用户取消向上传播', async t => {
  let calls = 0
  const failed = await review(check, async () => {
    calls++
    throw new Error('private server error')
  }, signal)
  assert.equal(calls, 1)
  assert.equal(failed.status, 'failed')
  assert.doesNotMatch(failed.summary, /private|超时/)
  const controller = new AbortController()
  await assert.rejects(review(check, async (_, scope) => {
    controller.abort()
    scope.throwIfAborted()
    return ''
  }, controller.signal), { name: 'AbortError' })
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort())
  const timeout = await review(check, async () => JSON.stringify(valid), signal)
  assert.equal(timeout.status, 'failed')
  assert.match(timeout.summary, /超时/)
})
