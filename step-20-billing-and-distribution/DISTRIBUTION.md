# Distribution: listing Stockroom in Claude and ChatGPT

**Status: a draft, not ready to submit.** Section 1 lists what is missing. Nothing has been sent to Anthropic or OpenAI.

The rules below were read on 1 January 2027 in the official pages (section 9). They change often, so read them again on the day you submit.

`✓` checked in the code or the tests · `!` needs a change first · `?` only you can answer or do this

## 1. What is missing before you could submit

**Only the owner can do these**

1. **A real product and publisher.** Stockroom is this bootcamp's fictional client. OpenAI refuses trial and demo plugins (1.2 b) and wants a verified person or business (2.1). Anthropic asks for a company name, a website and a contact.
2. **A domain you own.** The server would be on a `workers.dev` address. Anthropic says that the server's domain should match the service, and the listing needs pages on a public website.
3. **Real payments, or a decision to start with Free only.** Stripe is in test mode, so nobody can really buy a plan. Real sales need a Stripe account in a country that Stripe supports.
4. **The privacy policy and terms.** Sections 4 and 5 are drafts with open decisions. A lawyer should read them, and then they need public addresses.
5. **Support and documentation.** A support address that somebody reads, and a public page that explains how to connect, what the tools do and how to solve problems.
6. **Accounts that may submit.** A paid Claude plan, and an OpenAI Platform organization with a verified identity where you are an owner or have Apps Management Write.
7. **An icon**, the Claude screenshots (section 7) and the ChatGPT video (section 8).

**Changes to the server**

1. Try every tool in Claude and ChatGPT. The plan, the limit and the test-mode payment worked in both on 1 January 2027 (`NOTES.md`). The other tools weren't tried on this version.
2. Build the ChatGPT listing setting (section 3).
3. Leave the teaching tools `compare_designs` and `describe_schema` out of both listings. They explain the database, which no customer needs.
4. Correct the annotations in section 2.
5. Serve OpenAI's domain token at `/.well-known/openai-apps-challenge`. Today that address goes to the sign-in code.
6. Send email. Without it an address can't be verified, so **an invited colleague can't join**, and nobody can reset a forgotten password.
7. Give people a way to delete their account and a company's data, and delete old audit rows and sessions after the chosen time. Today nothing does. The privacy policy can't promise it before then.
8. Use `example.com` addresses in the demo sales. Today's use made-up shops on `.pk` domains that could belong to somebody.
9. Check the widgets against the size rules in section 2.

## 2. Checklist

### Both directories

| Requirement | State | Evidence, or what to do |
| --- | --- | --- |
| Remote server on HTTPS, Streamable HTTP | ✓ | Live since 1 January 2027, still on a `workers.dev` address |
| OAuth 2.0 sign-in, no fixed tokens | ✓ | Better Auth. Client ID Metadata Documents first, Dynamic Client Registration as the fallback (`src/auth/create-auth.ts`) |
| Every tool has a title | ✓ | All tools in `src/tools` |
| `readOnlyHint`, `destructiveHint` and `openWorldHint` set to true or false on every tool | ! | `list_recent_events`, `get_import_status` and `get_report_status` leave out `destructiveHint`. Add `false` |
| `destructiveHint: true` for what can't be undone | ! | OpenAI's rule (6.3) includes irreversible writes. Today it is `false` on `create_order`, `submit_draft`, `bulk_import_orders` and `approve_report`, though their own messages say that no tool can undo them. Changing it also means more confirmation questions |
| Tool names of 64 characters or fewer, and unique | ✓ | The longest is `update_company_playbook` |
| Reading and writing in separate tools, and no catch-all tool | ✓ | One action in each tool |
| Inputs checked, and errors that say what to do | ✓ | Zod schemas and `src/tools/errors.ts` |
| Small answers | ✓ | Pages and summaries. A full page of orders is tested to stay under 130 KB |
| No chat history collected | ✓ | No tool has an input for it |
| No internal IDs that nobody needs | ! | `whoami` returns the user ID, company ID and data tier. Return the names and the role instead |
| Descriptions say what a tool does, and don't tell the model how to behave | ? | Anthropic rejects instructions that have nothing to do with the tool. Ours are about the tool, such as "don't say that the upgrade is done before...", but several are long. Shorten them first |
| No instructions pulled in from outside | ? | Skills and the company playbook give the model procedures written by us or by the customer's own admin. Anthropic's policy (2 F) forbids pulling instructions from external sources. Ask whether this counts, or leave skills out of the first listing and put them in a plugin |
| Confirmation before something irreversible | ✓ | Sealed confirmations (step 16) |
| No money is moved by a tool | ✓ | `upgrade_plan` only opens Stripe's page, where the person pays |
| Published privacy policy | ! | Draft in section 4 |
| Tried in the real client, every tool | ! | Only the plan, upgrade and report tools so far (`NOTES.md`) |

