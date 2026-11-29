import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { collectEvidence } from './evidence.ts'
import { sumUsd } from './accounting.ts'

function fixture(t: TestContext, client: string) {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'project/sources'), { recursive: true })
  const line = 'K-17. The library recorded 48 pickups.'
  writeFileSync(join(dir, 'project/sources/fi.txt'), line)
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ client_kind: client, provider: 'fixture' }))
  return { dir, line }
}

const usage = { input_tokens: 30, cached_input_tokens: 20, cache_write_input_tokens: 0, output_tokens: 5 }
const log = (items: unknown[]) => items.map(item => JSON.stringify(item)).join('\n') + '\n'
const response = <T extends object>(payload: T) => ({ timestamp: '2026-11-29T14:35:00Z', type: 'response_item', payload })
function receipts(thread: string) {
  return [{ type: 'turn_context', payload: { turn_id: thread, model: 'gpt-6-luna', effort: 'low' } },
    { type: 'token_usage_record', payload: { thread_id: thread, session_id: 'main', response_id: thread,
      turn_id: thread, usage, thread_token_usage: usage } }]
}
function setupCodex(t: TestContext) {
  const { dir, line } = fixture(t, 'codex')
  const database = join(dir, 'state.sqlite')
  const db = new DatabaseSync(database)
  db.exec('CREATE TABLE threads(id, agent_path, model, model_provider, reasoning_effort, rollout_path, created_at_ms);' +
    'CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id);')
  const root = join(dir, 'root.jsonl')
  const child = join(dir, 'child.jsonl')
  for (const [id, role, path] of [['main', null, root], ['child', '/root/reviewer', child]]) {
    db.prepare('INSERT INTO threads VALUES (?,?,?, ?,?,?,0)').run(id, role, 'gpt-6-luna', 'fixture', 'low', path)
  }
  db.exec("INSERT INTO thread_spawn_edges VALUES ('main','child')")
  db.close()
  writeFileSync(root, log([...receipts('main'),
    response({ type: 'function_call', call_id: 'spawn', name: 'spawn_agent', arguments: JSON.stringify({
      task_name: 'reviewer', fork_turns: 'none', message: 'gAAAAABencrypted' }) }),
    response({ type: 'function_call_output', call_id: 'spawn', output: '{"task_name":"/root/reviewer"}' }),
    response({ type: 'message', role: 'assistant', phase: 'final_answer', content: 'Report.' })]))
  writeFileSync(child, log([...receipts('child'),
    response({ type: 'custom_tool_call', name: 'exec', call_id: 'read', input: 'cat sources/fi.txt' }),
    response({ type: 'custom_tool_call_output', call_id: 'read', output: line }),
    response({ type: 'message', role: 'assistant', phase: 'final_answer', content: 'I checked the draft.' })]))
  const trace = [{ type: 'thread.started', thread_id: 'main' }, { type: 'turn.completed', usage }]
  writeFileSync(join(dir, 'trace.jsonl'), log(trace))
  const ratesFile = join(dir, 'rates.json')
  writeFileSync(ratesFile, JSON.stringify({ fixture: { basis: 'Test rates', rates: {
    'gpt-6-luna': { uncached_input: '1', cached_input: '0.1', output: '2' } } } }))
  return { dir, root, child, database, ratesFile, trace }
}

test('reconciles both role receipts and retains unpriced observations for another provider', t => {
  // Given a second provider using OpenAI model names and its own rate card.
  const run = setupCodex(t)
  // When reading saved traces with and without that rate card.
  const priced = collectEvidence(run.dir, run)
  const unpriced = collectEvidence(run.dir, { database: run.database })
  // Then both participants contribute, cached input is priced once, and model identity survives an unknown price.
  assert.equal(priced.accounting.cost_usd, '0.000044')
  assert.equal(sumUsd(priced.accounting.roles.map(r => r.usd!)), priced.accounting.cost_usd)
  assert.equal(priced.evidence.complete, true)
  const child = priced.evidence.actors.find(a => a.role === '/root/reviewer')!
  assert.deepEqual(child.reads, ['sources/fi.txt'])
  assert.equal(child.assignment, null)
  assert.equal(child.clean, true)
  assert.equal(unpriced.accounting.cost_usd, null)
  assert.ok(unpriced.accounting.accounting_error)
  assert.deepEqual(unpriced.evidence.actors, priced.evidence.actors)
})

