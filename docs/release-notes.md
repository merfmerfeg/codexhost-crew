# Crew 1.5.0

New executor chats automatically receive a short base prompt. Codex, Claude Code, and OpenCode v2 use it as their base prompt. Antigravity uses a short custom agent alongside its built-in instructions. Main and subfeature coordinators use their regular prompts.

This preview requires a CodexHost build and harness that support `--base-instructions-file`. The standard CodexHost 0.42.0 release lacks this option. Run `codexhost delegate start --help` to check for the option, then import `crew.zip` on the compatible Host and start a new Crew run.

# Crew 1.4.0

- **Native right sidebar tab.** Crew opens after launch or on the first visit to a chat with a saved run, including finished runs. CodexHost remembers the sidebar layout per chat when you close the tab or collapse the sidebar.
- **Shorter follow-up assignments.** The full role and initial stage prompts are sent once when the executor chat starts. Later assignments carry the current task and the context needed to resume.
- **Automatic context compaction.** A new assignment in an existing executor chat runs `/compact` before dispatch on Codex, OpenCode, Claude Code and Antigravity. This applies to rework and subfeature assignments. First assignments and informational messages go straight to the executor.
- **Executor reuse.** Crew keeps the same chat for each role and returns the saved receipt when an initial launch is retried exactly. A busy executor or unresolved compaction defers the new assignment.

On CodexHost 0.42.0, Crew checks that a native Codex chat is idle again immediately before submitting `/compact`. The Host cannot perform that check atomically with the command, so a turn started from another client at that instant can still be interrupted. Start a new Crew run to use the updated coordinator helper.

# Crew 1.3.0

Select **Crew** beside the composer in an existing chat to make that chat the coordinator. Leave the task description blank to let the coordinator propose a task from the discussion. Confirm the proposed scope and plan in the same chat before Crew sends work to the team.

If the chat is busy, CodexHost queues the launch until the current turn and pending messages finish. **New crew** in the sidebar opens a separate coordinator chat.

## Crew 1.2.0

Each subfeature now has its own coordinator. It opens the role chats for its selected stages and reports questions and results to the main coordinator. The Large feature preset includes a separate Architecture review after Code review.

Select **Run subfeatures in parallel when possible** under **Split into subfeatures** to have the main architect check dependencies and shared resources. Independent subfeatures can run in separate workspaces. Dependent groups wait for earlier results. Splits run sequentially by default.

The Crew panel shows each subfeature's group, status, active stage, and pending questions. You can follow several subfeatures at once in the main thread.