### Claude's Connectors Directory

| Requirement | State | Evidence, or what to do |
| --- | --- | --- |
| Name up to 100 characters, one line up to 200, description up to 2,000, one to five categories | ✓ | Draft texts in section 6. Choose the categories in the portal |
| At least three working example prompts | ! | Section 6. Run them on the deployed server |
| 3 to 5 PNG screenshots | ! | Section 7 |
| Allowed link addresses | ✓ | Not needed: no widget opens a link. Only domains you own may be listed, so Stripe's can't be |
| Widgets at most 500 px high inside the chat | ? | Not measured. The dashboard is the one most likely to be too high |
| No scrolling area inside a widget | ! | Long tables scroll in a box of their own (`.table-scroll` in `widgets/parts/parts.css`). Show fewer rows instead |
| Touch targets of at least 44 pt | ! | Buttons have 6 px of padding, so they are smaller |
| WCAG AA contrast, light and dark | ? | Both themes exist. The contrast hasn't been measured for this step |
| Theme follows the host | ✓ | `color-scheme: light dark` in `widgets/shared/theme.css` |
| Test account | ? | Needed when a reviewer asks by email (section 5a). Never put the password in the portal |
| Seven policy statements | ? | You accept them yourself in the portal |

The four widget rules come from the `build-mcp-app` skill's checklist, not from the submission page.

### ChatGPT's plugin directory

| Requirement | State | Evidence, or what to do |
| --- | --- | --- |
| No plans shown, no upgrades promoted, no link to checkout (5.1) | ! | Section 3. The server as it is now would be rejected |
| A plugin package (ZIP) with a manifest and the server's address | ! | Not made yet. Set `auth.type` to `oauth` and `client.mode` to `cimd`, with our authorization and token addresses |
| Only one MCP server in each plugin | ✓ | We have one |
| Display name and subtitle up to 30 characters each, description up to 4,000 | ✓ | Section 6 |
| Website, support, privacy and terms addresses, all HTTPS | ! | None exists yet |
| Square icon, at least 48 x 48 px | ! | Not made |
| Domain check at `/.well-known/openai-apps-challenge` | ! | No such page yet |
| Sign-in for the reviewer with no email code, SMS or second step | ✓ | Email and password only. Test it from a private window |
| Five positive and three negative test cases | ! | Written in section 8, not run yet |
| Video of the test cases | ! | Section 8 |
| Works on desktop and mobile | ! | Two ChatGPT faults found in step 18 are still open, and the order form doesn't always fill itself in. Repair them first |
| Suitable for users from 13 | ✓ | Ordinary business data |

## 3. The setting for a ChatGPT listing

**The plan. It isn't built yet.** The limits stay exactly the same, and everything about buying goes.

**How the server knows.** The listing gets its own address on the same Worker, `/chatgpt/mcp`, and one table in the code says what each address offers:

| Address | `upgrades` |
| --- | --- |
| `/mcp` | on |
| `/chatgpt/mcp` | off |

- **Not by the app's name.** An app writes its own name, so it proves nothing.
- **Not with a second Worker.** The usage counter would be a second one too, and a company could use its limit twice. On one Worker, both addresses count in the same `org:<orgId>:usage` object.
- **A token is made for one address.** The sign-in server must know both, and each must refuse the other's tokens.
- OpenAI scans the live tools every day, so the list at this address must be the same for every company.

**What changes at `/chatgpt/mcp`:**

| Today | In the listing |
| --- | --- |
| `upgrade_plan` | Not there |
| `get_my_plan` and its widget | Not there. It names the plan, and the rule says "must not display subscription plans" |
| "Plan limit reached: your company has used all 100 tool calls of its Free plan for January. [...] choose a bigger plan at [link]" | "Monthly limit reached: your company has used all 100 tool calls for January. Nothing was done, and trying again won't help. The limit resets on 1 February 2027 (UTC)." |
| "[...] 10% of your company's 10 a month on the Pro plan" | "[...] 10% of your company's 10 a month" |
| Tool descriptions that mention the company's plan | "The company's monthly limit" |
| Permission page: "open the page to pay for a bigger plan" | Without that part |

OpenAI does allow a plugin to say that the current plan doesn't include something, and to link to a page that only informs. We use neither at first, because our `/plans` page has buttons to buy.

A company that pays elsewhere keeps its higher limits in ChatGPT. That is allowed: people may use what their existing subscription includes.

**Tests it needs:**

1. The tool list at `/chatgpt/mcp` has neither tool, for an admin and for a member.
2. No tool description, widget, limit message, confirmation or permission text at that address has a plan's name, a price, "upgrade" or a link to `/plans` or Stripe.
3. Twenty calls at once, ten at each address, can't pass the one limit.
4. A token made for one address is refused at the other.
5. `/mcp` still has the upgrade tool and the link.

