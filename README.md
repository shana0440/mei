# mei

mei is a personal assistant that runs as a daemon on your machine.

## Usage

Requires Node 24, git and [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) (`pi-bolt` on your PATH, signed in to a model provider). With Nix, `nix develop` provides all three.

```sh
npm install
npm run daemon
```

The first start creates mei's home, `~/.local/share/mei`, described under [Home](#home). With the daemon running, in another terminal:

```sh
npm run chat -- "hi"            # send mei a message and print its answer
npm run chat -- --debug "hi"    # also show where the message went and the work as it happens
npm run status                  # list pending, running and recent messages, and the sessions in short-term memory
```

mei does one agent run at a time, oldest first: a message waits while an earlier message, a scheduled prompt, a closing session being summarized or [dream](#dream) is in progress. [Command schedules](#schedules) need no agent and run alongside, and so do [background tasks](#background-tasks), one at a time in a lane of their own.

mei keeps one session per task. For every message it looks at the last 10 messages, the way you see them in a chat, and decides whether you are following up on one of them or starting a new task. It prints the session's topic and role in brackets before the answer:

```
$ npm run -s chat -- "Remember the word walrus for a word game. Reply ok."
[Remember word walrus · chat]
ok
$ npm run -s chat -- "What is 17 times 3? Just the number."
[Multiply 17 by 3 · chat]
51
$ npm run -s chat -- "Back to the word game: spell the word backwards."
[Remember word walrus · chat]
s-u-r-l-a-w
```

A session stays open for 30 minutes after its last message (`[idle] after_minutes`). After that the session is closed, and a message on the same subject starts a new session, which does not see the old conversation. This keeps sessions short, so a message never pays to reload a long conversation whose prompt cache has expired.

A subject outlives its sessions through memory, in two kinds. When a session closes, mei writes a detailed summary of it: what you asked, what was decided, your corrections and what is left. These summaries are short-term memory, and every new session is given them, so coming back to a subject picks up where it stood:

```
$ npm run -s chat -- "Plan a three-day trip to Kyoto. One theme per day."
[Kyoto trip plan · chat]
Day 1: temples ...
$ # more than 30 minutes later
$ npm run -s chat -- "For the Kyoto trip, swap day one and day three."
[Kyoto trip plan · chat]
Day 1 is now ...
```

Every night, [dream](#dream) consolidates the summaries into long-term memory, the notes and task files in `memory/` in the home, and they leave short-term memory. A new session reads long-term memory as it needs it. Following up on a session whose summary is already consolidated carries over only its topic. The instructions for the summary are in `prompts/summarize.md` in the home.

What must not wait for a session to close, mei writes down at once in `notebooks/` in the home: something you ask it to remember, a correction, a decision. A session opened a minute later can already read it. Memory stays what mei relies on: each night dream brings `memory/` up to date with what the notebooks hold that still matters, and leaves the notebooks as they are, a record mei looks things up in. Until then, the summaries of closed sessions carry changes to new sessions, and they override `memory/` where the two differ. Project work stays in the project's folder; lessons mei needs to remember go in its home notebooks. See "Notebooks" in mei home's `AGENTS.md`.

The topic and the debug output go to stderr, so `npm run -s chat -- "hi" 2>/dev/null` prints the answer alone. Ctrl-C stops waiting; the message is still answered, and `npm run status` shows the result.

## Reset memory

With the daemon running, use `npm run memory -- reset --yes` to permanently clear long-term memory, notebooks, chat transcripts, session summaries and conversation logs. There is no undo. Settings, instructions, projects, skills and prompts are kept, and so is work that is still to come: schedules keep their next run and last run, and waiting background tasks and watched scripts carry on with the records and logs they need. While an agent is running, the reset refuses; wait for it to finish and try again.

## Home

Everything that belongs to your mei is in one directory, `~/.local/share/mei`. Set `MEI_HOME` to keep it somewhere else.

| Path | What it is |
|---|---|
| `AGENTS.md` | operating instructions |
| `CHARACTER.md` | the default character: how the voice rewrites answers, in what language, tone and style |
| `PROJECTS.md` | the locations on your machine and what each is for |
| `config.toml` | settings |
| `board.toml` | the columns of the [task board](#task-board) |
| `jobs/`, `workers/` | the [workers](#workers) who take cards from the board, and their jobs |
| `prompts/` | `summarize.md`, `dream.md` and the prompts of your own schedules |
| `memory/` | what mei remembers about you and your unfinished tasks |
| `notebooks/` | what mei wrote down during a conversation, to look up what it does not remember |
| `.agents/skills/` | mei's skills |
| `state/` | what the daemon stores, described below |

When the daemon starts, it copies each of these files that is missing from `template/` in this checkout. A file that exists is left alone, so the home is yours to edit. Scheduled runs and memory writing start in the home; a chat session starts in the folder the router picked for it.

A newer checkout can bring newer prompts and skills that an existing home does not get on its own. `mei update` (or `npm run update`) lists every file in `template/` that is missing from the home or differs from it, and replaces the ones you select with the template's version. What you changed in a replaced file is lost, so leave your own files, like `config.toml` and `CHARACTER.md`, unselected. It works while the daemon is stopped.

Edit `CHARACTER.md` to change the assistant's communication preferences. To keep several characters, write each in its own file and point `[character] file` at the one to use. The file is read for every answer, so changes apply to the next message without restarting the daemon. Memory reset preserves it. The executable and service remain named `mei`, regardless of the assistant's name. Keep operating instructions in `AGENTS.md` and identity and communication preferences in `CHARACTER.md`.

`state/` holds the message history and session summaries in `mei.db`, the conversations in `sessions/chat/`, and the routing decision and full event stream of each answer and scheduled run in `logs/<message number>.jsonl`. For an answer and a notified scheduled result, the log ends with a `mei_voice` line holding the working agent's `original` answer and the `voiced` one you received; compare them to improve `CHARACTER.md`.

## Configuration

`config.toml` in the home holds the settings. Change them with `mei config`:

```sh
mei config                                    # open config.toml in $VISUAL or $EDITOR
mei config get character.file                 # print one value, as <table>.<key>
mei config set character.file characters/pirate.md
```

Both `mei config` and `set` check the result the same way the daemon does before saving it, and reload the daemon if it is running. When the check fails, `mei config` offers to reopen your draft, and `set` changes nothing. `set` keeps the rest of the file and its comments as they are; a value is read as TOML when it is one (`true`, `45`, `"quoted"`) and as text otherwise. Schedules are changed with `mei schedule` or in the editor. `mei config` also works while the daemon is stopped, which is how to fix a config that keeps it from starting.

If you edit `config.toml`, `board.toml`, `jobs/` or `workers/` yourself, run `mei reload` (or `npm run reload`) to apply the changes without restarting the daemon. Invalid configuration reports an error and leaves the current settings and timers unchanged.

Reload updates roles, models, character settings, idle timeouts, the dream time, the background timeout and schedules. Unchanged schedule times are preserved; changed intervals start from the reload time. Active idle timers are adjusted to the new timeout. Work already running finishes with its original settings; queued work uses the new settings. Already queued scheduled runs keep their original schedule payload.

`AGENTS.md`, `CHARACTER.md`, `PROJECTS.md`, skills and prompt files are read on each relevant agent run, so edits need no restart or reload. A running agent is not interrupted, and reload does not clear session history or memory. Changes to `MEI_HOME`, the service environment or daemon code still require a restart.

```toml
[roles.chat]                 # one block per role; add as many as you like
model = "anthropic/claude-haiku-5-5"   # model for this role, as provider/id; empty uses Pi's default
use = "casual conversation, quick questions, language practice"   # tells the router when to pick it

[roles.coder]
model = "anthropic/claude-opus-5-5"
use = "writing or changing code, debugging"

[router]
model = "anthropic/claude-haiku-5-5"   # model that decides which session a message belongs to
default_role = "chat"    # role used when the router fails or picks no known role

[character]
name = "Mei"             # the name the voice answers as
file = "CHARACTER.md"    # the character to speak as, relative to the home; point it at another file to switch
enabled = true           # rewrite each answer in the voice of the character file; false sends the working agent's answer as is
model = "anthropic/claude-haiku-5-5"   # model that does the rewriting

[idle]
after_minutes = 30       # a session this quiet is closed and summarized; a later message starts a new session
model = "anthropic/claude-haiku-5-5"   # model that summarizes a closed session

[dream]
daily_at = "03:00"       # local time HH:MM when the day's summaries are written into memory/
model = "anthropic/claude-haiku-5-5"   # model that writes them

[background]
timeout_minutes = 30     # stop a background task running longer than this and send its error; left out means 30
```

Each message goes through up to three runs:

1. The router picks the session. For a new session it also picks a role, from the roles' `use`, and a folder: a `Path` from `PROJECTS.md`, a folder inside one, or the home. The session keeps its role and folder, and so does a new session that continues a closed one.
2. The working agent uses the role's model from `config.toml`, or Pi's default if it is blank. Pi starts in the session's folder and loads its usual instructions and skills there. The agent also follows mei's home `AGENTS.md`, with its relative paths resolved from mei's home, and gets the short-term memory. Background agents follow the same instructions.
3. With `[character] enabled`, the voice rewrites the answer as the character file asks, under the `name` set in `[character]`. It sees the last four things it said to you across all topics, chat answers and scheduled results alike, with how long ago each was, so it can tell when it is changing the subject. It has no tools. All of its instructions are in the character file, so a character file of your own should keep what the default `CHARACTER.md` says about replying with the rewritten answer only, keeping facts exactly and treating what the answer says was done as done. If it fails, you get the working agent's answer.

Summaries are written from the working agent's transcript, so memory holds the original answers. The voice follows the character file and its `name` alone. The instructions for the router's decision are in `prompts/route.md` in this checkout.

## Dream

At `[dream] daily_at`, 03:00 by default, dream writes the summaries waiting in short-term memory into the notes and task files in `memory/`, and updates `memory/MEMORY.md`. When it succeeds, those summaries leave short-term memory; summaries written during the run wait for the next one. A failed run keeps them for the next night. With no summaries waiting, it does not run. `npm run status` shows how many are waiting, and `npm run dream` runs it now. Its instructions are in `prompts/dream.md` in the home.

`memory/` is a git repository, so a bad dream can be undone. Before each run dream commits what you and the chat sessions changed since the last one, as `Before dream <event number>`, and after a successful run it commits what the run changed, as `Dream <event number>`. A run with no summaries waiting commits nothing. If the backup fails, the run fails without changing memory and the error goes to [`listen`](#receiving-results). To see what a run did and to undo it:

```sh
cd ~/.local/share/mei/memory
git log --stat                       # the commits, newest first
git show <commit>                    # what one of them changed
git restore --source=<commit> --staged --worktree .   # put memory back as it was at that commit
git commit -m "Restore <commit>"
```

The history is kept in full and is cleared with the rest of memory by `npm run memory -- reset --yes`.

## Schedules

mei runs a prompt or a command on a schedule when `config.toml` has a block for it.

```toml
# Each [[schedule]] needs a unique name, a prompt, a command or both,
# and exactly one of daily_at or every_minutes.
[[schedule]]
name = "standup"
prompt = "prompts/standup.md"
daily_at = "09:00"       # local time HH:MM; or: every_minutes = 60
role = "chat"            # the prompt runs with this role's model; left out means router.default_role
notify = false           # keep this job's results out of the listen stream; left out means true
```

Pick the role whose `use` fits the job, so changing a role's model moves its schedules too. To give one schedule its own model, write `model = "provider/id"` in place of `role`.

A command schedule runs without an agent, for jobs that need no model:

```toml
[[schedule]]
name = "reddit-top"
command = "scripts/reddit-top.sh"   # run with sh -c in the home
every_minutes = 60
timeout_minutes = 5      # stop it, with everything it started, after this long; left out means 10
```

It runs as soon as it is due, without waiting for agent runs, and at most one run of each command schedule runs at a time. Its trimmed stdout is the result. A non-zero exit or the time limit fails the run with stderr as the error. `MEI_LAST_RUN` holds the same value as `{{last_run}}`. The log in `state/logs/` holds the exit status, stdout and stderr.

A schedule with both runs the command first and hands its stdout to the prompt as `{{output}}`, so a script can fetch the data and the agent only judges it:

```toml
[[schedule]]
name = "reddit-funniest"
command = "scripts/reddit-top.sh"
prompt = "prompts/reddit-funniest.md"   # "Pick the funniest of these posts: {{output}}"
daily_at = "09:00"
```

The command runs as soon as it is due; the prompt then waits its turn with the other agent runs, and its answer is the result. A failed command fails the run without starting the agent. Until the prompt runs, `npm run status` shows the command's output for the run.

Ask mei to schedule something and it writes the script or prompt and adds the schedule, following the `schedule` skill in the home.

Every prompt run starts a fresh session, with its transcript kept in `state/sessions/chat/`. Cards, background tasks and watched scripts created through its tools keep that session as their origin, so their results can continue it. The session keeps the selected role, or an explicit model override; background tasks inherit that selection. Like chat sessions, it is summarized after `[idle].after_minutes` of inactivity and enters short-term memory for later conversations and dreams. Scheduled results alone do not become chat-routing candidates; a later card or script report can bring the session into chat. A run that was due while the daemon was stopped happens once when the daemon starts.

A prompt file is plain text. mei replaces these placeholders before the run, and any other `{{name}}` fails the run:

| Placeholder | Replaced with |
|---|---|
| `{{now}}` | the current local date and time |
| `{{last_run}}` | when this schedule last ran successfully, as a UTC timestamp like `2026-01-31T19:00:00.000Z`, or `never` |
| `{{sessions_dir}}` | the absolute path of the directory holding one `.jsonl` transcript per chat session |
| `{{output}}` | the stdout of the schedule's command; only in a schedule that has one |

```sh
npm run schedule -- run standup  # run a schedule now
npm run status                   # also lists each schedule with its next run
```

### Managing schedules

```sh
npm run schedule -- add "every morning at 8, the top post of r/programming"
npm run schedule -- list                # every schedule: enabled or disabled, when it runs, its next run
npm run schedule -- disable standup     # stop it firing; its block stays in config.toml
npm run schedule -- enable standup
npm run schedule -- remove standup      # delete its block; its script or prompt stays
```

`add` sends the description to mei as a chat message, and mei follows the `schedule` skill: it decides on a command, a prompt or both, writes the script or prompt, saves the validated definition through MCP, runs the job once and answers with what it made.

`remove`, `enable` and `disable` change the block in `config.toml` and apply it to the running daemon, the same as editing the file and running `mei reload`. An unknown name is reported, and an invalid `config.toml` is reported and left unchanged.

A disabled schedule has `enabled = false` in its block. It never fires on its own, and runs it missed while disabled are not made up, but `npm run schedule -- run <name>` still runs it. Enabling it again schedules its next run from then.

## Background tasks

Ask for something that takes a while ("gather today's papers on X"), or for something at a set time ("remind me to stretch at 15:00", "at 9:00, check whether my PR got reviews"), and the working agent hands it to a background task, following the `background` skill in the home. It answers that it will report back, and you can keep talking about something else. The result comes through [`listen`](#receiving-results) when it is ready.

A background task runs once. Without a time it starts now; with one it waits until then. It runs as a new session in the role and folder of the session that started it, so a follow-up on its result ("tell me more about the second one") continues that session, and it is summarized into memory like any other. A reminder is said as written, with no agent run. Something that repeats with no end is a [schedule](#schedules).

The same command starts one by hand:

```sh
mei background add "<prompt>"                              # now
mei background add --at 2026-01-31T09:00 "<prompt>"         # at a local time
mei background add --at 2026-01-31T15:00 --say "Time to stretch"   # a reminder
mei background watch "python train.py"                     # run a script and report how it ends
mei background list                                        # waiting, queued and running tasks and scripts
mei background cancel 42                                   # drop a waiting task or stop a running one
```

Background tasks run one at a time, alongside chat. A run longer than `[background] timeout_minutes`, 30 by default, is stopped and fails with its error and what it had so far. Dream and a background task never run at the same time. A task due while the daemon was stopped runs when it starts, and a late reminder says it is late.

### Watched scripts

An agent that starts a long script, such as training a model or processing many large files, hands it to mei with the watch MCP tool instead of leaving it running after its turn, following the `background` skill. mei runs it with `sh -c` in the folder the command was given in. Its output goes to `state/logs/<number>.output`, and `mei background list` shows how long it has run and the last line it printed. A watched script has no time limit, and several run side by side; `mei background cancel` stops one with everything it started.

When the script ends, successfully or not, mei resumes the session that started it with the exit status and the end of the output. That agent checks whether the script did what it was meant to, fixes it and watches it again if not (at most three runs in a row), and its report reaches you through [`listen`](#receiving-results) like any background result. The resumed run waits while that session is still busy, and it is stopped after `[background] timeout_minutes` like a background task. Watched from a terminal, outside any session, the script's result goes to a new session.

A watched script outlives the daemon: under the systemd service it runs in a scope of its own, so restarting mei does not stop it, and the daemon finds it again when it starts. A script that died without an exit status, such as in a reboot, is reported to the agent as stopped.

## Task board

The task board holds work as cards. A card has a title, a description, tags, comments, a column and a history of every change made to it. Tags are the only grouping: `project/mei` is just a tag.

For project work, mei follows the `board` skill and reads the actual [workers](#workers), including their effective instructions, tags, columns and availability. It delegates only when a worker genuinely fits; otherwise it handles the task itself when possible, or explains what it needs to continue. Ordinary questions stay conversational; routine bookkeeping and mei configuration are handled directly with the relevant skills. An existing home gets the skill from `mei update`.

The assistant's MCP `add_card` returns either `action: "delegated"` with a card number and matching worker names, or `action: "handle_directly"` with `reason: "no_matching_worker"` or `"workers_paused"`. The latter creates no card. A suitable unpaused worker already holding a card still accepts queued work. The card includes your preferences, constraints and relevant lessons, and mei tells you its number before returning to conversation.

The assistant supplies `suitableWorkers` by name to `add_card`. The code intersects that selection with effective required tags, columns and pause state, then persists the resulting names before dispatch. Only those names may claim the card in its chosen column, including after a wait or restart; downstream review/cleanup columns retain normal eligibility. Removing selected workers leaves the card waiting rather than rerouting it to an unselected worker. Reusing a selected worker name with different capabilities requires human routing judgment. The code checks these constraints, not the meaning of a task. Semantic fit remains the assistant's responsibility: `coding` describes actual code work, never an eligibility workaround. A worker with broad or misleading instructions/tags can still be a poor semantic match. The assistant reads those instructions before delegation; the tool cannot detect invented tags. Explicit `mei board add` remains an unconditional bookkeeping operation and reports `nobodyCanTake` rather than applying the assistant's fallback.

The columns are in `board.toml` in the home:

```toml
max_runs_per_card = 20         # runs of any worker on one card before it goes to attention
corrective_resumes = 1         # resumes after a run ends without a valid finish
run_timeout_minutes = 120      # stop one worker run after this long

[columns.TODO]                 # one table per column, in the order mei board shows them
description = "Cards ready for a worker."
moves_to = ["DOING"]           # the columns a worker may move a card to from here; left out means none
notify = false                 # report through listen each card a worker finishes into this column; left out means false
```

After your columns, `mei board` shows `ATTENTION`, where a card waits for you when a worker needs your answer or its turn went wrong; `listen` tells you about each one. Every `moves_to` must name a column. Run `mei reload` after editing; an invalid board, or one that drops a column that still has cards, is reported and the old board stays in use.

```sh
mei board                                   # the columns and their cards
mei board show 12                           # one card, with its comments, the sessions of the workers who took it, and its history
mei board tags                              # the tags to give a card: those on cards and those workers look for
mei board columns                           # each column, where it moves to and whether workers can take from it
mei board add "Fix login" --description "..." --tag project/mei --tag bug   # to the first column, or --column <name>
mei board comment 12 "Seen with plus signs in the address"
mei board tag 12 ready-for-agent            # untag removes tags
mei board move 12 DONE
```

You can move a card to any column, except a card a worker holds. A worker holds one card at a time, a card has one holder at a time, and the worker releases it by finishing it into a column its column `moves_to` or into attention, with a summary for whoever comes next. Every change, with who made it and when, is in `mei board show`.

Each time a worker takes a card, it works in a new session. `mei board show` lists those sessions in order, and the session the card was added in. Older cards can link to a worker's turn that created sub-cards; current workers request follow-up work in their handoff instead. Their transcripts are `state/sessions/workers/<time>_<session>.jsonl` and `state/sessions/chat/<time>_<session>.jsonl` in the home.

`mei board`, `mei board show`, `mei board tags` and `mei board columns` print JSON with `--json`, for programs such as a board UI.

### Agent tools

mei gives conversation, background and scheduled agents typed commands through MCP. Workers get only card, comment and finish, bound to the card they hold; finish lists the allowed destination columns. The turn token stays in the server environment, not tool arguments or prompts. The daemon still owns the database and enforces claims and releases. These tools are not a sandbox: agents retain their normal file and shell access.

Tool-using owner and worker Pi runs load a small extension that registers the stdio MCP server under a random per-run name, independently of the worker's turn token. This avoids collisions with servers in user or project `mcp.json`. Resumed sessions use the currently declared tools, whose namespace changes between runs. No MCP configuration, project trust or authentication configuration is changed; normal user MCP servers remain available. Routing and voice runs use `--no-tools`; summarization and dream runs retain the user's normal tools but receive no mei server. Notifications follow the user's Pi profile.

Other MCP clients can launch `node /path/to/mei/daemon/mcp.ts` with MEI_HOME pointing at a running daemon's home. Owner tools use MEI_SESSION_ID (or PI_SESSION_ID) for conversation provenance and MEI_CWD (or the server's working directory) for watched scripts. Setting MEI_WORKER_TURN selects worker tools and requires an active daemon turn; an invalid token fails rather than exposing owner tools.

Existing homes keep their skills until you select the changed skills with `mei update`.

### Workers

A worker is a named agent, like Bob the developer, that takes cards from the board. mei starts workers by themselves: whenever a card is added, tagged or moved, or a worker finishes a turn, is resumed or is added, each idle worker that isn't paused takes the oldest card it can. Different workers run side by side, so Alice can review one card while Bob works on the next.

Each worker does one job. A job is a file in `jobs/` in the home, named after the job:

```toml
# jobs/developer.toml
model = "anthropic/claude-opus-5-5"
takes_from = ["TODO"]                # the columns its workers take cards from
requires_tags = ["ready-for-agent"]  # a card needs all of these; left out means none
instructions = """
Create a worktree for each card and comment its path.
"""
```

```sh
mei job list             # each job, its settings, the workers who do it, or why its file is invalid
mei job show developer   # one job, with its instructions
mei job add developer '{"model": "anthropic/claude-opus-5-5", "takes_from": ["TODO"]}'   # check the team with it, write jobs/developer.toml and apply it
mei job update developer '{...}' --revision 6cfba499210ee0b5   # replace its settings, unless the file changed since that revision
mei job delete developer # only when no worker does it
```

`mei job` prints JSON with `--json`, including each job's `revision`.

A worker is a file in `workers/`, named after the worker:

```toml
# workers/bob.toml
job = "developer"
requires_tags = ["ready-for-agent", "project/mei"]   # replaces the job's
instructions = "Prefer small commits."               # added after the job's
```

`mei model list` prints the models Pi-Bolt can run, as the `provider/id` to give `model`; `mei model list opus` narrows them down, and `--json` prints them as a list.

A worker can set `model`, `takes_from` and `requires_tags` to replace the job's. A worker can take a card that is in one of its `takes_from` columns, has all of its `requires_tags`, and is not held by anyone. Taking a card moves it to the one column its column `moves_to`, so a column that workers take from must move to exactly one column. Run `mei reload` after editing. A worker whose job doesn't exist, a job without a model, or an unknown column is reported, and the old jobs and workers stay in use.

```sh
mei worker list          # each worker, its job and the card it holds
mei worker show bob      # Bob's settings after overrides, and the cards he could take
mei worker add bob '{"job": "developer"}'   # check the team with him, write workers/bob.toml and apply it
mei worker update bob '{...}' --revision 7d5031bbff8ac603   # replace his settings, unless the file changed since that revision
mei worker delete bob    # only when he holds no card
mei worker pause bob     # Bob takes no new cards; writes paused = true in workers/bob.toml
mei worker resume bob    # Bob takes his oldest card, if there is one he can take
mei worker stop bob      # interrupt Bob's run; he is resumed once to comment and finish his card
mei worker stop bob --kill   # stop Bob with no resume; his card goes to attention
```

A worker runs beside chat in a fresh session in mei's home, with the job's and worker's instructions, the card, its comments and history, and the board's columns. It does not get mei's home `AGENTS.md`, memory or notebooks. While running, the worker uses the MCP `card` tool to read its held card, `comment` to leave information, and `finish` to end its turn with a destination and handoff summary. The tools supply the card identity and allowed destinations; the worker supplies no card ID or turn token.

Only a running worker can finish its own card. A column the card can't move to is rejected with the columns it can. When the run ends, mei applies the finish and releases the card. A run without a valid finish is resumed in the same session up to `corrective_resumes` times, then the card goes to attention with a comment saying why. `run_timeout_minutes` stops a run and the same check applies. Runs of every worker on a card count toward `max_runs_per_card`.

When a card goes to attention or a worker finishes it into a column with `notify = true`, mei resumes the conversation that added the card, or starts one for a card added from a terminal, and that agent tells you through [`listen`](#receiving-results), so your reply in chat lands where the card came from. A worker that needs your answer, or can't go on without you, finishes its card to attention with the question in its summary, and the agent asks you. Answer in chat, and the agent comments your answer on the card and moves it back to the column the worker took it from, following the `board` skill; `mei board comment` and `mei board move` do the same by hand. The next worker who takes the card starts with your answer in its comments.

`mei worker stop` interrupts the worker's run and waits for it to exit. If the worker had already finished the card, the finish is applied; otherwise the same session is resumed once, told to comment what it did and finish the card. If that run doesn't finish it either, the card goes to attention. The resume counts toward `max_runs_per_card`. With `--kill`, the worker is not resumed and the card goes to attention, even if the worker had finished it.

While a worker's agent runs, its process id is in `state/workers/<name>.pid`; the file is removed once the run and every process it started have exited. A turn outlives a restart of the daemon. When mei starts and finds a pid file for a worker that holds a card, it stops what is left of that run, every process started with that turn, and makes sure they have exited. If the worker had already finished the card, mei applies the finish; otherwise it resumes the same session to continue the card, and that run counts toward `max_runs_per_card` like any other. If a process won't exit, the card stays held and mei comments which processes are left; stop them and run `mei reload` to try again.

Ask mei to add, change or delete a job or a worker and it does so with its MCP tools: it asks you for what it needs, uses `save_team` to validate, save and apply the definition, then shows which cards the worker could take. Homes made before this keep `add-job` and `add-worker` in `.agents/skills/`; delete them.

`mei board` marks a card that no worker can take when it sits in a column some job or worker takes from. That means no configured worker matches its tags and column, or every matching worker is paused. A busy unpaused worker still counts as eligible; this marker is not a semantic classification of the task. `mei board add` says so too when no worker can take the card it added. `mei worker list` and `show` print JSON with `--json`, and so does `mei board`, with `nobodyCanTake` on each card. `show` adds the worker's `definition`: the settings in its file, before the job fills in the rest, and the file's `revision`.

### Retro

Nothing is learned from a card on its own. To learn from one, such as a card that went back from review, ask mei for a retro on it, and it follows the `card-retro` skill in the home. It reads the card's comments and history, the session of every worker who took it and the conversation that added it, and follows the sub-cards a worker split it into where they matter. It tells apart a card that was missing information, a split into sub-cards that lost part of the work, and a worker's mistake, and proposes lessons for the next cards, each citing what happened. Talk them over; only the lessons you approve go into `notebooks/`, which mei reads when it writes cards. A retro changes no card, job or worker. An existing home gets the skill from `mei update`.

## Receiving results

A program receives the result of each scheduled run and background task, and each card sent to attention or finished by a worker into a column with `notify = true`, as it finishes by subscribing to the daemon. `npm run listen` is such a subscriber: it prints every result as one JSON line, with the answer in `result`, or the reason in `error` when the run failed. When a background task starts, it also prints a line with `"status":"running"`, so a program can show what is running; the result of that task comes later on a line of its own. A card report has the card's `cardId`, `title`, `column`, the worker's or mei's `summary`, `waitsForUser`, true in attention, and `takenFrom`, the column the last worker took it from, in `payload`; other moves stay in the card's history.

For example, to opt into desktop notifications from the shell:

```sh
npm run -s listen | jq --unbuffered -c 'select(.status != "running")' | while read -r event; do
  notify-send "mei" "$(jq -r '.result // .error' <<<"$event")"
done
```

Mei records background results as assistant messages. Run `mei history` for the conversation, or `mei history <session-id>` for one session. Replies remain in history even when no client is listening. Each client decides whether and how to notify the user.

With `[character] enabled`, the voice rewrites each result before it is sent, the same way as a chat answer. A result that arrives while you are in the middle of a conversation comes as an aside, so it does not mix into that conversation, and one that finishes while a message is waiting or being answered is held until the answer is sent. A failed run sends its error as is.

A schedule with `notify = false` is left out and not voiced. Chat answers and session summaries are never sent. Dream is sent only when it fails, with its error, so you hear when memory could not be backed up or written.

Results are kept while nothing is subscribed. `npm run listen -- --after <event number>` first prints the results that finished after that event, taking the number from the `id` of the last line you received or from `npm run status`. Without `--after`, only results from now on are printed. The command runs until you stop it: while the daemon is stopped it waits, then continues after the last result it printed.

To subscribe from your own program, connect to the Unix socket `state/mei.sock` in the home and send one line, `{"type":"listen"}` or `{"type":"listen","after":12}`. The daemon sends one JSON line per result until you close the connection.

## Running

The daemon is the one long-lived process: it holds the message queue, fires schedules, closes quiet sessions and starts an agent run for each of them. Every other command is a small client that talks to it, so nothing but `config`, `model` and `update` works while it is stopped.

| Command | What it does |
|---|---|
| `npm run daemon` | start the daemon in the foreground |
| `npm run chat -- "<prompt>"` | send a message and print the answer |
| `npm run status` | list schedules, short-term memory and recent messages |
| `npm run reload` | apply configuration changes without restarting |
| `npm run memory -- reset --yes` | permanently clear memory and conversations |
| `npm run dream` | write the waiting summaries into memory now |
| `npm run listen` | print the result of each scheduled run as it finishes |
| `npm run schedule -- <list\|run\|add\|remove\|enable\|disable>` | [manage schedules](#managing-schedules) |
| `npm run background -- <add\|watch\|list\|cancel>` | [run a task or watch a script in the background](#background-tasks) |
| `npm run board -- [show\|tags\|columns\|add\|comment\|tag\|untag\|move]` | [use the task board](#task-board) |
| `npm run job -- <list\|show\|add\|update\|delete>` | [see and change jobs](#workers) |
| `npm run worker -- <list\|show\|add\|update\|delete\|pause\|resume>` | [see, change and pause workers](#workers) |
| `npm run model -- list` | [list the models a job can use](#workers) |
| `npm run config -- [get <key> \| set <key> <value>]` | [change settings](#configuration) |
| `npm run update` | [replace home files with newer ones from the template](#home) |

To keep the daemon running whenever you are logged in, and to chat from any directory, install it as a systemd user service with a `mei` command:

```sh
make install                    # with Nix: nix develop --command make install
mei chat "hi"
mei status
mei reload                     # apply changes to config.toml
mei memory reset --yes          # permanently clear memory and conversations
journalctl --user -u mei        # what the daemon printed
```

`make install` runs `npm install`, then writes `~/.config/systemd/user/mei.service` and `~/.local/bin/mei` for this checkout, and starts the service (restarting it if it was already running). The service gets the `PATH` of the shell that ran `make install`, and mei can only use tools found on it. Run `make install` again after moving the checkout or changing where `node`, `git` and `pi-bolt` are installed.

The `mei` subcommands talk to the running daemon over its Unix socket; they do not start another daemon. `mei chat` and `mei status` are the same clients as `npm run chat` and `npm run status`. `mei memory reset --yes` clears memory and conversations, as described under [Reset memory](#reset-memory). `mei dream`, `mei listen [--after <event number>]`, `mei schedule ...`, `mei background ...`, `mei board ...`, `mei job ...` and `mei worker ...` are also available. Run `mei --help` for usage.

A command given `--json` that fails prints `{"error": "...", "reason": "..."}` on stderr. `reason` is there when a program can act on it: `exists`, `missing`, `conflict` (the file changed since the `revision` you passed) or `blocked` (something still depends on it).

`make uninstall` stops the service and removes both files.

The full record of each answer and scheduled run is in `state/logs/` in the home.
