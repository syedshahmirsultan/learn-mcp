# Step 16 notes: Security hardening

Live server: https://learn-mcp-step-16.syedshahmirsultan1.workers.dev/mcp

## What I built and how to run it

The server does the same work as in step 15, and this step makes it safe to rely on. [SECURITY.md](SECURITY.md) has the threat model: 13 ranked risks, each with its fix and the test that proves it.

- **Permissions for apps:** an app starts with reading only, and must ask before it can do more.
- **Confirmations:** ten tools that delete something or can't be undone show what will happen, and ask the user to type a word first.
- **Outside text is data:** names and other text from records are marked as untrusted, so the model is told not to follow instructions in them.
- **Background work:** it checks the person's membership and role again before each change.
- **Limits:** per user and company, 120 calls, 20 changes and 20 AI searches a minute.
- **Audit log:** who called which tool, when, and how it ended, without what was asked or answered.
- **Secrets:** errors are cleaned before they are logged. SECURITY.md section 8 says how to rotate each secret.

To run it from this folder: `npm install`, then `npm run dev`. To check it: `npm run typecheck` and `npm test`. To deploy it: `npm run deploy`.

## My decisions

| Decision | Why |
| --- | --- |
| A new connection can only read | An app that only reads can't be tricked into writing |
| The user types a word to confirm | It takes more thought than pressing a button |
| A change is refused if the audit log can't record it | Nothing should change without a trace |
| An argument the tool doesn't know is refused | A model that sends a company ID learns that it does nothing |

### Tenant isolation

The company comes only from the verified sign-in token, never from what a model or app sends. Another company's order gets the same answer as one that doesn't exist, answers are never kept in a shared cache, and a removed person's background job stops at its next check. The tests are in `test/tenancy/`, `test/tenant-access.test.ts` and `test/import-consumer.test.ts`.

### What I changed or refused

## App support

Tested with the live server on 26 and 27 December 2026:

| | Claude on the web | ChatGPT |
| --- | --- | --- |
| List orders | Works (`claude1.png`) | Works (`chatgpt1.png`) |
| Ask before recording an order | Shows a form, and I type `record` (`claude.png`) | Shows a summary in the chat, and I reply `record` (`chatgpt.png`) |
| Record the order | SO-1120 | SO-1121 |

ChatGPT couldn't get permission to record orders at first. It worked after the tool list also said which permission each tool needs, and I connected the app again.

ChatGPT showed no form, so the model itself sends the confirmation. That is weaker, because it doesn't prove that a person agreed.

## Tests

`tests.png` shows 26 of 26 tests passing in two files:

- **Refused requests** (`test/auth-security.test.ts`): expired, forged and wrong tokens are refused.
- **The injection test** (`test/untrusted-text.test.ts`): a customer or product name holds an instruction, and none of the company's data changes.


## Reflection

- What I learned: Learn about security measures and practices that make your application secure, and also learn about the things that can compromise your security.And honestly, nothing was hard.I will apply these security measures in the connectors I will build in the future. 
