/*
 * What Mono and Erste share about loading operations: the first day worth
 * keeping, and a look at what other devices have loaded before the bank is asked.
 */

const SINCE_KEY = 'nalogi-ops-since-v1'
/** the first load reaches back to the start of this many months before the current one */
const MONTHS_BACK = 2
let remembered: string | null = null

function save(date: string) {
  remembered = date
  try {
    localStorage.setItem(SINCE_KEY, date)
  } catch {
    /* storage unavailable: worked out again at the next start */
  }
  return date
}

/** The first day ("YYYY-MM-DD") whose operations the app keeps.  Chosen once, so later months add up. */
export function historySince(): string {
  if (remembered) return remembered
  try {
    remembered = localStorage.getItem(SINCE_KEY)
  } catch {
    /* storage unavailable */
  }
  const now = new Date()
  return remembered ?? save(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - MONTHS_BACK, 1)).toISOString().slice(0, 10))
}

/** Another device keeps operations from an earlier day: so does this one. */
export function extendSince(date: string) {
  if (date < historySince()) save(date)
}

let lookup: () => Promise<void> = async () => {}
export const setLookup = (f: () => Promise<void>) => {
  lookup = f
}
/** Takes the operations other devices have already loaded, so the bank is asked only for the rest.  Never fails. */
export const takeShared = () => lookup().catch(() => {})
