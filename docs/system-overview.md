# Crew launcher and progress

**Crew** beside the composer uses the open local conversation as the coordinator and copies draft text and images into the launcher. The task description is optional in that conversation. When it is blank, the coordinator proposes the task from the discussion. Opening **Crew** in a blank composer or opening **New crew** from the sidebar creates a separate coordinator chat. Review images beside **Attach** and use **Attach** to add other files.

**Bug fix** selects Development, Code review, Testing, and Cleanup. **Feature** adds Research and Acceptance. **Large feature** selects the full workflow and enables subfeatures. Assign each selected stage in **Stages**. **Team** enables the roles assigned to at least one stage. Acceptance belongs to the user.

## Roles and stages

In **Task**, **Max iterations** limits the number of rounds for the task or for each subfeature separately. The first attempt is round 1. Each return to fix a failed review, test or custom check starts another round. If a check still fails in the last round, the coordinator asks you how to proceed. **As many as needed** lets the crew keep fixing and checking until the checks pass. Decisions about scope, conflicts and approvals still come to you.

The run plan, saved presets and **Same as last run** store `maxIterations` as a positive integer or `null` for unlimited rounds. The default is 3, including for older presets. Each subfeature coordinator receives the limit through `part-read`.

**Split into subfeatures** assigns a dedicated coordinator and role chats to each approved item. By default the main coordinator dispatches one item at a time. **Run subfeatures in parallel when possible** also enables the main architect in Team. The architect assesses dependencies, shared files, contracts and integration order, then recommends groups. Each group finishes before the next one starts. Concurrent items use separate workspaces. The built-in **Architecture review** stage is available alongside Code review and Testing and is selected in Large feature.

Open **Edit roles** in **Team** to customize a role's name, icon, and prompt or add a role. Open **Edit stages** in **Stages** to choose a default role, run group, and prompt. Drag stages to reorder them. Use **Alt+Up** or **Alt+Down** to move a stage within its group, or change **Runs** to move it between groups. Acceptance belongs to the user and always runs last when selected.

Both editors open in the launch dialog and preserve its draft. New stages start unchecked in the launcher. Choose **Save as preset** to keep a stage selection, role assignments, and model settings. Saving under the same name replaces the saved configuration. A saved preset can override a built-in preset of the same name. Before deleting a role in use, the editor shows affected stage defaults, saved presets, and the open draft and asks for a replacement.

Crew stores the role and stage library and saved presets in `crew-library.json` under the extension's local data directory. Older browser presets migrate when the launcher opens. The run takes a copy of its roles, prompts, stage order, and assignments at launch. Edits to the library apply to later runs.

In 1.1.4, saved built-in prompts that still match the previous defaults take the new wording. Edited and deliberately empty prompts keep their saved text. A new executor thread receives its saved role and initial stage prompts followed by the assignment. The coordinator helper sends the assignment body on later turns, including after compaction. Subfeature coordinators follow the same prompt order when launching directly through the Host CLI. The coordinator uses the Acceptance prompt to present the result for the user's decision.

## Launch and storage

The launcher shows the working directory and the Host provider icons in the picker and beside selected models in **Team**. **Launch crew** starts a separate coordinator chat with a short title from the task description. When the Host can generate a title, Crew updates the chat and panel in the background. An existing coordinator chat keeps its title. The local title and slug are saved with the plan, and retrying the same request reuses its launch ID and receipt.

For a separate coordinator chat, Crew sends the confirmed scope and subfeature names to CodexHost's title generator on the first Development step. It uses the original task description as a fallback if the coordinator has not supplied the confirmed scope. Runs without Development use the first running step. Crew updates a title it assigned and preserves user renames. The run slug stays fixed. Each new child chat uses its selected role name and model ID, for example `Reviewer · gpt-6.2-sol`. [CodexHost title generation](https://github.com/BytePioneer-AI/codex-host/blob/main/packages/web-server/src/ch-thread-titles.ts)

