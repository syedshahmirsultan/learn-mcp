Live server: https://learn-mcp-step-19.syedshahmirsultan1.workers.dev/mcp

# Step 19 notes: generative UI dashboard

Route: (Semester edition / On my own / FDE Hackathon)
Hours: in class ___ · at home ___ · total ___

## What the step added, in facts

- `show_dashboard`: the model chooses a period and up to six parts (KPI cards, charts, an orders table), and the server fills in every number from Neon.
- A small widget library (KPI card, chart, table, form, report) that all eight widgets are built from.
- Widgets for three tools that had none: business questions, the draft order and the import status.
- The design and the ten intents are in `plan.md`. The evaluation is in `evals/dashboard-prompts.json` and `evals/dashboard-results.md`.
- Run it: `npm run dev`. Test it: `npm test`. Record an evaluation: `npm run eval:dashboard -- claude` (or `chatgpt`).

## Where generative UI worked, and where a fixed UI would be better

**What this rests on:** 20 prompts, each run once in Claude and once in ChatGPT on 31 December 2026. The tools come from the server's log. I judged the answers, and said which widgets appeared. The full table is in `evals/dashboard-results.md`.

| App | Right tool | Right widget | Right answer | All three |
| --- | --- | --- | --- | --- |
| Claude | 19 of 20 | 15 of 20 | 20 of 20 | 15 of 20 |
| ChatGPT | 20 of 20 | 19 of 20 | 19 of 20 | 19 of 20 |

ChatGPT's prompt 8 counts as right here, because the right form opened. Read strictly it would fail, since the customer and the product weren't filled in, and ChatGPT would have 18 of 20.

One run of each prompt shows what can happen, not how often.

### Where it worked well

| Situation | What we saw |
| --- | --- |
| One question that needs several figures | "How did we do last quarter?" and "Put October's revenue, number of orders and best customers on one screen" each led to the dashboard in both apps. Nobody had to find a page or set a filter |
| Choosing the smaller screen | Best products, revenue by month and top customers each led to one chart in both apps, and not to a full dashboard |
| Questions that no screen can answer | ChatGPT answered the questions about competitors and profit margin without calling a tool. In both apps, I marked these answers as right: no figure was made up |
| Figures and explanation together | November's review put the cards and the 12-month trend above a written review. A fixed dashboard shows the drop of 33.7%, but doesn't discuss it |

It worked because the model has little freedom. It picks from fixed parts and named periods, and it can't send a number, HTML or a company.

### Where a fixed UI would be better

| Situation | What we saw | Why a fixed screen is better |
| --- | --- | --- |
| Keeping the screen tidy | Claude's answers were all right, but 5 of 20 showed a wrong or an extra widget. A new order also showed a table of old orders, and the comparison with last year showed a second chart | On a fixed screen, somebody decided what belongs there. In our server, nearly every tool that reads sales draws a widget, also when the model only looks something up |
| Something people check again and again, such as the sales target | For the same question, ChatGPT opened the dashboard. Claude used the summary, the settings and the order list instead | The same number should be in the same place every day, and shouldn't depend on which tool the model picks |
| Entering an order | In ChatGPT the form opened with no customer chosen and "Green Tea (not in the list)" (`chatgpt.png`) | Someone who enters many orders is faster and safer with a form that searches customers and products while they type. The model's guess became one more thing to correct |
| Finding one record | "Khan Stationers" took three searches in both apps, and ChatGPT ended with a wrong answer and no table. Our filter can't find the name with a space | A search box shows at once that nothing matches, and suggests names. In a chat, a failed search is easy to miss |
| A fixed document, such as the yearly report | Claude started our report, and then made many more calls of its own: 19 in all | A report has one agreed layout, and should be the same whoever asks. Our Workflow builds it that way, but the model still adds to it |

Following a long job, such as an import, probably belongs here too. Both apps answered "Did my order import work?" correctly, but only because somebody asked. A fixed page would show a failed row without a question. That is my judgement, not something the evaluation measured.

### The rule we take from it

- **Generative** when the question is new, mixes several things or needs an explanation, and when nothing is changed.
- **Fixed** when the task is repeated, when data is entered, or when everyone must see the same thing.
- **Both together** for Stockroom: a fixed home screen with the target, the order form and running jobs, and the chat for every other question. In our server the widgets are already fixed, and the model only chooses and fills them. The problems above came from the choosing and the filling.

### What to improve next

1. Stop lookups from filling the chat with widgets. For example, tell the model in each description to use one tool per question, or give it a way to look something up without a widget.
2. Let the customer search find "Khan Stationers" from the email `khanstationers.pk`.
3. When a product name given to the order form fits exactly one product, such as "Green Tea", choose it. Otherwise, say what didn't match.
4. Make it clearer to the model that questions about the target belong to `show_dashboard`, and then measure again in both apps.

## Reflection

- What I learned:Learn about MCP apps that you can design in your cloud networks and ChatGPT networks, and learn about three approaches to them. 
- What was hard, and how I got past it:Nothing was hard, literally. One thing I would say that was insightful to me was understanding permissions are different than clicking, and I just understood them by reading and understanding that. 
- What I will learn next on my own:And in the future, I will for sure use Gemini because of Gemini's understanding mode and inject and stuff.
