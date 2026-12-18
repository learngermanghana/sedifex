import { describe, expect, it } from 'vitest'
import { eventTaskQueues, isOpenEventTask } from './openEventTasks'

describe('open event task destinations', () => {
  it('routes classic counts and Studio rows to their own editable checklists', () => {
    const record = { status: 'planning', checklistTaskCount: 27, checklistCompletedCount: 10,
      eventStudio: { selected: ['checklist'], sheets: { checklist: [{ status: 'Not started' }, { status: 'Done' }] } } }
    expect(eventTaskQueues('test event', record)).toEqual([
      { kind: 'studio', count: 1, to: '/event-planning/test%20event?tasks=open' },
      { kind: 'classic', count: 17, to: '/event-planning/test%20event/classic?tab=checklist&tasks=open' },
    ])
  })

  it('ignores inactive events, hidden Studio checklists and completed or cancelled rows', () => {
    expect(eventTaskQueues('event', { status: 'Completed', pendingTasks: 5 })).toEqual([])
    expect(eventTaskQueues('event', { status: 'Cancelled', pendingTasks: 5 })).toEqual([])
    expect(eventTaskQueues('event', { eventStudio: { selected: ['budget'], sheets: { checklist: [{ status: 'In progress' }] } } })).toEqual([])
    expect([{}, { status: 'Done' }, { status: 'complete' }, { status: 'cancelled' }, { completed: true }, { status: 'blocked' }].filter(isOpenEventTask)).toEqual([{}, { status: 'blocked' }])
  })
})
