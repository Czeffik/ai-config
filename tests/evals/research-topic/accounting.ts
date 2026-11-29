// Standard short-context API prices from the 2026-11-29 benchmark, in USD per million tokens.
export type Rates = { uncached_input: string | number; cached_input: string | number; output: string | number }
export type PriceCard = { basis: string; rates: Record<string, Rates> }
export const prices: Record<string, PriceCard> = {
  openai: {
    basis: 'OpenAI Standard short-context API equivalent, 2026-11-29',
    rates: Object.fromEntries(Object.entries({
      'gpt-6.2-astra': ['8', '0.40', '40'], 'gpt-6.2-sol': ['2', '0.10', '10'],
      'gpt-6-astra': ['10', '1', '50'], 'gpt-6.1-terra': ['1', '0.05', '5'],
      'gpt-6-luna': ['0.10', '0.01', '0.50'],
    }).map(([model, [uncached_input, cached_input, output]]) => [model, { uncached_input, cached_input, output }])),
  },
}

export type Usage = Record<string, number>
export type RoleCost = {
  role: string; actual_model: string | null; effort: string | null; actual_provider: string | null
  responses?: number; uncached_input?: number; cached_input?: number; output?: number; usd: string | null
}
export type Accounting = {
  cost_usd: string | null; roles: RoleCost[]; accounting_error: string | null
  price_basis: string | null; rates_usd_per_million: Record<string, Rates>; reported_model_usage?: unknown
}

// Align decimal places before summation so the report exactly reconciles to its per-role receipts.
function decimalSum(terms: { amount: number | string; multiplier: number }[], divisorPlaces = 0): string {
  let sum = 0n
  let places = 0
  for (const { amount, multiplier } of terms) {
    const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(amount))
    if (!match || !Number.isSafeInteger(multiplier) || multiplier < 0) throw Error('Invalid non-negative amount')
    const fraction = match[2] ?? ''
    const scale = fraction.length - Number(match[3] ?? 0)
    if (!Number.isSafeInteger(scale) || Math.abs(scale) > 100) throw Error('Unsupported price precision')
    const next = Math.max(places, scale)
    sum = sum * 10n ** BigInt(next - places) + BigInt(match[1] + fraction) * BigInt(multiplier) * 10n ** BigInt(next - scale)
    places = next
  }
  const digits = String(sum).padStart(places + divisorPlaces + 1, '0')
  const split = digits.length - places - divisorPlaces
  const decimals = digits.slice(split).replace(/0+$/, '')
  return digits.slice(0, split) + (decimals ? '.' + decimals : '')
}

export function sumUsd(amounts: string[]): string {
  return decimalSum(amounts.map(amount => ({ amount, multiplier: 1 })))
}

export function rolePrice(usage: Usage, rates: Rates): string {
  return decimalSum([
    { amount: rates.uncached_input, multiplier: usage.input_tokens - usage.cached_input_tokens },
    { amount: rates.cached_input, multiplier: usage.cached_input_tokens },
    { amount: rates.output, multiplier: usage.output_tokens },
  ], 6)
}

export function verifyRecordedCost(accounting: Accounting, client: string, provider: string): Accounting {
  if (client !== 'codex' || accounting.cost_usd == null) return accounting
  try {
    if (accounting.accounting_error || !accounting.roles.length || !accounting.price_basis) throw Error('Incomplete team')
    const amounts = accounting.roles.map(role => {
      const { uncached_input, cached_input, output } = role
      const rates = accounting.rates_usd_per_million[role.actual_model ?? '']
      if (!rates || role.actual_provider !== provider || role.usd == null ||
          uncached_input == null || cached_input == null || output == null) throw Error('Missing usage or rate')
      const expected = rolePrice({ input_tokens: uncached_input + cached_input, cached_input_tokens: cached_input,
        output_tokens: output }, rates)
      if (expected !== sumUsd([role.usd])) throw Error('Role cost mismatch for ' + role.role)
      return expected
    })
    if (sumUsd(amounts) !== sumUsd([accounting.cost_usd])) throw Error('Team cost mismatch')
    return accounting
  } catch (error) {
    return { ...accounting, cost_usd: null, accounting_error: 'Recorded price check: ' + (error as Error).message }
  }
}

type CounterRecord = {
  session_id: string; response_id: string; thread_id: string; turn_id: string; usage: Usage; thread_token_usage: Usage
}
export function measuredUsage(rootId: string, model: string | null, receipts: CounterRecord[], models: Map<string, string>, seen: Set<string>) {
  const totals: Usage = {}
  let last: Usage | undefined
  for (const receipt of receipts) {
    if (receipt.session_id !== rootId || !receipt.response_id || seen.has(receipt.response_id)) {
      throw Error('Unexpected session or duplicate response ID')
    }
    if (!model || models.get(receipt.turn_id) !== model) throw Error('Unverified per-response model')
    seen.add(receipt.response_id)
    const u = receipt.usage
    if (![u.input_tokens, u.cached_input_tokens, u.output_tokens, u.cache_write_input_tokens].every(Number.isSafeInteger)
        || u.cached_input_tokens < 0 || u.input_tokens < u.cached_input_tokens || u.input_tokens > 100_000
        || u.cache_write_input_tokens !== 0 || u.output_tokens < 0) throw Error('Unsupported token quantities')
    for (const [name, n] of Object.entries(u)) {
      if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid response counter')
      totals[name] = (totals[name] ?? 0) + n
    }
    last = receipt.thread_token_usage
  }
  if (!last || Object.keys(totals).length !== Object.keys(last).length ||
      Object.keys(totals).some(k => totals[k] !== last[k])) throw Error('Thread counters do not reconcile')
  return totals
}
