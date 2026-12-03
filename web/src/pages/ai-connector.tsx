import Head from 'next/head'
import Link from 'next/link'
import { Footer, MetaHeader, NavHeader, Section } from '@/components'
import { pageTitle } from '@/config/seo'

const SERVER_URL = 'https://openmentor.io/api/mcp'

const EXAMPLE_PROMPTS = [
  'Find me a free mentor who knows Kubernetes and Go.',
  'I want to prepare for staff-level system design interviews. Who on OpenMentor could help, under $100 a session?',
  'Show me product management mentors with 10+ years of experience.',
  'Tell me more about the second mentor and how I can request a session.',
]

export default function AiConnector(): JSX.Element {
  const title = pageTitle('AI connector for Claude and ChatGPT')

  return (
    <>
      <Head>
        <title>{title}</title>
      </Head>

      <MetaHeader
        customTitle="AI connector for Claude and ChatGPT"
        customDescription="Search OpenMentor's mentor catalog from Claude or ChatGPT and open a mentor's request form in one click."
      />

      <NavHeader />

      <Section className="border-b border-line bg-surface" id="header">
        <div className="mx-auto max-w-[720px] py-4 text-center sm:py-8">
          <p className="meta-mono my-0 text-ink-mute">OpenMentor.io · AI connector</p>
          <h1 className="my-0 mt-3 text-3xl sm:text-[40px]">Find a mentor from your AI assistant</h1>
          <p className="mb-0 mt-3 text-[15px] text-ink-soft">
            Search the catalog in Claude or ChatGPT, then request a session here
          </p>
        </div>
      </Section>

      <main>
        <Section className="bg-white py-12">
          <div className="prose mx-auto max-w-[720px] px-4 prose-headings:font-display prose-headings:font-extrabold prose-headings:uppercase prose-h2:text-xl prose-h2:tracking-[-0.01em] prose-hr:border-line">
            <h2>What it does</h2>

            <p>
              The OpenMentor connector lets Claude and ChatGPT search our public mentor catalog
              while you chat. Describe what you need — skills, topics, budget, seniority — and the
              assistant shows matching mentors as cards with their role, price and topics. Each
              card links to the mentor&rsquo;s profile and to the request form on OpenMentor.io.
            </p>

            <p>
              The connector is <strong>read-only</strong>. It can search and show profiles, but it
              cannot contact a mentor for you: you always send the request yourself, on this
              website. No account is needed.
            </p>

            <h2>Connector URL</h2>

            <pre>
              <code>{SERVER_URL}</code>
            </pre>

            <h2>Add it to Claude</h2>

            <ol>
              <li>
                Open <strong>Settings → Connectors</strong> in Claude (web or desktop).
              </li>
              <li>
                Find <strong>OpenMentor</strong> in the directory, or choose{' '}
                <strong>Add custom connector</strong> and paste the URL above.
              </li>
              <li>No sign-in is required. Enable the connector in a chat and ask away.</li>
            </ol>

            <h2>Add it to ChatGPT</h2>

            <ol>
              <li>
                Open <strong>Settings → Apps</strong> in ChatGPT.
              </li>
              <li>
                Find <strong>OpenMentor</strong> in the app directory. Until the listing is live,
                you can add the URL above as a custom app if your plan allows developer mode.
              </li>
              <li>Mention OpenMentor in a chat, or pick it from the apps menu.</li>
            </ol>

            <h2>What you can ask</h2>

            <ul>
              {EXAMPLE_PROMPTS.map((prompt) => (
                <li key={prompt}>&ldquo;{prompt}&rdquo;</li>
              ))}
            </ul>

            <p>The connector offers three tools:</p>

            <ul>
              <li>
                <strong>Search mentors</strong> — keywords plus optional filters for topic, topic
                group, experience and price.
              </li>
              <li>
                <strong>Get mentor profile</strong> — one mentor&rsquo;s full public profile.
              </li>
              <li>
                <strong>List mentor topics</strong> — the topics and filters search accepts.
              </li>
            </ul>

            <h2>Privacy</h2>

            <p>
              The connector only returns information already public on OpenMentor.io. We do not
              store or log what you search for. Your conversation itself is handled by Anthropic or
              OpenAI under their own policies. Details are in section 2.7 of our{' '}
              <Link href="/privacy">Privacy Policy</Link>.
            </p>

            <h2>Support</h2>

            <p>
              Something not working, or a mentor shown wrongly? Email{' '}
              <a href="mailto:hello@openmentor.io">hello@openmentor.io</a>. The connector is open
              source, like the rest of OpenMentor:{' '}
              <a href="https://github.com/openmentor-io/openmentor">github.com/openmentor-io</a>.
            </p>
          </div>
        </Section>
      </main>

      <Footer />
    </>
  )
}
