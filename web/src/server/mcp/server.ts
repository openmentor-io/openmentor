import { McpServer } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import filters from '@/config/filters'
import { ALL_TAGS } from '@/config/tags'
import logger from '@/lib/logger'
import { mcpToolCalls } from '@/lib/metrics'
import {
  getCatalog,
  getMentorProfile,
  photoOrigin,
  siteBase,
  toCard,
  type McpMentorCard,
} from './catalog'
import { EXPERIENCE_LEVELS, PRICE_BUCKETS, searchMentors, type PriceBucketId } from './search'
import { MCP_APP_MIME_TYPE, WIDGET_URI, widgetHtml } from './widget'

export const MCP_SERVER_NAME = 'openmentor'
export const MCP_SERVER_VERSION = '1.0.0'

const DEFAULT_LIMIT = 6
const MAX_LIMIT = 20

const SERVER_INSTRUCTIONS =
  'OpenMentor is a free, open-source directory of volunteer and paid mentors in tech ' +
  '(engineering, AI/data, infrastructure, product, design, leadership and career growth). ' +
  'Use search_mentors to find mentors by skills, topics, experience and price, and ' +
  'get_mentor_profile for one mentor in detail. These tools are read-only: a session is ' +
  'requested on the OpenMentor website through the request_url each mentor carries, so ' +
  'give the user that link rather than offering to contact the mentor yourself.'

type ToolName = 'search_mentors' | 'get_mentor_profile' | 'list_mentor_topics'
type Outcome = 'success' | 'not_found' | 'error'

function record(tool: ToolName, outcome: Outcome, extra: Record<string, unknown> = {}): void {
  mcpToolCalls.inc({ tool, outcome })
  // No query text, slug or result names: tool arguments are user-written chat
  // content, and mentor names are PII (AGENTS.md, Logging).
  logger.info('MCP tool call', { tool, outcome, ...extra })
}

function unavailable(tool: ToolName, error: unknown): CallToolResult {
  record(tool, 'error', { error: error instanceof Error ? error.name : 'unknown' })
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text:
          'The OpenMentor mentor catalog could not be reached just now. ' +
          'This is a temporary server-side problem; try the same call again in a minute.',
      },
    ],
  }
}

function cardLine(m: McpMentorCard): string {
  const parts = [
    `${m.name} — ${[m.job, m.workplace].filter(Boolean).join(' at ')}`,
    `price: ${m.price}`,
    `experience: ${m.experience_years} years`,
    m.sessions_count > 0 ? `${m.sessions_count} sessions` : null,
    m.tags.length ? `topics: ${m.tags.join(', ')}` : null,
    `username: ${m.slug}`,
    `profile: ${m.profile_url}`,
    `request a session: ${m.request_url}`,
  ]
  return '- ' + parts.filter(Boolean).join('; ')
}

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  // A bounded first-party catalog, not the open web (OpenAI plugin guidelines).
  openWorldHint: false,
} as const

const uiMeta = { ui: { resourceUri: WIDGET_URI } }

const tagEnum = z.enum(ALL_TAGS as [string, ...string[]])
const categoryEnum = z.enum(filters.categories.map((c) => c.label) as [string, ...string[]])
const priceEnum = z.enum(Object.keys(PRICE_BUCKETS) as [PriceBucketId, ...PriceBucketId[]])

const mentorCardSchema = z.object({
  slug: z.string(),
  name: z.string(),
  job: z.string(),
  workplace: z.string(),
  experience_years: z.string(),
  price: z.string(),
  tags: z.array(z.string()),
  sessions_count: z.number(),
  is_new: z.boolean(),
  photo_url: z.string(),
  profile_url: z.string(),
  request_url: z.string(),
  skills: z.string(),
})

