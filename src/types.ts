export type Evidence = {
  id: string
  path: string
  line: number
  kind: 'doc' | 'test' | 'implementation'
  label?: string
  version?: string
}
export type Check = {
  id: string; title: string; requirement: string; evidence: Evidence[]
  status: 'documented' | 'partial' | 'missing'
  next: string
  ai?: { status: 'reviewed' | 'unclear' | 'failed'; summary: string; refs: string[] }
}
export type Report = {
  id: string; project: string; createdAt: string
  status: 'running' | 'completed' | 'partial' | 'cancelled' | 'failed'
  files: number; skipped: Record<string, number>; languages: string[]
  model?: string; note?: string; checks: Check[]; previous?: string
}