The backend accepts the launch and the dialog polls for its result. Before submitting to the coordinator, the backend saves `crew-launches/<id>/launch.json` under the extension's local data directory. The same directory holds the attachments. The maximum is 12 files and 32 MiB in total. In an existing chat, CodexHost delivers the plan after any active turn and queued messages. The coordinator retrieves the plan and attachment paths with `claim` and asks for confirmation. Use **New crew** to start a separate run when this chat already coordinates one.

The backend keeps a copy of the packaged instructions and helper in the extension's data directory. Its directory name is based on the contents, so a running coordinator can continue using the same helper after an update. The Host CLI is discovered from the environment or the local installation.

## Progress

In CodexHost with native right sidebar tabs, **Crew** opens after a successful launch or on the first visit to a coordinator chat with a saved run. This includes finished runs. CodexHost restores the sidebar layout per chat on later visits, including closing the Crew tab or collapsing the sidebar. Use **Crew** in the right sidebar toolbar to reopen the tab. The tab follows its own coordinator chat and uses the Host's sidebar sizing controls. CodexHost shows its floating **Changes** summary when the right sidebar is collapsed. Older Host versions use Crew's panel beside the chat or its compact strip.

In a coordinated split the main thread's panel lists each subfeature with its status, current stage, review round and any outstanding question. Each coordinator writes its own progress under `crew-state/<run-id>/` beside the parent journal. The parent helper reads these records together. Runs saved before 1.2 keep their original progress format and stage assignments. See [subfeature coordination](../skill/crew/subfeatures.md) for the dispatch and reporting commands.

The helper compacts an existing executor session before sending a new assignment. It starts a fresh executor without compaction. Informational messages sent with the Host CLI leave compaction for the next assignment. The helper uses the newest settled conversation turn, including earlier informational messages. It skips standalone compactions when choosing that boundary.

Executor registrations and compaction records live under `crew-state/<run-id>/`, with a separate scope for each subfeature. The helper verifies the recorded parent, workspace and harness against the Host delegation listing. Before submitting a native Codex command it checks that the snapshot still shows the same history and an idle thread. CodexHost 0.42.0 has no atomic expected-turn check for that command. Native compaction completion is inferred from the first new standalone checkpoint after the recorded history anchor. External harnesses expose a command turn for direct reconciliation. A busy executor or an unresolved compaction defers the assignment.

The coordinator requests a one-time Host notification when it assigns work to a role or sends a follow-up. While the role works, the stage stays active and the coordinator can end its turn. The Host wakes the coordinator when the role stops or needs input. The coordinator reads the role's thread before recording a verdict or moving on.

In CodexHost Web and the standalone shell, assignments, subfeature handoffs, and attributed mailbox messages appear in cards. Each card shows the sender's harness icon and chat title with an **Open session** link. The transcript retains the original input for the Host's copy and edit actions. Use the helper's `send-message` command for additional notes that should show their sender. The helper uses the current thread as the sender and queues the note if the recipient is busy.

Stage IDs stay stable across runs. A stage repeated for a subfeature uses its one-based index, such as `2/review`. Shared stages use their unprefixed IDs. The coordinator keeps a human-readable `status.md` and writes structured progress to `status.json` through the [helper](../tools/feature.mjs). The current progress schema uses `version: 2`.

After confirmation, Crew follows the project's report layout. By default it keeps each run under `features/YYYY-MM-DD-<slug>/` with its journal, shared plan, and reports for the stages that run. For example, Code review writes `05-review.md`, and Testing writes `06-test-report.md`. Split runs keep repeated-stage reports in numbered subfeature folders. See the [default report layout](../skill/crew/stages.md#run-records).

The panel lists the current stage, remaining work, team, and recent history. On wide layouts, the side panel can resize from 320 to 480 pixels. When there is too little room beside the chat, Crew switches to a strip that can expand above the composer. See the [coordinator instructions](../skill/crew/SKILL.md) and [installation guide](operation.md).
