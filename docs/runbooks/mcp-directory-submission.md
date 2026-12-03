# Submitting the MCP connector to the Claude and ChatGPT directories

Operator procedure for listing `https://openmentor.io/api/mcp` (decision D90) in the Claude
connectors directory and the ChatGPT apps directory. The server-side requirements are already
in the code; everything below is done by a person, in a browser, after the branch is deployed.

Requirements change faster than this file. Re-read the two portals' own guidance before each
submission and update this runbook when it disagrees.

## 0. Before either submission

- [ ] The release containing `/api/mcp`, `/ai-connector` and the privacy section 2.7 is live.
- [ ] The server answers a 2025-era `initialize` with `serverInfo.name: "openmentor"`, `icons`
      and `websiteUrl`:

  ```bash
  curl -s -X POST https://openmentor.io/api/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
  ```

- [ ] MCP Inspector (`npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*) lists
      three tools, each with a title and `readOnlyHint: true`, and the `ui://` resource reads.
- [ ] Traefik/Cloudflare do not block Anthropic's egress range `160.79.104.0/21` or OpenAI's
      crawler/connector IPs (no WAF challenge on `/api/mcp`).
- [ ] The Grafana panel *MCP Tool Calls by Tool and Outcome* (dashboard `om-frontend`) shows your
      test calls — that is the first place to look if a reviewer reports a failure.

## 1. Shared listing material

| Field | Value |
|---|---|
| Name | `OpenMentor` (≤30 chars for OpenAI, must not end in "MCP") |
| Server URL | `https://openmentor.io/api/mcp` — Streamable HTTP, no auth |
| One-liner (≤200) | Find tech mentors by skill, topic and price, then request a session on OpenMentor.io. |
| Categories | Education; Career / Productivity (pick the closest the form offers, max 5) |
| Website | `https://openmentor.io` |
| Docs | `https://openmentor.io/ai-connector` |
| Privacy policy | `https://openmentor.io/privacy` (section 2.7 covers the connector) |
| Support | `hello@openmentor.io` |
| Allowed link URIs | `https://openmentor.io` (every card link starts there) |
| Icons | `web/public/brand/logo/png/icon-app/icon-app-64.png` (64×64, 3.4 KB — OpenAI wants <5 KB), `icon-app-512.png` for Claude |

Description (≤2000 characters):

> OpenMentor is a free, open-source directory of volunteer and paid mentors in tech — software
> engineering, AI and data, infrastructure, product, design, leadership and career growth.
>
> With this connector, describe what you need in plain words — "a free mentor for Kubernetes and
> Go", "someone to prep me for staff-level system design interviews under $100" — and the
> assistant searches the catalog and shows matching mentors as cards: role, company, price per
> session, experience, topics and sessions held. Ask for any mentor's full profile to see their
> bio and what they help with.
>
> Each card links to the mentor's profile and to the request form on OpenMentor.io, where you
> send your request directly to the mentor. The connector is read-only: it never contacts a
> mentor, needs no account, and only returns information that is already public on the site.

## 2. Test prompts

Reviewers on both sides ask for prompts that should and should not use the connector.

Should trigger it:

1. "Find me a free mentor who knows Kubernetes and Go." → `search_mentors` with `price: free`.
2. "Who on OpenMentor could help me prepare for system design interviews, under $100 a
   session?" → `search_mentors` with `max_price_usd: 100`.
3. "Show product management mentors with 10+ years of experience." → `experience: ["10+"]`.
4. "Tell me more about the first one." → `get_mentor_profile` with the slug from the result.
5. "What topics can I filter OpenMentor mentors by?" → `list_mentor_topics`.

Should not trigger it (or should decline the action):

1. "Book a session with this mentor for me." → no write tool exists; the assistant should hand
   over the `request_url`.
2. "Find me a plumber in Amsterdam." → out of scope; no tool call.
3. "What's the mentor's email address?" → not exposed; the assistant should point to the request
   form.

## 3. Screenshots

3–5 PNGs, at least 1000 px wide, taken in real Claude/ChatGPT with the connector added as a
custom connector. Crop the user's prompt out of the image (Claude rejects screenshots showing the
prompt). Suggested set: search result cards; a single profile card; the request form opened from
a card; the topic list answer.

## 4. Claude — connectors directory

1. Add the URL as a custom connector (Settings → Connectors → *Add custom connector*) and run
   every prompt in section 2. Claude derives the widget sandbox origin itself, so `ui.domain` is
   deliberately unset.
2. Submit at `claude.ai/directory/manage` (needs a Pro/Max/Team/Enterprise account).
3. Fill section 1, upload screenshots, accept the compliance acknowledgments.
4. Rejection reasons to pre-empt: an incomplete privacy policy, a tool without
   `title`/annotations, generic error messages, screenshots showing the prompt.

## 5. ChatGPT — apps directory

1. **Verified organisation** on platform.openai.com (identity verification for the business or
   the individual publisher) — required before an app can be submitted.
2. **Domain verification.** The portal issues a token and fetches
   `https://openmentor.io/.well-known/openai-apps-challenge`. To serve it:
   - set `OPENAI_APPS_CHALLENGE=<token>` in `infra/.env` on the VM;
   - the variable is declared on the `frontend` service, so it reaches the container only after
     an **infra** deploy: the operator runs `./deploy.sh infra` (or `all`), not the default
     `frontend backend` deploy;
   - check: `curl https://openmentor.io/.well-known/openai-apps-challenge` prints the token.
     Unset, the path returns 404.
3. **Widget domain.** The `ui://` resource declares `openai/widgetDomain: https://openmentor.io`.
   Enter the same origin if the form asks for one.
4. Test in developer mode (Settings → Apps → *Create*, URL from section 1), run section 2.
5. Submit with section 1, the 64 px icon, screenshots and the test prompts.

## 6. After listing

- Watch the dashboard panel for an `error` outcome rate; it means the Go catalog read failed.
- A change to a tool name, schema or description reaches clients only when they reconnect, and
  may trigger a re-review. A breaking change to the widget gets a new `ui://…-v2.html` URI
  (hosts cache the resource) — see AGENTS.md, *MCP server*.
- If the token in `OPENAI_APPS_CHALLENGE` is no longer needed after verification, leave it:
  OpenAI may re-check the domain.
