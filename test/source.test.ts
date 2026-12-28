import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { prepareSource, resumeSource } from '../src/source.ts'
import { createRun, executeSource, ReviewError } from '../src/run.ts'
import { reviewPart } from '../src/model.ts'

async function fixture(t: TestContext, text: string) {
  const dir = await mkdtemp(join(tmpdir(), 'source-review-'))
  const cwd = join(dir, 'project')
  await mkdir(cwd)
  const path = join(cwd, 'orders.ts')
  await writeFile(path, text)
  const original = process.env.DSH_HOME
  process.env.DSH_HOME = join(dir, 'home')
  t.after(async () => {
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
    await rm(dir, { recursive: true, force: true })
  })
  return { cwd, path }
}

const spec = 'validation orders.ts | 订单数量是正整数'
const response = { status: 'adjust', lines: [1], contextLines: [], reason: '此处只声明了数量类型，未体现整数约定。', suggestion: '将数量的正整数校验放到订单创建之前。' }
const signal = new AbortController().signal

test('scope and privacy restrictions apply before dispatch', async t => {
  const { cwd, path } = await fixture(t, 'type Qty = number\n// contact admin@example.org\nconst note = "local-only"')
  await symlink(path, join(cwd, 'link.ts'))
  for (const arg of ['validation orders.ts:2-1 | 数量', 'validation orders.ts:2-2 | 数量',
    'validation link.ts | 数量', 'validation orders.ts:1-999 | 数量', 'validation orders.ts | admin@example.org']) {
    await assert.rejects(prepareSource(arg, cwd), ReviewError)
  }
  const input = await prepareSource('validation orders.ts:1-2 | 订单数量是正整数', cwd)
  assert.equal(input.source.redacted, 1)
  const result = await reviewPart(input, input.source.parts[0], async prompt => {
    assert.match(prompt, /type Qty = number/)
    assert.doesNotMatch(prompt, /admin@example|orders\.ts|local-only/)
    return JSON.stringify({ ...response, lines: [2] })
  }, signal)
  assert.equal(result.status, 'failed')
})

test('a source change during review invalidates conclusions and prevents reuse', async t => {
  const { cwd, path } = await fixture(t, 'type Qty = number')
  const input = await prepareSource(spec, cwd)
  const model = { name: 'fixture', async ask() {
    await writeFile(path, 'type Quantity = number')
    return JSON.stringify(response)
  } }
  const run = await createRun(cwd, 'owner', model, undefined, input)
  const report = await executeSource(run, input, model, signal)
  assert.equal(report.status, 'partial')
  assert.equal(report.source!.parts[0].status, 'changed')
  const html = await readFile(join(run.dir, 'report.html'), 'utf8')
  assert.doesNotMatch(html, /正整数校验放到/)
  await assert.rejects(resumeSource(cwd, report.source!), ReviewError)
})

test('multi-part review checkpoints only verified ranges and resumes pending work', async t => {
  const { cwd } = await fixture(t, 'type Qty = number\n' + '\n'.repeat(23) + 'type Count = number')
  const input = await prepareSource(spec, cwd)
  assert.equal(input.source.parts.length, 2)
  const model = { name: 'fixture', async ask(prompt: string) {
    if (/type Count/.test(prompt)) throw new Error('unavailable')
    return JSON.stringify(response)
  } }
  const run = await createRun(cwd, 'owner', model, undefined, input)
  const report = await executeSource(run, input, model, signal)
  assert.equal(report.status, 'partial')
  const resumed = await resumeSource(cwd, report.source!)
  assert.deepEqual(resumed.source.parts.map(p => p.status), ['adjust', 'pending'])
  const second = await createRun(cwd, 'owner', model, report.id, resumed)
  const done = await executeSource(second, resumed, {
    name: model.name, async ask(prompt) {
      assert.match(prompt, /type Count/)
      assert.doesNotMatch(prompt, /type Qty/)
      return JSON.stringify({ ...response, lines: [25] })
    },
  }, signal)
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.source!.parts.map(p => p.lines), [[1], [25]])
})
