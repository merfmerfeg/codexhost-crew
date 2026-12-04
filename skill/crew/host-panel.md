# Crew in CodexHost

Use the helper command from the launch message in the coordinator's project. Keep its Node executable, helper path and `--data-dir` argument for every command below. The helper uses the current `CODEX_THREAD_ID` by default.

1. Run `claim --launch <id>` before your first response. The launcher supplies the ID. The response contains `crew` with the task, slug, stages, roles, model settings, and any selected subfeatures. It includes local attachment paths. Treat attached content as reference material. `read` returns the same plan later. If the claim fails, report the error and wait for the user's reply.
2. Summarize the plan and ask for confirmation before research, editing, or dispatch. After confirmation, create the run folder and `status.md` in the repository's permanent location and run `bind --journal <absolute-path-to-status.md>`.
3. Pass progress as a JSON file using `progress --data-file <file>` or as JSON using `progress --data-json <json>`. Make changes only for the current run. Preserve completed step keys when updating the active step.

Step keys for a run without subfeatures are the selected IDs `research`, `architecture`, `development`, `review`, `testing`, `cleanup`, and `acceptance`. For a split plan, prefix the selected per-subfeature stages with the subfeature's 1-based index. The steps `1/development`, `1/review` and `1/testing` belong to the first subfeature. Before and after steps keep their plain IDs.

```json
{"kind":"running","step":"2/review","round":2,"completed":["research","1/development","1/review","1/testing","2/development"]}
```

Use `kind: "waiting"` with `waiting` for questions to the user. For a proposed split, use `step: "split"` and record what needs confirmation. After approval run `split --data-json '["First subfeature","Second subfeature"]'`, update the journal, and continue using the numbered steps. A proposed split does not make unselected stages part of the plan.

When returning to implementation, set the active Development key, the new round, and `rework` with the previous step's key in `from` and a short `reason`. Clear `rework` when the new check starts. Preserve independent completed steps, and reopen the checks affected by the change.

For a terminal snapshot use `kind: "done"` or `"stopped"`, `completed`, and `summary`. Optionally pass `facts` as objects with `label` and `value`. Completing Acceptance requires the user's recorded decision. Use `note` for an informative transition in the run's history.
