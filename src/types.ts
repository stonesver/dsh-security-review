export class ReviewError extends Error {}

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
export type Selection = {
  path: string; start: number; end: number; version: string
}
export type SourcePart = {
  start: number; end: number
  status: 'pending' | 'aligned' | 'adjust' | 'unclear' | 'failed' | 'changed'
  lines: number[]; contextLines: number[]
  reason: string; suggestion: string
}
export type SourceReview = {
  control: string; title: string; standard: string; expectation: string
  target: Selection; context?: Selection; parts: SourcePart[]
  redacted: number
}
export type Report = {
  id: string; project: string; createdAt: string
  status: 'running' | 'completed' | 'partial' | 'cancelled' | 'failed'
  files: number; skipped: Record<string, number>; languages: string[]
  model?: string; note?: string; checks: Check[]; previous?: string
  source?: SourceReview
}
