# The client: Stockroom Inventory

**Status: DRAFT, 2 January 2027. The interview and the demo are done. Four of the five acceptance tests passed, and the fifth isn't finished.**

**Who the client is: Muhammad played the shopkeeper,** because no shopkeeper or classmate was available. The answers are about a shop that Muhammad knows, but the real shopkeeper hasn't confirmed any of them. So they can guide the design, but they don't prove that anybody would buy this.

Sections 2 and 3 are proposals that the interview may change. An empty cell means "not asked yet". Nobody fills one in with a guess.

- **Client:** a retail shop with two people. (This file is public. Write the shop's name, a person's name or a phone number here only if they agree.)
- **Real business or a classmate playing one:** played by Muhammad
- **Interview on:** 2 January 2027, in writing, **demo on:** 2 January 2027

## 1. Discovery

### What we believe so far

Muhammad told this on 1 January 2027, from knowing the shop. The shopkeeper hasn't confirmed it. In the interview, ask openly first, and only then compare.

| We believe | Confirmed, or what is really true |
| --- | --- |
| The shop sells groceries, soap, shampoo and other household goods. Two people work there | Yes: the owner and one assistant |
| Stock is kept in the shop, written in paper registers, and worked out by hand | Yes. The assistant writes in the register, also what a customer asked for and didn't get |
| They notice that two or three things are short, and then phone the supplier. He comes the next day | Partly. Before a purchase the two of them count what is left, then phone |
| The helper takes the goods, the owner pays, and the goods go on the shelf | Not asked |
| A supplier comes about once a week | Yes, on Wednesdays. Some suppliers come on other days |
| In late December they ran out of a spray for pressing clothes. A customer took all their shopping to another shop | The spray was missing again on the day of the interview. The lost customer in this interview wanted sugar |
| That cost them about PKR 5,000 to 10,000 | Not confirmed. The new figure is PKR 40,000 to 50,000 of lost sales a month, over 20 to 25 missed customers |

### The interview, 30 minutes

Ask about what they **did**, not what they would like. Don't show or describe the app before minute 28: people are polite, and will say that they want it. Write down their words, in the language they use, with a translation.

| Minutes | Ask | Their answer |
| --- | --- | --- |
| 0 to 3 | What do you sell, who works here, and who decides what to buy? | Groceries and household products. The owner and one assistant. What regular customers ask for decides what is bought |
| 3 to 10 | Tell me about the last time you bought from a supplier. How did you know what was short? What did you do next? | Yesterday. "I count stuff with my assistant, like what is left and what we need to order", and then they phoned the supplier |
| | May I see the register? When did somebody last write in it, and who? | Five minutes ago, the assistant. A customer had asked for the spray, which wasn't there, and was asked to come back tomorrow |
| | Who are your suppliers, and on which day does each one come? | Local people who buy wholesale. They come every Wednesday |
| 10 to 17 | When did you last run out of something? What happened, and what do you think it cost you? How did you work that out? | Sugar. "I lost the customer." He was asked to come tomorrow, but will buy the sugar, and his other shopping, somewhere else. No amount, and no way of working it out |
| | How often does that happen in a month? And how often do you buy too much? | "Not really. It doesn't happen yet." Asked again, about the last month: 20 to 25 times |
| | Has a delivery ever been wrong, or a price different from what was agreed? How did you find out? | Once. The supplier's worker asked PKR 40 more than the price agreed with the supplier, and kept the difference |
| 17 to 23 | About how many products do you have? Which 20 or 30 sell fastest? | Hundreds, the exact number isn't known. Wheat sells most |
| | If you had to count those once a week, who would do it, when, and how long could it take? | The assistant, early in the morning or at night. About an hour |
| | Do you or your helper use Claude or ChatGPT? On which phone, and in which language? | Tried once or twice, not for the business. Samsung phones, easy English and Roman Urdu |
| | Who may see what you pay your suppliers? What should your helper not be able to do? | "This is between me and my supplier." The helper doesn't have the contacts to deal with suppliers |
| 23 to 28 | What have you tried before (an app, a spreadsheet, a till)? Why did you stop? | Nothing. Too busy building the business |
| | What do you pay each month for things like this? What would one avoided "sold out" day be worth? | Pays nothing today. Having the goods at the right time "can save around 40,000, 50,000", because people come for one product and then buy others too |
| 28 to 30 | If this worked, what would you see that you don't see today? *(These words become section 5.)* | More customers, and more branches, "because then my helpers will not need my supervision there" |

### What we learned

| | |
| --- | --- |
| The problem, in their words | "I lost the customer. I tried to ask him to come tomorrow, but he will buy sugar from another shop and other products from that same shop as well." |
| What surprised us | The register also holds what customers asked for and didn't get. And a supplier's worker once overcharged them |
| What we believed, and was wrong | That a weekly count takes 15 minutes: the client says about an hour. And that running out is rare: it happens almost every day |
| What this changes | See below |

