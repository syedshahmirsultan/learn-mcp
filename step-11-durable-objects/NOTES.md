# Step 11 notes

**Live MCP server**: https://learn-mcp-step-11.shahmirsultan-learn-mcp.workers.dev/mcp

## Known issue: ChatGPT does not finish connecting

Step 11 works in Claude. In ChatGPT, connecting ends with "We couldn't confirm the connection. Check the app in Settings before trying again." (`chatgpt.png`, and `chatgpt1.png` on the Stockroom Step 11 page). Asking ChatGPT who I am doesn't identify me either. ChatGPT connected to my step 10 server without this problem.

**What the server log shows** (2026-12-11, UTC):

- I sign in and choose my company, and ChatGPT gets its access token. This worked 13 times.
- ChatGPT then calls `server/discover` and `tools/list`, and the server answers both with 200.
- Nothing follows. No `tools/call` from ChatGPT reached the server, so `whoami` never ran. That is why ChatGPT can't identify me.

**The likely reason:** the failure is inside ChatGPT, after it reads the tool list. The server gets no error, and when ChatGPT connected to step 10 it sent the same requests and also got a 200 for each. The exact cause is not confirmed.

- One possible cause is ChatGPT's "OIDC enabled" setting: [Semilattice's guide](https://docs.semilattice.ai/mcp/connect) reports the same error for its own server and says to untick it. It may not explain this case, because ChatGPT asked for the same sign-in permissions in step 10, where it connected.
- Another is something in the new tool list that ChatGPT doesn't accept. Step 11 adds four tools, for 22 in all. I have no evidence for this yet.

## Known limit: dedicated databases are not served live

Cloudflare's free plan allows 10 Hyperdrive configs per account. Steps 6 to 10 use 9, and they stay live while they are graded, so step 11 has one config, for the shared database.

- Companies on the shared tier work as usual.
- A company routed to a dedicated database gets a 503 error ("Your company's data is unavailable right now"). It is never served from the shared tables.
- The code still supports dedicated databases, and the test suite runs against one.
- To serve one live: create the `learn-mcp-step-11-enterprise-1` Hyperdrive config and add the `HYPERDRIVE_ENTERPRISE_1` binding to `cloudflare.config.ts`.

## Reflection

> I learned about durable objects, how to get like paid and like learn the importance of which things you should have on the server. Like you should have your skills logic and like your connectors business logic on server, not inside skills and stuff like why it's like important to have those important things on server so your users can't read them because skills are accessible to them so they can read easily. And the hard part, like honestly, I couldn't find anything hard. Everything was easy to understand. And in future, I will like build connectors with using payment methods. So, I will use these principles there.