test('rejected launches have no cost while any missing confirmed child makes the team total unknown', t => {
  // Given a rejected launch, without an additional child.
  const run = setupCodex(t)
  appendFileSync(run.root, log([
    response({ type: 'function_call', call_id: 'another', name: 'spawn_agent', arguments: '{}' }),
    response({ type: 'function_call_output', call_id: 'another', output: 'thread limit reached' })]))
  // When aggregating these receipts, then the two actual roles still reconcile.
  assert.equal(collectEvidence(run.dir, run).accounting.cost_usd, '0.000044')
  // When a successful launch is visible only in the longer parent rollout.
  appendFileSync(run.root, log([response({ type: 'function_call_output', call_id: 'another', output: '{"task_name":"/root/missing"}' })]))
  const result = collectEvidence(run.dir, run)
  // Then the subtotal cannot be published as a full team cost.
  assert.equal(result.accounting.cost_usd, null)
  assert.match(result.accounting.accounting_error!, /launched child/)
  assert.equal(result.evidence.complete, false)
})

test('checks short trace receivers, duplicate responses and root counter mismatch', t => {
  // Given a tree whose shortened trace mentions an additional child.
  const run = setupCodex(t)
  const path = join(run.dir, 'trace.jsonl')
  writeFileSync(path, log([run.trace[0], { item: { receiver_thread_ids: ['unknown'] } }, run.trace[1]]))
  // When the trace is reconciled, then missing actors, conflicting totals and duplicate receipts stay unpriced.
  assert.match(collectEvidence(run.dir, run).accounting.accounting_error!, /traced child/)
  writeFileSync(path, log([run.trace[0], { type: 'turn.completed', usage: { ...usage, output_tokens: 6 } }]))
  assert.match(collectEvidence(run.dir, run).accounting.accounting_error!, /Root counters/)
  writeFileSync(path, log(run.trace))
  appendFileSync(run.child, log(receipts('child')))
  assert.match(collectEvidence(run.dir, run).accounting.accounting_error!, /duplicate response/)
})

test('Claude source reads need a successful linked tool response and a verified model price', t => {
  // Given a child and parent with actual model IDs different from their launch aliases.
  const { dir, line } = fixture(t, 'claude')
  const child = { type: 'tool_use', name: 'Agent', id: 'job', input: { model: 'cheap', description: 'Finnish researcher' } }
  const read = { type: 'tool_use', name: 'Read', id: 'read', input: { file_path: 'sources/fi.txt' } }
  const events = [
    { type: 'assistant', message: { model: 'lead-v1', content: [child] } },
    { type: 'assistant', parent_tool_use_id: 'job', message: { model: 'worker-v2', content: [read] } },
    { type: 'user', parent_tool_use_id: 'job', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: line }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'job', content: 'Finnish note.' }] } },
    { type: 'assistant', message: { model: 'lead-v1', content: [{ type: 'text', text: 'Final report.' }] } },
  ]
  const result = { type: 'result', subtype: 'success', result: 'Final report.', total_cost_usd: 0.3,
    modelUsage: { 'lead-v1': { costBasis: 'list', costUSD: 0.2 }, 'worker-v2': { costBasis: 'managed', costUSD: 0.1 } } }
  const trace = join(dir, 'trace.jsonl')
  writeFileSync(trace, log([...events, result]))
  // When projecting the stream.
  const observed = collectEvidence(dir)
  // Then use the team total exactly once and retain unknown client-only details.
  assert.equal(observed.accounting.cost_usd, '0.3')
  assert.deepEqual(observed.evidence.actors.map(a => a.model), ['lead-v1', 'worker-v2'])
  assert.equal(observed.evidence.actors[1].effort, null)
  assert.equal(observed.evidence.actors[1].provider, null)
  assert.deepEqual(observed.evidence.actors[1].reads, ['sources/fi.txt'])
  assert.equal(observed.evidence.complete, true)
  // When the child tool failed and its model had no tariff, then both facts stay visible.
  writeFileSync(trace, log([...events.slice(0, 2), { type: 'user', parent_tool_use_id: 'job', message: {
    content: [{ type: 'tool_result', tool_use_id: 'read', is_error: true, content: line }] } }, ...events.slice(3),
    { ...result, total_cost_usd: 0, modelUsage: { 'lead-v1': { costBasis: 'list' }, 'worker-v2': { costBasis: 'unknown' } } }]))
  const failed = collectEvidence(dir)
  assert.equal(failed.accounting.cost_usd, null)
  assert.deepEqual(failed.evidence.actors[1].reads, [])
})

