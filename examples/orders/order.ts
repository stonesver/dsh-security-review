// @security-control authz
export type OrderRole = 'reader' | 'manager'
export const canEdit = (role: OrderRole) => role === 'manager'
