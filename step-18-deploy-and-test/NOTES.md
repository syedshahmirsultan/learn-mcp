Live server: https://learn-mcp-step-18.syedshahmirsultan1.workers.dev/mcp

# Step 18 notes: deploy and test

Defence video: (link)

## The release, in facts

- Release 1.0.0, live since 30 December 2026, 10:50 UTC, as version `0290e1ec`.
- Staging: https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp
- Tested before the release: VERIFICATION.md. Reviewed: REVIEW.md. Prompts in each app: TEST-PLAN.md.
- Practice rollback on staging: 3 seconds each way.
- Not done: a custom domain, the evals (no API credits), and the GitHub setup for releases through CI. Two ChatGPT problems are to be fixed by 15 January 2027.

## Reflection

- What I learned: I learned about staging and production, how testing and new releases happen, and why we need two environments rather than only production. I also learned about comprehensive testing, which I did manually.
- What was hard, and how I got past it: Nothing was hard.
- What I will learn next on my own: I will build production-grade systems with the same approach, with a staging environment and a production environment.
