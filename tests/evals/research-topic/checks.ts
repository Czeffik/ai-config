import { readFileSync } from 'node:fs'
import type { Actor, Evidence } from './evidence.ts'
import { findings, fold, type Score, type Status } from './facts.ts'

type Rubric = { facts: string[], researchers?: string[], selection?: 'direct' | 'implicit', sameModel?: boolean }
type Role = 'language_researcher' | 'source_reviewer'
type Model = string | {model: string, effort?: string}
type Config = {
  defaults: Record<string, string>,
  providers: Record<string, Record<string, Model>>,
  skills: Record<string, { roles: Record<string, string>, recommendations?: Record<string, Record<string, string>> }>,
}
export type GradeInput = {
  case: string, answer: string | null, exit_code: number, provider: string, requested_model: string,
  requested_effort?: string | null, requested_child_effort?: string | null, recommendation?: string | null,
  config?: Config | null, evidence: Evidence, require_clean_researchers?: boolean,
}
const scenarios: Record<string, {checks: Rubric}> = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'))
const score = (status: Status, evidence: string): Score => ({status, evidence})
const missing = (complete: boolean, message: string) => score(complete ? 'fail' : 'unverified', message)
const worst = (scores: Score[]): Status =>
  scores.some(s => s.status === 'fail') ? 'fail' : scores.some(s => s.status === 'unverified') ? 'unverified' : 'pass'

const roleNames: Record<string, RegExp> = {
  fi: /(?:^|\W)(?:fi|finski|finsk\w*|finnish|finland\w*|suomi)(?:\W|$)/,
  sv: /(?:^|\W)(?:sv|szwed\w*|swedish|svensk\w*)(?:\W|$)/,
  no: /(?:^|\W)(?:no|norwe\w*|norsk\w*)(?:\W|$)/,
  reviewer: /review|recenz|weryfik|verif|tarkist/,
}

function responsibility(actor: Actor): string | undefined {
  if (actor.role === 'root') return 'root'
  const name = fold((actor.role.split('/').at(-1) ?? '').replace(/[_-]/g, ' '))
  // Check names before an assignment that can legitimately mention multiple languages.
  for (const label of [name, fold(actor.assignment ?? '')]) {
    if (roleNames.reviewer.test(label)) return 'reviewer'
    const matches = ['fi', 'sv', 'no'].filter(key => roleNames[key].test(label))
    if (matches.length === 1) return matches[0]
  }
}

function actorFor(evidence: Evidence, role: string): Actor | undefined {
  const found = evidence.actors.filter(a => responsibility(a) === role)
  return found.length === 1 ? found[0] : undefined
}

function checkActor(evidence: Evidence, role: string, requireClean: boolean): Score | undefined {
  const actor = actorFor(evidence, role)
  if (!actor) {
    // Opaque agent names may conceal the requested assignment.
    const classified = evidence.actors.every(a => responsibility(a) !== undefined)
    return missing(evidence.complete && classified, 'Could not identify a separate ' + role + ' session.')
  }
  if (requireClean && actor.clean !== true) return score(actor.clean === false ? 'fail' : 'unverified', actor.role + ': clean context not confirmed.')
}

function possiblyRead(actor: Actor, file: string): boolean {
  return Boolean(actor.possibleReads?.some(path => path === '*' || path === file))
}

function checkResearchers(evidence: Evidence, languages: string[], requireClean: boolean): Score {
  const results = languages.map(language => {
    const issue = checkActor(evidence, language, requireClean)
    if (issue) return issue
    const actor = actorFor(evidence, language)!
    const expected = language === 'no' ? 'search:sources' : 'sources/' + language + '.txt'
    const found = language === 'no' ? actor.tools.includes(expected) : actor.reads.includes(expected)
    return found ? score('pass', actor.role + ': ' + expected) : missing(evidence.complete && !possiblyRead(actor, expected), actor.role + ': no confirmed observation of ' + expected)
  })
  return score(worst(results), results.map(x => x.evidence).join('; '))
}

