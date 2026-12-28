Live server: https://learn-mcp-step-17.syedshahmirsultan1.workers.dev/mcp

# Step 17 notes

## Evals

`npm run evals` is written (`scripts/evals.ts`) but was not run against the Claude API, because I have no API credits. A complete manual pass replaces it: all 30 prompts in claude.ai and in ChatGPT, in `evals/manual-pass.md`.

What the review of the tools changed is in `evals/tool-review.md`.

## The architecture check, failing on purpose

I added `import pg from "pg";` to `src/tools/list-orders.ts`, ran `bash scripts/check-architecture.sh`, and undid the edit without committing it. It printed:

```text
FAIL  1a only src/db/client.ts imports the Postgres driver as code
      src/tools/list-orders.ts:1:import pg from "pg";
      allowed only in: src/db/client.ts
FAIL  4a tools, resources, prompts, skills and widgets reach data only through src/db/tenant
      src/tools/list-orders.ts:1:import pg from "pg";

2 of 17 checks FAILED. Fix the code, or ask the owner whether the rule is wrong.
```

The first version of the check also failed on two harmless lines: the word "postgres" as an error label, and a secret's name in a comment. The rules and the code were right and the search was wrong, so the search was corrected.

## First real traffic (28 December 2026)

Read with `npx cf o11y telemetry query` and `npx cf observability tail --worker learn-mcp-step-17`.

The same question, "Who are our top 5 customers?", in both apps:

| | claude.ai | ChatGPT |
| --- | --- | --- |
| Tool | `get_sales_summary`, ok | `get_sales_summary`, ok |
| Worker ran in | Virginia, USA | Chennai, India |
| Tool time in the log line | 274 ms | 1,879 ms |
| Whole request in the trace | 708 ms | 4,428 ms |
| Trace ID | `1dbc134fc98bbbd5004ed260103b62d7` | `20c7ca87ec0ad849629d1f5591467aa1` |

The code and the database are the same. The traces show the time goes to the database steps: the database is in Ohio, USA, and each step crosses the ocean several times when the Worker runs in India.

The logs also showed `generate_sales_report` with `forbidden` and `missing_scope`: Claude had only been given read access, so it answered with sales charts instead of building the report.

## Practice

Practice: (your answers, on one line)

## Reflection

I learned about designing the architecture, the importance of architecture, and knowing how you should design production-grade systems, which a lot of companies can use. It was not that hard, and in my future connectors, I will keep these principles in my mind while designing architecture and security layers. 
- What I will learn next on my own:
