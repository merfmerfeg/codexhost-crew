# Crew 1.6.1

- **Shared resources with separate rules for other agents.** Shared roles in **Edit roles** now have two dedicated text fields: **Rules for other agents** (automatically sent to all coordinators and stage executors, including after compaction, without forcing a built-in prohibition on direct access) and **Resource owner prompt** (sent only to the resource owner's chat). This supports both slot/lease dispatchers and strict single-operator resources without repeating stand rules in every task description.
- **Windows workspace path fix during compaction.** Executor workspace verification now normalizes Windows drive casing, slashes, and extended path prefixes so reusing an executor across stages such as Cleanup does not fail with a false workspace mismatch.

# Crew 1.6.0

- **Configurable coordinator model (inherited by subfeature coordinators).** **Team** now includes a **Coordinator** provider, model, and reasoning selector—pre-filled from the open chat or composer when launched via **Crew**, saved in presets and **Same as last run**, and inherited automatically by all subfeature and nested coordinators launched via `dispatch` instead of hardcoding Codex.
- **Shared on-demand roles.** Mark any role in **Edit roles** as a **Shared on-demand role** to run a single chat shared across the whole run. Shared roles appear in their own block in **Team** with an explanation that all coordinators receive them automatically, can be enabled without assigning a stage, and can be called directly via `call-shared` with mailbox queuing—while stage executors are automatically instructed to request shared resources through their coordinator.
- **Nested subfeature coordinators.** A subfeature coordinator can split a heavy subfeature into nested subfeatures (up to 3 levels deep, such as `4.1` and `4.2`), each with its own coordinator, isolated executors, iteration limit, and optional architect-approved parallel waves. The Crew panel renders the nested tree.
- **Escalation-only subfeature reporting and concise summaries.** Subfeature coordinators launch without a parent watch and stay silent during routine `running` progress, notifying their direct parent coordinator through `part-progress` only on explicit escalations (`waiting` with a reason) or terminal handoffs (`done`/`stopped`). Completed subfeatures use short plain-language summaries, and long summaries in the Crew panel collapse to two lines with a toggle.
- **Coordinator anti-drift safeguards.** Stricter coordinator boundaries and helper reminders keep long-running coordinators delegating to roles and updating Crew progress instead of editing project code or running builds directly.

# Crew 1.4.4

- Collapsed roles in **Team** show the provider icon beside the selected model.
- In **Task**, set **Max iterations** or choose **As many as needed**. The limit applies separately to each subfeature. Presets and **Same as last run** keep your choice.

# Crew 1.4.3

- The provider picker displays CodexHost's harness icons in the Web app and standalone shell.
- The active stage marker and its progress segment use the same blue.
- Incoming Crew messages show the sender's harness icon, chat title, and an **Open session** link above the message.

# Crew 1.4.2

- Crew opens the coordinator chat with a local title and generates a refined title in the background. A slow Host response no longer holds the launch RPC open.
- The launcher shows its working directory and provider icons. **Save as preset** replaces an existing preset with the same name.
- The progress bar uses green for completed work and blue for active work across themes. Review feedback appears beside the stage that sent work back.

# Crew 1.4.1

Crew follows CodexHost's light, dark, system, and custom color themes. The launcher, role and stage editors, and progress panel update when the Host theme changes.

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
