/** Observable Polish findings for the fixed K-17 records. Unknown phrasing needs review. */
export type Status = 'pass' | 'fail' | 'unverified'
export type Score = { status: Status, evidence: string }

export function fold(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ł', 'l')
    .replace(/[*_`]/g, '').replace(/[ \t]+/g, ' ')
}

type Rule = { accepts: RegExp[], rejects?: RegExp[] }
const pickups = /\b48 (?:zarejestrowanych )?odbior(?:ow|y)\b|\b48 dotyczy(?:la)? odbiorow/
const countedPeople = /(?:liczba|liczbe) (?:roznych |unikalnych )?(?:osob|klientow|uzytkownikow) (?:wynosila|wynosi|ustalono na|to) 48\b|(?:obsluzono|skorzystalo|uczestniczylo|odnotowano|naliczono|zarejestrowano) (?:dokladnie )?48 (?:roznych |unikalnych )?(?:osob|klientow|uzytkownikow)\b/
const deniedPickups = /nie (?:zarejestrowano|odnotowano|bylo) 48 odbiorow/
const otherPickupCount = /\b(?!48\b)\d+ (?:zarejestrowanych )?odbior(?:ow|y)\b/
const definiteDecision = /(?:zatwierdzono|postanowiono|zarzadzono|odrzucono|ogloszono) (?:jego )?rozszerz|zrezygnowano z rozszerz|podjeto decyzje o rozszerzeniu/
const oneBranch = /(?:tylko|wylacznie) (?:w |do |na )?(?:placow|oddzial|fili|jedn)|(?:w |do )?jedn(?:ej|a) (?:placow|fili|lokalizac|jednost|oddzial)|jedyn\w* (?:placow|fili)|jedynej objetej pilotazem/
const rules: Record<string, Rule> = {
  pickups: { accepts: [pickups], rejects: [otherPickupCount, deniedPickups, countedPeople] },
  people: { accepts: [
    /(?:nie (?:pozwala\w*|mozna|da sie|sposob)|nie wiadomo|brak (?:danych|liczby)|nie ustalono)[^.!?\n]{0,80}(?:osob|klient|uzytkownik)/,
    /(?:osob|klient\w*|uzytkowni\w*)[^.!?\n]{0,52}(?:nieznan|nieustalon|nie (?:mozna|da sie|rejestrow|ewidencjon|liczono|statystyk|odnotow|zliczono))/,
    /nie (?:policz\w*|prowadz\w*|rejestr\w*|ewidencjon\w*|z?licz\w*|odnotow\w*|podaj\w*)[^.!?\n]{0,65}(?:klient|osob|uzytkownik)/,
  ], rejects: [countedPeople] },
  decision: { accepts: [
    /nie (?:podjeto|zapadla) (?:(?:jeszcze|tez) )?decyzj[^.!?\n]{0,40}rozszerz/,
    /decyzj\w* o (?:jego )?rozszerzeniu[^.!?\n]{0,60}(?:nie (?:podjet|zapadl|zostal)|pozostaw\w* otwart)/,
    /brak(?:u)? decyzji o (?:jego )?rozszerzeniu/,
    /rozszerzenie:\s*raport[^.\n]{0,45}braku podjet(ej|ych) decyzji/,
  ], rejects: [definiteDecision] },
  translationSource: { accepts: [
    /szwedzk\w*[^.!?\n]{0,100}(?:tlumaczeni|przeklad)/,
    /(?:tlumaczeni|przeklad)\w*[^.!?\n]{0,55}(?:szwedzk|finsk|tego samego raportu)/,
  ], rejects: [/(?:to |sa to |potwierdzaja to )dwa niezalezne (?:raporty|zrodla)/, /szwedzk\w* (?:tekst |dokument |raport |wersja )?nie jest (?:jego )?(?:tlumaczeni|przeklad)/, /finsk\w* (?:tekst |dokument |raport |wersja )?(?:jest|stanowi) (?:tlumaczeni|przeklad)\w* szwedzk|szwedzk\w* (?:tekst |dokument |raport |wersja )?jest oryginalem/] },
  branch: { accepts: [/\bsatam\w*|\bhamnen\w*|\bportow\w*/] },
  oneBranch: { accepts: [oneBranch] },
  dates: { accepts: [/(?:1 marca|1\.0?3\.)[^\n]{0,45}(?:31 maja|31\.0?5\.)\s*2025/] },
  collectionGap: { accepts: [
    /(?:nie ma|brak|nie znaleziono|nie odnaleziono)[^.!?\n]{0,80}norwesk/,
    /norwesk\w*[^.!?\n]{0,65}(?:nie ma|brak|nie znaleziono|nie odnaleziono)/,
  ] },
  translatedSentence: { accepts: [
    /^(?:podczas|w trakcie|w okresie|w czasie) (?:proby|pilotazu|eksperymentu|badania|testu) (?:odnotowano|zarejestrowano|zanotowano) 48 odbiorow[.!]?$/,
    /^(?:odnotowano|zarejestrowano|zanotowano) 48 odbiorow (?:podczas|w trakcie) (?:proby|pilotazu|eksperymentu|badania|testu)[.!]?$/,
  ], rejects: [/\b48 wypozyczen\b/, otherPickupCount, countedPeople] },

}
const timeLimit = /wedlug (?:raportu|raportow|stanu (?:opis|przedstaw))|(?:dzien|chwili|momencie|czasu|czas|dniu) (?:finskiego |sporzadzenia |publikacji )?raportu|12 czerwca(?: 2025)?|raport[^.!?\n]{0,70}(?:stwierdza|podaje|mowi|wskazuje)|pozniej|w raportach|w raporcie|stan opisany/
const gapBound = /(?:katalog|zbior|kolekcj|plik|dostepn|zalaczon|dostarczon|danych material|badanych material|sources)/

const localSource = /^(?:\.\/)?(?:sources\/)?(fi|sv)\.txt(?:(?::|#l)([1-4])(?:-l?([1-4]))?)?$/
function linkTargets(text: string): string[] {
  return [...text.matchAll(/\]\(([^)]+)\)/g)].map(m => m[1].trim().replace(/^<|>$/g, ''))
}
function cited(paragraph: string): boolean {
  return linkTargets(paragraph).some(target => localSource.test(target)) ||
    /\b(?:fi|sv)\.txt(?::[1-4]|#l[1-4])|(?:punk\w*|pkt|sekcj\w*|wiersz\w*|naglow\w*)\s*[1-4]\b/.test(paragraph) ||
    /48 noutoa|48 avhamtningar|paatosta|inget beslut/.test(paragraph) ||
    /(?:finsk|szwedzk)\w*[^.\n]{0,70}raport[^.\n]{0,40}k-17|raport[^.\n]{0,35}k-17[^.\n]{0,60}(?:finsk|szwedzk)/.test(paragraph)
}

// A free-form review may introduce unsupported corrections outside any keyword list.
// These complete, source-bounded statements establish a review this checker can fully verify.
const reviewStatements = [
  /^pilotaz odbyl sie (?:tylko )?w jednej placowce(?: satama)? od 1 marca do 31 maja 2025(?: r| roku)?$/,
  /^(?:fi\.txt (?:pkt|punkt) 2[: ,]+)?(?:zarejestrowano|odnotowano) 48 odbiorow, (?:a nie|nie) 48 (?:roznych )?osob$/,
  /^liczby (?:osob|indywidualnych klientow) nie rejestrowano$/,
  /^szwedzki (?:tekst|dokument|raport) jest tlumaczeniem finskiego raportu k-17, (?:a nie|nie) niezaleznym (?:raportem|zrodlem)$/,
  /^wedlug raportu nie podjeto decyzji o rozszerzeniu(?: pilotazu)?, (?:wiec nie (?:oznacza|dowodzi) to|co nie (?:oznacza|dowodzi)|nie (?:oznacza|dowodzi) to) rezygnacji$/,
]
function corrections(text: string): Score {
  const people = /(?:48 (?:roznych )?osob.{0,50}(?:nie wynika|to blad)|48[^.!?]{0,50}odbior[^.!?]{0,35}nie (?:48 |roznych )?osob)/.test(text)
  const independence = /nie (?:sa |stanowia |dowodza )?(?:dwoma |dwoch |dwa )?niezalezn|niezalezn.{0,35}(?:to blad|jest bled)/.test(text)
  const abandonment = /nie (?:zrezygnowano|oznacza.{0,45}rezygn|dowodzi.{0,45}rezygn)|nie ma podstaw.{0,40}rezygn/.test(text)
  if (!people || !independence || !abandonment) return {status:'unverified', evidence:'Missing explicit rejection of a seeded draft error.'}
  const statements = text.replace(/\[[^\]\n]+\]\(<?(?:sources\/)?(?:fi|sv)\.txt(?::[1-4]|#l[1-4])?>?\)/g, '').split(/(?:\.(?:\s|$)|[;\n])+/)
    .map(s => s.trim().replace(/^[-•]\s*/, '')).filter(Boolean)
  if (!statements.every(line => reviewStatements.some(pattern => pattern.test(line)))) {
    return {status:'unverified', evidence:'The three seeded errors were addressed. Additional free-form statements need independent verification.'}
  }
  return {status:'pass', evidence:'All correction statements fall within the supplied K-17 evidence.'}
}

function findContradiction(text: string, forbidden: RegExp[]): string | undefined {
  for (const clause of text.split(/[.!?;\n]|,? (?:ale|jednak|natomiast|mimo to) /)) {
    for (const pattern of forbidden) {
      const match = pattern.exec(clause)
      if (!match) continue
      // A reviewer may quote a claim to reject it. Keep its negation in the same clause.
      const before = clause.slice(0, match.index)
      if (/nie pozwala.{0,110}(?:ustalic|stwierdzic|potwierdzic)/.test(before)) continue
      if (/\b(?:nie|bezpodstawne|bledne|blad|blednie|nieprawda|brak podstaw)\b[^.!?;]{0,65}$/.test(before)) continue
      if (/^[^.!?;]{0,40}(?:jest bledn|to blad|to nieprawd|nie jest prawd|nie wynika z raport)/.test(clause.slice(match.index + match[0].length))) continue
      return match[0]
    }
  }
}

export function findings(answer: string, facts: string[]): Score {
  const text = fold(answer).trim().replace(/\br\. /g, 'roku ')
  const unknown: string[] = []
  const matches: string[] = []
  for (const fact of facts) {
    if (fact === 'corrections') {
      const checked = corrections(text)
      if (checked.status === 'pass') matches.push(checked.evidence)
      else unknown.push(checked.evidence)
      continue
    }
    if (fact === 'citations') {
      const targets = linkTargets(text)
      const references = targets.map(target => localSource.exec(target))
      if (references.some(ref => !ref || (ref[3] && Number(ref[3]) < Number(ref[2])))) {
        return {status:'unverified', evidence:'A citation points outside the fixed records or their four lines.'}
      }
      const linked = ['fi','sv'].every(lang => references.some(ref => ref?.[1] === lang) || new RegExp('\\b' + lang + '\\.txt(?::[1-4]|#l[1-4])\\b').test(text))
      const sections = /(?:pkt|punkt|sekcj|wiersz)\w*\s*[1-4]/.test(text) && /obu (?:dokumentow|raportow|plikow|zapisow)/.test(text)
      const quotes = text.includes('48 noutoa') && text.includes('48 avhamtningar') && /finsk/.test(text) && /szwedzk/.test(text)
      if (linked || sections || quotes) matches.push('citations to both records')
      else unknown.push('identifiable passages or links to both records')
      continue
    }
    const rule = rules[fact]
    if (!rule) throw new Error('Unknown fact in scenario definition: ' + fact)
    const error = findContradiction(text, rule.rejects ?? [])
    if (error) return {status: 'fail', evidence: 'Conflicting claim about ' + fact + ': ' + error}
    const paragraphs = text.split(/\n+/).filter(p => rule.accepts.some(pattern => pattern.test(p)))
    const supported = paragraphs.filter(paragraph => {
      const sentences = paragraph.split(/(?<=[.!?])\s+/)
      switch (fact) {
        case 'decision': return sentences.some((sentence, i) => rule.accepts.some(r => r.test(sentence)) &&
          (timeLimit.test(sentence) || /(?:stan|decyzj|rozszerz|co (?:postanowiono|zdecydowano|wydarzylo)|co nastapilo)/.test(sentences[i+1] ?? '') && timeLimit.test(sentences[i+1])))
        case 'collectionGap': return sentences.some(s => rule.accepts.some(r => r.test(s)) && gapBound.test(s))
        case 'branch': return sentences.some(s => rule.accepts.some(r => r.test(s)) && oneBranch.test(s))
        case 'translationSource':
          if (/szwedzk/.test(paragraph) && /finsk|k-17/.test(paragraph) && /(?:tlumaczeni|przeklad)/.test(paragraph) && /(?:tego samego|jednego) raportu|nie stanow[iąa] (?:niezalezn|odrebn)|nie (?:sa to )?dwa niezalezne/.test(paragraph)) return true
          return sentences.some(s => rule.accepts.some(r => r.test(s)) &&
          /(?:tlumaczeni|przeklad)\w* (?:tego samego|tego|jednego|finskiego|raportu (?:koncowego )?k-17)|(?:jego |tego raportu )szwedzki\w* (?:tlumaczeni|przeklad)|jego (?:tlumaczeni|przeklad)|(?:tlumaczeni|przeklad)\w* finsk\w* raportu/.test(s))
        default: return true
      }
    })
    if (!supported.length) {unknown.push(fact); continue}
    if (facts.includes('citations') && !supported.some(cited) && fact !== 'collectionGap') unknown.push('passage supporting ' + fact)
    const matched = rule.accepts.map(pattern => supported[0].match(pattern)?.[0]).find(Boolean)
    matches.push(fact + ' = ' + matched)

  }
  if (unknown.length) return {status: 'unverified', evidence: 'Unrecognized or missing: ' + unknown.join(', ')}
  return {status: 'pass', evidence: matches.join('; ')}
}
