# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.shahmirsultan-learn-mcp.workers.dev/mcp

**Defence video:** https://www.loom.com/share/df280f6b647b438dbb7e67e461f9c7de

The step 3 notes server, now behind OAuth sign-in. Better Auth runs inside the same Worker as the authorization server, with Cloudflare D1 (`learn-mcp-step-04-auth`) as its database. Claude and ChatGPT sign users in when they add the connector. Clients introduce themselves with a Client ID Metadata Document (CIMD), and Dynamic Client Registration (DCR) stays on only as a fallback for clients that don't support CIMD. Every user gets their own company through Better Auth's organization plugin, with an `admin` or `member` role. It has its own KV namespace (`learn-mcp-step-04-notes`), so steps 1 to 3 keep running unchanged.

## How a request is scoped to a user and company

- When a user connects, they pick a company on `/select-company`, and the server checks they are a member. The company is stored in the signed access token as `org_id`.
- `/mcp` requires a valid token. Without one it returns `401` with a `WWW-Authenticate` header pointing to the protected resource metadata, so the client knows where to sign in.
- On every request the server reads the user (`sub`) and company (`org_id`) from the verified token and looks up the user's current role in D1's `member` table. A removed user is refused on their next call. No tool ever takes a company or user ID as input.
- Every note's KV key starts with `org:<orgId>:user:<userId>:note:`, and listing only reads that prefix. Another user's note ID returns "not found".
- `list_company_members` is admin-only. A member gets a clear `403 Forbidden` tool error.

Tests: `test/isolation.test.ts` and `test/mcp-auth.test.ts`.

## Security review

- Rate limits use Cloudflare's `cf-connecting-ip` header instead of `X-Forwarded-For`, which a caller could fake to skip them.
- Sign-up is limited to 2 per minute per IP (my change, down from 5), and DCR registration to 10 per minute.
- The Worker refuses to start auth if `BETTER_AUTH_SECRET` is missing or shorter than 32 characters.
- Our CIMD fetcher refuses redirects (301, 302, 303, 307, 308) and lets 304 Not Modified through. Each case has a test in `test/cimd-fetch.test.ts`.
- Accepted risks: access tokens can't be revoked before their 1-hour expiry (the role check on every request limits this), sign-up has no email verification, and DCR is open but rate limited.

## Reflection

- What I learned:I learned about Cloudflare database. I learned about Better Auth and the implementation of login and signup flow on connectors.

- What was hard, and how I got past it: Understanding the whole combination of using Better Auth and Cloudflare, and implementing login and signup, was a little hard, but I continuously, slowly tried to progress and ask Claude and GPT questions. I asked them to explain to me in a beginner-friendly way. Then I understood how they work and read all the notes and docs of these, so that makes it easier after time. 

- What I will learn next on my own: I will try to learn complex SSO login on my own.
