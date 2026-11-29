import { createHash } from 'node:crypto'
import type { GradeInput } from './checks.ts'
import { grade } from './checks.ts'
import { sumUsd, verifyRecordedCost } from './accounting.ts'
import type { Accounting } from './accounting.ts'

export type Trial = GradeInput & {
  trial_id: string | null
  client: string | null
  client_kind: string
  started_at_utc: string | null
  seconds: number
  trace_sha256: string | null
  fixture_sha256: string | null
  input_sha256: Record<string, string>
  accounting: Accounting
  reference?: Reference
}

type Reference = { status: string; trace_sha256: string; fixture_sha256: string; answer_sha256: string }
const answerHash = (answer: string | null) => createHash('sha256').update((answer ?? '').trim()).digest('hex')

export function independentReferences(rows: {assessment: {status: string}; answer: string; trace_sha256: string; fixture_sha256: string}[]) {
  return new Map(rows.map(row => [row.trace_sha256, { status: row.assessment.status,
    trace_sha256: row.trace_sha256, fixture_sha256: row.fixture_sha256, answer_sha256: answerHash(row.answer) }]))
}

export function evaluate(trials: Trial[], references = new Map<string, Reference>()) {
  const seen = new Set<string>()
  const ordered = [...trials].sort((a, b) => {
    const key = (t: Trial) => [t.case, t.provider, t.requested_model, t.requested_effort, t.recommendation, t.started_at_utc, t.trace_sha256].join('\n')
    return key(a).localeCompare(key(b), 'en')
  })
  return ordered.map(trial => {
    const id = trial.trial_id ?? JSON.stringify([trial.trace_sha256, trial.started_at_utc, trial.case,
      trial.provider, trial.requested_model, trial.requested_effort, trial.recommendation])
    if (seen.has(id)) throw Error('Duplicate execution in input: ' + id)
    seen.add(id)
    const assessment = grade(trial)
    const reference = references.get(trial.trace_sha256 ?? '') ?? trial.reference
    const sameRun = reference && reference.trace_sha256 === trial.trace_sha256 && reference.fixture_sha256 === trial.fixture_sha256
      && reference.answer_sha256 === answerHash(trial.answer)
    return { trial: { ...trial, reference: sameRun ? reference : undefined,
      accounting: verifyRecordedCost(trial.accounting, trial.client_kind, trial.provider) }, assessment }
  })
}

type Result = ReturnType<typeof evaluate>[number]

export function totals(results: Result[]) {
  const count = (status: string) => results.filter(row => row.assessment.status === status).length
  const costs = results.map(row => row.trial.accounting.cost_usd).filter((x): x is string => x != null)
  const passed = count('pass')
  const total = costs.length === results.length ? sumUsd(costs) : null
  return {
    attempts: results.length, passed, failed: count('fail'), unverified: count('unverified'),
    client_errors: results.filter(row => row.trial.exit_code !== 0).length,
    total_usd: total, known_usd: sumUsd(costs), unpriced: results.length - costs.length,
    usd_per_pass: passed && total !== null ? (Number(total) / passed).toFixed(8) : null,
    attempt_seconds: Number(results.reduce((sum, row) => sum + row.trial.seconds, 0).toFixed(2)),
  }
}

const cell = (value: unknown) => String(value ?? '—').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')

export function summaryMarkdown(results: Result[]) {
  const all = totals(results)
  const groups = Map.groupBy(results, ({ trial }) => JSON.stringify([
    trial.case, trial.provider, trial.requested_model, trial.requested_effort, trial.recommendation,
  ]))
  const lines = ['# Research evaluation', '',
    `Of ${all.attempts} attempts, ${all.passed} passed, ${all.failed} failed and ${all.unverified} remain unverified. Client execution errors totaled ${all.client_errors}.`,
    '',
    `Measured spend was $${all.known_usd} across ${all.attempts - all.unpriced} priced attempts. Summed attempt time was ${all.attempt_seconds} seconds.`,
    '', '| Criterion | Pass | Fail | Unverified |', '| --- | ---: | ---: | ---: |']
  const criteria = results.flatMap(({ assessment }) => Object.entries(assessment.criteria))
  for (const [name, entries] of Map.groupBy(criteria, ([name]) => name)) {
    const counts = ['pass', 'fail', 'unverified'].map(status => entries.filter(([, score]) => score.status === status).length)
    lines.push('| ' + [name, ...counts].join(' | ') + ' |')
  }
  const referenced = results.filter(row => row.trial.reference)
  if (referenced.length) {
    lines.push('', '### Comparison with the original independent assessment', '',
      'Both grades refer to the same recorded trace, fixture and answer.', '',
      '| Original assessment | Local pass | Local fail | Locally unverified |', '| --- | ---: | ---: | ---: |')
    for (const [status, rows] of Map.groupBy(referenced, row => row.trial.reference!.status)) {
      const t = totals(rows)
      lines.push('| ' + [status, t.passed, t.failed, t.unverified].join(' | ') + ' |')
    }
  }
  lines.push('', '### Cost and outcome by scenario')
  lines.push('', '| Case | Provider | Starting model | Effort | Recommendation | Pass | Fail | Unverified | Total USD | USD per pass | Total seconds |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const key of [...groups.keys()].sort()) {
    const t = totals(groups.get(key)!)
    lines.push('| ' + [...JSON.parse(key), t.passed, t.failed, t.unverified, t.total_usd, t.usd_per_pass, t.attempt_seconds].map(cell).join(' | ') + ' |')
  }
  lines.push('', 'USD per pass includes the cost of every attempt in the group. A missing total means at least one attempt was unpriced. Recorded costs and times belong to the original participant sessions. See results.json for actual role models, reasoning effort and evidence per check.', '')
  return lines.join('\n')
}
