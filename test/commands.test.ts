import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@deepseek-ai/dsh-commands'
import * as plugin from '../src/index.ts'
import type { Report } from '../src/types.ts'

async function host(t: TestContext, finish = 'stop', sourceReply?: object) {
  const cwd = await mkdtemp(join(tmpdir(), 'review-test-'))
  const home = join(cwd, 'home')
  const original = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
    await rm(cwd, { recursive: true, force: true })
  })
  const project = join(cwd, 'demo orders')
  await mkdir(project)
  if (!sourceReply) {
    await writeFile(join(project, 'README.md'), '# 订单权限校验\n仅限演示正文')
    await writeFile(join(project, 'order.test.ts'), "test('订单权限校验覆盖不同角色', () => {})")
  }
  const calls: any[] = []
  ctx.provide('llm', {
    async prepareCall(config) {
      return {
        config,
        async *stream(request) {
          calls.push(request)
          if (finish === 'wait') await once(request.signal, 'abort')
          const text = JSON.stringify(sourceReply ?? { status: 'reviewed', summary: '文档与测试标题一致', refs: ['E1', 'E2'] })
          yield { type: 'text-delta', index: 0, text }
          if (finish !== 'missing') yield { type: 'finish', reason: { kind: finish } }
        },
      }
    },
  })
  await ctx.plugin(Commands)
  await ctx.plugin(plugin)
  const events = []
  async function command(args: string, id = 'owner') {
    const session = { id, header: { cwd }, append: (type, data) => events.push({ type, data }) }
    const agent = { session, model: { current: () => ({ provider: 'local', model: 'small' }) } }
    const execution = await ctx.commands.execute(agent, '/security-review ' + args, [], new AbortController().signal)
    assert.ok(execution)
    return execution.result
  }
  async function report(text: string): Promise<Report> {
    const id = text.match(/R[a-f0-9]{16}/)?.[0]
    assert.ok(id, text)
    const path = join(home, 'security-review', id, 'report.json')
    return t.waitFor(async () => {
      const data = JSON.parse(await readFile(path, 'utf8'))
      assert.notEqual(data.status, 'running')
      return data
    }, { interval: 10 })
  }
  return { command, report, calls, events, project }
}

test('a local command accepts spaces, isolates sessions and rechecks the current files', async t => {
  const { command, report, calls, events, project } = await host(t)
  const first = await report((await command('start demo orders')).text)
  assert.equal(first.status, 'completed')
  assert.equal(first.checks.find(c => c.id === 'authz')?.status, 'documented')
  assert.match((await command('status')).text, new RegExp(first.id))
  assert.equal((await command('report ' + first.id, 'other')).kind, 'error')
  await writeFile(join(project, 'README.md'), '# 订单')
  const next = await report((await command('recheck ' + first.id)).text)
  assert.equal(next.previous, first.id)
  assert.equal(next.checks.find(c => c.id === 'authz')?.status, 'partial')
  assert.equal(calls.length, 0)
  assert.doesNotMatch(JSON.stringify(events), /demo orders|仅限演示正文/)
})

for (const finish of ['stop', 'max-tokens', 'missing']) {
  test('model stream ending with ' + finish, async t => {
    const { command, report, calls, project } = await host(t, finish)
    const result = await report((await command('ai "demo orders"')).text)
    const complete = finish === 'stop'
    assert.equal(result.status, complete ? 'completed' : 'partial')
    assert.equal(result.checks.find(c => c.id === 'authz')?.ai?.status, complete ? 'reviewed' : 'failed')
    assert.equal(calls.length, 1)
    const [request] = calls
    assert.equal(request.purpose, 'security-review')
    assert.equal(request.model, 'small')
    assert.equal(request.tools, undefined)
    assert.doesNotMatch(JSON.stringify(request.messages), /demo orders|仅限演示正文|order\.test\.ts/)
    const resumed = await report((await command('resume-ai ' + result.id)).text)
    assert.equal(resumed.previous, result.id)
    assert.equal(calls.length, complete ? 1 : 2)
    if (complete) {
      await writeFile(join(project, 'README.md'), '# 订单权限校验\n补充角色说明')
      await report((await command('resume-ai ' + resumed.id)).text)
      assert.equal(calls.length, 2)
    }
  })
}

