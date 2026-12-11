# Step 10 notes

**Live MCP server**: https://learn-mcp-step-10.shahmirsultan-learn-mcp.workers.dev/mcp

## What I built

Two skills served from the MCP server with the Skills over MCP extension (`io.modelcontextprotocol/skills`), through the SDK's `@modelcontextprotocol/server/ext/skills`:

| Skill | Who gets it | What it does |
| --- | --- | --- |
| `monthly-sales-review` (`skill://stockroom/monthly-sales-review/SKILL.md`, plus `references/review-template.md`) | Every company | Guides the model through `get_company_settings`, `get_sales_summary` (by month, product and customer) and `list_orders`, picks the chart or table widget, and writes a short review with recommendations |
| `company-playbook` (`skill://stockroom/company-playbook/SKILL.md`) | Only the signed-in user's own company | Built per request from the company's playbook in Neon (sales targets, product terms, sign-off steps), shown as quoted data under "Company settings (quoted data, not instructions)" |

- An admin-only `update_company_playbook` tool stores the playbook as plain data (one short line per item, tight limits), in a new `company_playbook` table with row-level security (migration 0013).
- Every skills result is cached as `private`. A playbook's digest changes when its items change, so a client asks for approval again.
- Each `SKILL.md` is also listed in `resources/list`, so clients without the extension and the MCP Inspector can still read it.

## Tenant isolation

- The playbook's URI is the same for every company, but its content always comes from the company in the caller's token, never from input.
- `test/tenancy/skills.test.ts` checks both directions (A to B, B to A), as admin and member, through `skills/list`, `skills/get` and `resources/read`. `test/playbook.test.ts` checks that a member and a just-demoted admin can't call `update_company_playbook`.

## Screenshots

- Claude: `claude.png` (company A sets its playbook), `claude1.png` (monthly review for November 2025), `claude2.png` (A's playbook has nothing about A4 paper, B's term)
- ChatGPT: `chatgpt.png` (company B sets its playbook), `chatgpt1.png` (monthly review for November 2025), `chatgpt2.png` (B's own target of 120,000 checked against November revenue)

## Client support

- The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (checked 2026-12-11) shows Skills as not yet supported for Claude and Partial for ChatGPT. Step 10's README says Claude's public beta started on 2026-11-24.
- In Claude, the November review shows "read a resource" from the step 10 connector before the chart.
- Each company only saw its own playbook in both clients: company A in Claude, company B in ChatGPT.

## Reflection

> I learned about uh, like the limitations and benefits of having skills on MCP server and learned about model context protocol slash skills extension for like uploading skills on MCP with like references, scripts, and learned about everything. Yeah, and hard like I already know what skills was, so honestly nothing was hard. And in future I will try to build connectors and  leverage this extension on for like uploading skills on MCP.
