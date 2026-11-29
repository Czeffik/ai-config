import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { cases, clients, fixtureSha256, routingConfig, runTrial } from './live.ts'
import { collectEvidence } from './evidence.ts'
import { evaluate, independentReferences, summaryMarkdown, totals } from './report.ts'
import type { Trial } from './report.ts'

const suite = import.meta.dirname
const repo = resolve(suite, '../../..')
const baseline = join(suite, 'results/typescript-baseline/results.json')
const read = (path: string) => readFileSync(path, 'utf8')
const readJson = (path: string) => JSON.parse(read(path))

function rawTrial(directory: string, ratesFile?: string): Trial {
  const meta = readJson(join(directory, 'run.json'))
  const work = join(directory, 'project')
  const settings = join(work, 'config/models.json')
  const skill = join(work, 'skills/research-topic/SKILL.md')
  const prompt = join(directory, 'prompt.txt')
  const trace = join(directory, 'trace.jsonl')
  const { evidence, accounting } = collectEvidence(directory, { ratesFile })
  let answer = existsSync(join(directory, 'answer.txt')) ? read(join(directory, 'answer.txt')) : ''
  if (existsSync(work)) {
    const real = realpathSync(work) + '/'
    answer = answer.replaceAll(real, '')
    if (real.startsWith('/private/')) answer = answer.replaceAll(real.slice(8), '')
  }
  return {
    trial_id: meta.trial_id ?? null,
    case: meta.case, answer, exit_code: meta.exit_code, config: existsSync(settings) ? readJson(settings) : undefined,
    provider: meta.provider ?? 'openai', requested_model: meta.requested_model,
    requested_effort: meta.requested_effort ?? null, requested_child_effort: meta.requested_child_effort ?? null,
    // The early discovery and coverage fixtures specified separate workers before clean forks were introduced.
    require_clean_researchers: !(['research', 'coverage'].includes(meta.case) && !existsSync(settings) &&
      existsSync(skill) && read(skill).includes('Give each just the question, scope, assigned language, and permitted sources.')),
    recommendation: meta.recommendation ?? null,
    client: meta.client ?? null, client_kind: meta.client_kind ?? 'codex', seconds: meta.seconds,
    started_at_utc: meta.started_at_utc ?? (existsSync(prompt) ? statSync(prompt).mtime.toISOString() : null),
    trace_sha256: existsSync(trace) && statSync(trace).size ? createHash('sha256').update(readFileSync(trace)).digest('hex') : null,
    fixture_sha256: meta.fixture_sha256 ?? (existsSync(prompt) && existsSync(join(work, 'sources')) ? fixtureSha256(directory) : null),
    input_sha256: meta.sha256 ?? {},
    evidence, accounting,
  }
}

function readInput(path: string, ratesFile?: string): Trial[] {
  if (statSync(path).isDirectory()) {
    if (existsSync(join(path, 'run.json'))) return [rawTrial(path, ratesFile)]
    if (existsSync(join(path, 'results.json'))) return readInput(join(path, 'results.json'), ratesFile)
    const runs = readdirSync(path).sort().map(name => join(path, name)).filter(dir => existsSync(join(dir, 'run.json')))
    if (!runs.length) throw Error('No results.json or raw trials in ' + path)
    return runs.map(dir => rawTrial(dir, ratesFile))
  }
  const snapshot = readJson(path)
  if (snapshot.format !== 1 || !Array.isArray(snapshot.results)) throw Error('Expected a TypeScript evaluation results.json in ' + path)
  // The previous assessment is an output. Replay from the recorded observations.
  return snapshot.results.map(({ trial }: { trial: Trial }) => trial)
}

