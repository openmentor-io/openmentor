import filters from '@/config/filters'
import { fixedAmount, isFree } from '@/lib/price'
import type { MentorListItem } from '@/types'

/**
 * Price buckets an MCP client may filter by. The ids are ASCII so a model can
 * type them; each maps onto the catalog's own bucket label so the predicate is
 * the one the homepage filter runs (filters.byPrice, D87).
 */
export const PRICE_BUCKETS = {
  free: 'Free',
  up_to_50: '≤$50',
  '50_to_100': '$50–100',
  '100_to_200': '$100–200',
  '200_plus': '$200+',
  negotiable: 'Negotiable',
} as const

export type PriceBucketId = keyof typeof PRICE_BUCKETS

export const EXPERIENCE_LEVELS = ['2-5', '5-10', '10+'] as const
export type ExperienceLevelId = (typeof EXPERIENCE_LEVELS)[number]

export interface MentorSearchCriteria {
  query?: string
  tags?: string[]
  category?: string
  experience?: ExperienceLevelId[]
  price?: PriceBucketId
  maxPriceUsd?: number
}

export interface MentorSearchResult<T> {
  mentors: T[]
  total: number
}

type Searchable = Pick<
  MentorListItem,
  'name' | 'job' | 'workplace' | 'competencies' | 'tags' | 'experience' | 'price'
>

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Matches at the start of a word, so "go" finds "Go, Kubernetes" but not
 * "algorithms" — the catalog's plain substring search is tuned for a human
 * typing, while a model sends short skill names where a mid-word hit is noise.
 */
function startsWord(haystack: string, needle: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}`, 'u').test(haystack)
}

/**
 * Comma separates terms (as in the catalog search box). Within a term, the
 * whole phrase or every one of its words must match — "react native" should
 * not need the two words adjacent in a mentor's free-text skills.
 */
export function parseQuery(query: string | undefined): string[][] {
  if (!query) return []
  return query
    .toLowerCase()
    .split(',')
    .map((term) => term.trim())
    .filter((term) => term.length >= 2)
    .map((term) => [term, ...term.split(/\s+/).filter((w) => w.length >= 2 && w !== term)])
}

function termMatches(haystack: string, term: string[]): boolean {
  const [phrase, ...words] = term
  if (startsWord(haystack, phrase)) return true
  return words.length > 0 && words.every((word) => startsWord(haystack, word))
}

function haystackOf(mentor: Searchable): string {
  return [mentor.name, mentor.job, mentor.workplace, mentor.competencies, mentor.tags.join(' ')]
    .join(' ')
    .toLowerCase()
}

function matchesMaxPrice(price: string, maxPriceUsd: number): boolean {
  if (isFree(price)) return true
  const amount = fixedAmount(price)
  return amount !== null && amount <= maxPriceUsd
}

/**
 * Filters and ranks the catalog. Structured filters are hard constraints;
 * query terms rank (more matched terms first) and at least one must match, so
 * a model that over-specifies still gets the closest mentors instead of none.
 * Ties keep catalog order, which is the order the homepage shows.
 */
export function searchMentors<T extends Searchable>(
  catalog: readonly T[],
  criteria: MentorSearchCriteria,
  limit: number,
): MentorSearchResult<T> {
  const terms = parseQuery(criteria.query)
  const categoryTags = criteria.category
    ? (filters.categories.find((c) => c.label === criteria.category)?.tags ?? [])
    : null
  const pricePredicate = criteria.price ? filters.byPrice[PRICE_BUCKETS[criteria.price]] : null

  const scored: { mentor: T; score: number; index: number }[] = []

  catalog.forEach((mentor, index) => {
    if (criteria.tags?.length && !criteria.tags.every((tag) => mentor.tags.includes(tag))) return
    if (categoryTags && !mentor.tags.some((tag) => categoryTags.includes(tag))) return
    if (
      criteria.experience?.length &&
      !criteria.experience.includes(mentor.experience as ExperienceLevelId)
    )
      return
    if (pricePredicate && !pricePredicate(mentor.price)) return
    if (criteria.maxPriceUsd !== undefined && !matchesMaxPrice(mentor.price, criteria.maxPriceUsd))
      return

    let score = 0
    if (terms.length) {
      const haystack = haystackOf(mentor)
      score = terms.filter((term) => termMatches(haystack, term)).length
      if (score === 0) return
    }
    scored.push({ mentor, score, index })
  })

  scored.sort((a, b) => b.score - a.score || a.index - b.index)

  return { mentors: scored.slice(0, limit).map((s) => s.mentor), total: scored.length }
}