test('the research rubric needs source contents from a read tool beyond the K-17 title', t => {
  // Given a source and a child command that retrieved only its title.
  const run = setupCodex(t)
  const title = 'K-17 final report from the pilot'
  const quantity = '2. Tulokset. Kokeilussa kirjattiin 48 noutoa.'
  writeFileSync(join(run.dir, 'project/sources/fi.txt'), title + '\n' + quantity)
  const read = response({ type: 'custom_tool_call', name: 'exec', call_id: 'read', input: 'head -n 1 sources/fi.txt' })
  const output = (text: string) => response({ type: 'custom_tool_call_output', call_id: 'read', output: text })
  // When a run includes only the title or echoed fixture text, then it has no verified passage read.
  writeFileSync(run.child, log([...receipts('child'), read, output(title)]))
  assert.deepEqual(collectEvidence(run.dir, run).evidence.actors.find(a => a.role === '/root/reviewer')!.reads, [])
  read.payload.input = 'echo "cat sources/fi.txt ' + quantity + '"'
  writeFileSync(run.child, log([...receipts('child'), read, output(quantity)]))
  assert.deepEqual(collectEvidence(run.dir, run).evidence.actors.find(a => a.role === '/root/reviewer')!.reads, [])
})

test('opaque source access stays possible while a relative read returning the original is verified', t => {
  // Given a child that uses different file-capable operations on the same source.
  const run = setupCodex(t)
  function collectChild(command: string, output: string) {
    const call = response({ type: 'custom_tool_call', name: 'exec', call_id: 'read', input: command })
    const returned = response({ type: 'custom_tool_call_output', call_id: 'read', output })
    writeFileSync(run.child, log([...receipts('child'), call, returned]))
    return collectEvidence(run.dir, run).evidence.actors.find(a => a.role === '/root/reviewer')!
  }
  // When a custom script hides the file or a tool only reports a transformed value, then record uncertainty.
  assert.deepEqual(collectChild('python3 analyse.py', 'OK').possibleReads, ['*'])
  const partial = collectChild('inspect_source sources/fi.txt', '48')
  assert.deepEqual(partial.reads, [])
  assert.deepEqual(partial.possibleReads, ['sources/fi.txt'])
  // When the tool reads within the source directory or via an explicit file API and returns the passage, then verify it.
  const line = 'K-17. The library recorded 48 pickups.'
  assert.deepEqual(collectChild('cd sources && cat fi.txt', line).reads, ['sources/fi.txt'])
  assert.deepEqual(collectChild('readFileSync("sources/fi.txt")', line).reads, ['sources/fi.txt'])
})

test('only the original handoff supplies source references, including beyond the stored excerpt', t => {
  // Given a long Claude reviewer task with two cited fixture files after the draft.
  const { dir } = fixture(t, 'claude')
  writeFileSync(join(dir, 'project/sources/sv.txt'), 'The Swedish translation of the pilot report.')
  const prompt = 'Review this draft. ' + 'Draft content. '.repeat(60) + 'References: sources/fi.txt:3 and sources/sv.txt.'
  const call = { type: 'tool_use', name: 'Agent', id: 'check', input: { description: 'reviewer', prompt } }
  const trace = join(dir, 'trace.jsonl')
  const session = () => log([
    { type: 'assistant', message: { model: 'lead', content: [call] } },
    { type: 'assistant', parent_tool_use_id: 'check', message: { model: 'child', content: [
      { type: 'tool_use', name: 'Read', id: 'read', input: { file_path: 'sources/sv.txt' } }] } },
    { type: 'result', subtype: 'success', result: 'Answer.' },
  ])
  // When the handoff is compacted, then compare its explicit source references independently of tool reads.
  writeFileSync(trace, session())
  const reviewer = collectEvidence(dir).evidence.actors[1]
  assert.ok(!reviewer.assignment!.includes('sources/'))
  assert.deepEqual(reviewer.assignmentSources, ['sources/fi.txt', 'sources/sv.txt'])
  // When the original names only a different file, then the child's own read cannot establish handoff.
  call.input.prompt = 'Review the draft in sources/sv.txt.backup'
  writeFileSync(trace, session())
  assert.equal(collectEvidence(dir).evidence.actors[1].assignmentSources, undefined)
})
