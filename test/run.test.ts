import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRun, execute, loadRun, ReviewError } from '../src/run.ts'

test('private exports exclude raw input, labels and owner metadata', async t => {
  const base = await mkdtemp(join(tmpdir(), 'review-scope-'))
  const root = join(base, 'demo')
  const original = process.env.DSH_HOME
  process.env.DSH_HOME = join(base, 'data')
  t.after(async () => {
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
    await rm(base, { recursive: true, force: true })
  })
  await mkdir(root)
  await writeFile(join(root, 'README.md'), '# 访客权限校验\n仅用于本地演示的正文')
  await symlink(root, join(base, 'shortcut'))
  const owner = 'local-session'
  await assert.rejects(createRun(join(base, 'shortcut'), owner), ReviewError)
  await assert.rejects(createRun(base, owner), ReviewError)
  await assert.rejects(loadRun('../demo', owner), ReviewError)
  const run = await createRun(root, owner)
  await execute(run, new AbortController().signal)
  assert.deepEqual(await readdir(root), ['README.md'])
  assert.equal((await stat(run.dir)).mode & 0o077, 0)
  for (const ext of ['json', 'md', 'html']) {
    const file = join(run.dir, 'report.' + ext)
    const data = await readFile(file, 'utf8')
    assert.equal((await stat(file)).mode & 0o077, 0)
    assert.doesNotMatch(data, /访客权限校验|仅用于本地演示的正文|local-session/)
    assert.ok(!data.includes(base))
  }
  const { report } = await loadRun(run.report.id, owner)
  assert.match(report.checks.find(c => c.id === 'authz')!.evidence[0].version!, /^[a-f0-9]{64}$/)
})
