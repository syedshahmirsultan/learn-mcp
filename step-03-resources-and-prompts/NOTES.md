# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.shahmirsultan-learn-mcp.workers.dev/mcp

The step 2 notes server, extended with the other two MCP primitives. Each note is now also a resource at `note://{id}` that the user or app can attach to a chat, and creating or deleting a note sends a `resources/list_changed` notification to clients listening on a `subscriptions/listen` stream. It also offers one prompt, `summarize_notes`, with an optional hashtag `tag`, which tells the model to summarize the notes using the tools and resources. It has its own KV namespace (`learn-mcp-step-03-notes`), so steps 1 and 2 keep running unchanged.

## The summarize_notes prompt

`summarize_notes` (in `src/prompts/summarize-notes.ts`) takes one optional argument, `tag`. Notes have no tag field, so a tag is a hashtag written in the note's title or body, such as `#pricing`. You can type it with or without the `#`.

The prompt does no work itself. It returns one user message that tells the model to:

1. call `list_notes` to get the note IDs and titles,
2. read each note through its `note://{id}` resource, or call `get_note` if the client can't read resources,
3. keep only the notes containing the hashtag, if one was given,
4. write a short summary that names the note behind each point, and say so plainly if no note matches.

It also tells the model to only read, never create or delete. So picking the prompt is the same as the user typing that request, with the wording done well every time.

## Why MCP prompts are rarely used today

- **Only the user can start one.** A prompt is user-controlled. The model can't see or choose it in the middle of a task, so it helps only when the user knows it exists, finds it in a menu and picks it. Tools and good tool descriptions cover most of what users actually ask for without that step.
- **Clients show them differently, or not at all.** The spec says hosts usually surface prompts as slash commands or menu items but doesn't require any UI. Each client decides whether and where to show them, so the same prompt can be a slash command in one app, an attach menu entry in another, and invisible in a third. A server author can't count on it being found. Prompt 6 checks this in claude.ai, Claude Desktop and ChatGPT, with the MCP Inspector as the fallback.
- **It's a fixed template.** The messages are built once from string arguments when the user picks the prompt. They can't adapt as the task unfolds, and they carry no files or step-by-step procedure beyond their own text.
- **Skills now do the job better.** Prompts are still in the 2026-07-28 spec, but for a reusable procedure the model should be able to find and load on its own, a skill fits better. That's why this bootcamp keeps prompts to this step and teaches skills in step 10.

## How a skill served over MCP (step 10) differs

| | MCP prompt (this step) | Skill over MCP (step 10) |
| --- | --- | --- |
| **Who picks it** | The user, from the client's prompt menu or slash commands. | Usually the model, which matches the task against each skill's name and description. A user can also ask for one by name. The host decides, and asks the user to approve a server's skill before using it. |
| **When it loads** | In full, the moment the user picks it, and its messages go straight into the conversation. | In stages (progressive disclosure). `skills/list` gives only names, descriptions and a file manifest. The full `SKILL.md` is read (as a `skill://` resource) only when the skill is selected, and supporting files only when the skill needs them. Hosts must not fetch skill files ahead of need. |
| **What it carries** | A few messages built from string arguments. | Instructions plus optional files (examples, templates, reference data), versioned next to the server's tools, and from step 10 per company, served only to that company. |
| **Across clients** | Depends on each client building its own prompt UI, and the model can't fall back to it on its own. | Uses the same `SKILL.md` format Claude and other agents already load as skills, and is delivered through ordinary MCP resources. A client that supports the extension loads it the same way, with no special UI, and the model uses it whenever the task fits. Support is still rolling out, so check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix). |

In short, a prompt is a shortcut the user has to remember, and a skill is know-how the model reaches for when it needs it. That's why skills work better across clients.


## Reflection

- What I learned: I learned about resources and prompts in an MCP server and what the uses of these two things are as well, like where to use tools and where resources are used. 

- What was hard, and how I got past it: Honestly, nothing was hard in this part. 

- What I will learn next on my own: I will explore skills for how they replaced prompts in MCP.
