import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import {
  createTestAgent,
  checkpointRowsOf,
  createUnpublishedSession,
  MemorySessionDataService,
  mountAgentLoopTestDependencies,
  restoreCheckpoint,
  unsupportedInbox,
  unsupportedModel,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CheckpointRows, DecodedSessionLog } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ToolCallId } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolTodo from '@deepseek-ai/dsh-tool-todo'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import {
  MockAdapter,
  textResponse,
  toolCallResponse,
} from '../../../core/agent-loop/tests/mock-adapter.ts'

const PROGRESS_GUIDANCE =
  'Work through the list in order by default. Batch reads within a task. Use `todo_write` with the full '
  + 'list as each task finishes, before starting the next. Mark at most one additional task `completed` '
  + 'per call. For parallel tasks, mark each `in_progress` and report results as they arrive. '
  + 'Keep later tasks `pending`.'
const REMINDER_PREFIX = [
  '<system-reminder>',
  'An open task list has remained unchanged. Check it against the current request. ' + PROGRESS_GUIDANCE
    + ' If unchanged, keep working without rewriting. Revise obsolete tasks or clear the list '
    + 'with `todos: []`. Do not mention this reminder.',
  '',
  'Current todo list:',
].join('\n')
const REMINDER_SUFFIX = '</system-reminder>'
const TRUNCATION_NOTICE =
  '[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]'
const reminderText = (...lines: string[]): string =>
  [REMINDER_PREFIX, ...lines, REMINDER_SUFFIX].join('\n')
const REMINDER_TEXT = reminderText(
  '1. [completed] "Inspect \\"state\\""',
  '2. [in_progress] "Apply fix"',
)
const TRUNCATED_REMINDER_TEXT = reminderText(TRUNCATION_NOTICE)

async function loopHarness(reminder?: ToolTodo.ReminderConfig, oneCompletionPerWrite = false): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(ToolTodo, { allowParallelInProgress: true, oneCompletionPerWrite, ...reminder ? { reminder } : {} })
  ctx.tools.register(defineContentToolFixture({
    name: 'probe',
    description: 'Continue the test task.',
    parameters: {},
    execute: () => Promise.resolve([{ type: 'text', text: 'ok' }]),
  }))
  return ctx
}

async function directHarness(reminder?: ToolTodo.ReminderConfig): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(ToolTodo, { allowParallelInProgress: true, ...reminder ? { reminder } : {} })
  return ctx
}

/** The Session's complete log, as a checkpoint replay resumes it. */
function logOf(session: SessionInterface): DecodedSessionLog {
  return {
    header: session.header,
    events: session.snapshotEvents(),
    inheritedEventCount: session.inheritedEventCount,
    eventState: 'shared-frozen',
  }
}

/**
 * Replay `events` as an independent restored Session in `ctx` whose unit cells
 * resume from `rows`, as a read open seeds them from the projection cache.
 */
