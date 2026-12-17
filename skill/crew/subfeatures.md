# Subfeature coordinators

## Main coordinator

You own the shared plan, project-wide role sessions, user decisions, integration, and the parent journal. Run the selected stages in the before group. Confirm the split in the main chat, including a split proposed after research. Read the saved run and use its one-based subfeature numbers for the entire run.

When `crew.parallel` is true, obtain a scheduling decision from the main architect using the saved architect provider, model and reasoning level. Assign this work to the main architect with `launch-executor --stage _schedule --task <task>`. The helper reuses the architect's existing thread. Include the decision in the shared Architecture stage if selected. Ask the architect to identify dependencies, overlapping files and interfaces, migrations, generated outputs, build resources, and integration order. Have the architect record the rationale and ordered groups in a report. Only put independent work in the same group. Single-item groups are a valid outcome. Resolve uncertainty before authorizing overlap.

Prepare a separate worktree or project directory for every member of a concurrent group. Give each its own writable checkout, temporary resources and report folder. Record the architect's decision once with the launch helper, using `schedule --data-file <file>`. This example runs 1 and 3 first, followed by 2. Supply real absolute directories on this machine.

```json
{"waves":[[1,3],[2]],"architect":"<architect-thread-id>","reason":"Separate client and service changes. Item 2 consumes the service contract.","report":"02-decisions.md","workspaces":{"1":"/work/client-tree","3":"/work/service-tree"}}
```

For a sequential run the helper supplies one group per item in the confirmed order. Use the parent `progress` command with `kind: "running"`, `step: "subfeatures"`, the completed shared steps, and `confirmedScope` when development begins. For each eligible item run `dispatch --subfeature N --data-file <assignment.json>`. Supply a JSON object with a `brief` covering scope, interfaces, acceptance criteria, absolute paths to relevant reports and its own report folder. A sequential item can specify an optional absolute `workspace`. The helper launches a distinct Codex coordinator under this thread with a stable request ID and a one-time watch. Dispatch all eligible siblings before yielding. On uncertain delivery retry the identical assignment. If it returns an existing thread, read it and renew its watch as needed.

Use the notification rules from the main skill. On each return read the child thread and its handoff. Use `read` to inspect all current subfeature statuses, even after a restart. Resolve questions, rework or a newly discovered overlap with the affected coordinators and the architect. Pause conflicting work before proceeding. Send follow-ups to the same child with a watch. Integrate completed work according to project rules, pass the resulting revisions to dependents, and check cross-subfeature contracts before the next group. The parent runs the selected after stages and handles final acceptance when all items are complete. On a stopped run, account for outstanding children and their work in the parent journal.


## Subfeature coordinator

The helper sends waiting questions, stops and completed handoffs to the main coordinator's Host mailbox. If delivery fails, repeat the same `part-progress` command. A one-time watch can also fire when a subfeature coordinator yields to one of its roles. The main coordinator checks the subfeature's saved state on each notification and advances the group only after every member reports `done`. While roles are working, both levels of coordinator can end their turn.

You report to the main coordinator. Use the exact helper path, parent thread and subfeature number from your launch message. Run `part-read` on entry or resume to get your brief, workspace, saved stages, role prompts, team and current progress. Keep a separate journal and reports in the folder designated in your brief. Coordinate only this subfeature.

Assign work with `launch-executor --thread <main-coordinator> --subfeature N --stage <step-key> --task <task>`. Use the same parent and subfeature arguments as `part-read`, and a step key such as `2/development`. The helper uses your subfeature's assigned workspace and roles, starts the role's chat on its first assignment, and compacts it before subsequent assignments. For a clarification use a regular Host message to the worker. Include the scope, applicable project rules, revision and report path in each assignment. Follow the stage order and use the returned watch state to handle completion, questions and timeouts.

Report each transition with `part-progress` and the same `--thread` and `--subfeature` arguments as `part-read`. Supply `--data-file` or `--data-json`. Use the exact step keys from your assignment. Record only your completed steps. For example, a review in subfeature 2 can report `{"kind":"running","step":"2/review","round":1,"completed":["2/development"]}`.

Use `maxIterations` from `part-read` for this subfeature alone. Start at round 1. If a check fails at the limit, record `waiting` on that check and ask the main coordinator for the user's decision before starting another cycle at round 1. An explicit `null` allows as many rounds as needed. Always escalate a conflict with another subfeature or a missing remediation stage. Otherwise increment the round once per return to remediation, record the returning check in `rework` before dispatch, and keep that round through the affected checks.

For a decision outside your scope, record `kind: "waiting"`, identify the question, and return it to the main coordinator in your thread. On completion, report `kind: "done"` with all assigned step keys and a handoff summary. Return the tested revision, verdicts, risks, and report paths to the main coordinator. If work stops early, report `stopped` with the reason. The main coordinator owns shared progress, coordination with other subfeatures, and requests to the user.
