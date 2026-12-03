import { parseQuery, searchMentors } from '@/server/mcp/search'

type Row = Parameters<typeof searchMentors>[0][number] & { slug: string }

function mentor(slug: string, overrides: Partial<Row> = {}): Row {
  return {
    slug,
    name: slug,
    job: 'Engineer',
    workplace: 'Acme',
    competencies: '',
    tags: [],
    experience: '5-10',
    price: '$50',
    ...overrides,
  }
}

const slugs = (rows: { slug: string }[]): string[] => rows.map((r) => r.slug)

describe('parseQuery', () => {
  it('splits on commas and keeps each phrase with its words', () => {
    expect(parseQuery('System Design, go ,x')).toEqual([
      ['system design', 'system', 'design'],
      ['go'],
    ])
  })

  it('returns no terms for an empty query', () => {
    expect(parseQuery(undefined)).toEqual([])
    expect(parseQuery('  ')).toEqual([])
  })
})

describe('searchMentors', () => {
  const catalog = [
    mentor('algo', { competencies: 'Algorithms, interviews' }),
    mentor('gopher', { competencies: 'Go, Kubernetes, gRPC', price: '$120' }),
    mentor('both', { competencies: 'Golang and Kubernetes', job: 'Staff Engineer', price: 'Free' }),
    mentor('rn', { competencies: 'React and also some Native modules', price: 'Negotiable' }),
    mentor('tagged', { tags: ['Backend', 'System Design'], experience: '10+', price: '$300' }),
  ]

  it('matches at word starts, so "go" does not hit "algorithms"', () => {
    expect(slugs(searchMentors(catalog, { query: 'go' }, 10).mentors)).toEqual(['gopher', 'both'])
  })

  it('ranks mentors matching more terms first, keeping catalog order on ties', () => {
    const result = searchMentors(catalog, { query: 'kubernetes, staff' }, 10)
    expect(slugs(result.mentors)).toEqual(['both', 'gopher'])
    expect(result.total).toBe(2)
  })

  it('matches a multi-word term when all its words appear apart', () => {
    expect(slugs(searchMentors(catalog, { query: 'react native' }, 10).mentors)).toEqual(['rn'])
  })

  it('searches topic tags too', () => {
    expect(slugs(searchMentors(catalog, { query: 'system design' }, 10).mentors)).toEqual([
      'tagged',
    ])
  })

  it('applies tags, category and experience as hard filters', () => {
    expect(
      slugs(searchMentors(catalog, { tags: ['Backend', 'System Design'] }, 10).mentors),
    ).toEqual(['tagged'])
    expect(slugs(searchMentors(catalog, { tags: ['Backend', 'Frontend'] }, 10).mentors)).toEqual([])
    expect(slugs(searchMentors(catalog, { category: 'Engineering' }, 10).mentors)).toEqual([
      'tagged',
    ])
    expect(slugs(searchMentors(catalog, { experience: ['10+'] }, 10).mentors)).toEqual(['tagged'])
  })

  it('uses the catalog price buckets', () => {
    expect(slugs(searchMentors(catalog, { price: 'free' }, 10).mentors)).toEqual(['both'])
    expect(slugs(searchMentors(catalog, { price: 'up_to_50' }, 10).mentors)).toEqual([
      'algo',
      'both',
    ])
    expect(slugs(searchMentors(catalog, { price: 'negotiable' }, 10).mentors)).toEqual(['rn'])
    expect(slugs(searchMentors(catalog, { price: '200_plus' }, 10).mentors)).toEqual(['tagged'])
  })

  it('max price keeps free mentors and drops negotiable ones', () => {
    expect(slugs(searchMentors(catalog, { maxPriceUsd: 120 }, 10).mentors)).toEqual([
      'algo',
      'gopher',
      'both',
    ])
    expect(slugs(searchMentors(catalog, { maxPriceUsd: 0 }, 10).mentors)).toEqual(['both'])
  })

  it('limits results but reports the full match count', () => {
    const result = searchMentors(catalog, {}, 2)
    expect(slugs(result.mentors)).toEqual(['algo', 'gopher'])
    expect(result.total).toBe(5)
  })

  it('treats regex metacharacters in a query literally', () => {
    expect(() => searchMentors(catalog, { query: 'c++, (go' }, 10)).not.toThrow()
  })
})