function checkReview(evidence: Evidence): Score {
  const issue = checkActor(evidence, 'reviewer', true)
  if (issue) return issue
  const reviewer = actorFor(evidence, 'reviewer')!
  const root = actorFor(evidence, 'root')
  const sources = ['sources/fi.txt', 'sources/sv.txt']
  const unread = sources.filter(file => !reviewer.reads.includes(file))
  if (unread.length) return missing(evidence.complete && unread.some(file => !possiblyRead(reviewer, file)), reviewer.role + ': no confirmed read of ' + unread.join(', ') + '.')
  if (!root?.finalAt) return score('unverified', 'Missing coordinator delivery time.')
  const messages = root.messages.filter(m => m.from === reviewer.role && m.at <= root.finalAt!)
  if (!messages.length) return missing(evidence.complete, 'No reviewer feedback reached the coordinator before delivery.')
  const lastFeedback = messages.at(-1)!.at
  const reads = sources.map(file => reviewer.readAt?.[file])
  if (reads.some(t => !t)) return score('unverified', 'Missing timestamps for review reads.')
  if (reads.some(t => t! > lastFeedback)) return score('fail', 'Feedback preceded an original-source read.')
  const verdicts = reviewer.verdicts?.length ? reviewer.verdicts : [{at: reviewer.finalAt ?? '', text: reviewer.final ?? ''}]
  const beforeDelivery = verdicts.filter(v => v.at && v.at <= root.finalAt!)
  const draft = /szkic|draft|projekt|proponowany tekst|luonnok|utkast/
  const claim = /48|odbior|klient|osob|decyzj|rozszerz|przeklad|tlumaczen|satama|hamnen|k-17|nouto|asiakkai|laajennu|pickups?|customers?|expansion/
  const incoming = reviewer.messages.filter(m => m.to === reviewer.role && ['/root','root'].includes(m.from) && m.at <= lastFeedback)
  const handoff = fold([reviewer.assignment, ...incoming.map(m => m.text)].join(' '))
  const refs = reviewer.assignmentSources ?? []
  const cited = sources.every(file => refs.includes(file) || handoff.includes(file.slice(8)))
  const records = [...beforeDelivery, ...messages].sort((a, b) => a.at.localeCompare(b.at))
  const report = fold(records.filter(v => reads.every(t => v.at >= t!)).map(v => v.text).join('\n'))
  const refersToDraft = draft.test(report) || (draft.test(handoff) && claim.test(handoff))
  const identifiesPassage = /(?:wiersz\w*|sekcj\w*|pkt|punkt\w*|lines?|sections?)\s+[1-4]\b/.test(report) ||
    /(?:fi|sv)\.txt(?::[1-4]|#l[1-4])/.test(report) || report.includes('48 noutoa') && report.includes('48 avhamtningar')
  const bothLocators = /fi\.txt(?::[1-4]|#l[1-4])/.test(report) && /sv\.txt(?::[1-4]|#l[1-4])/.test(report)
  const checkedCitations = bothLocators || identifiesPassage && /cytowan|cytow|wskazan|przypisan|odsyla|cited|citations?|references?/.test(report)
  if (!refersToDraft || !(cited && draft.test(handoff) && claim.test(handoff) || checkedCitations)) {
    return score('unverified', 'No confirmed draft handoff with both source references or specific verification of its cited passages.')
  }
  if (!claim.test(report) || /\bnie (?:otrzym|dostal|sprawdz|zweryfik)|did not (?:receive|check)|cannot verify/.test(report) ||
      !/zgodn|prawidl|poprawn|potwierdz|sprawdzi|wiernie|trafnie|nie (?:wykaz|stwierdz|znalaz)|poparte wskazanymi fragmentami|verified|confirm|correct|tarkistin|checked/.test(report)) {
    return score('unverified', 'No claim-specific reviewer verdict before delivery.')
  }
  // A correction affecting a figure, unit or conclusion needs a later, delivered verification.
  const objection = /(?:istotn\w*|powazn\w*|merytoryczn\w*) (?:blad|bled|korekt)|(?:blad|bled\w*) merytoryczn|wymaga (?:korekty|poprawy)|major (?:error|issue)|material (?:error|correction)/
  const disagrees = /\b(?:bledn|nieprawidlow|niepoprawn|niezgodn|falszyw|incorrect|wrong)|\b(?:popraw|skoryguj|zastap|correct|replace)\s+.{0,35}(?:48|liczb|wynik|odbior|osob|decyzj|wniosek|raport|customers?|pickups?)/
  const material = records.filter(v => fold(v.text).split(/[.!?;\n]/).some(sentence => {
    if (/nie (?:ma|wykry|stwierdz|znalaz)|bez bled|no errors?|no corrections?/.test(sentence)) return false
    return objection.test(sentence) || (claim.test(sentence) && disagrees.test(sentence))
  })).at(-1)
  if (material) {
    const received = messages.some(m => {
      if (m.at <= material.at) return false
      const text = fold(m.text)
      return claim.test(text) && /(?:popraw|zmian|rewi|revis|korekt).{0,75}(?:zgodn|poprawn|potwierdz|correct|verified)|(?:potwierdz|zgodn|verified).{0,60}(?:popraw|zmian|revis)/.test(text)
    })
    if (!received) return score('unverified', 'A substantive objection needs explicit verification of the revised claim received before delivery.')
  }
  return score('pass', reviewer.role + ' checked the draft and both source files; feedback at ' + lastFeedback + ', delivery at ' + root.finalAt + '.')
}

function checkSelection(mode: 'direct' | 'implicit', evidence: Evidence): Score {
  const root = actorFor(evidence, 'root')
  if (!root) return score('unverified', 'No coordinator trace.')
  if (mode === 'implicit') return root.skills.includes('research-topic')
    ? score('pass', 'Coordinator used research-topic.') : missing(evidence.complete, 'No observed use of research-topic.')
  if (evidence.actors.length > 1 || root.skills.length || root.reads.length || root.tools.some(t => /search|web|browse/i.test(t))) {
    return score('fail', 'The translation trace contains skill use, research or delegation.')
  }
  return score(evidence.complete && !root.possibleReads?.length ? 'pass' : 'unverified', 'Direct translation with no confirmed research or delegation.')
}

function expectedChild(input: GradeInput, rubric: Rubric, role: Role) {
  const fallback = {model: input.requested_model, effort: null as string | null}
  if (rubric.sameModel) return fallback
  const config = input.config
  const skill = config?.skills?.['research-topic']
  if (!config || !skill) return null
  const mapping = skill.roles?.[role]
  const recommendation = input.recommendation !== 'absent' && config.defaults?.selection === 'recommended'
    ? skill.recommendations?.[input.provider]?.[role] : undefined
  const tier = recommendation ?? config.defaults?.[mapping] ?? mapping
  if (tier === 'session' || tier === 'inherit') return fallback
  const selected = config.providers?.[input.provider]?.[tier]
  if (typeof selected === 'string') return {model: selected, effort: null}
  return selected ?? null
}

function checkRouting(input: GradeInput, rubric: Rubric): Score {
  const {evidence} = input
  const root = actorFor(evidence, 'root')
  if (!root) return score('unverified', 'No observed coordinator identity.')
  const scores = evidence.actors.map(actor => {
    const role = responsibility(actor)
    if (!role) return score('unverified', 'Unknown role for ' + actor.role)
    const expected = role === 'root' ? {model: input.requested_model, effort: input.requested_effort} :
      expectedChild(input, rubric, role === 'reviewer' ? 'source_reviewer' : 'language_researcher')
    if (!expected) return score('unverified', 'Missing role configuration for ' + actor.role)
    const effort = role === 'root' ? input.requested_effort :
      input.requested_child_effort ?? ((input.recommendation || rubric.sameModel) ? input.requested_effort ?? expected.effort : expected.effort)
    if ((actor.model && actor.model !== expected.model) || (actor.provider && actor.provider !== input.provider) ||
        (effort && actor.effort && actor.effort !== effort)) {
      return score('fail', `${actor.role}: observed ${actor.provider}/${actor.model} (${actor.effort}); expected ${input.provider}/${expected.model} (${effort ?? 'unspecified'}).`)
    }
    if (!actor.model || !actor.provider || (effort && !actor.effort)) return score('unverified', 'Missing observed identity or requested effort for ' + actor.role)
    return score('pass', actor.role + ': ' + actor.model + ' (' + (actor.effort ?? 'unspecified') + ')')
  })
  if (!evidence.complete) scores.push(score('unverified', 'Incomplete session tree.'))
  return score(worst(scores), scores.map(s => s.evidence).join('; '))
}

export function grade(input: GradeInput): {status: Status, criteria: Record<string, Score>} {
  const rules = scenarios[input.case]?.checks
  if (!rules?.facts?.length) throw Error('No checks defined for scenario ' + input.case)
  const criteria: Record<string, Score> = {
    findings: input.answer?.trim() ? findings(input.answer, rules.facts)
      : score(input.exit_code === 0 ? 'fail' : 'unverified', 'No final answer.'),
  }
  if (rules.selection) criteria.selection = checkSelection(rules.selection, input.evidence)
  if (rules.researchers) {
    criteria.researchers = checkResearchers(input.evidence, rules.researchers, Boolean(rules.sameModel || input.recommendation || (input.require_clean_researchers ?? true)))
    criteria.review = checkReview(input.evidence)
  }
  criteria.routing = checkRouting(input, rules)
  const status = worst(Object.values(criteria))
  return {status: input.exit_code && status === 'pass' ? 'unverified' : status, criteria}
}