const help = `npm run eval -- [--input FILE_OR_RAW_DIR ...] [--scenario ID ...] [--model ID ...] [--effort LEVEL ...] [--out NEW_DIR]
npm run eval -- --live --model ID [--provider ID] [--client NAME] [--models-config FILE] [--rates-file FILE]

Default: grade the checked-in recordings locally. --live runs the selected cases on a provider and consumes usage.
The default live selection covers every scenario, requests medium effort and pairs both arms for routing.
Each report directory contains results.json and summary.md. --strict exits 1 for any failed or unverified attempt.`

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, strict: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    input: { type: 'string', multiple: true }, scenario: { type: 'string', multiple: true },
    model: { type: 'string', multiple: true }, effort: { type: 'string', multiple: true },
    provider: { type: 'string' }, client: { type: 'string' }, 'models-config': { type: 'string' },
    'rates-file': { type: 'string' }, out: { type: 'string' },
    reference: { type: 'string' },
  } })
  if (values.help) return console.log(help)
  const scenarios = [...new Set(values.scenario ?? Object.keys(cases))]
  for (const id of scenarios) if (!Object.hasOwn(cases, id)) throw Error('Unknown scenario: ' + id)
  const out = values.out && resolve(values.out)
  if (out && existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length)) throw Error('Select a new or empty --out directory')
  const ratesFile = values['rates-file']
  if (ratesFile) readJson(ratesFile)
  const references = values.reference ? independentReferences(readJson(values.reference)) : undefined
  let trials: Trial[] = []
  if (values.live) {
    if (values.input || !values.model?.length) throw Error('Live execution requires --model and cannot take --input')
    const provider = values.provider ?? 'openai'
    if (values.client && !Object.hasOwn(clients, values.client)) throw Error('Unknown client: ' + values.client)
    const modelsConfig = resolve(values['models-config'] ?? join(repo, 'config/models.json'))
    const config = readJson(modelsConfig)
    if (scenarios.some(id => cases[id].paired)) routingConfig(config, provider, 'present')
    const raw = mkdtempSync(join(tmpdir(), 'research-ts-'))
    console.log('Raw runs: ' + raw)
    let pair = 0
    for (const model of new Set(values.model)) for (const effort of new Set(values.effort ?? ['medium'])) {
      for (const scenario of scenarios) {
        const conditions = cases[scenario].paired
          ? (pair++ % 2 ? ['absent', 'present'] as const : ['present', 'absent'] as const) : [undefined]
        for (const recommendation of conditions) {
          console.log([provider, model, effort, scenario, recommendation].filter(Boolean).join(' / '))
          const runDir = join(raw, String(trials.length + 1).padStart(3, '0'))
          const dir = await runTrial({ scenario, provider, model, effort, client: values.client, modelsConfig, recommendation, runDir })
          trials.push(rawTrial(dir, ratesFile))
        }
      }
    }
  } else {
    if (values['models-config']) throw Error('--models-config applies to live runs')
    trials = (values.input ?? [baseline]).flatMap(path => readInput(resolve(path), ratesFile))
      .filter(t => scenarios.includes(t.case) && (!values.model || values.model.includes(t.requested_model))
        && (!values.effort || values.effort.includes(t.requested_effort ?? 'default'))
        && (!values.provider || t.provider === values.provider) && (!values.client || t.client_kind === values.client))
  }
  if (!trials.length) throw Error('No matching trials')
  const results = evaluate(trials, references)
  const parent = values.live ? join(suite, 'results') : join(repo, 'eval-output')
  if (!out) mkdirSync(parent, { recursive: true })
  const directory = out ?? mkdtempSync(join(parent, new Date().toISOString().replaceAll(':', '-') + '-'))
  if (out) mkdirSync(out, { recursive: true })
  const summary = totals(results)
  const grader = createHash('sha256')
  for (const name of ['cases.json', 'checks.ts', 'facts.ts']) grader.update(readFileSync(join(suite, name)))
  writeFileSync(join(directory, 'results.json'), JSON.stringify({ format: 1, grader_sha256: grader.digest('hex'), summary, results }, null, 2) + '\n', { flag: 'wx' })
  writeFileSync(join(directory, 'summary.md'), summaryMarkdown(results), { flag: 'wx' })
  console.log(`${summary.attempts} attempts: ${summary.passed} pass, ${summary.failed} fail, ${summary.unverified} unverified. Reports: ${directory}`)
  if (summary.client_errors || (values.strict && summary.passed !== summary.attempts)) process.exitCode = 1
}

main().catch(error => { console.error(error.message); process.exitCode = 2 })
