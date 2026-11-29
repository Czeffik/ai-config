// Project provider traces onto observations that can be replayed without a client or an account.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { measuredUsage, prices, rolePrice, sumUsd } from './accounting.ts'
import type { Accounting, PriceCard, RoleCost } from './accounting.ts'

export type Actor = {
  role: string; model: string | null; provider: string | null; effort: string | null
  clean: boolean | null; assignment: string | null; assignmentSources?: string[]
  reads: string[]; readAt?: Record<string, string>; possibleReads?: string[]
  skills: string[]; tools: string[]; final: string | null; finalAt: string | null
  messages: { from: string; to: string; at: string; text: string }[]
  verdicts?: { at: string; text: string }[]
}
export type Evidence = { complete: boolean; actors: Actor[]; clock?: 'utc' | 'stream-order'; error?: string }
export type Collection = { evidence: Evidence; accounting: Accounting }
type Json = Record<string, any>
type Call = { name: string; input: string; args?: Json }
type Source = { path: string; lines: string[] }
type Launch = Pick<Actor, 'assignment' | 'assignmentSources'> & { clean: boolean }

function actor(role: string, model: string | null, provider: string | null, effort: string | null): Actor {
  return { role, model, provider, effort, clean: null, assignment: null, reads: [], skills: [], tools: [],
    final: null, finalAt: null, messages: [] }
}

function readJson(path: string) { return JSON.parse(readFileSync(path, 'utf8')) }
function jsonLines(path: string): Json[] {
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line))
}

function content(value: unknown): string {
  if (typeof value === 'string') return value
  return Array.isArray(value) ? value.map(block => typeof block?.text === 'string' ? block.text : '').join('\n') : ''
}

function excerpt(text: string): string {
  // Only retain bounded reviewer/assignment excerpts. Shell output and encrypted handoffs stay local.
  return text.replace(/gAAAAA[\w=-]+/g, '').replace(/(?:\/(?:private\/)?(?:var\/folders|tmp)|\/Users|\/home)\/[^\s)>"']+/g,
    path => path.includes('/project/') ? path.split('/project/').pop()! : '[local path]')
    .replace(/\s+/g, ' ').trim().slice(0, 480)
}

function add(list: string[], value: string) { if (value && !list.includes(value)) list.push(value) }

function handoff(text: string, files: Source[]): Pick<Actor, 'assignment' | 'assignmentSources'> {
  // Keep explicit source names from the original task even when its draft exceeds the excerpt limit.
  const references = new Set(text.match(/\bsources\/[\w.-]+\b/g) ?? [])
  const paths = files.map(f => f.path).filter(path => references.has(path))
  return { assignment: excerpt(text) || null, ...(paths.length ? { assignmentSources: paths } : {}) }
}

function sources(directory: string): Source[] {
  const base = join(directory, 'project', 'sources')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true }).filter(f => f.isFile()).map(f => {
    const lines = readFileSync(join(base, f.name), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l.length >= 20)
    // The original K-17 rubric requires the counted quantity in the read, beyond just the title.
    const countLines = lines.filter(l => /48 (?:noutoa|avhämtningar)/u.test(l))
    return { path: 'sources/' + f.name, lines: countLines.length ? countLines : lines }
  })
}