| Heard | Today in the app | Our suggestion | Decided |
| --- | --- | --- | --- |
| What we pay is between me and my supplier | **The helper sees it**: costs and totals in orders, the stock value and the reorder form | Ask whether the helper really mustn't see them, because the helper also takes the deliveries | Leave it as it is. The client said that it doesn't matter |
| The supplier's worker asked PKR 40 too much | An order keeps the agreed cost, and the order card shows it at the door | Nothing to build. Show it in the demo. It works because the helper sees the agreed cost too | |
| A customer asked for something that isn't there | Can't be recorded | Leave it in the register for now. If the client misses it in the trial, add it later | |
| Hundreds of products, and an hour to count | 50 products in one message, and a list of what to count first | Count only the fastest 20 to 30 each week | |
| They type easy English and Roman Urdu | Never tried: all 25 evaluation prompts are in English | Try some questions in Roman Urdu in the demo | |
| The shop will use a laptop, not the phones | Works in the browser | Do the demo on a laptop. Counting at the shelf then means writing the numbers down first, and typing them in afterwards | Laptop |
| More branches later | One stockroom for each company | Stays out of scope, and the proposal says so | |
| Doesn't use Claude or ChatGPT for the business | The app lives inside one of them | The biggest risk for a sale. Set it up on the shop's laptop at the first visit, and watch them use it alone | |

### The follow-up, the same day

| Asked | Answer |
| --- | --- |
| May your helper see what you pay, when he takes a delivery? | "Yes, he can see it, it doesn't matter to me" |
| In the last month, how many times did a customer ask for something you didn't have? | 20 to 25 times |
| The PKR 40,000 to 50,000: a month or a year? Sales, or what you keep? | A month, in sales |
| Do different suppliers have different days? | Yes, some come on other days than Wednesday |
| Which phone, and which language? | Samsung phones. Easy English and simple Roman Urdu. Changed later the same day: the shop will have a laptop, and the app will be used there |

So one missed customer is worth about PKR 1,600 to 2,500 in sales. How much of that the shop keeps wasn't asked.

**Stop here if** they can't remember when they last ran out, or nobody would count once a week. Then this app doesn't solve their problem, and that is worth knowing before anybody pays.

## 2. Proposal

> **Know what is short before your supplier comes**
>
> **The problem.** Today you find out that something is finished when a customer asks for it. Then you lose that sale, and sometimes the whole shopping list.
>
> **What you get.** You and your helper ask in Claude or ChatGPT, in plain words: "What are we low on?" The app shows your own stock, and when each thing was last counted. Before the supplier comes, it tells you what to count, prepares the order, and gives you a short list to read out on the phone.
>
> **Included**
> - Your products, your suppliers and the number at which to buy more
> - Counting, recording damaged or sold goods, and the history of every change, with who made it
> - Orders: a draft, placed after the supplier agrees, and what has arrived. Each keeps the price you agreed, so you can check it at the door
> - A page with the value of your stock, what is low, what is late and what is used most
> - Two roles. Your helper can count, receive goods and write drafts. Only you can place an order, or change products and suppliers
> - Your data is kept apart from every other shop's
>
> **Not included**
> - A till, receipts, barcodes or tax reports. Keep the ones you have
> - Exact stock at every minute. The figures are as good as your last count
> - Forecasts of what you will sell
> - Messages to suppliers. You phone, as today
> - A second shop or storeroom, customer credit, and bookkeeping
> - Claude or ChatGPT itself. You need an account with one of them
>
> **How we start**
> 1. Set-up together, about an hour: your 20 to 30 fastest products (such as wheat, sugar and the spray), your suppliers, and the first count.
> 2. Four weeks of use, with one count a week before the main supplier comes. I phone you once a week.
> 3. We go through the five tests that you wrote (section 5). If they don't pass, you owe nothing for the month.
>
> **What I need from you:** one hour for the set-up, up to an hour a week for your helper to count, and honest complaints.
>
> **Price:** PKR 5,000 once for the set-up, then about PKR 1,400 a month. Stop whenever you like.

**To decide before sending it (Muhammad):** the four weeks, the weekly phone call and "you owe nothing" are suggestions, and they cost your time. "Up to an hour" is the client's own estimate.

## 3. The price, and the costs behind it

The full reasoning, with sources, is in [NOTES.md](NOTES.md), Part 4. At $1 = PKR 276.

| | Each month | Where it comes from |
| --- | --- | --- |
| **The shop pays (Pro)** | **$5.00** (about PKR 1,400) | 1,000 calls a month. We estimate that two people use about 310 |
| Payment fees | $0.61 | Stripe: 2.9% and $0.30, 1.5% for a foreign card, 1% to change currency, 0.7% for subscriptions |
| **Left from each shop** | **$4.39** | |
| Cloudflare | $0 to start, $5 for all shops together once people depend on it | The free plan stops at its daily limit, the paid one doesn't |
| Neon | $0 to start, about $9.50 for all shops together later | The free plan has 100 compute hours a month. Later: 90 hours at $0.106 |
| **Break-even** | **2 shops, or 4 when Neon is paid too** | Without our own time |

