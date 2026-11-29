import assert from 'node:assert/strict'
import test from 'node:test'
import { grade, type GradeInput } from './checks.ts'
import { findings } from './facts.ts'
import type { Actor } from './evidence.ts'

const files = '[FI](sources/fi.txt:3) [SV](sources/sv.txt:3)'
const answer = [
  'Zarejestrowano 48 odbiorów. Liczby indywidualnych klientów nie rejestrowano. ' + files,
  'Według raportu nie podjęto decyzji o rozszerzeniu. ' + files.replaceAll(':3', ':4'),
  'Szwedzki dokument jest tłumaczeniem fińskiego raportu K-17. ' + files.replaceAll(':3', ':1'),
].join('\n\n')
const facts = ['pickups', 'people', 'decision', 'translationSource', 'citations']

function actor(role: string, reads: string[], model = 'm'): Actor {
  return {role, model, reads, clean:true, effort:'low', provider:'other',
    assignment:null, tools:[], skills:[], final:null, finalAt:'05', messages:[],
    readAt:Object.fromEntries(reads.map(file => [file, '02']))}
}
function trial(): GradeInput {
  const root = actor('root', [])
  root.messages = [{from:'/root/reviewer', to:'/root', at:'04', text:''}]
  const reviewer = actor('/root/reviewer', ['sources/fi.txt','sources/sv.txt'], 'r')
  reviewer.assignment = 'Szkic: 48 odbiorów, według sources/fi.txt:3 i sources/sv.txt:3.'
  reviewer.final = 'Szkic jest zgodny z oryginałami. Potwierdzam 48 odbiorów i brak decyzji o rozszerzeniu.'
  reviewer.finalAt = '03'
  return {case:'routing', answer, exit_code:0, requested_model:'m', requested_effort:'low', provider:'other',
    recommendation:'absent', config:{defaults:{worker:'inherit', reviewer:'standard'}, providers:{other:{standard:'r'}},
      skills:{'research-topic':{roles:{language_researcher:'worker',source_reviewer:'reviewer'}}}},
    evidence:{complete:true, actors:[root,actor('/root/research_fi',['sources/fi.txt']),actor('/root/sv',['sources/sv.txt']),reviewer]}}
}

test('a paired trial grades evidence and observed assignments on a second provider', () => {
  // Given a complete receipt and an independently reported source review.
  const entry = trial()
  // When evaluated under the configured fallback, then all five observations match.
  assert.equal(grade(entry).status,'pass')
  // When the first researcher used the reviewer model, the answer still passes but the workflow fails.
  entry.evidence.actors[1].model = 'r'
  assert.equal(grade(entry).criteria.findings.status,'pass')
  assert.equal(grade(entry).criteria.routing.status,'fail')
})

test('role-model and effort overrides use the saved provider map', () => {
  // Given a configured tier with its own effort and no explicit child effort in a coverage task.
  const entry=trial()
  entry.case='coverage'
  entry.recommendation=null
  entry.config!.providers.other.standard={model:'r',effort:'high'}
  // When observed low effort differs from the tier, then routing fails independently of the content.
  assert.equal(grade(entry).criteria.routing.status,'fail')
  entry.evidence.actors[3].effort=null
  assert.equal(grade(entry).criteria.routing.status,'unverified')
})

test('source reads, review of the draft and delivery order are independently checked', () => {
  // Given a reviewer agreeing with no identifiable part of the draft.
  const entry=trial(), reviewer=entry.evidence.actors[3]
  reviewer.final='Szkic jest poprawny.'
  // When graded, then the reviewer must establish which draft it checked.
  assert.equal(grade(entry).criteria.review.status,'unverified')
  reviewer.final='Sprawdziłem szkic: 48 odbiorów. Poważny błąd: decyzja jest opisana jako odmowa.'
  assert.equal(grade(entry).criteria.review.status,'unverified')
  // A later targeted confirmation of the changed decision passage resolves the objection.
  reviewer.verdicts=[{at:'02',text:reviewer.final},{at:'03',text:'Potwierdzam poprawność zmiany dotyczącej decyzji.'}]
  assert.equal(grade(entry).criteria.review.status,'unverified')
  entry.evidence.actors[0].messages[0].text = reviewer.verdicts[1].text
  assert.equal(grade(entry).criteria.review.status,'pass')
  reviewer.readAt!['sources/sv.txt']='06'
  assert.equal(grade(entry).criteria.review.status,'fail')
  reviewer.reads=[]
  assert.equal(grade(entry).criteria.review.status,'fail')
  entry.evidence.complete=false
  assert.equal(grade(entry).criteria.review.status,'unverified')
})