function restoredSession(ctx: Context, id: SessionId, events: readonly SessionEvent[], rows: CheckpointRows): Session {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) throw new Error('directHarness() mounts the Memory provider')
  const data = provider.replayDecodedLog({
    header: buildSessionHeader(id),
    events,
    inheritedEventCount: SessionLogOffset(0),
    eventState: 'shared-frozen',
  }, { checkpoint: rows })
  return Session.fromData(data, { mode: 'restore' })
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: changed, status }) => {
      if (changed === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function reminders(agent: Agent): SessionEvent<'user/message'>[] {
  return agent.session.snapshotEvents().filter((event): event is SessionEvent<'user/message'> =>
    event.type === 'user/message'
    && event.data.source.kind === 'todo-reminder')
}

function requestText(request: GenerateOptions): string {
  return request.messages
    .flatMap(message => message.content)
    .flatMap(block => block.type === 'text' ? [block.text] : [])
    .join('\n')
}

function sessionAgent(
  session: Session,
  id = 'todo-reminder-agent',
  agentCtx = new Context(),
): Agent {
  return {
    id: SessionId(id),
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'running',
    ctx: agentCtx,
    send: () => {},
    followup: () => {},
    wake: () => {},
    steer: () => {},
    inject: () => { throw new Error('todo reminder must enter the current pre-step decision') },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function appendAssistant(session: SessionInterface, step: number): void {
  session.append('assistant/message', {
    turn: 1,
    step,
    message: createAssistantMessage({
      content: [{ type: 'text', text: `assistant ${String(step)}` }],
      source: { provider: 'mock', model: 'mock' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
}

async function propose(
  ctx: Context,
  agent: Agent,
  signal = new AbortController().signal,
  terminal: PreStepDecision = { kind: 'enter', messages: [] },
): Promise<PreStepDecision> {
  return await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn: 1, step: 20, signal },
    () => Promise.resolve(terminal),
  )
}

describe('Todo update reminder scheduling', () => {
  it('defaults reminder to disabled and rejects invalid reminder policy at the configuration boundary', () => {
    expect(ToolTodo.Config({ allowParallelInProgress: true })).toEqual({
      allowParallelInProgress: true,
      oneCompletionPerWrite: false,
      reminder: {
        enabled: false,
        intervalSteps: 64,
        intervalToolCalls: 0,
        maxReminderChars: 16 * 1024,
      },
    })
    for (const intervalSteps of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => ToolTodo.Config({
        allowParallelInProgress: true,
        reminder: { enabled: true, intervalSteps },
      })).toThrow()
    }
    const minimum = TRUNCATED_REMINDER_TEXT.length
    for (const intervalToolCalls of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => ToolTodo.Config({
        allowParallelInProgress: true,
        reminder: { enabled: true, intervalToolCalls },
      })).toThrow()
    }
    expect(ToolTodo.Config({
      allowParallelInProgress: true,
      reminder: { enabled: true, maxReminderChars: minimum },
    }).reminder?.maxReminderChars).toBe(minimum)
    expect(() => ToolTodo.Config({
      allowParallelInProgress: true,
      reminder: { enabled: true, maxReminderChars: minimum - 1 },
    })).toThrow()
  })

  it('stays disabled by default without injecting reminders or registering todoReminder checkpoints', async () => {
    const ctx = await directHarness()
    const session = await createUnpublishedSession(ctx, { id: SessionId('disabled-default') })
    session.append('todo/write', { todos: [{ content: 'Still open', status: 'in_progress' }] })
    for (let step = 1; step <= 12; step += 1) appendAssistant(session, step)

    expect(await propose(ctx, sessionAgent(session))).toEqual({ kind: 'enter', messages: [] })
    expect(checkpointRowsOf(ctx, session)).not.toHaveProperty('todoReminder')
  })

  it('checks progress between parallel read batches before the message interval is reached', async () => {
    const ctx = await directHarness({ enabled: true, intervalSteps: 4, intervalToolCalls: 6 })
    const session = await createUnpublishedSession(ctx, { id: SessionId('parallel-reads') })
    const agent = sessionAgent(session)
    const plan: ToolTodo.TodoItem[] = [
      { content: 'Inspect', status: 'in_progress' },
      { content: 'Report', status: 'pending' },
    ]
    session.append('todo/write', { todos: plan })
    const batch = (step: number, name: string, size: number) => {
      appendAssistant(session, step)
      for (let i = 0; i < size; i++) {
        const callId = brandString<ToolCallId>(`call-${String(step)}-${String(i)}`)
        session.append('tool/call', { turn: 1, step, callId, name, arguments: '{}' })
      }
    }
    batch(2, 'glob', 2)
    expect(await propose(ctx, agent)).toMatchObject({ messages: [] })
    batch(3, 'read', 7)
    const decision = await propose(ctx, agent)
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages).toHaveLength(1)
    expect(decision.messages[0]?.content).toEqual([{ type: 'text', text: reminderText(
      '1. [in_progress] "Inspect"', '2. [pending] "Report"',
    ) }])
    session.append('user/message', decision.messages[0]!, { surfaceOp: 'append' })
    expect(await propose(ctx, agent)).toMatchObject({ messages: [] })
    batch(4, 'read', 13)
    expect(await propose(ctx, agent)).toMatchObject({ messages: [{ source: { kind: 'todo-reminder' } }] })
    session.append('todo/write', { todos: plan })
    batch(5, 'read', 5)
    expect(await propose(ctx, agent)).toMatchObject({ messages: [] })
    batch(6, 'read', 1)
    expect(await propose(ctx, agent)).toMatchObject({ messages: [{ source: { kind: 'todo-reminder' } }] })
  })

  it('rejects a jump from zero or one to five, then accepts individual completions', async () => {
    const ctx = await loopHarness({ enabled: true, intervalSteps: 4, maxReminderChars: 2048 }, true)
    const tasks = ['Structure', 'Startup', 'Requests', 'Tools', 'History']
    const list = (done: number) => tasks.map((content, i) => {
      if (i < done) return { content, status: 'completed' }
      return { content, status: i === done ? 'in_progress' : 'pending' }
    })
    const write = (id: string, done: number) => toolCallResponse(id, 'todo_write', { todos: list(done) })
    const adapter = new MockAdapter([
      write('plan', 0),
      ...Array.from({ length: 5 }, (_, i) => toolCallResponse(`inspect-${String(i)}`, 'probe', {})),
      write('batch', 5),
      write('structure', 1),
      write('remaining-batch', 5),
      write('startup', 2),
      write('requests', 3),
      write('tools', 4),
      write('history', 5),
      textResponse('Done.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('batch'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Analyze the five parts of this project.' }], source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)

    const events = agent.session.snapshotEvents()
    const writes = events.filter(event => event.type === 'todo/write')
    expect(writes.map(event => event.data.todos)).toEqual([0, 1, 2, 3, 4, 5].map(list))
    const rejected = events.filter(event => event.type === 'tool/result' && event.data.message.isError)
    expect(rejected).toHaveLength(2)
    const feedback = 'Error: invalid arguments: List unchanged. Mark at most one additional task `completed` '
      + 'per call. Resend the full list with one finished task checked off, then report any other completions individually.'
    const requests = adapter.requests.map(requestText)
    expect(requests[7]).toContain(feedback)
    expect(requests[9]?.split(feedback)).toHaveLength(3)
  })

  it('keeps whole-list replacement available when reminders alone are enabled', async () => {
    const ctx = await loopHarness({ enabled: true })
    const plan = ['Review API', 'Review storage'].map(content => ({ content, status: 'in_progress' }))
    const done = plan.map(item => ({ ...item, status: 'completed' }))
    const adapter = new MockAdapter([
      toolCallResponse('plan', 'todo_write', { todos: plan }),
      toolCallResponse('both', 'todo_write', { todos: done }),
      textResponse('Done.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('advisory'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Review.' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(adapter.requests.map(requestText)[1]?.split('\n')).toContain(
      'Updated todo list: 0 pending, 2 in progress, 0 completed.',
    )
    const writes = agent.session.snapshotEvents().filter(event => event.type === 'todo/write')
    expect(writes.map(event => event.data.todos)).toEqual([plan, done])
  })

  it('checks only the current open list and accepts revisions, clearing, and a fresh baseline', async () => {
    const ctx = await loopHarness(undefined, true)
    const first = ['A', 'B', 'C'].map(content => ({ content, status: 'completed' }))
    const open = [...first, { content: 'D', status: 'in_progress' }, { content: 'E', status: 'pending' }]
    const revised = ['D', 'C', 'B', 'A (revised)'].map(content => ({ content, status: 'completed' }))
    const lists = [open, [...revised, { content: 'E', status: 'in_progress' }], [], first]
    const adapter = new MockAdapter([
      ...lists.map((todos, i) => toolCallResponse(`write-${String(i)}`, 'todo_write', { todos })),
      textResponse('Done.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('revisions'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Revise.' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    const writes = agent.session.snapshotEvents().filter(event => event.type === 'todo/write')
    expect(writes.map(event => event.data.todos)).toEqual(lists)
  })

  it('prompts for independent updates when parallel tasks finish out of order', async () => {
    const ctx = await loopHarness({ enabled: true, intervalSteps: 4, maxReminderChars: 2048 }, true)
    const plan = [
      { content: 'Review API', status: 'in_progress' },
      { content: 'Review storage', status: 'in_progress' },
      { content: 'Write report', status: 'pending' },
    ]
    const work = (phase: string) => Array.from({ length: 4 }, (_, i) =>
      toolCallResponse(`${phase}-${String(i)}`, 'probe', {}))
    const adapter = new MockAdapter([
      toolCallResponse('plan', 'todo_write', { todos: plan }),
      ...work('review'),
      toolCallResponse('storage-done', 'todo_write', { todos: [
        plan[0], { content: 'Review storage', status: 'completed' }, plan[2],
      ] }),
      toolCallResponse('api', 'probe', {}),
      toolCallResponse('api-done', 'todo_write', { todos: [
        { content: 'Review API', status: 'completed' },
        { content: 'Review storage', status: 'completed' },
        { content: 'Write report', status: 'in_progress' },
      ] }),
      toolCallResponse('report', 'probe', {}),
      toolCallResponse('finish', 'todo_write', { todos: plan.map(item => ({ ...item, status: 'completed' })) }),
      ...work('post-check'),
      textResponse('Done.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('progress'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Review the API and storage. Write a report.' }], source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)

    const requests = adapter.requests.map(requestText)
    expect(requests[1]).toContain('Updated todo list: 1 pending, 2 in progress, 0 completed. ' + PROGRESS_GUIDANCE)
    expect(requests[4]).not.toContain('Current todo list:')
    expect(requests[5]).toContain(reminderText(
      '1. [in_progress] "Review API"', '2. [in_progress] "Review storage"', '3. [pending] "Write report"',
    ))
    expect(requests[6]).toContain('Updated todo list: 1 pending, 1 in progress, 1 completed. ' + PROGRESS_GUIDANCE)
    expect(requests[8]?.split('\n')).toContain('Updated todo list: 0 pending, 1 in progress, 2 completed.')
    expect(requests[10]?.split('\n')).toContain('Updated todo list: 0 pending, 0 in progress, 3 completed.')
    expect(reminders(agent)).toHaveLength(1)
    const writes = agent.session.snapshotEvents().filter(event => event.type === 'todo/write')
    expect(writes.map(event => event.data.todos.map(todo => todo.status))).toEqual([
      ['in_progress', 'in_progress', 'pending'],
      ['in_progress', 'completed', 'pending'],
      ['completed', 'completed', 'in_progress'],
      ['completed', 'completed', 'completed'],
    ])
  })

  it('injects the current list after the configured number of assistant messages', async () => {
    const ctx = await loopHarness({ enabled: true, intervalSteps: 2 })
    const adapter = new MockAdapter([
      toolCallResponse('todo', 'todo_write', { todos: [
        { content: 'Inspect "state"', status: 'completed' },
        { content: 'Apply fix', status: 'in_progress' },
      ] }),
      toolCallResponse('probe-1', 'probe', {}),
      toolCallResponse('probe-2', 'probe', {}),
      textResponse('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('threshold'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Do the multi-step task.' }],
      source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)

    const [event] = reminders(agent)
    expect(event?.data.content).toEqual([{ type: 'text', text: REMINDER_TEXT }])
    expect(event?.data.source).toEqual({
      kind: 'todo-reminder',
      form: 'snapshot',
      sections: [{ name: 'todo-reminder', text: REMINDER_TEXT }],
    })
    expect(adapter.requests.slice(0, 3).every(request =>
      !requestText(request).includes('An open task list has remained unchanged'))).toBe(true)
    expect(requestText(adapter.requests[3] as GenerateOptions)).toContain(REMINDER_TEXT)
  })

  it('uses each injected reminder as the next cadence anchor', async () => {
    const ctx = await loopHarness({ enabled: true, intervalSteps: 1 })
    const adapter = new MockAdapter([
      toolCallResponse('todo', 'todo_write', { todos: [
        { content: 'Continue work', status: 'in_progress' },
      ] }),
      toolCallResponse('probe-1', 'probe', {}),
      toolCallResponse('probe-2', 'probe', {}),
      textResponse('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('cadence'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Continue until done.' }],
      source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)

    expect(reminders(agent)).toHaveLength(2)
    expect(adapter.requests.slice(0, 2).every(request =>
      !requestText(request).includes('An open task list has remained unchanged'))).toBe(true)
    expect(adapter.requests.slice(2).every(request =>
      requestText(request).includes('An open task list has remained unchanged'))).toBe(true)
  })

  it('resets on a Todo write and stops once the replacement list is complete', async () => {
    const ctx = await loopHarness({ enabled: true, intervalSteps: 2 })
    const adapter = new MockAdapter([
      toolCallResponse('todo-open', 'todo_write', { todos: [
        { content: 'Apply fix', status: 'in_progress' },
      ] }),
      toolCallResponse('probe-1', 'probe', {}),
      toolCallResponse('todo-done', 'todo_write', { todos: [
        { content: 'Apply fix', status: 'completed' },
      ] }),
      toolCallResponse('probe-2', 'probe', {}),
      textResponse('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, SessionId('write-reset'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Update the task list as work changes.' }],
      source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)

    expect(reminders(agent)).toEqual([])
  })

  it('reconstructs the default 64-message cadence from the durable log', async () => {
    const ctx = await directHarness({ enabled: true })
    const session = await createUnpublishedSession(ctx, { id: SessionId('resume') })
    appendAssistant(session, 0)
    session.append('todo/write', { todos: [{ content: 'Resume work', status: 'pending' }] })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'already anchored' }],
      source: { kind: 'todo-reminder', form: 'snapshot', sections: [{ name: 'todo-reminder', text: 'already anchored' }] },
    }), { surfaceOp: 'append' })
    for (let step = 1; step < 64; step += 1) appendAssistant(session, step)
    const agent = sessionAgent(session)
    expect(await propose(ctx, agent)).toMatchObject({ kind: 'enter', messages: [] })
    appendAssistant(session, 64)

    const decision = await propose(ctx, agent)

    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages).toHaveLength(1)
    expect(decision.messages[0]?.source).toMatchObject({
      kind: 'todo-reminder',
    })
  })

  it('restores projection checkpoints and suffix without reading prefix history', async () => {
    const ctx = await directHarness({ enabled: true, intervalSteps: 2 })
    const original = await createUnpublishedSession(ctx, { id: SessionId('checkpoint-source') })
    original.append('todo/write', { todos: [{ content: 'Checkpoint work', status: 'in_progress' }] })
    appendAssistant(original, 1)
    const checkpoint = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, original))) as CheckpointRows
    appendAssistant(original, 2)
    // The rows taken at the cut seed the replay; only the second assistant message folds.
    const restored = restoreCheckpoint(ctx, checkpoint, logOf(original))
    expect(restored.checkpoint['todoReminder']).toEqual(checkpointRowsOf(ctx, original)['todoReminder'])

    const cold = restoredSession(ctx, SessionId('checkpoint-cold'), original.snapshotEvents(), checkpoint)
    const decision = await propose(ctx, sessionAgent(cold))
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages).toHaveLength(1)
  })

  it('centers a bounded excerpt on the completed-to-unfinished transition', async () => {
    const boundary = [
      '3. [completed] "just finished"',
      '4. [in_progress] "working now"',
      '5. [pending] "next"',
    ]
    const expected = reminderText(...boundary, TRUNCATION_NOTICE)
    const maxReminderChars = expected.length
    const ctx = await directHarness({
      enabled: true,
      intervalSteps: 1,
      maxReminderChars,
    })
    const session = await createUnpublishedSession(ctx, { id: SessionId('exact-limit') })
    session.append('todo/write', { todos: [
      { content: 'old completed item '.repeat(20), status: 'completed' },
      { content: 'earlier completed item', status: 'completed' },
      { content: 'just finished', status: 'completed' },
      { content: 'working now', status: 'in_progress' },
      { content: 'next', status: 'pending' },
      { content: '界'.repeat(100), status: 'pending' },
    ] })
    appendAssistant(session, 1)

    const decision = await propose(ctx, sessionAgent(session))

    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages[0]?.content).toEqual([{ type: 'text', text: expected }])
    expect(expected).toHaveLength(maxReminderChars)
    expect(expected).not.toContain('earlier completed item')
  })

  it('keeps unfinished work when the preceding completed item does not fit', async () => {
    const excerpt = [
      '2. [in_progress] "working now"',
      '3. [pending] "next"',
    ]
    const expected = reminderText(...excerpt, TRUNCATION_NOTICE)
    const ctx = await directHarness({
      enabled: true,
      intervalSteps: 1,
      maxReminderChars: expected.length,
    })
    const session = await createUnpublishedSession(ctx, { id: SessionId('oversized-predecessor') })
    session.append('todo/write', { todos: [
      { content: 'completed '.repeat(100), status: 'completed' },
      { content: 'working now', status: 'in_progress' },
      { content: 'next', status: 'pending' },
    ] })
    appendAssistant(session, 1)

    const decision = await propose(ctx, sessionAgent(session))

    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages[0]?.content).toEqual([{ type: 'text', text: expected }])
  })

  it('keeps a first unfinished item without a completed boundary', async () => {
    const expected = reminderText('1. [in_progress] "working now"', TRUNCATION_NOTICE)
    const ctx = await directHarness({
      enabled: true,
      intervalSteps: 1,
      maxReminderChars: expected.length,
    })
    const session = await createUnpublishedSession(ctx, { id: SessionId('no-completed-boundary') })
    session.append('todo/write', { todos: [
      { content: 'working now', status: 'in_progress' },
      { content: '界'.repeat(100), status: 'pending' },
    ] })
    appendAssistant(session, 1)

    const decision = await propose(ctx, sessionAgent(session))

    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages[0]?.content).toEqual([{ type: 'text', text: expected }])
  })

  it('uses spare characters for earlier completed work after later work stops the excerpt', async () => {
    const excerpt = [
      '1. [completed] "earlier"',
      '2. [completed] "just finished"',
      '3. [in_progress] "working now"',
    ]
    const expected = reminderText(...excerpt, TRUNCATION_NOTICE)
    const ctx = await directHarness({
      enabled: true,
      intervalSteps: 1,
      maxReminderChars: expected.length,
    })
    const session = await createUnpublishedSession(ctx, { id: SessionId('completed-backfill') })
    session.append('todo/write', { todos: [
      { content: 'earlier', status: 'completed' },
      { content: 'just finished', status: 'completed' },
      { content: 'working now', status: 'in_progress' },
      { content: '界'.repeat(100), status: 'pending' },
    ] })
    appendAssistant(session, 1)

    const decision = await propose(ctx, sessionAgent(session))

    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages[0]?.content).toEqual([{ type: 'text', text: expected }])
  })

  it('omits an oversized item when only the minimum reminder fits', async () => {
    const maxReminderChars = TRUNCATED_REMINDER_TEXT.length
    const ctx = await directHarness({ enabled: true, intervalSteps: 1, maxReminderChars })
    const session = await createUnpublishedSession(ctx, { id: SessionId('minimum-limit') })
    session.append('todo/write', { todos: [
      { content: '界'.repeat(100), status: 'in_progress' },
    ] })
    appendAssistant(session, 1)

    const decision = await propose(ctx, sessionAgent(session))

    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('expected an entered step')
    expect(decision.messages[0]?.content).toEqual([
      { type: 'text', text: TRUNCATED_REMINDER_TEXT },
    ])
    expect(TRUNCATED_REMINDER_TEXT).toHaveLength(maxReminderChars)
  })

  it('stays inert when todo_write is restricted, the step is rejected, or the signal aborted', async () => {
    let dueCounter = 0
    const due = async (ctx: Context): Promise<Session> => {
      const session = await createUnpublishedSession(ctx, { id: SessionId(`due-${String(++dueCounter)}`) })
      session.append('todo/write', { todos: [{ content: 'Pending', status: 'pending' }] })
      appendAssistant(session, 1)
      return session
    }

    const loopCtx = await loopHarness({ enabled: true, intervalSteps: 1 })
    const restrictedAgent = await createTestAgent(loopCtx, SessionId('restricted-tool'), { provider: 'mock', model: 'mock' })
    restrictedAgent.session.append('todo/write', { todos: [{ content: 'Pending', status: 'pending' }] })
    appendAssistant(restrictedAgent.session, 1)
    restrictedAgent.ctx.tools.restrict({ deny: ['todo_write'] })
    expect(await propose(loopCtx, restrictedAgent)).toEqual({ kind: 'enter', messages: [] })

    const ctx = await directHarness({ enabled: true, intervalSteps: 1 })
    expect(await propose(ctx, sessionAgent(await due(ctx), 'rejected'), undefined, { kind: 'reject' }))
      .toEqual({ kind: 'reject' })

    const controller = new AbortController()
    controller.abort()
    expect(await propose(ctx, sessionAgent(await due(ctx), 'aborted'), controller.signal))
      .toEqual({ kind: 'enter', messages: [] })
  })

  it('removes its reminder listeners on disposal', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const fiber = await ctx.plugin(ToolTodo, {
      allowParallelInProgress: true,
      reminder: { enabled: true, intervalSteps: 1 },
    })
    await fiber.dispose()
    const session = await createUnpublishedSession(ctx, { id: SessionId('disposed') })
    session.append('todo/write', { todos: [{ content: 'Pending', status: 'pending' }] })
    appendAssistant(session, 1)

    expect(await propose(ctx, sessionAgent(session))).toEqual({ kind: 'enter', messages: [] })
  })
})