test('only the owning session can cancel an active model stream', async t => {
  const { command, report, calls } = await host(t, 'wait')
  const { text } = await command('ai demo orders')
  await t.waitFor(() => assert.equal(calls.length, 1))
  assert.equal((await command('start demo orders')).kind, 'error')
  assert.equal((await command('cancel ' + text.match(/R[a-f0-9]{16}/)?.[0], 'other')).kind, 'error')
  assert.equal(calls[0].signal.aborted, false)
  assert.equal((await command('cancel')).kind, 'success')
  assert.equal(calls[0].signal.aborted, true)
  assert.equal((await report(text)).status, 'cancelled')
})

const sourceReply = {
  status: 'aligned', lines: [3], contextLines: [1],
  reason: '编辑权限与角色要求一致', suggestion: '补充阅读者的回归测试',
}

test('source-ai sends only the selected implementation and context without relying on docs or tests', async t => {
  const { project, command, report, calls, events } = await host(t, 'stop', sourceReply)
  await writeFile(join(project, 'order.ts'), [
    'const outsideBefore = 1',
    'export function canEdit(role: string) {',
    '  return role === editorRole',
    '}',
    'const outsideAfter = 2',
  ].join('\n'))
  await writeFile(join(project, 'roles.ts'), "export const editorRole = 'manager'\nconst outsideContext = 3")
  const expectation = '仅管理员可以编辑订单'
  const started = await command('source-ai authz demo orders/order.ts:2-3 | ' + expectation + ' | demo orders/roles.ts:1-1')
  assert.equal(started.kind, 'success', started.text)
  const result = await report(started.text)
  assert.equal(result.status, 'completed')
  assert.equal(calls.length, 1)
  const [request] = calls
  assert.equal(request.tools, undefined)
  assert.equal(request.messages.length, 1)
  const payload = JSON.stringify(request.messages)
  for (const fragment of ['canEdit', 'return role === editorRole', "editorRole = 'manager'", expectation]) {
    assert.ok(payload.includes(fragment), fragment)
  }
  assert.doesNotMatch(payload, /demo orders|order\.ts|roles\.ts|outsideBefore|outsideAfter|outsideContext/)
  const source = result.source!
  assert.equal(source.expectation, expectation)
  assert.match(source.target.path, /^(?:demo orders\/)?order\.ts$/)
  assert.match(source.context!.path, /^(?:demo orders\/)?roles\.ts$/)
  const [{ status, lines, contextLines, reason, suggestion }] = source.parts
  assert.deepEqual({ status, lines, contextLines, reason, suggestion }, sourceReply)
  assert.doesNotMatch(JSON.stringify(result), /canEdit|editorRole|outsideContext/)
  assert.equal((await command('report ' + result.id, 'other')).kind, 'error')
  assert.equal((await command('report ' + result.id)).kind, 'success')
  assert.doesNotMatch(JSON.stringify(events), /demo orders|canEdit|editorRole|仅管理员可以编辑订单/)
})

test('source-ai never accepts a truncated stream even if the reply looks complete', async t => {
  const { project, command, report } = await host(t, 'max-tokens', { ...sourceReply, lines: [1], contextLines: [] })
  await writeFile(join(project, 'order.ts'), "export const canEdit = (role: string) => role === 'manager'")
  const started = await command('source-ai authz demo orders/order.ts:1-1 | 仅管理员可以编辑订单')
  assert.equal(started.kind, 'success', started.text)
  const result = await report(started.text)
  assert.equal(result.status, 'partial')
  assert.equal(result.source?.parts[0].status, 'failed')
})