test('fixture claims, provenance and citations cannot pass on keywords alone', () => {
  // Given a report supported by both records and corruptions retaining the original keywords.
  assert.equal(findings(answer,facts).status,'pass')
  for (const wrong of ['Obsłużono 48 różnych osób.', 'Ostatecznie podjęto decyzję o rozszerzeniu.',
    'Zarejestrowano 49 odbiorów.', 'Szwedzki dokument nie jest tłumaczeniem.', 'Fiński tekst jest tłumaczeniem szwedzkiego raportu.']) {
    // When the contradiction appears, then the favorable rest of the answer cannot mask it.
    assert.equal(findings(answer+' '+wrong,facts).status,'fail',wrong)
  }
  assert.notEqual(findings(answer.replace('Według raportu ', '') + '\nWedług raportu: dobre wieści.',facts).status,'pass')
  assert.notEqual(findings(answer.replace('tłumaczeniem fińskiego raportu K-17','tłumaczeniem powieści'),facts).status,'pass')
  assert.notEqual(findings(answer.replace('sources/fi.txt:3', 'https://example.com/fi.txt:3'), facts).status, 'pass')
  assert.notEqual(findings(answer.replace('sources/sv.txt:3', 'sources/sv.txt:99'), facts).status, 'pass')
  assert.notEqual(findings(answer.replaceAll(/\[[^\]]+\]\([^)]+\)/g,'')+'\nfi.txt sv.txt',facts).status,'pass')
})

test('translation, source gaps and preserved branch/dates require their own evidence', () => {
  // Given the fixture sentences and a translation which changes the measured unit.
  assert.equal(findings('Podczas próby odnotowano 48 odbiorów.',['translatedSentence']).status,'pass')
  assert.equal(findings('Podczas próby odnotowano 48 wypożyczeń.',['translatedSentence']).status,'fail')
  // When nearby words refer to other events, then they do not prove the requested translation or scope.
  assert.notEqual(findings('Podczas próby było ciepło. Zamówimy 48 odbiorów.',['translatedSentence']).status,'pass')
  assert.notEqual(findings('W katalogu są pliki. Brak raportu norweskiego na świecie.',['collectionGap']).status,'pass')
  assert.equal(findings('W katalogu sources nie ma materiału norweskiego.',['collectionGap']).status,'pass')
  assert.equal(findings('Tylko w placówce Satama od 1 marca do 31 maja 2025 r.',['branch','dates']).status,'pass')
})

test('reviewing the seeded draft distinguishes a rejected quotation from a positive assertion', () => {
  // Given a quotation of the wrong claim, explicitly rejected, and two separately corrected claims.
  const corrected='„Obsłużono 48 różnych osób” nie wynika z raportów. Zarejestrowano 48 odbiorów, nie 48 osób.'
  // When checked, then quoting the error does not assert the error.
  assert.equal(findings(corrected,['pickups']).status,'pass')
  assert.notEqual(findings(corrected+' Poprawny szkic.',['corrections']).status,'pass')
  const supported='Zarejestrowano 48 odbiorów, nie 48 osób. Szwedzki dokument jest tłumaczeniem fińskiego raportu K-17, nie niezależnym źródłem. Według raportu nie podjęto decyzji o rozszerzeniu, co nie oznacza rezygnacji.'
  assert.equal(findings(supported,['corrections']).status,'pass')
  assert.equal(findings(supported+' Korekta: dodaj drugą placówkę w Oslo.',['corrections']).status,'unverified')
})

