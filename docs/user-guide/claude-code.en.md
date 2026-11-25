[中文](claude-code.md) | **English**

# Claude Code

Screenshots show the Chinese interface; the labels in the text are the English ones.

If Claude Code is installed on this computer, task and project owners can work through it. For example, you can hand coding work to it, on your own subscription quota; ergo still records every tool call, and still blocks risky ones or asks you about them.

A Claude Code session already open in a terminal can also be handed to ergo to continue, and handed back to the terminal when it's done. It can also go to the official app, so you can keep talking to it on your phone when you're out.

Only task and project owners can use Claude Code. The secretary can't switch.

This chapter covers connecting it, creating and taking over sessions, and handing them back and forth. By the end you can have Claude Code work under ergo's management. What it can and can't do is gathered in [the last section](#what-it-can-and-cant-do).

## What you need first

1. Install Claude Code on this computer and sign in. ergo uses your local sign-in and subscription quota, and your own configuration (CLAUDE.md, skills, MCP, hooks) loads as usual.
2. Open **Settings · Capabilities · Components** and find **Claude Code integration**. If it says **Installed** or **Available**, you're set. If it says **Not installed**, click **Install**; that downloads about 120 MB.
3. Open **Settings · Capabilities · Plugins** and find Claude Code. If it says **Running**, you're set. If it says **Off**, click **Turn on**.

After that, the new task and new project dialogs get a **Runtime** row. pi comes with ergo; the other one is Claude Code.

**Good to know**

- Without the component, Claude Code under **Runtime** is grayed out, the line below says **Needs “Claude Code integration”**, and **Install ›** takes you straight to the Components page.
- If you run ergo from source, the Plugins page says which command to run in which folder to install it.
- When the plugin is off, owners using Claude Code no longer start. Tasks in progress become **Waiting for me**, with the note **The Claude Code plugin isn't enabled**, and carry on once it's turned back on.

## Creating a task that uses Claude Code

**Where to open it:** Tasks · **+ New task** at the top right.

![Claude Code selected in the New task dialog](images/claude-code/01-new-task.png)

1. Click **+ New task**. The dialog opens.
2. Pick the approach: Plain task, Workflow or Long-running task.
3. In **What to do (the first line becomes the title)**, write clearly what needs doing.
4. Pick an option under **When**. If you pick **Just remind me**, the rest below goes away.
5. Under **Runtime**, click **Claude Code**. **Take over a Claude Code session…** and **Working folder** appear below.
6. For **Working folder**, pick one of two:
   - **New in default folder**: creates a new subfolder named after the title, with a number added if the name is taken. You can change **Subfolder name**, and the line below says where it will be created. If no default folder is set, this option says **ergo's working folder**.
   - **Existing folder**: enter the path, starting from the drive letter, such as `D:\code\ledger`, or click **Choose folder…** next to it and click your way to the folder. Click one under **Recently used:** to fill it in.
7. Leave **Projects involved (pick any)** at **No project**.
8. Click the button at the bottom. For a plain task it says **Start plain task**, for a workflow **Start workflow**, and for a long-running task **Start long-running task**.

After clicking you see a short message, and a new card appears on the task board, marked **Claude Code**.

**You can just say**

- Use Claude Code to add a monthly summary to the ledger's export
- Use Claude Code to fix the export bug in D:\code\ledger

**Good to know**

- If you pick just one project, the task counts as that project's internal task and uses the project's runtime. **Runtime** and **Working folder** no longer show.
- A path that doesn't exist, is a file, or is inside ergo's data or program folder isn't accepted. The dialog says why on the spot.
- Deleting the task doesn't delete this folder.
- A plain task counts as done after one round of work. To have it continue, keep talking in the task.

## Creating a project that uses Claude Code

**Where to open it:** Projects · **+ New project** at the top right.

1. Click **+ New project** and write a sentence in **What project do you have in mind (something long-term)**.
2. Under **Runtime**, click **Claude Code**, then pick **Working folder**, same as for tasks.
3. Click **Hand to ergo**. The name on the button is the one you gave your assistant.
4. The secretary shows a project suggestion card that says **The owner runs on Claude Code**.
5. Click **Start project**. The project starts as Preparing, and the owner speaks first to go through the charter Q&A with you.

**You can just say**

- Start a project: turn the home wiki into a searchable site, with the owner on Claude Code

For what happens after that, see [Projects](projects.en.md).

## Setting a default folder

**What it is:** New Claude Code tasks and projects all go under this folder, each in its own subfolder. You don't have to choose each time.

**Where to open it:** Settings · Capabilities · Claude Code.

![The Claude Code page in Settings](images/claude-code/06-default-folder.png)

1. Enter a path under **Folder**, such as `D:\work\claude`. You can also click one under **Recently used:**.
2. Click **Save**. It says **Saved: new Claude Code tasks and projects get a subfolder here**.
3. If you don't want it any more, click **Clear**.

**Good to know**

- It must start from the drive letter, and the folder must already exist. Anything inside ergo's data or program folder isn't accepted.
- Changes only affect what's created later; what already exists stays as it is.
- When it isn't set, new tasks use the working folder ergo sets up for them, and projects keep theirs in the project records.
- This page comes with the Claude Code plugin. When the plugin is off, it isn't in the Settings list.

## Taking over an existing session

**What it is:** You're midway through something with Claude Code in a terminal, and want ergo to continue it. The working folder and how far the conversation got stay as they were.

**Where to open it:** In the New task or New project dialog, after picking Claude Code under **Runtime**, click **Take over a Claude Code session…**.

![The Take over a Claude Code session dialog](images/claude-code/02-takeover.png)

1. Click **Take over a Claude Code session…**. It lists the sessions on this computer, the ones you see with `/resume` in a terminal. Each row shows the title, working folder, branch, recent activity and size. If the list isn't up to date, click **Refresh**.
2. Click a session. Below it says **Uses the session's original working folder: …**.
3. See whether the row has a small tag:
   - **No tag**: idle, take it over directly.
   - **In use**: it's open in a terminal, or a background session is running. Go close it there and click **Refresh**, or tick **Take over a fork (the original stays as it is)**.
   - **Held**: another ergo task or project holds it. To take it over you have to tick the fork option.
4. When taking over as a task, write a sentence in **What should it do next**; this is required. When taking over as a project, **What the project should become (optional; the session title is used if empty)** can stay empty.
5. Click **Take over**. With fork ticked the button says **Take over a fork**.

Taken over as a task, it starts working right away. Taken over as a project, it's created directly, with no card from the secretary. The session first lists the backstory: the last few dozen messages from Claude Code. The backstory is only for you to see and doesn't count as new input.

**Good to know**

- Claude Code sessions have no lock. If two sides write at once the session forks, and what one side said is lost. That's why a session in use can't be taken over directly.
- While it's taken over, only ergo writes to this session. Don't open it in a terminal again.
- If the session's original working folder is gone, it can't be taken over.
- Made a mistake and want to go back? Click **Back** to return to the original dialog.

## Handing back to the terminal, and taking it back

**What it is:** You want to go back to using a taken-over session by hand in the terminal for a while.

**Where to open it:** Click ⚙ in the title bar of the task details or the project owner's session, and find the **Runtime** section.

![The Runtime section in the owner's settings](images/claude-code/03-gear-runtime.png)

1. Click **Hand back to Claude Code**. It says **Handed back: you can continue in Claude Code**.
2. Carry on in the terminal. ergo doesn't write to this session during this time, and talking here gets the message **take it back in ⚙ before continuing**.
3. When you're done, first close the session in the terminal, then go back to ⚙ and click **Take back to ergo**. It says **Taken back: continuing this session**.

**Good to know**

- You can't hand it back while it's in the middle of a turn. Wait for the turn to finish, or stop it first.
- Before taking it back, ergo checks that the session isn't open somewhere else. If it is, it won't take it back, and says where it's open.

## Handing to the official app, and taking it back

**What it is:** You're heading out and want to continue this session on your phone or on claude.ai. Both taken-over sessions and ones ergo started itself can be handed over.

**Where to open it:** The same ⚙ · Runtime.

![How it looks when the session is in the official app](images/claude-code/05-gear-remote.png)

1. Click **Hand to the official app**. Wait a few seconds to half a minute; the button says **Handing to the official app…**.
2. Once it works, this section gains **Open in the official app** and a link. The task card says **Waiting for me · In the official app**.
3. Open the link and continue in the official app.
4. To bring it back, go to ⚙ and click **Take back to ergo**. The background session over there stops, and the same session continues here.

While it's in the official app, nothing here writes to this session, and talking here asks you to take it back first. What's said and which tools are called over there, ergo copies here about once a minute, labeled **In the official app**.

**Good to know**

- This only works with a subscription sign-in, and Claude Code on this computer must be signed in.
- If the session is still open in a terminal, it can't be handed over; it says why, and the session stays here.
- A session with no messages yet can't be handed over. It says **Say something here first, then hand it over**.
- The turns said here while it was taken over may not show in the official app.
- Handing it over again wakes the same background session, with the same link.

## Choosing a model, permission mode and thinking level

**Where to open it:** ⚙ · Runtime, the three dropdowns below. All default to **Follow Claude Code's own settings**.

1. **Model**: the list is what Claude Code itself reports. Until it has started once, it lists Opus, Sonnet and Haiku.
2. **Permission mode**: see the table below.
3. **Thinking level**: Low, Medium, High, Very high, Max.

After a change it says **Saved; applies from the next turn**.

| Permission mode | What it does |
|---|---|
| Follow Claude Code's own settings | Uses what your Claude Code settings say |
| Default (your allow rules) | Follows the allow and deny rules in your settings |
| Accept file edits automatically | File edits no longer need confirming |
| Plan mode (read-only, plan first) | It only reads, makes a plan, and shows a card for your approval |
| Auto (the model decides) | The model decides whether to allow it |
| Don't ask (deny anything not allowed) | Anything not already allowed is denied |

**Good to know**

- Whichever you pick, every tool call goes through ergo's guard first. What the guard blocks can't be opened up here, and the allow rules in your Claude Code settings can't get around it either.
- Once the guard allows something, if Claude Code itself wants to ask a person, ergo just allows it and doesn't ask you again. To be asked, tighten it under [Watch categories](settings.en.md#watch-categories).
- There's no option that allows everything.
- With **Don't ask** selected, a newly authorized folder can only be read after the next process start.

## Switching runtime

**What it is:** Moves an existing owner from pi to Claude Code, or back.

1. Pick the other one in the dropdown at the top of ⚙ · Runtime.
2. **Switch to X?** pops up; click **Switch**. It says **Switching to X**.

Once the current message is done, the old one writes a handoff summary, and the new one starts a fresh session and continues from it. Earlier chat stays where it is.

## Slash commands

**Where to open it:** In the session of an owner using Claude Code, type `/` in the input box.

![Slash command suggestions in the input box](images/claude-code/04-slash.png)

1. Type `/` and suggestions pop up, listed in groups. The selected row's description expands in full.
2. Keep typing to filter, or use the arrow keys to choose. On a phone, tap a row to select it, or tap the ⓘ on the right just to read the description.
3. Once selected, the command goes into the input box. To add arguments, keep writing, such as `/compact focus on the database changes`.
4. Send.

| Group | What's in it |
|---|---|
| ergo commands | ergo's own, such as `/workflow` and `/task`. Listed only in sessions where they work |
| Skills in ergo's toolkit | Skills in this task's or project's toolkit, written as `/ergo:<name>` |
| Claude Code commands | Commands Claude Code itself reports, such as `/compact`, `/context` and `/review` |

**Good to know**

- Apart from ergo's own commands, everything goes to Claude Code as is.
- Descriptions not in your language are replaced with ones that are, with the original written below. Your own commands show the original first, and switch once translated.
- Typing a skill's name, like `/weekly-report`, also works; it's converted to `/ergo:weekly-report`. If it has the same name as one of Claude Code's own commands, Claude Code's own is used.

## Its questions become ergo cards

When Claude Code needs to ask you something, a card appears in its session and in the Inbox.

- **Multiple choice**: options come with descriptions, some let you pick several, and if none fit, write under **None fit? Write your own**. Click **Submit answers** or **Don't answer**.
- **Plan**: click **Approve**, or click **Send back** and write what to change under **Add a note (when sending back, say what to change)**.

Cards still unanswered when the turn ends are void.

## Rolling back

When the session is zoomed out, the ↶ to the left of a row still works. Claude Code starts another session from before that message and continues there; the original stays as an abandoned branch you can switch back to.

Files it changed with Write or Edit are restored to how they were before that message. Changes made through Bash can't be traced. You can't roll back past the backstory imported at takeover. To see how to do it, see [Talking to the secretary](chat.en.md).

If the abandoned part already did things outside, ergo lists them for the new session and notes which files were restored, so it won't do them again; if it was only talk, nothing is added.

## Good to know

- Every tool call's arguments and results are recorded in ergo, including calls inside subagents.
- Its built-in to-do list, spawning subagents, using skills and other things inside the session work as usual. Tools it doesn't recognize (such as an MCP server you configured yourself) are judged as **Unknown write**.
- It can call all of ergo's tools (submitting plans, reporting progress, sending attachments, web search, MCP servers in the toolkit), and each call still goes through the guard.
- It uses your subscription quota. `ANTHROPIC_API_KEY` is removed from the environment it gets, so it won't quietly switch to pay-as-you-go billing.
- Scope review still uses ergo's own model.
- ergo doesn't touch your `~/.claude` or the project's `.claude/`.
- Newly authorized [folders](browser.en.md#authorized-folders): the next call is judged against the new list. But in the **Don't ask (deny anything not allowed)** permission mode, they can only be read after the next process start; and in this mode, reading elsewhere through Bash never works.

## What it can and can't do

The scope of taking over and handing back, all in one place. For how to do each thing, see the sections above.

**What it can do**

- **Which sessions**: the ones `/resume` shows in a terminal on this computer, up to 100. Sessions run with `claude -p` and ones ergo started itself aren't listed.
- **Where it carries on**: in the session's original working folder, which is also what the guard treats as the working folder. If that folder is gone, or is inside ergo's data or program folder, the session can't be taken over.
- **What it becomes**: a plain task that carries on right away, or a project created directly, with no card from the secretary; the project's owner carries on once you say something in its session.
- **How far the conversation got**: Claude Code carries on with the session's own context. At the top of the session ergo lists the most recent stretch (up to 60 messages), for you only: it doesn't count as new input and isn't saved as memory material.
- **Sessions in use**: one open in a terminal or running as a background session isn't taken over directly, and neither is one another ergo task or project holds. You can take over a fork of any of them; the original stays as it is.
- **Who records**: while ergo holds the session, only ergo writes to it. Every message, and every tool call's arguments and results (inside subagents too), is recorded in ergo, and usage goes into the ledger.
- **What the guard covers**: every tool call goes through ergo's guard first, and the allow rules in your Claude Code settings can't get around it. The same goes for its calls to ergo's tools and the MCP servers in the toolkit.
- **Handing back and taking back**: hand it back to the terminal in ⚙, and take it back when you're done. Before taking it back, ergo checks it isn't open somewhere else.
- **Handing to the official app**: both taken-over sessions and ones ergo started can go there, so you can keep talking on your phone or on claude.ai, then take it back. It's only ever on one side at a time.
- **Rolling back**: a new session forks from before that message and carries on; the original becomes a branch you can switch back to. Files changed with Write or Edit go back to how they were before that message.
- **Whose quota**: the subscription you're signed in with on this computer. `ANTHROPIC_API_KEY` is removed from the environment it gets.
- **Your configuration**: CLAUDE.md, skills, MCP and hooks load as usual. ergo doesn't touch `~/.claude` or the project's `.claude/`.

**What it can't do, or does with limits**

- **Sessions have no lock**: if you open one in a terminal while ergo holds it, ergo can't tell. If both sides write, the session splits and what one side said is lost.
- **When ergo can't tell whether a session is in use**: for example when the `claude` command on this computer won't run, every session counts as in use, and you can only take over a fork.
- **Only taken-over sessions can be handed back**: sessions ergo started have no **Hand back to Claude Code**; they can only go to the official app.
- **No handing back mid-turn**: wait for the turn to finish, or stop it first.
- **Switching to pi cuts the link**: once a taken-over owner is switched to pi in ⚙, it no longer carries on the original session and can't hand it back.
- **Handing to the official app**: the current turn is interrupted, and after you take it back the owner waits for your next message. It only works with a subscription sign-in. The turns said here while ergo held it may not show in the official app.
- **While it's in the official app**: it runs as Claude Code's own background session, so tool calls there don't go through ergo's guard, and ergo's tools aren't available. ergo copies what happened about once a minute, and tool calls are recorded as a summary only, without their full content.
- **Rolling back**: files changed through Bash can't be traced. Rolling back to the start of a stage or step doesn't restore files. You can't roll back past the backstory imported at takeover.
- **What the guard can't split apart**: commands in its PowerShell tool are always judged as **Unknown write**. MCP servers you configured yourself, and the MCP resource, scheduling and worktree tools, are judged the same way.
- **Spawning subagents**: when it asks for a subagent to run in the cloud or in a separate worktree, the guard doesn't judge that separately; it's treated like any other subagent.
- **When it wants to ask you something itself**: once the guard has allowed the call, ergo just allows it and doesn't ask you again.
- **The Don't ask permission mode**: a newly authorized folder can only be read after the next process start, and reading elsewhere through Bash never works.
- **Still on ergo's own model**: scope review.
- **Who can use it**: only task and project owners. The secretary, subagents and reviewers are still pi.

## Related

- [Skills, MCP, toolkits and plugins](skills-mcp-plugins.en.md): what to set up for Claude Code in a toolkit.
- [Tasks](tasks.en.md), [Projects](projects.en.md): the three approaches, starting projects and acceptance.
- [Settings · Watch categories](settings.en.md#watch-categories): which operations ask you.
