import sanitizeHtml from 'sanitize-html'
import constants from '@/config/constants'
import { imageLoader, updatedAtToVersion } from '@/lib/image-loader'
import { getAllMentors, getOneMentorBySlug } from '@/server/mentors-data'
import type { MentorBase, MentorListItem } from '@/types'

/**
 * The public fields an MCP client sees for one mentor. An explicit projection,
 * never a spread: the catalog payload also carries `calendarUrl`, `status`,
 * `sortOrder` and internal ids, and a chat transcript is a place that data
 * must not leak to.
 */
export interface McpMentorCard {
  slug: string
  name: string
  job: string
  workplace: string
  experience_years: string
  price: string
  tags: string[]
  sessions_count: number
  is_new: boolean
  photo_url: string
  profile_url: string
  request_url: string
  skills: string
}

export interface McpMentorProfile extends McpMentorCard {
  about: string
  description: string
  accepting_requests: boolean
}

const SKILLS_CARD_CHARS = 280
const PROFILE_TEXT_CHARS = 4000

/** Absolute site origin with a trailing slash. */
export function siteBase(): string {
  return constants.BASE_URL ?? 'https://openmentor.io/'
}

export function profileUrl(slug: string): string {
  return `${siteBase()}mentor/${encodeURIComponent(slug)}`
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max - 1).trimEnd() + '…'
}

/** Mentor-written HTML to plain text: the model and the widget both want text. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return ''
  const withBreaks = html.replace(/<\/(p|li|h[1-6])>|<br\s*\/?>/gi, '\n')
  return (
    sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} })
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      // Last, so an escaped "&amp;lt;" decodes once to "&lt;", not to "<".
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n\n')
      .trim()
  )
}

export function toCard(mentor: MentorListItem | MentorBase): McpMentorCard {
  const url = profileUrl(mentor.slug)
  return {
    slug: mentor.slug,
    name: mentor.name,
    job: mentor.job,
    workplace: mentor.workplace,
    experience_years: mentor.experience,
    price: mentor.price,
    tags: mentor.tags,
    sessions_count: mentor.sessionsCount ?? 0,
    is_new: mentor.isNew,
    // Keyed by the immutable mentor UUID, as on the site; may 404 for a
    // migrated profile with no photo, and the widget falls back to initials.
    photo_url: imageLoader({
      src: mentor.mentorId,
      quality: 'large',
      version: updatedAtToVersion(mentor.updatedAt),
    }),
    profile_url: url,
    request_url: `${url}/contact`,
    skills: truncate(htmlToText(mentor.competencies), SKILLS_CARD_CHARS),
  }
}

export function toProfile(mentor: MentorBase): McpMentorProfile {
  return {
    ...toCard(mentor),
    skills: truncate(htmlToText(mentor.competencies), PROFILE_TEXT_CHARS),
    about: truncate(htmlToText(mentor.about), PROFILE_TEXT_CHARS),
    description: truncate(htmlToText(mentor.description), PROFILE_TEXT_CHARS),
    accepting_requests: mentor.isVisible,
  }
}

/** Origin the widget loads photos from, for its CSP `resourceDomains`. */
export function photoOrigin(): string | null {
  try {
    return new URL(imageLoader({ src: 'x' })).origin
  } catch {
    return null
  }
}

let cached: { at: number; mentors: MentorListItem[] } | null = null
let inflight: Promise<MentorListItem[]> | null = null

/**
 * The visible catalog, shared across MCP calls for CACHE_REFRESH_INTERVAL.
 * Every search filters the whole catalog in memory (as the homepage does), so
 * without this each tool call would pull every mentor from the Go API.
 */
export async function getCatalog(now: number = Date.now()): Promise<MentorListItem[]> {
  if (cached && now - cached.at < constants.CACHE_REFRESH_INTERVAL) return cached.mentors
  if (!inflight) {
    inflight = getAllMentors({ onlyVisible: true, drop_long_fields: true })
      .then((mentors) => {
        cached = { at: Date.now(), mentors }
        return mentors
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

export function resetCatalogCache(): void {
  cached = null
  inflight = null
}

export async function getMentorProfile(slug: string): Promise<McpMentorProfile | null> {
  const mentor = await getOneMentorBySlug(slug)
  return mentor ? toProfile(mentor) : null
}
