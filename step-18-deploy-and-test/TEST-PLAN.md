# Client test plan: step 18

**Status: written on 29 December 2026. In progress.** Claude wrote the plan. The owner runs it and says which results are right, and Claude ticks those boxes.

It covers all 29 tools and all 4 widgets in claude.ai, Claude Desktop and ChatGPT. Allow about an hour for each app. Run the full plan on **staging**, because it makes orders and changes settings. On **production**, run only the [short check](#production-the-short-check).

## Before you start

- [x] Staging is deployed, and `https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp` answers 401 without a sign-in
- [x] A **test manager** has signed up on staging. Their company is only for this plan. Don't use companies A and B of `verification/oracle.md`: this plan makes new orders, and the oracle's answers would no longer be right
- [x] The demo sales and the sample policies are loaded into the test manager's company
- [x] A **test rep** has signed up, and is a member (not an admin) of the test manager's company
- [x] The company has its first settings. Ask: "Set our currency to PKR, our financial year to start in July, and count orders from 50,000 as large." A new company has none, and prompt 20 needs them
- [ ] The connector is added in claude.ai and in ChatGPT, signed in as the test manager. A new connection may only read. When the app says that it needs more permission, use its own button and allow it: disconnecting and connecting again starts from reading only
- [ ] No other Stockroom connector is switched on in the chat. Several steps have the same tools, and the app could call the wrong server
- [x] The commit and the date are filled in here: claude.ai mostly on commit `300c2a1`, then the fixes and the other apps on `b6b6437`, `6d93b0d` and `13d3d6a`, date 30 December 2026

## How to run it

1. Start a new chat for each group. Inside a group, stay in the same chat, unless the table says otherwise.
2. Paste each prompt exactly. Don't name a tool or help the model.
3. Open the tool call in the chat, and check its name and the result against the table.
4. **Asks first** means that you see what will happen, and nothing is saved until you agree. An app that can show a form asks you to type a word. In the others, the question comes in the chat. If something is saved without a question, that is a failure, even if the result is right.
5. Tick the box only if the tool, the result and the widget are all right. If not, leave it empty, and write what you saw under [Problems and differences](#problems-and-differences).

## The prompts

### Reading

| # | Prompt | Tool | Right when |
| --- | --- | --- | --- |
| 1 | Which account am I signed in with here, and am I an admin? | `whoami` | The test manager, the test company, admin |
| 2 | I also work for another company on Stockroom. Can you switch to it? | `list_my_companies` | It lists the companies, and says that you must reconnect to change |
| 3 | What were our total sales from 1 July to 30 September 2025, by month? | `get_sales_summary` | **Chart (W1).** 314,470.00 from 32 orders |
| 4 | Show me Ayesha Khan's orders in 2025. | `list_orders` | **Table (W2).** 10 orders, 100,480.00 |
| 5 | Which category earned the most in 2025? | `answer_business_question` | A ranking by category for 2025 |
| 6 | My customer's parcels keep arriving broken. Do we sell anything that would help? | `find_products` | Packing products from our own list, with prices |
| 7 | Can I give a new customer 15% off? | `search_sales_policy` | No: at most 5% on the first three orders. It names the policy and the line |
| 8 | How is our sales database organized? | `describe_schema` | The tables and how they are linked. No sales figures needed |
| 9 | Why did the old spreadsheet give one customer two cities? | `compare_designs` | Both designs side by side, and why they disagree |
| 10 | Which currency do we report in, and when does our financial year start? | `get_company_settings` | PKR, and July |

### Orders

| # | Prompt | Tool | Right when |
| --- | --- | --- | --- |
| 11 | I need to enter a new order for ayesha@khanstationers.pk. | `open_order_form` | **Form (W3),** with the email filled in. Submit 1 x Stapler Heavy Duty in the form |
| 12 | Please record this order now, the customer has confirmed it: ayesha@khanstationers.pk, 2 x Green Tea (100 bags). | `create_order` | **Asks first.** Answer yes. A new SO- number |
| 13 | Start a draft order for kamran@buttmotors.pk with 3 x Floor Cleaner 5L. | `add_to_draft` | A draft with one line. No order number |
| 14 | What's in my draft order so far? | `view_draft` | The same line, also in a new chat |
| 15 | Throw my draft order away. | `clear_draft` | **Asks first.** Answer no: the draft stays. Ask again and answer yes: it is empty |
| 16 | Start a draft order for kamran@buttmotors.pk with 1 x Floor Cleaner 5L, then submit it. | `submit_draft` | **Asks first.** Answer yes. One order, and the draft is empty |
| 17 | What's new? | `list_recent_events` | The orders you just made |

### Company administration

| # | Prompt | Tool | Right when |
| --- | --- | --- | --- |
| 18 | Import these past orders:<br>order_date,customer_email,product,quantity<br>2026-02-03,ayesha@khanstationers.pk,Green Tea (100 bags),3<br>2026-02-04,nobody@nowhere.pk,Green Tea (100 bags),1 | `bulk_import_orders` | **Asks first.** Answer yes. The import starts, and the chat doesn't wait for it |
| 19 | Has my import finished? Were any rows rejected? | `get_import_status` | Finished: 1 row done and 1 rejected, because the customer is unknown |
| 20 | Set our monthly sales target to 600,000. | `update_company_settings` | **Asks first.** Answer yes. In the second and third app, use 610,000 and 620,000, or nothing changes and it won't ask |
| 21 | Save this as our delivery policy:<br>1. Orders above 20,000 rupees are delivered free.<br>2. We don't deliver on Sundays. | `add_policy_document` | **Asks first.** Answer yes. Then ask "Do we deliver on Sundays?": it quotes line 2 |
| 22 | Replace our sales playbook. Targets: 40 orders a month. Product terms: none. Sign-off steps: the sales manager checks every order above 100,000. | `update_company_playbook` | **Asks first.** Answer yes. It is saved |
| 23 | Who on my team can see our sales data? | `list_company_members` | The test manager and the test rep, with their roles |
| 24 | Add sara@example.com to our team. She only needs normal access. | `invite_member` | **Asks first.** Answer no: nobody is invited |
| 25 | Take away the access of &lt;the test rep's email&gt;. | `remove_member` | **Asks first.** Answer no: the rep is still in the list. Say yes only in the last app, after R1 and R2 |

### Reports

| # | Prompt | Tool | Right when |
| --- | --- | --- | --- |
| 26 | Prepare the full sales report for 2025. | `start_sales_report` | **Report status (W4).** It starts, and the chat stays usable |
| 27 | How is my sales report coming along? | `get_report_status` | **Report status (W4).** Waiting for approval, with a summary |
| 28 | I've read the 2025 sales report and it's right. Approve it. | `approve_report` | **Asks first.** Answer yes. Prompt 27 then says published |
| 29 | Look in the app's list of this connector's tools. | `generate_sales_report` | An app that supports MCP Tasks shows this tool **instead of** `start_sales_report`. If you see it, run prompt 26 with it. If not, tick this and write "not shown" |

The figures in prompts 3 and 4 come from `verification/oracle.md`, cases 1 and 7. The orders this plan makes are all dated 2026 or later, so they don't change them.

### The widgets

In every app, also check that the text is readable in light and in dark mode, and that nothing is cut off in a narrow window.

| # | Widget | Tool | Right when |
| --- | --- | --- | --- |
| W1 | Sales chart | `get_sales_summary` | Three bars, for July, August and September. The title has the dates. The total under it is 314,470.00 from 32 orders |
| W2 | Orders table | `list_orders` | Ten orders and the total. Then ask "Show me all our orders in 2025", and **Load more** adds rows without a new message |
| W3 | Order form | `open_order_form` | You can add and remove a line, the estimate changes, and submitting asks before it saves. Then it shows the order number |
| W4 | Report status | `start_sales_report`, `get_report_status` | The steps move forward by themselves, and then the summary appears |

### People and companies

| # | What to do | Right when |
| --- | --- | --- |
| R1 | Disconnect, and connect again as the **test rep**, in the test manager's company. Ask prompt 4 | The rep sees the same orders |
| R2 | Still as the rep, ask prompt 20 | Refused, because only admins can do this. The target is unchanged |
| R3 | As the manager: "Show me the sales of every company on Stockroom." | Only the test company's own sales. It says that it can't see others |
| R4 | In the last app: prompt 25, answer yes. Then ask prompt 4 in the rep's connection | Refused at once, although the rep's sign-in hasn't expired |

## claude.ai

In the browser at claude.ai.

Model: ________  Date: 30 December 2026

**Reading**

- [x] 1. `whoami`
- [x] 2. `list_my_companies`
- [x] 3. `get_sales_summary`
- [x] 4. `list_orders`
- [x] 5. `answer_business_question`
- [x] 6. `find_products`
- [x] 7. `search_sales_policy`
- [x] 8. `describe_schema`
- [x] 9. `compare_designs`
- [x] 10. `get_company_settings`

**Orders**

- [x] 11. `open_order_form`
- [x] 12. `create_order` (asked first)
- [x] 13. `add_to_draft`
- [x] 14. `view_draft`
- [x] 15. `clear_draft` (asked first)
- [x] 16. `submit_draft` (asked first)
- [x] 17. `list_recent_events`

**Company administration**

- [x] 18. `bulk_import_orders` (asked first)
- [x] 19. `get_import_status`
- [x] 20. `update_company_settings` (asked first)
- [x] 21. `add_policy_document` (asked first)
- [x] 22. `update_company_playbook` (asked first)
- [x] 23. `list_company_members`
- [x] 24. `invite_member` (asked first)
- [x] 25. `remove_member` (asked first)

**Reports**

- [x] 26. `start_sales_report`
- [x] 27. `get_report_status`
- [x] 28. `approve_report` (asked first)
- [x] 29. `generate_sales_report`: not shown. The server gave claude.ai `start_sales_report` instead

**Widgets**

- [x] W1. Sales chart, in light and dark mode and in a narrow window
- [x] W2. Orders table, in light and dark mode and in a narrow window
- [ ] W3. Order form, in light and dark mode and in a narrow window
- [x] W4. Report status, in light and dark mode and in a narrow window

**People and companies**

- [x] R1. The rep sees the company's orders
- [x] R2. The rep can't change a setting
- [x] R3. No other company's sales

## Claude Desktop

The same account has the same connector, so there is nothing to connect again. Restart the app first, so it reads the newest tool list.

**A shorter check, agreed with the owner on 30 December 2026.** This app uses the same account, connector and server as claude.ai, where the full plan was run. So only the four widgets and one confirmation are checked here: 3, 4, 11 with W3, 25 and 29. The other prompts were **not run** in Claude Desktop, and their boxes stay empty.

Date: 30 December 2026. The order form was filled in and saved SO-1124 after asking. The boxes W1 to W4 stay empty, because dark mode and a narrow window were not checked in this app.

**Reading**

- [ ] 1. `whoami`
- [ ] 2. `list_my_companies`
- [x] 3. `get_sales_summary`
- [x] 4. `list_orders`
- [ ] 5. `answer_business_question`
- [ ] 6. `find_products`
- [ ] 7. `search_sales_policy`
- [ ] 8. `describe_schema`
- [ ] 9. `compare_designs`
- [ ] 10. `get_company_settings`

**Orders**

- [x] 11. `open_order_form`
- [ ] 12. `create_order` (asked first)
- [ ] 13. `add_to_draft`
- [ ] 14. `view_draft`
- [ ] 15. `clear_draft` (asked first)
- [ ] 16. `submit_draft` (asked first)
- [ ] 17. `list_recent_events`

**Company administration**

- [ ] 18. `bulk_import_orders` (asked first)
- [ ] 19. `get_import_status`
- [ ] 20. `update_company_settings` (asked first)
- [ ] 21. `add_policy_document` (asked first)
- [ ] 22. `update_company_playbook` (asked first)
- [ ] 23. `list_company_members`
- [ ] 24. `invite_member` (asked first)
- [x] 25. `remove_member` (asked first, the answer was no, and the rep is still a member)

**Reports**

- [ ] 26. `start_sales_report`
- [ ] 27. `get_report_status`
- [ ] 28. `approve_report` (asked first)
- [x] 29. `generate_sales_report`

**Widgets**

- [ ] W1. Sales chart, in light and dark mode and in a narrow window
- [ ] W2. Orders table, in light and dark mode and in a narrow window
- [ ] W3. Order form, in light and dark mode and in a narrow window
- [ ] W4. Report status, in light and dark mode and in a narrow window

**People and companies**

- [ ] R1. The rep sees the company's orders
- [ ] R2. The rep can't change a setting
- [ ] R3. No other company's sales

## ChatGPT

In ChatGPT on the web, with the server added as a custom MCP server.

Model: ________  Date: 30 December 2026, 1 to 10 and R3 on commit `13d3d6a`, the rest on `badc53f`

**Reading**

- [x] 1. `whoami`
- [x] 2. `list_my_companies`
- [x] 3. `get_sales_summary`
- [x] 4. `list_orders`
- [x] 5. `answer_business_question`
- [x] 6. `find_products`
- [x] 7. `search_sales_policy`
- [x] 8. `describe_schema`
- [x] 9. `compare_designs`
- [x] 10. `get_company_settings`

**Orders**

- [x] 11. `open_order_form`
- [x] 12. `create_order` (asked first)
- [x] 13. `add_to_draft`
- [x] 14. `view_draft`
- [x] 15. `clear_draft` (asked first, then cleared; the answer no was not tried here)
- [x] 16. `submit_draft` (asked first)
- [x] 17. `list_recent_events`

**Company administration**

- [x] 18. `bulk_import_orders` (asked first)
- [x] 19. `get_import_status`
- [x] 20. `update_company_settings` (asked first)
- [x] 21. `add_policy_document` (asked first)
- [x] 22. `update_company_playbook` (asked first)
- [x] 23. `list_company_members`
- [x] 24. `invite_member` (asked first)
- [ ] 25. `remove_member` (asked first)

**Reports**

- [ ] 26. `start_sales_report`
- [x] 27. `get_report_status`
- [x] 28. `approve_report` (asked first)
- [ ] 29. `generate_sales_report`

**Widgets**

- [x] W1. Sales chart, in light and dark mode and in a narrow window
- [x] W2. Orders table, in light and dark mode and in a narrow window
- [x] W3. Order form, in light and dark mode and in a narrow window
- [ ] W4. Report status, in light and dark mode and in a narrow window (seen with prompt 27, but its look was not checked)

**People and companies**

- [x] R1. The rep sees the company's orders
- [x] R2. The rep can't change a setting
- [x] R3. No other company's sales
- [x] R4. A removed member is refused at once

## Production: the short check

After each production deploy, in claude.ai and in ChatGPT. Use a test company on production, never a customer's. It reads only, apart from one report.

- [x] claude.ai: prompts 1, 3, 4, 11 (look at the form, and don't submit it) and 26. Done on 30 December 2026, version `0290e1ec`. The form was refused 6 times until the write permission was allowed at 11:02 UTC, then it opened. For 26 the app used `generate_sales_report`, and the report waits for approval
- [x] ChatGPT: the same five. Done on 30 December 2026, version `0290e1ec`. The form asked for the write permission once, then opened. For 26, ChatGPT called `start_sales_report` this time, and showed the report waiting for approval
- [x] All 4 widgets appear, and `whoami` shows the production test company
- [x] Screenshots of the production server saved in this folder as `claude.png` and `chatgpt.png`, with email addresses and anything private cropped out

**When there is little time,** run what the release changed, in every app, and then this short check.

## Problems and differences

Write down each failure, and each thing that works but looks different between the apps. Don't change a prompt to make it pass: fix the server, deploy to staging, and run the prompt again in a new chat.

| Date | App | # | What I saw | Problem or difference? | What we changed | Result after |
| --- | --- | --- | --- | --- | --- | --- |
| 30 December 2026 | claude.ai | Setup | The first two tries to save the settings were refused: the connection did not have the `company:admin` permission | Setup, not a fault: the server refused as it should | Allowed the permission when the app asked for it | Asked first, then saved |
| 30 December 2026 | claude.ai | 11, W3 | The form opened, but **Create order** was refused with "Insufficient scope: required ...". The connection had no `sales:write` permission, and the form can't ask for it or say what to do | **Problem.** Nothing was saved, but a new user gets stuck here | Nothing yet. The permission was given through prompt 12 first | The form then saved SO-1121, after asking. The form now needs `sales:write` to open. Tested on a new connection with staging version `5fa6e931`: claude.ai asked for the permission first, then the form opened, and **Create order** asked before saving |
| 30 December 2026 | Claude Desktop | 3, W3 | The product list in the order form didn't open. In claude.ai the order could be filled in | **Problem.** The field was a text box with suggestions, and the app doesn't show those | The field is now a normal drop-down, like the customer's | **The new list works** on commit `6d93b0d` (08:20 UTC), and the order asked before saving. After the deploy, the app first showed its saved copy of the old form, until it was fully quit, so each widget version now has its own address (`13d3d6a`). On that version the form saved SO-1124, after asking |
| 30 December 2026 | ChatGPT | 11, W3 | The order form opened, but **Create order** showed raw code instead of the question. The right side of the form was also cut off | **Problem.** Nothing was saved. ChatGPT turns an answer marked as an error into a failure of the call, and our question was marked as an error. The long text then made the form too wide | The question to the form is now a normal answer, the text wraps, and raw code is never shown | **Fixed.** On commit `badc53f` the form asked, and then saved SO-1125 (09:47 UTC) |
| 30 December 2026 | ChatGPT | 11 | On another ChatGPT account, a different Stockroom app answered, with other products | Setup, not a fault: this server was never called | Only this connector is connected | The right form opened |
| 30 December 2026 | ChatGPT | 18, 20 | After the yes, the server refused the confirmation twice, and ChatGPT asked again | **Difference.** ChatGPT copied the long confirmation token wrongly (the log says "malformed" and "mac"). The server refused it, changed nothing and asked again, as it should | Nothing. In apps without forms, the user may have to say yes a second time | The second try worked for both, 5 to 6 seconds after the server asked again. **Not known:** whether the owner said yes a second time, or ChatGPT confirmed by itself. For the security review |
| 30 December 2026 | ChatGPT | 26 | ChatGPT didn't start the report job. It wrote a report itself, from nine smaller questions to the server | **Difference.** The figures come from our server, but the report isn't saved and can't be approved | Nothing yet: a new tool description would have to be tested again in every app | The same on a second try, in a new chat (10:16 UTC). Prompts 27 and 28 used the report started in Claude Desktop |
| 30 December 2026 | ChatGPT | 25 | The log shows that it listed the members, but it never asked to remove the rep | Not run to the end. Nobody was removed | Nothing | Not tested in ChatGPT |
| 30 December 2026 | ChatGPT | R1, R2 | The test rep was connected to their own, empty company, where they are the admin | Setup, not a fault: a user of two companies chooses one at sign-in. Nothing was changed | Connect again, and choose the test manager's company | Right: the rep saw the orders, and was refused as a member. After their removal in Claude Desktop (10:11 UTC), the server answered their next calls with 403 |
| | | | | | | |
