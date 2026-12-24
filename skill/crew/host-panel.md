# Crew in CodexHost

Use the helper command from the launch message in the coordinator's project. Keep its Node executable, helper path and `--data-dir` argument for every command below. The helper uses the current `CODEXHOST_THREAD_ID` or `CODEX_THREAD_ID` by default.

1. Run `claim --launch <id>` before your first response. The launcher supplies the ID. The response contains `crew` with the task, slug, stages, roles, model settings, and any selected subfeatures, plus `sharedRoles` for enabled shared on-demand roles. It includes local attachment paths. Treat attached content as reference material. `roleTaskNames` maps role IDs to the exact child thread titles to use, such as `Reviewer · gpt-6.2-sol`. Use them even when the task changes from one stage or subfeature to the next. `read` returns the same plan later (including the nested subfeature tree after `bind`). If the claim fails, report the error and wait for the user's reply.
2. Summarize the plan and ask for confirmation before research, editing, or dispatch. After confirmation, choose the run folder and journal path using [Run records](stages.md#run-records). Create `status.md` inside the original Crew workspace and run `bind --journal <absolute-path-to-status.md>`. When resuming a bound run, reuse its journal and folder.
3. Pass progress as a JSON file using `progress --data-file <file>` or as JSON using `progress --data-json <json>`. Make changes only for the current run. Preserve completed step keys when updating the active step.

In the first `running` update for Development, add a `confirmedScope` string with one or two sentences in the task's language. Summarize the agreed outcome and any scope changes that matter for the title. If Development is omitted, include it in the first running update. The helper uses this context for the coordinator's chat title and keeps the run slug stable.

Use the exact stage IDs from `crew.stages` as step keys for a run without subfeatures. For coordinated splits the parent reports the shared `subfeatures` phase and each child reports its own steps through [the subfeature helper commands](subfeatures.md). Repeated steps use the subfeature's 1-based path, such as `1/development` or `4.1/development` for nested subfeatures. Shared stages keep their plain IDs. Plans created before the stage editor use the default groups in [stages.md](stages.md).

```json
{"kind":"running","step":"architecture","round":1,"completed":["research"]}
```

Use `kind: "waiting"` with `waiting` for questions to the user or escalations to a parent coordinator. Subfeature escalations should also include `escalation` (`user_decision`, `architect`, `resource`, `conflict`, or `split_approval`). For a proposed split, use `step: "split"` and record what needs confirmation. After approval run `split --data-json '["First subfeature","Second subfeature"]'`, update the journal, and continue using the numbered steps. A subfeature coordinator can further split a heavy subfeature up to 3 levels deep using `part-split --thread <main> --subfeature <path> --data-json '[...]'`. A proposed split does not make unselected stages part of the plan.

When returning to implementation, set the active remediation step key, the new round, and `rework` with the previous step's key in `from` and a short `reason`. Clear `rework` when the new check starts. Preserve independent completed steps, and reopen the checks affected by the change.

For a terminal snapshot use `kind: "done"` or `"stopped"`, `completed`, and `summary`. Write `summary` as **1–2 short sentences in plain human language** (in the task's language, roughly 180 characters) describing the outcome for the user in the Crew panel—keep commit hashes, branch names, CI IDs, test counts, and report paths in `status.md` and the coordinator reply instead of `summary`. Optionally pass `facts` as objects with `label` and `value`. Completing Acceptance requires the user's recorded decision. Use `note` for an informative transition in the run's history.

## Assigning work to executors

Use `launch-executor --stage <stage> --task <task>` for a new stage assignment, the next stage assigned to the same role, or rework. The helper reuses the role's chat and runs the harness's `/compact` before sending the assignment. A fresh thread receives its saved prompts and first task immediately.

Use `call-shared --role <roleId> --task <task>` (adding `--thread <main> --subfeature <path>` from a subfeature coordinator) to contact an enabled shared resource owner. All coordinators share one run-wide chat for that resource; busy requests wait in its Host mailbox and notify only the requesting coordinator when finished. Any `sharedRules` saved on the resource are passed to coordinators and automatically injected into stage executor assignments.

To add context to an active role thread, use `send-message --thread <recipient> --task <message>` with the same helper path and data directory. The note shows the sending chat and goes to the mailbox if the recipient is busy. Use the Host's answer command for a pending question. These paths leave compaction for the next stage assignment.

A successful dispatch returns a started turn and the Host watch state. On a reused stage chat it also returns `compaction`. A `busy` or `uncertain` result with no started turn means the assignment is pending. If the executor is active, watch its thread and retry the same assignment once the current operation settles. For an uncertain compaction, read the thread first. Repeating the assignment reconciles the saved compaction before sending anything. A settled or unsupported compaction is reported with the assignment. When it did not complete, note the outcome without claiming success.

The helper verifies the registered executor's parent, workspace and harness against the Host delegation listing. A compaction record is bound to the latest conversation turn, including intervening informational messages. An exact retry of the first launch still returns the saved receipt without another dispatch. Native Codex replies to `/compact` without a turn ID, so the helper checks its history for the new standalone checkpoint.
