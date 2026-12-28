import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { collect } from '../src/evidence.ts'

async function fixture(t: TestContext, files: Record<string, string>) {
  const base = await mkdtemp(join(tmpdir(), 'dsh evidence '))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'example')
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  return { root, base }
}

test('matches multilingual headings, test declarations and explicit implementation references', async t => {
  const { root } = await fixture(t, {
    'README.md': '# 订单\n## 订单权限校验\n## Input validation\n## Audit log',
    'orders.test.ts': "test('订单权限校验应覆盖不同角色', () => { throw 'never run' })",
    'tests/test_order.py': 'def test_order_authorization():\n    pass',
    'OrderTest.java': '@Test\npublic void inputValidationHandlesBounds() {}',
    'orders_test.go': 'func TestLogRedaction(t *testing.T) {}',
    'src/controller.ts': '\n// @security-control authz',
    'src/user.py': '# @security-control authn',
  })
  const { checks, languages, files, skipped } = await collect(root, new AbortController().signal)
  assert.equal(files, 7)
  assert.deepEqual(skipped, {})
  assert.deepEqual(languages, ['Go', 'Java', 'Python', 'TypeScript'])
  assert.deepEqual(Object.fromEntries(checks.map(c => [c.id, c.status])), {
    authn: 'partial', authz: 'documented', validation: 'documented', redaction: 'partial', audit: 'partial',
  })
  const { evidence } = checks.find(c => c.id === 'authz')!
  assert.equal(evidence.find(e => e.path === 'src/controller.ts')?.version, hash('sha256', '\n// @security-control authz'))
  assert.deepEqual(evidence.map(e => [e.path, e.line, e.kind, e.label]).sort(), [
    ['README.md', 2, 'doc', '订单权限校验'],
    ['orders.test.ts', 1, 'test', '订单权限校验应覆盖不同角色'],
    ['src/controller.ts', 2, 'implementation', undefined],
    ['tests/test_order.py', 1, 'test', 'test_order_authorization'],
  ])
  const ids = checks.flatMap(c => c.evidence.map(e => e.id))
  assert.equal(ids.length, new Set(ids).size)
  assert.ok(ids.every(id => /^E\d+$/.test(id)))
})

test('ignores prose, fenced examples, ordinary functions, and test bodies', async t => {
  const { root } = await fixture(t, {
    'index.md': '# 订单\n身份认证和登录验证\n~~~\n## 鉴权\n~~~',
    'example.ts': "const comment = '// @security-control authz'\nfunction inputValidation() {}",
    'example.test.ts': "test('订单浏览', () => { const note = '审计日志' })",
    'tests/helpers.py': 'def authentication_helper(): pass',
  })
  const { checks } = await collect(root, new AbortController().signal)
  assert.ok(checks.every(c => c.status === 'missing' && !c.evidence.length))
})

test('keeps references bounded and omits complex or sensitive names', async t => {
  const { root } = await fixture(t, {
    'guide.md': '# Authentication token ABCDEF\n## Authentication for admin@example.org\n## Authentication ' + 'a'.repeat(70) + '\n## Authentication',
    'test_login.py': 'def test_authentication_password(): pass',
  })
  const { checks } = await collect(root, new AbortController().signal)
  const check = checks.find(c => c.id === 'authn')!
  assert.equal(check.status, 'documented')
  assert.equal(check.evidence.length, 4)
  assert.ok(check.evidence.every(e => !('label' in e)))
})

test('counts exclusions, does not follow links, and rejects a symlink root', async t => {
  const { root, base } = await fixture(t, {
    'README.md': '# guide', 'node_modules/report.md': '# 身份认证', '.env.ts': '',
    'credentials.py': '', 'blob.java': '\0', 'huge.md': 'a'.repeat(512 * 1024 + 1), 'file.exe': '',
  })
  await writeFile(join(base, 'outside.md'), '# Authentication')
  await symlink(join(base, 'outside.md'), join(root, 'link.md'))
  await symlink(base, join(root, 'parent'))
  const signal = new AbortController().signal
  const { checks, files, skipped } = await collect(root, signal)
  assert.equal(files, 1)
  assert.ok(checks.every(c => c.status === 'missing'))
  assert.deepEqual(skipped, {
    '依赖或构建目录': 1, '隐藏或私密项': 2, '符号链接': 2, '其他文件': 1, '过大文件': 1, '二进制或非 UTF-8': 1,
  })
  await assert.rejects(collect(join(root, 'parent'), signal), /符号链接/)
  await assert.rejects(collect(root, AbortSignal.abort()), { name: 'AbortError' })
})