export function createOpenMentorMcpServer(): McpServer {
  const site = siteBase()
  const server = new McpServer(
    {
      name: MCP_SERVER_NAME,
      title: 'OpenMentor',
      version: MCP_SERVER_VERSION,
      websiteUrl: site,
      icons: [64, 512].map((size) => ({
        src: `${site}brand/logo/png/icon-app/icon-app-${size}.png`,
        mimeType: 'image/png',
        sizes: [`${size}x${size}`],
      })),
    },
    {
      instructions: SERVER_INSTRUCTIONS,
      cacheHints: {
        'tools/list': { ttlMs: 60 * 60 * 1000, cacheScope: 'public' },
        'resources/list': { ttlMs: 60 * 60 * 1000, cacheScope: 'public' },
      },
    },
  )

  server.registerTool(
    'search_mentors',
    {
      title: 'Search mentors',
      description:
        'Search the OpenMentor catalog of tech mentors. Combine free-text keywords with ' +
        'structured filters; every filter is optional. Returns mentor cards with name, role, ' +
        'company, price per session, experience, topics, and links to the public profile and ' +
        'to the page where the user can request a session.',
      inputSchema: z.object({
        query: z
          .string()
          .max(200)
          .optional()
          .describe(
            'Skills or keywords, comma-separated, e.g. "kubernetes, golang, system design". ' +
              'Matched against name, role, company, skills and topics; mentors matching more ' +
              'terms rank first.',
          ),
        tags: z
          .array(tagEnum)
          .max(5)
          .optional()
          .describe('Only mentors having ALL of these topics. See list_mentor_topics.'),
        category: categoryEnum
          .optional()
          .describe('Only mentors with at least one topic in this group.'),
        experience: z
          .array(z.enum(EXPERIENCE_LEVELS))
          .optional()
          .describe('Mentor years of experience: any of "2-5", "5-10", "10+".'),
        price: priceEnum
          .optional()
          .describe(
            'Price bucket per session: free, up_to_50 (includes free), 50_to_100, 100_to_200, ' +
              '200_plus, negotiable.',
          ),
        max_price_usd: z
          .number()
          .int()
          .min(0)
          .max(1000)
          .optional()
          .describe(
            'Only mentors whose fixed price per session is at most this many US dollars ' +
              '(free mentors included, "negotiable" excluded).',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`How many mentors to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`),
      }),
      outputSchema: z.object({
        mentors: z.array(mentorCardSchema),
        total: z.number(),
        catalog_url: z.string(),
      }),
      annotations: { title: 'Search mentors', ...readOnly },
      _meta: uiMeta,
    },
    async (args) => {
      let catalog
      try {
        catalog = await getCatalog()
      } catch (error) {
        return unavailable('search_mentors', error)
      }
      const limit = args.limit ?? DEFAULT_LIMIT
      const result = searchMentors(
        catalog,
        {
          query: args.query,
          tags: args.tags,
          category: args.category,
          experience: args.experience,
          price: args.price,
          maxPriceUsd: args.max_price_usd,
        },
        limit,
      )
      const mentors = result.mentors.map(toCard)
      const structured = {
        mentors,
        total: result.total,
        catalog_url: siteBase(),
      }
      record('search_mentors', 'success', {
        result_count: mentors.length,
        total: result.total,
        has_query: Boolean(args.query),
        filter_count:
          (args.tags?.length ?? 0) +
          (args.category ? 1 : 0) +
          (args.experience?.length ?? 0) +
          (args.price ? 1 : 0) +
          (args.max_price_usd !== undefined ? 1 : 0),
      })

      const text = mentors.length
        ? `Found ${result.total} matching mentor${result.total === 1 ? '' : 's'}` +
          (result.total > mentors.length ? `, showing the top ${mentors.length}` : '') +
          ':\n' +
          mentors.map(cardLine).join('\n') +
          '\n\nTo request a session the user opens the mentor’s "request a session" link ' +
          'and fills in the short form on OpenMentor.'
        : 'No mentors match these criteria. Try fewer filters or broader keywords; ' +
          'list_mentor_topics shows the available topics.'

      return { content: [{ type: 'text', text }], structuredContent: structured }
    },
  )

  server.registerTool(
    'get_mentor_profile',
    {
      title: 'Get mentor profile',
      description:
        'Get one OpenMentor mentor’s full public profile by username (the `slug` from ' +
        'search_mentors, or the last part of an openmentor.io/mentor/<username> link): bio, ' +
        'what they help with, skills, price, experience, and the link to request a session.',
      inputSchema: z.object({
        slug: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[A-Za-z0-9._-]+$/, 'A username contains only letters, digits, ".", "_" and "-".')
          .describe('The mentor username, e.g. "jane-doe".'),
      }),
      outputSchema: z.object({
        mentor: mentorCardSchema.extend({
          about: z.string(),
          description: z.string(),
          accepting_requests: z.boolean(),
        }),
      }),
      annotations: { title: 'Get mentor profile', ...readOnly },
      _meta: uiMeta,
    },
    async ({ slug }) => {
      let mentor
      try {
        mentor = await getMentorProfile(slug)
      } catch (error) {
        return unavailable('get_mentor_profile', error)
      }
      if (!mentor) {
        record('get_mentor_profile', 'not_found')
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text:
                `No active mentor has the username "${slug}". Usernames can change; ` +
                'use search_mentors to find the mentor again.',
            },
          ],
        }
      }
      record('get_mentor_profile', 'success')

      const text = [
        cardLine(mentor),
        mentor.accepting_requests ? '' : 'This mentor has paused new requests for now.',
        mentor.about ? `About:\n${mentor.about}` : '',
        mentor.description ? `How they help:\n${mentor.description}` : '',
        mentor.skills ? `Skills:\n${mentor.skills}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')

      return { content: [{ type: 'text', text }], structuredContent: { mentor } }
    },
  )

  server.registerTool(
    'list_mentor_topics',
    {
      title: 'List mentor topics',
      description:
        'List the topic tags, topic groups, price buckets and experience levels that ' +
        'search_mentors accepts as filters.',
      inputSchema: z.object({}),
      annotations: { title: 'List mentor topics', ...readOnly },
    },
    async () => {
      record('list_mentor_topics', 'success')
      const payload = {
        categories: filters.categories.map((c) => ({ label: c.label, tags: c.tags })),
        price_buckets: Object.keys(PRICE_BUCKETS),
        experience_levels: EXPERIENCE_LEVELS,
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      }
    },
  )

  const cdn = photoOrigin()
  server.registerResource(
    'mentor-cards',
    WIDGET_URI,
    {
      title: 'OpenMentor mentor cards',
      description: 'Interactive mentor cards with links to each profile and request form.',
      mimeType: MCP_APP_MIME_TYPE,
      cacheHint: { ttlMs: 60 * 60 * 1000, cacheScope: 'public' },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: MCP_APP_MIME_TYPE,
          text: widgetHtml(siteBase()),
          _meta: {
            ui: {
              csp: { resourceDomains: cdn ? [cdn] : [], connectDomains: [] },
              prefersBorder: false,
            },
            // ChatGPT's submission form requires a widget origin. Claude derives
            // its own sandbox origin when `ui.domain` is unset, so leave that out.
            'openai/widgetDomain': new URL(siteBase()).origin,
          },
        },
      ],
    }),
  )

  return server
}