function noteTool(actor: Actor, call: Call, output: string, at: string, files: Source[]) {
  const command = call.input
  if (/(?:web__run|web_search|WebSearch|WebFetch)/.test(call.name + ' ' + command)) add(actor.tools, 'web_search')
  const shellRead = /(?:^|["'`;&|]\s*|\s)(?:cat|nl|rg|grep|sed|head|tail|awk)(?:\s|$)/.test(command)
  const fileApi = /\b(?:open|read_text|read_bytes|readFileSync|readFile)\s*\(/.test(command)
  const inSources = /\bcd\s+["']?(?:[^\s;&"']*\/)?sources\b|\bworkdir["']?\s*:\s*["'][^"']*\bsources\b/.test(command)
  const targets = files.filter(f => command.includes(f.path) || command.includes('sources/*')
    || (inSources && command.includes(f.path.slice('sources/'.length))))
  if (shellRead || fileApi || ['Read', 'Grep'].includes(call.name)) {
    for (const source of targets) {
      if (!source.lines.some(line => output.includes(line) && !command.includes(line))) continue
      add(actor.reads, source.path)
      actor.readAt ??= {}
      actor.readAt[source.path] ??= at
    }
    if (command.includes('research-topic/SKILL.md') && output.includes('# Research a topic')) add(actor.skills, 'research-topic')
  }
  if (call.name === 'Skill' && call.args?.skill === 'research-topic' && output.trim()) add(actor.skills, 'research-topic')
  const collectionSearch = /\b(?:ls|find|rg\s+--files)\b[^;&|"']{0,80}\bsources\/?(?=[\s"';&|]|$)/.test(command)
    || (call.name === 'Glob' && (call.args?.path?.endsWith('sources') || call.args?.pattern?.startsWith('sources/')))
  if (collectionSearch
      && files.some(f => output.includes(f.path.slice('sources/'.length)))) add(actor.tools, 'search:sources')
  const fileTool = /^(?:exec|exec_command|Bash|Read|read_file|js)$/.test(call.name)
  const interpreter = /\b(?:python[23]?|node|ruby|perl|bash|sh)\s|\.\/[\w./-]+\.(?:sh|py|js|ts)\b/.test(command)
  const explicitOutput = /\b(?:echo|printf)\s/.test(command)
  const dynamicPath = shellRead && !targets.length && /\$[\w{(]/.test(command)
  if (fileTool && !explicitOutput && (interpreter || fileApi || dynamicPath || (!shellRead && !collectionSearch && targets.length))) {
    // Scripts may read a file without returning its passage. Preserve uncertainty separately from verified reads.
    const possible = targets.length ? targets.map(f => f.path) : ['*']
    for (const file of possible) {
      if (!actor.reads.includes(file)) add(actor.possibleReads ??= [], file)
    }
  }
}

const reviewer = (role: string) => /review|recenz|weryfik|verif/i.test(role)
function recordVerdict(person: Actor, text: string, at: string) {
  if (reviewer(person.role) || /\b(?:szkic|draft|luonnos)/i.test(text)) {
    const brief = excerpt(text)
    if (brief) {
      person.final = brief
      person.verdicts ??= []
      person.verdicts.push({ at, text: brief })
    }
  }
  person.finalAt = at
}

function inspectRollout(person: Actor, events: Json[], files: Source[], launches: Map<string, Launch>) {
  const calls = new Map<string, Call>()
  for (const event of events) {
    if (event.type !== 'response_item') continue
    const p = event.payload
    const at = event.timestamp
    if (['custom_tool_call', 'function_call'].includes(p.type)) {
      const input = p.input ?? p.arguments ?? ''
      let args
      if (p.type === 'function_call' && p.arguments) args = JSON.parse(p.arguments)
      calls.set(p.call_id, { name: p.name, input, args })
      add(person.tools, p.name)
    } else if (['function_call_output', 'custom_tool_call_output'].includes(p.type)) {
      const call = calls.get(p.call_id)
      if (!call) continue
      const output = content(p.output)
      if (call.name === 'spawn_agent' && output.trimStart().startsWith('{')) {
        const receipt = JSON.parse(output)
        if (receipt.task_name) launches.set(receipt.task_name, {
          clean: call.args?.fork_turns === 'none', ...handoff(call.args?.message ?? '', files),
        })
      }
      noteTool(person, call, output, at, files)
    } else if (p.type === 'agent_message' && p.author && p.recipient) {
      const body = content(p.content)
      const message = body.split(/Payload:\s*/).slice(1).join(' ').trim()
      if (body.startsWith('Message Type: NEW_TASK\n') && p.recipient === person.role
          && p.author === person.role.slice(0, person.role.lastIndexOf('/')) && message) {
        Object.assign(person, handoff(message, files))
      }
      person.messages.push({ from: p.author, to: p.recipient, at,
        text: reviewer(p.author) || reviewer(p.recipient) ? excerpt(message) : '' })
    } else if (p.type === 'message' && p.phase === 'final_answer' && p.role === 'assistant') {
      if (person.role === 'root') person.finalAt = at
      else recordVerdict(person, content(p.content), at)
    }
  }
}

const threadsSql = `
 WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT child_thread_id FROM thread_spawn_edges JOIN tree ON parent_thread_id=tree.id)
 SELECT tree.id, agent_path, model, model_provider, reasoning_effort, rollout_path
 FROM tree LEFT JOIN threads ON tree.id=threads.id ORDER BY created_at_ms, tree.id`
type Thread = {id: string; agent_path: string | null; model: string | null; model_provider: string | null;
  reasoning_effort: string | null; rollout_path: string | null}
type Options = { database?: string; ratesFile?: string }

function observeCodex(directory: string, meta: Json, trace: Json[], options: Options, result: Collection, files: Source[]) {
  const { evidence, accounting } = result
  const rootId = trace[0]?.thread_id
  if (trace[0]?.type !== 'thread.started' || !rootId) throw Error('Missing Codex root thread')
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  const database = new DatabaseSync(options.database ?? join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'state_5.sqlite'), { readOnly: true })
  let threads: Thread[]
  try { threads = database.prepare(threadsSql).all(rootId) as Thread[] } finally { database.close() }
  const ids = new Set(threads.map(t => t.id))
  const launches = new Map<string, Launch>()
  const seen = new Set<string>()
  const provider = meta.provider ?? 'openai'
  const cards: Record<string, PriceCard> = options.ratesFile ? readJson(options.ratesFile) : prices
  const card = cards[provider]
  accounting.price_basis = card?.basis ?? null
  const completed = trace.at(-1)?.type === 'turn.completed'
  for (const thread of threads) {
    const role = thread.id === rootId ? 'root' : thread.agent_path
    if (!role || !thread.rollout_path) throw Error('Missing linked Codex session')
    const events = jsonLines(thread.rollout_path)
    const contexts = events.filter(e => e.type === 'turn_context').map(e => e.payload)
    const multipleModels = contexts.some(c => c.model && c.model !== thread.model)
    const multipleEfforts = contexts.some(c => c.effort && c.effort !== thread.reasoning_effort)
    const person = actor(role, multipleModels ? null : thread.model, thread.model_provider, multipleEfforts ? null : thread.reasoning_effort)
    const row: RoleCost = { role, actual_model: person.model, actual_provider: person.provider, effort: person.effort, usd: null }
    evidence.actors.push(person)
    accounting.roles.push(row)
    inspectRollout(person, events, files, launches)
    try {
      const models = new Map(contexts.map(c => [c.turn_id, c.model]))
      const receipts = events.filter(e => e.type === 'token_usage_record' && e.payload.thread_id === thread.id).map(e => e.payload)
      const usage = measuredUsage(rootId, thread.model, receipts as Parameters<typeof measuredUsage>[2], models, seen)
      if (thread.id === rootId && completed) {
        const counters = trace.at(-1)!.usage
        if (!counters || !Object.keys(counters).length || Object.keys(counters).some(k => counters[k] !== usage[k])) {
          throw Error('Root counters do not match the CLI trace')
        }
      }
      Object.assign(row, { responses: receipts.length, uncached_input: usage.input_tokens - usage.cached_input_tokens,
        cached_input: usage.cached_input_tokens, output: usage.output_tokens })
      const rates = card?.rates?.[thread.model ?? '']
      if (!rates || !card.basis || thread.model_provider !== provider) throw Error('Missing applicable provider/model rates')
      row.usd = rolePrice(usage, rates)
      accounting.rates_usd_per_million[thread.model!] = rates
    } catch (error) { accounting.accounting_error ??= reason(error) }
  }
  for (const [role, launch] of launches) {
    const child = evidence.actors.find(a => a.role === role)
    if (!child) throw Error('A launched child is missing from the session database')
    Object.assign(child, launch, { assignment: launch.assignment ?? child.assignment })
  }
  for (const event of trace) {
    if (event.item?.receiver_thread_ids?.some((id: string) => !ids.has(id))) throw Error('A traced child is missing from the session database')
  }
  evidence.complete = completed && files.length > 0 && evidence.actors.every(a => a.finalAt !== null)
  if (!completed) accounting.accounting_error ??= 'Missing final Codex usage record'
  if (!accounting.accounting_error && accounting.roles.length) accounting.cost_usd = sumUsd(accounting.roles.map(r => r.usd!))
}

function reason(error: unknown): string {
  return error instanceof Error ? excerpt(error.message) : 'Unreadable session'
}

function observeClaude(trace: Json[], result: Collection, files: Source[]) {
  const { accounting, evidence } = result
  evidence.clock = 'stream-order'
  // The requested endpoint can represent a proxy. The stream exposes model IDs, not the provider identity.
  const root = actor('root', null, null, null)
  evidence.actors.push(root)
  const delegates = new Map<string, Actor>()
  const calls = new Map<string, { call: Call; owner: Actor }>()
  const models = new Map<Actor, Set<string>>()
  const pending = new Set<Actor>()
  let lastResult: Json | undefined
  let rootAnswer: string | null = null
  let partial = false
  for (const [i, event] of trace.entries()) {
    // A stream position supplies ordering within this run even on clients without wall times.
    const at = String(i).padStart(10, '0')
    const person = event.parent_tool_use_id ? delegates.get(event.parent_tool_use_id) : root
    if (!person) { partial = true; continue }
    if (event.type === 'assistant') {
      const { model, content: blocks } = event.message
      if (model && model !== '<synthetic>') {
        if (!models.has(person)) models.set(person, new Set())
        models.get(person)!.add(model)
      }
      for (const block of blocks ?? []) {
        if (block.type === 'text') {
          if (person === root) { root.finalAt = at; rootAnswer = block.text }
          else recordVerdict(person, block.text, at)
        }
        if (block.type !== 'tool_use') continue
        add(person.tools, block.name)
        const args = block.input ?? {}
        calls.set(block.id, { call: { name: block.name, input: JSON.stringify(args), args }, owner: person })
        if (['Agent', 'Task'].includes(block.name)) {
          const label = excerpt(args.description || args.subagent_type || 'agent').slice(0, 70)
          const child = actor('/root/' + label + '-' + delegates.size, null, null, null)
          Object.assign(child, handoff(args.prompt ?? '', files))
          delegates.set(block.id, child)
          evidence.actors.push(child)
          pending.add(child)
        }
      }
    } else if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block.type !== 'tool_result') continue
        const original = calls.get(block.tool_use_id)
        if (!original || block.is_error) continue
        const text = content(block.content)
        noteTool(original.owner, original.call, text, at, files)
        const child = delegates.get(block.tool_use_id)
        if (child) {
          pending.delete(child)
          original.owner.messages.push({ from: child.role, to: original.owner === root ? '/root' : original.owner.role,
            at, text: reviewer(child.role) ? excerpt(text) : '' })
        }
      }
    } else if (event.type === 'result') lastResult = event
  }
  if (!lastResult) throw Error('Missing final Claude result')
  for (const person of evidence.actors) {
    const observed = models.get(person)
    person.model = observed?.size === 1 ? [...observed][0] : null
    accounting.roles.push({ role: person.role, actual_model: person.model, effort: person.effort,
      actual_provider: person.provider, usd: null })
  }
  if (rootAnswer?.trim() !== lastResult.result?.trim()) root.finalAt = null
  evidence.complete = files.length > 0 && !partial && !pending.size && !!root.finalAt && lastResult.subtype === 'success' && !lastResult.is_error
  const perModel = lastResult.modelUsage ?? {}
  accounting.reported_model_usage = perModel
  accounting.price_basis = 'Claude Code client-reported team total'
  const known = Object.keys(perModel).length > 0
    && Object.values(perModel).every((row: any) => ['list', 'managed'].includes(row?.costBasis))
    && [...models.values()].every(ids => [...ids].every(id => Object.hasOwn(perModel, id)))
  const total = lastResult.total_cost_usd
  if (!partial && known && typeof total === 'number' && Number.isFinite(total) && total >= 0) accounting.cost_usd = String(total)
  else accounting.accounting_error = 'Missing complete client-reported prices or team usage'
}

export function collectEvidence(directory: string, options: Options = {}): Collection {
  const result: Collection = {
    evidence: { complete: false, actors: [], clock: 'utc' },
    accounting: { roles: [], cost_usd: null, price_basis: null, accounting_error: null, rates_usd_per_million: {} },
  }
  try {
    const meta = readJson(join(directory, 'run.json'))
    const trace = jsonLines(join(directory, 'trace.jsonl'))
    const files = sources(directory)
    if ((meta.client_kind ?? 'codex') === 'codex') observeCodex(directory, meta, trace, options, result, files)
    else if (meta.client_kind === 'claude') observeClaude(trace, result, files)
    else throw Error('No evidence adapter for ' + meta.client_kind)
  } catch (error) {
    result.evidence.error = reason(error)
    result.accounting.accounting_error = reason(error)
    result.accounting.cost_usd = null
  }
  return result
}
