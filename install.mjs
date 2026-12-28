import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const src = import.meta.dirname
const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'))
const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
const dir = join(home, 'profiles', 'review')
const folder = 'plugins/' + pkg.name
const target = join(dir, folder)
const dsh = (args, root = home) => execFileSync('dsh', args, {
  env: { ...process.env, DSH_HOME: root }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
})
const version = dsh(['--version']).trim()
if (version !== pkg.engines.dsh) throw new Error('需要 DSH ' + pkg.engines.dsh + '，当前版本为 ' + version)
if (!existsSync(join(src, 'lib/index.js'))) throw new Error('请先运行 npm ci 和 npm run build，或下载发行包。')

const fresh = !existsSync(dir)
const manifest = join(dir, 'package.json')
const read = path => JSON.parse(readFileSync(path, 'utf8'))
if (fresh) {
  // Generate the official Web template away from the user's profiles. Never reset a live profile.
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-review-'))
  try {
    dsh(['review', '--from-default-profile', 'web', '--dump-config'], tmp)
    const template = join(tmp, 'profiles/review')
    const config = read(join(template, 'package.json'))
    config.dsh.profile.bundles.push(pkg.name)
    config.dependencies[pkg.name] = 'link:./' + folder
    writeFileSync(join(template, 'package.json'), JSON.stringify(config, null, 2) + '\n')
    mkdirSync(join(home, 'profiles'), { recursive: true })
    mkdirSync(dir, { mode: 0o700 })
    cpSync(template, dir, { recursive: true })
    mkdirSync(join(dir, 'node_modules'))
    symlinkSync('../' + folder, join(dir, 'node_modules', pkg.name), 'dir')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
} else if (!existsSync(manifest) || read(manifest).dependencies?.[pkg.name] !== 'link:./' + folder) {
  throw new Error('已有同名 review 配置，未覆盖。请指定独立的 DSH_HOME。')
}

mkdirSync(join(dir, 'plugins'), { recursive: true })
const stage = mkdtempSync(join(dir, 'plugins/.install-'))
const previous = stage + '-old'
try {
  for (const file of ['package.json', 'cordis.patch.yml', 'lib', 'web']) {
    cpSync(join(src, file), join(stage, file), { recursive: true })
  }
  if (existsSync(target)) renameSync(target, previous)
  renameSync(stage, target)
  const tree = dsh(['review', '--dump-config'])
  if (!tree.includes('- id: security-review')) throw new Error('未找到插件配置。')
} catch (error) {
  if (!existsSync(stage)) renameSync(target, stage)
  if (existsSync(previous)) renameSync(previous, target)
  if (fresh) rmSync(dir, { recursive: true, force: true })
  throw error
} finally {
  rmSync(stage, { recursive: true, force: true })
}
rmSync(previous, { recursive: true, force: true })
console.log('已安装 ' + pkg.name + ' ' + pkg.version + '，请运行 dsh review。')