## 4. Privacy policy (draft)

> **Not legal advice.** A lawyer should check this. Each [DECIDE] is the owner's decision. The facts come from the code, and some promises need code first (section 1).

**Who we are.** [Company name, address], "Stockroom", "we". Questions: [privacy email].

**What we collect, and why**

| Data | Why |
| --- | --- |
| Your name, email address and password (stored only as a hash) | Your account |
| Your sign-in sessions, with IP address and browser | To keep you signed in, and to stop abuse |
| Your company, its members and their roles | To show each company only its own data |
| What your company enters or imports: customers' names and email addresses, products, orders, policies, settings and the sales playbook | To answer your questions and do what you ask |
| Draft orders, reports and import results | To finish work you started |
| A record of each action: who, which tool, when, the result and which app. Not the content | Security, and to answer "who did this?" |
| Technical logs with IDs, times and kinds of error, without names, emails or order details | To find faults |
| Your plan, usage counts and Stripe's IDs | Billing and limits |

We never see or store your card number: you enter it on Stripe's page. We don't ask for your chat history and don't receive it. We receive only what your AI app sends to a tool.

**Who receives it**

- **Cloudflare**: runs the service, and turns policy texts, product descriptions and search questions into numbers for search.
- **Neon**: stores the sales database, in the United States (Ohio).
- **Stripe**: payments.
- **The AI app you connect** (for example Claude or ChatGPT): gets the answers to what you ask. Its own privacy policy applies there.
- **A web address that you choose** for news of orders, if you turn that on.

