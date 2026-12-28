#!/usr/bin/env node
import { join } from 'node:path'
import { createRun, execute, ReviewError, summary } from './run.ts'

const target = process.argv[2]
if (!target || process.argv.length !== 3 || target === '--help') {
  console.log('用法  dsh-security-review "本机项目目录"\n离线核对文档、测试和显式控制标注。使用 DSH 的 /security-review source-ai 复核指定源码。')
  process.exitCode = target === '--help' ? 0 : 2
} else {
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  try {
    const run = await createRun(target, 'cli')
    const result = await execute(run, controller.signal)
    console.log(summary(result))
    console.log(join(run.dir, 'report.html'))
    process.exitCode = result.status === 'completed' ? 0 : result.status === 'cancelled' ? 130 : 1
  } catch (error) {
    console.error(error instanceof ReviewError ? error.message : '无法创建报告，请检查项目和报告目录权限。')
    process.exitCode = 1
  }
}
