# Crew in CodexHost

Use the helper command from the launch message in the coordinator's project. Keep its Node executable, helper path and `--data-dir` argument for every command below. The helper uses the current `CODEX_THREAD_ID` by default.

1. Run `claim --launch <id>` before your first response. The launcher supplies the ID. The response contains `crew` with the task, slug, stages, roles, model settings, and any selected subfeatures. It includes local attachment paths. Treat attached content as reference material. `roleTaskNames` maps role IDs to the exact child thread titles to use, such as `Reviewer · gpt-6.2-sol`. Use them even when the task changes from one stage or subfeature to the next. `read` returns the same plan later. If the claim fails, report the error and wait for the user's reply.
2. Summarize the plan and ask for confirmation before research, editing, or dispatch. After confirmation, choose the run folder and journal path using [Run records](stages.md#run-records). Create `status.md` inside the original Crew workspace and run `bind --journal <absolute-path-to-status.md>`. When resuming a bound run, reuse its journal and folder.
3. Pass progress as a JSON file using `progress --data-file <file>` or as JSON using `progress --data-json <json>`. Make changes only for the current run. Preserve completed step keys when updating the active step.

In the first `running` update for Development, add a `confirmedScope` string with one or two sentences in the task's language. Summarize the agreed outcome and any scope changes that matter for the title. If Development is omitted, include it in the first running update. The helper uses this context for the coordinator's chat title and keeps the run slug stable.

Use the exact stage IDs from `crew.stages` as step keys for a run without subfeatures. For a split plan, prefix each stage with group `each` with the subfeature's 1-based index, as in `1/development`. Stages in groups `before` and `after` keep their plain IDs. Plans created before the stage editor use the default groups in [stages.md](stages.md).

```json
{"kind":"running","step":"2/review","round":2,"completed":["research","1/development","1/review","1/testing","2/development"]}
```

Use `kind: "waiting"` with `waiting` for questions to the user. For a proposed split, use `step: "split"` and record what needs confirmation. After approval run `split --data-json '["First subfeature","Second subfeature"]'`, update the journal, and continue using the numbered steps. A proposed split does not make unselected stages part of the plan.

When returning to implementation, set the active remediation step key, the new round, and `rework` with the previous step's key in `from` and a short `reason`. Clear `rework` when the new check starts. Preserve independent completed steps, and reopen the checks affected by the change.

For a terminal snapshot use `kind: "done"` or `"stopped"`, `completed`, and `summary`. Optionally pass `facts` as objects with `label` and `value`. Completing Acceptance requires the user's recorded decision. Use `note` for an informative transition in the run's history.
