import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canEdit } from './order.ts'

test('订单权限校验应覆盖不同角色', () => {
  assert.equal(canEdit('reader'), false)
  assert.equal(canEdit('manager'), true)
})