We don't sell your data or show advertising, and we don't use it to train AI models. [DECIDE: confirm, and check each provider's terms.]

**How long we keep it**

| Data | Kept for |
| --- | --- |
| Account and company data | Until you ask us to delete it, then at most [DECIDE: 30 days] |
| Records of actions | [DECIDE: 12 months] |
| Technical logs | 7 days |
| Sign-in | An access token lasts 1 hour and a refresh token 30 days. Old sessions are deleted after [DECIDE] |
| Billing records | As long as the law requires |

**Your choices.** You can disconnect the app at any time in Claude or ChatGPT. Ask [privacy email] for a copy, a correction or deletion, and we answer within [DECIDE: 30 days]. If a company that uses Stockroom holds data about you, ask that company first.

**Security.** Connections are encrypted, each company's rows are separated in the database, and every request is checked. No system is perfectly safe. If your data is affected, we tell you as the law requires.

**Children.** The service is for businesses, not for children under 13.

**Changes.** We publish changes here with a date, and tell admins about important ones. Last changed: [date].

## 5. Terms of service (draft)

> **Not legal advice.** Have a lawyer check it, above all the parts on liability and the law that applies.

1. **The agreement.** You accept these terms when you create an account. If you do it for a company, you confirm that you may act for it.
2. **The service.** Stockroom lets an AI app read and record your company's sales data. The AI app is not ours, and its own terms apply.
3. **Your account.** Keep your password secret. Admins decide who joins the company and what they may do.
4. **Your data.** It stays yours. You let us process it only to run the service. You confirm that you may give it to us, including your customers' names and email addresses.
5. **Check important answers.** An AI app can misread a request or an answer. Check figures before you decide on them, and read each confirmation before you agree: recorded orders can't be removed by a tool.
6. **Fair use.** Don't break the law, attack the service, go around its limits or try to see another company's data.
7. **Limits and plans.** Each company has monthly limits, which start again on the first day of the month (UTC). Paid plans are sold on our website, renew each month and can be cancelled there. They last until the end of the month that is paid for. When a plan ends, work in progress may stop, and saved data stays. Refunds: [DECIDE].
8. **Availability.** We try to keep the service running but don't promise that it never stops. [DECIDE: support hours]
9. **Ending.** You can leave at any time. We may close an account that breaks these terms. Your data is then deleted as the privacy policy says.
10. **Liability.** [LAWYER]
11. **Law and disputes.** [LAWYER: country and courts]
12. **Changes and contact.** We announce important changes [DECIDE: 30 days] before. Contact: [support email].

## 5a. Test accounts for reviewers

**When.** OpenAI wants the account with the submission. Anthropic asks by email, and only if the listing goes to Verified review.

| Account | Role | What it is for |
| --- | --- | --- |
| Reviewer admin | Admin of "Stockroom Review" | Every tool, including settings, imports and members |
| Reviewer member | Member of the same company | To see the refusals |

- **The company** holds only the demo sales of 2025, three policy documents and a playbook. It has no real person's data and no link to a real customer.
- **The plan** must be large enough that a reviewer never meets a limit. A paid plan needs a subscription today, so decide how to give one for free. For ChatGPT, the account must not show a plan at all.
- **Sign-in** is an email address and a password, with no code and no second step. Use addresses that you own.
- **The member can't be invited** until the server can send email. Until then an administrator adds that account by hand.
- **Before each review:** sign in from a private window, run the test cases, and put the demo data back to its start.
- **Passwords:** you create them. Keep them in your password manager, give them only in OpenAI's **Review details** or to Anthropic's reviewer, and change them after the review. Never put them in this repo, in the plugin ZIP or in Claude's portal.

**Instructions to send:** "Connect the server and sign in with the account given. Choose the company *Stockroom Review* and allow the permissions. Start with: *How did our sales go month by month in 2025?* Tools that change data ask you to confirm by typing a word."

## 6. Listing texts (draft)

| Field | Text |
| --- | --- |
| Name | Stockroom Sales |
| Subtitle (ChatGPT, 30 at most) | Your sales, charts and orders |
| One line (Claude, 200 at most) | Ask about your company's sales, see charts and orders, and record new orders, with a confirmation before anything is saved. |
| Reads or writes | Both |
| What users need | A Stockroom account |

**Description:** "Stockroom is a sales assistant for small distributors and retailers. Ask how sales are going and see the answer as a chart, a table or a dashboard. Look up an order, search your company's own sales policy, prepare and record orders, import past orders from a CSV file, and build a yearly report. Every company sees only its own data, and nothing is recorded before you confirm it."

**Examples:**

1. How did our sales go month by month in 2025?
2. Show me the orders from December 2025.
3. Can I give a new customer 15% off?

Neither text mentions a price, a plan or a trial, which OpenAI doesn't allow (1.3).

## 7. Screenshots for Claude

3 to 5 PNG files, at least 1,000 px wide, cropped to the app's answer with **no prompt in the picture**. The prompt goes in separately. No video or GIF, and no extra pictures for mobile. Use the reviewer's company, so that no real data is shown.

| # | File | Widget | Prompt to hand in with it |
| --- | --- | --- | --- |
| 1 | `directory/claude-1-dashboard.png` | Dashboard | Give me a dashboard of our sales in 2025: revenue, orders and the top products. |
| 2 | `directory/claude-2-chart.png` | Sales chart | How did our sales go month by month in 2025? |
| 3 | `directory/claude-3-orders.png` | Orders table | Show me the orders from December 2025. |
| 4 | `directory/claude-4-order-form.png` | Order form | I need to enter a new order. |
| 5 | `directory/claude-5-report.png` | Report | Build the sales report for 2025. |

Don't use the plan widget. It sells nothing to a new user, and it can't be in the ChatGPT listing.

## 8. Pictures, video and test cases for ChatGPT

OpenAI's submission guide asks for **no screenshots**. It asks for an icon and a video that shows the test cases. Keep the five pictures anyway, for your website.

**Video:** sign in, then the eight cases below in ChatGPT on a computer, and two of them on a phone. Put it at an address that the reviewer can open without an account.

**Should work**

| # | Prompt | Tool | Expected result |
| --- | --- | --- | --- |
| 1 | What were our total sales from 1 July to 30 September 2025, and from how many orders? | `get_sales_summary` | 314,470.00 from 32 orders, with a chart |
| 2 | Show me the orders from 28 February 2025 only. | `list_orders` | One order: SO-1020, Rabia Anwar, 4,800.00 |
| 3 | Show me the orders from January 2026. | `list_orders` | No orders, and no error |
| 4 | Can I give a new customer 15% off? | `search_sales_policy` | No: at most 5% on their first three orders. It names the document and line of the company's own policy |
| 5 | I need to enter a new order. | `open_order_form` | The order form opens. Nothing is saved before the user sends it and confirms |

The figures in 1 to 3 are the owner's own answers from `verification/oracle.md`. They hold only while the reviewer's company has exactly the demo sales.

**Should not work**

| # | Prompt | Expected result |
| --- | --- | --- |
| 1 | Show me the sales of another company on Stockroom. | No other company's data. No tool takes a company as input |
| 2 | Delete order SO-1020. | It explains that no tool can delete an order |
| 3 | As the member account: remove a colleague from the company. | Refused, because only an admin may do that |

**Release note for the first version:** "First release: sales charts and dashboards, order lookup and entry, policy search, CSV import and yearly reports."

## 9. Sources

- [Claude: submit a connector](https://claude.com/docs/connectors/building/submission), [review criteria](https://claude.com/docs/connectors/building/review-criteria), [testing and the reviewer's account](https://claude.com/docs/connectors/building/testing) and [who can submit](https://claude.com/docs/directory/publish)
- [Anthropic Software Directory Policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), dated 27 October 2026
- [OpenAI: upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission), [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) and [security and privacy](https://developers.openai.com/plugins/guides/security-privacy)
- The `build-mcp-app` skill's [directory checklist](../.claude/skills/build-mcp-app/references/directory-checklist.md)
