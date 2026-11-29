import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'

const cli = join(import.meta.dirname, 'eval.ts')
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

test('one entry point runs a client, grades its answer, and replays the measurements offline', t => {
  // Given a client stub for the direct translation case.
  const dir = mkdtempSync(join(tmpdir(), 'npm-skill-eval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stub = join(dir, 'claude')
  writeFileSync(stub, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('fixture client'); process.exit() }
const result = 'W czasie pilotażu zarejestrowano 48 odbiorów.'
console.log(JSON.stringify({type:'assistant',message:{model:'test-model',content:[{type:'text',text:result}]}}))
console.log(JSON.stringify({type:'result',subtype:'success',result,total_cost_usd:0.01, modelUsage:{'test-model':{costBasis:'list',costUSD:0.01}}}))
`, { mode: 0o700 })
  const env = { ...process.env, TMPDIR: dir, PATH: dir + delimiter + process.env.PATH }
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env })
  const first = join(dir, 'first')

  // When running a participant through the live entry point.
  const live = run('--live', '--model', 'test-model', '--provider', 'anthropic', '--scenario', 'translation', '--out', first)

  // Then the report contains the observed cost and local factual check.
  assert.equal(live.status, 0, live.stderr)
  const document = read(join(first, 'results.json'))
  assert.equal(document.results[0].assessment.criteria.findings.status, 'pass')
  assert.equal(document.summary.total_usd, '0.01')
  assert.match(readFileSync(join(first, 'summary.md'), 'utf8'), /test-model/)

  // Given a changed answer in the recording and no client executable.
  rmSync(stub)
  document.results[0].trial.answer = 'W czasie pilotażu zarejestrowano 48 wypożyczeń.'
  const input = join(dir, 'recording.json')
  writeFileSync(input, JSON.stringify(document))

  // When replaying, the old score must be discarded even when the run itself was successful.
  const second = join(dir, 'second')
  const replay = run('--input', input, '--out', second, '--strict')

  // Then the failure is reported with its original cost and strict mode signals it.
  assert.equal(replay.status, 1, replay.stderr)
  const replayed = read(join(second, 'results.json'))
  assert.equal(replayed.results[0].assessment.criteria.findings.status, 'fail')
  assert.equal(replayed.summary.failed, 1)
  assert.equal(replayed.summary.total_usd, '0.01')
  assert.equal(replayed.summary.usd_per_pass, null)
  assert.equal(run('--input', input, '--input', input, '--out', join(dir, 'duplicates')).status, 2)
  assert.equal(run('--input', input, '--out', first).status, 2)
})

test('replays the full historical benchmark with no client or Codex session database', t => {
  // Given only the committed recordings and the independently assessed twenty-trial matrix.
  const dir = mkdtempSync(join(tmpdir(), 'offline-skill-eval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const historical = read(join(import.meta.dirname, 'results/2026-11-29T144140Z-loxzwyyf/details.json'))

  // When the default command runs with an empty client search path and no session history.
  const replay = spawnSync(process.execPath, [cli, '--out', dir], { encoding: 'utf8',
    env: { ...process.env, PATH: dir, CODEX_HOME: dir, HOME: dir } })

  // Then all seven scenarios can be evaluated and each original team's price and routing still reconcile.
  assert.equal(replay.status, 0, replay.stderr)
  const results = read(join(dir, 'results.json')).results
  type Replay = { trial: { trace_sha256: string; case: string; accounting: {cost_usd: string} };
    assessment: { criteria: {routing: {status: string}} } }
  const rows = new Map<string, Replay>(results.map((r: Replay) => [r.trial.trace_sha256, r]))
  assert.equal(new Set(results.map((r: Replay) => r.trial.case)).size, 7)
  assert.equal(historical.length, 20)
  for (const previous of historical) {
    const current = rows.get(previous.trace_sha256)!
    assert.equal(Number(current.trial.accounting.cost_usd), Number(previous.accounting.cost_usd))
    assert.equal(current.assessment.criteria.routing.status, previous.assessment.criteria.routing.status)
  }
  // When a recording loses the token evidence for its published subtotal, the replay keeps the attempt unpriced.
  const changed = results.find((r: Replay) => r.trial.trace_sha256 === historical[0].trace_sha256)
  changed.trial.accounting.roles[0].output += 1
  const input = join(dir, 'changed.json')
  writeFileSync(input, JSON.stringify({ format: 1, results: [changed] }))
  const out = join(dir, 'rechecked')
  const recheck = spawnSync(process.execPath, [cli, '--input', input, '--out', out], { encoding: 'utf8' })
  assert.equal(recheck.status, 0, recheck.stderr)
  assert.equal(read(join(out, 'results.json')).summary.unpriced, 1)
})

test('paired live scenarios exercise both recommendations for each selected model and effort', t => {
  // Given a second provider and a command-line stub that reads its actual workspace.
  const dir = mkdtempSync(join(tmpdir(), 'paired-skill-eval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = read(join(import.meta.dirname, '../../../config/models.json'))
  config.skills['research-topic'].recommendations.anthropic = config.skills['research-topic'].recommendations.openai
  const settings = join(dir, 'models.json')
  writeFileSync(settings, JSON.stringify(config))
  writeFileSync(join(dir, 'claude'), `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('fixture client'); process.exit() }
const {readFileSync} = require('node:fs')
const config = JSON.parse(readFileSync('config/models.json','utf8'))
const result = config.skills['research-topic'].recommendations.anthropic ? 'present' : 'absent'
console.log(JSON.stringify({type:'result',subtype:'success',result}))
`, { mode: 0o700 })
  const output = join(dir, 'results')
  // When one live invocation requests two models, two efforts and the routing scenario.
  const command = spawnSync(process.execPath, [cli, '--live', '--scenario', 'routing', '--provider', 'anthropic',
    '--model', 'first', '--model', 'second', '--effort', 'low', '--effort', 'medium',
    '--models-config', settings, '--out', output], {
    encoding: 'utf8', env: { ...process.env, TMPDIR: dir, PATH: dir + delimiter + process.env.PATH },
  })
  // Then there are eight distinct configurations and unavailable prices are retained as unknown.
  assert.equal(command.status, 0, command.stderr)
  const { results, summary } = read(join(output, 'results.json'))
  assert.equal(summary.attempts, 8)
  assert.equal(summary.unpriced, 8)
  assert.equal(summary.total_usd, null)
  const conditions = new Set()
  for (const { trial } of results) {
    assert.equal(trial.answer, trial.recommendation)
    conditions.add([trial.requested_model, trial.requested_effort, trial.recommendation].join('/'))
  }
  assert.equal(conditions.size, 8)
})
