type RecordData = Record<string, unknown>

function asRecord(value: unknown): RecordData {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordData : {}
}

function firstCount(record: RecordData, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) continue
    const count = Number(value)
    if (Number.isFinite(count)) return Math.max(0, Math.floor(count))
  }
  return undefined
}

export function isOpenEventTask(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const task = asRecord(value)
  const status = typeof task.status === 'string' ? task.status.trim().toLowerCase() : ''
  return task.completed !== true && !['done', 'completed', 'complete', 'cancelled', 'canceled'].includes(status)
}

export const OPEN_EVENT_TASKS_URL = '/event-planning?view=open-tasks'

export function eventTaskQueues(eventId: string, record: RecordData) {
  const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : ''
  if (!eventId || ['completed', 'cancelled', 'canceled'].includes(status)) return []

  const eventUrl = `/event-planning/${encodeURIComponent(eventId)}`
  const studio = asRecord(record.eventStudio)
  const checklist = asRecord(studio.sheets).checklist
  const studioCount = Array.isArray(checklist) && (!Array.isArray(studio.selected) || studio.selected.includes('checklist'))
    ? checklist.filter(isOpenEventTask).length : 0

  const direct = firstCount(record, ['openChecklistTasks', 'pendingClientTasks', 'openTasks', 'pendingTasks'])
  const total = firstCount(record, ['checklistTaskCount'])
  const completed = firstCount(record, ['checklistCompletedCount']) ?? 0
  const summary = firstCount(asRecord(record.checklistSummary), ['open', 'pending', 'remaining'])
  const fallback = [record.clientTasks, record.tasks, record.checklist].find(Array.isArray)
  const legacyCount = direct ?? (total === undefined ? undefined : Math.max(0, total - completed))
    ?? summary ?? (Array.isArray(fallback) ? fallback.filter(isOpenEventTask).length : 0)

  return [
    { kind: 'studio', count: studioCount, to: `${eventUrl}?tasks=open` },
    { kind: 'classic', count: legacyCount, to: `${eventUrl}/classic?tab=checklist&tasks=open` },
  ].filter(queue => queue.count > 0)
}