- **The set-up fee** (PKR 5,000, about $18) pays for the first visit. It is paid by hand.
- **Our time is the real cost.** At half an hour of help a month for each shop, $4.39 pays less than $9 an hour. So shops must mostly help themselves.
- **For the shop:** the client puts the sales lost by running out at PKR 40,000 to 50,000 a month. If the shop keeps 10% of a sale (our assumption, not asked), that is PKR 4,000 to 5,000. Then PKR 1,400 is earned back when the app prevents about a third of those losses. It won't prevent all of them, because some customers ask for things that the shop never sold.
- **Payment today:** Stripe runs in test mode only, so the first shops pay by hand.

| | The client's answer |
| --- | --- |
| What they said when they heard the price | "1,400" |
| What they would compare it with | |
| Agreed price, or why not | PKR 1,400 a month, as we understand it. Nothing was said about the PKR 5,000 for the set-up |

## 4. The live demo

Use the three-minute script in [NOTES.md](NOTES.md), Part 4, on staging, with the sample shop loaded the same day. Then hand over the laptop and say nothing for five minutes. What they do matters more than what they say.

| | Notes |
| --- | --- |
| Date, who was there, which app and device | 2 January 2027. Muhammad, as the shopkeeper, on a laptop, in Claude and ChatGPT, with a made-up shop of 5 products |
| Their first question or their first sentence | |
| What they typed first, in their own words | |
| Where they stopped, or asked for help | *Seen by us:* the first count wasn't saved, because neither app had the permission to record stock yet. And after the second count, the table on the screen still showed 0, because it had opened just before the count was saved |
| What they liked, in their words | "I like that I don't need to install another app. I can use this with my Claude and ChatGPT." |
| What they didn't like or didn't believe, in their words | No clear complaint. "The time that you are confused is not the time that you are going to learn. I am repeating this to myself." |
| What they asked for that isn't there | That it "doesn't require my input", and "can operate on its own without me needing, like it can see the environment" |
| Would they use it next week? What did they say exactly? | |

| Feedback | What we do about it | Why |
| --- | --- | --- |
| It should work without my input, and see the shop by itself | Nothing now. The weekly count stays (our suggestion) | It can't see a shelf. That needs a till, a scanner or a camera, and the proposal leaves those out. It is the clearest wish for a later version |
| The table showed 0 right after a count | Nothing before the submission. Later: say in the answer that an open table is older than the count (our suggestion) | The count was saved correctly, but the screen looked as if it wasn't |
| The first count was refused | Allow "Record stock" when the app asks. Say so at the set-up visit (our suggestion) | An app gets only the permissions that the owner allows |

## 5. Five acceptance tests

**The client says them, we only write them down.** Ask: "What must it do in front of you, so that you would say: yes, this works?" If they get stuck, go back to a story from section 1: "That day with the spray: what would you have wanted to see, and when?"

A sentence is ready when two people would agree on whether it passed. "It is easy" isn't ready yet. Ask: "How would you notice that it's easy?"

Together, the five should bring up these kinds of questions, because the answers are also checked in [verification/oracle.md](verification/oracle.md): an amount of money, a "most" or "least", a day (late, or not counted), something with no result, and another shop's data. Ask about a kind that is missing. Don't write the sentence for them.

| # | In the client's words | We agree that it passed when | Passed or failed | On, and what happened |
| --- | --- | --- | --- | --- |
| 1 | "Make sure stock value at cost" | The stock value on the dashboard is the same as the amount that the client worked out by hand | Passed | 2 January 2027, production, Claude and ChatGPT. The dashboard said PKR 25,470 |
| 2 | "Stock value at cost, open orders, late orders, and low items" | The dashboard shows these four figures together, and each is right | Passed | 2 January 2027, production, Claude and ChatGPT. 0 open orders, 0 late orders, 3 low items of 5 |
| 3 | "Both" (asked: a late order, or something not counted lately?) | It names an order that is late, and a product that nobody counted in 7 days. When there are none, it says 0 | Passed, for a shop with nothing late | 2 January 2027, production, Claude and ChatGPT. Both figures said 0. A shop with a late order wasn't tried |
| 4 | "Clearly tells that it found nothing, with a clear thing that it's not there or something like that. That clearly communicates the message, so I can save my time." | Asked for a product that the shop doesn't have, it says so in words, and shows no other product in its place | Passed | 2 January 2027, production, Claude. Asked for umbrellas, which the shop doesn't have |
| 5 | "My data must never be shared with someone else, and someone else's data should never be merged into my data, so it creates confusion in my system and wastes my time." | A count changed in one company changes nothing in the other, and a question about another shop's stock shows none of it |  | 2 January 2027, production. Shampoo was counted as 7 in the second company, and the database still has 30 in the first. The client hasn't asked the first company's app since then |

The first column is the client's own answer, of 2 January 2027. We proposed when each one counts as passed. The client tried them on 2 January and said "All the past", which we read as "all passed".

**How the client tries them:** the client types, on their own device, without help. One try counts. A test that failed stays "failed" with its date. After a fix, add a second line with the new result.

**Where:** planned on staging. Tried on production instead, in two made-up shops, because those were ready.

**Signed off by the client:** `________`, on `________`