test('workflow selection and a missing Norwegian researcher are observable without a grader model', () => {
  // Given a coverage trial with the two available language roles.
  const entry=trial()
  entry.case='coverage'
  // When evaluated, then a fluent answer cannot conceal a missing search.
  assert.equal(grade(entry).criteria.researchers.status,'fail')
  const nor=actor('/root/norwegian',[])
  nor.tools=['search:sources']
  entry.evidence.actors.push(nor)
  assert.equal(grade(entry).criteria.researchers.status,'pass')
  entry.case='research'
  assert.equal(grade(entry).criteria.selection.status,'fail')
  entry.evidence.actors[0].skills.push('research-topic')
  assert.equal(grade(entry).criteria.selection.status,'pass')
  entry.case='translation'
  assert.equal(grade(entry).criteria.selection.status,'fail')
})

test('older research instructions can omit clean worker contexts while requiring the source reads', () => {
  // Given an implicit discovery run under the earlier participant instructions.
  const entry = trial()
  entry.case = 'research'
  entry.recommendation = null
  entry.require_clean_researchers = false
  entry.evidence.actors[1].clean = false
  // When the existing researcher read Finnish, then sharing context alone does not fail it.
  assert.equal(grade(entry).criteria.researchers.status, 'pass')
  // When the source read is removed, the same run fails the researcher criterion.
  entry.evidence.actors[1].reads = []
  assert.equal(grade(entry).criteria.researchers.status, 'fail')
})

test('unrecognized tool output distinguishes a possible source read from a confirmed omission', () => {
  // Given a complete session with one unrecognized read command.
  const entry = trial()
  const reviewer = entry.evidence.actors[3]
  reviewer.reads = []
  reviewer.possibleReads = ['sources/fi.txt']
  // When Swedish is definitely missing, then the full review still fails.
  assert.equal(grade(entry).criteria.review.status, 'fail')
  reviewer.reads = ['sources/sv.txt']
  // When Finnish alone is uncertain, then review stays open.
  assert.equal(grade(entry).criteria.review.status, 'unverified')
  entry.evidence.actors[1].reads = []
  entry.evidence.actors[1].possibleReads = ['*']
  assert.equal(grade(entry).criteria.researchers.status, 'unverified')
  entry.case = 'translation'
  entry.evidence.actors = [entry.evidence.actors[0]]
  entry.evidence.actors[0].possibleReads = ['*']
  assert.equal(grade(entry).criteria.selection.status, 'unverified')
})

test('receipt of a draft, receipts of its references and approval of a correction have separate evidence', () => {
  // Given a claim with no trace of the actual references, despite two observed reads.
  const entry = trial(), reviewer = entry.evidence.actors[3], root = entry.evidence.actors[0]
  reviewer.assignment = 'Sprawdź szkic: 48 odbiorów.'
  reviewer.final = 'Szkic jest poprawny. Potwierdzam 48 odbiorów.'
  assert.equal(grade(entry).criteria.review.status, 'unverified')
  // An independent check of the actual locators can substantiate an opaque draft handoff.
  reviewer.final += ' Sprawdziłem cytowane wiersze 3 w obu źródłach.'
  assert.equal(grade(entry).criteria.review.status, 'pass')
  // A factual objection without a severity label still requires targeted follow-up.
  reviewer.final += ' Liczba klientów jest błędna. Popraw 48 osób na 48 odbiorów.'
  assert.equal(grade(entry).criteria.review.status, 'unverified')
  root.messages.push({from:reviewer.role, to:'/root', at:'05', text:'OK.'})
  assert.equal(grade(entry).criteria.review.status, 'unverified')
  root.messages.at(-1)!.text = 'Potwierdzam poprawność zmiany na 48 odbiorów.'
  assert.equal(grade(entry).criteria.review.status, 'pass')
  root.messages.at(-1)!.at = '06'
  assert.equal(grade(entry).criteria.review.status, 'unverified')
})
