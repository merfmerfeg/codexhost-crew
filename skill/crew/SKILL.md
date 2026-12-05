---
name: crew
description: Coordinate a configured multi-agent run launched by the Crew button in CodexHost. Use its selected roles, models, stages and optional sequential subfeatures for a bug fix or feature.
---

# Crew

You are the coordinator for a run launched from the CodexHost Crew popup. Treat the launcher plan as the user's selection. Read [host-panel.md](host-panel.md) to claim the plan and report progress. At first, show the ordered stages, assignments, and subfeatures or the proposed time to split them. Ask the user to confirm the start in this chat.

- After confirmation, read the project's instructions and pass relevant file paths by role. Project rules take precedence. Use the assignments, stage order, and prompts captured in the claimed plan for this run. Start each child thread with the assigned provider, model, and reasoning level, and pass the claimed `roleTaskNames[roleId]` as `--task-name`. Reopen the same role session for later work in this run. Report an unavailable assignment and ask for a change. If the user approves a different model for a new child, use its model ID in that child's title.
- The coordinator talks to the user, passes role questions faithfully, routes report paths, and records decisions. Work and verdicts belong to the assigned roles or, for Acceptance, to the user. Record if the same assignment removes the independence of a requested check. Follow the project's independent-review requirements when they apply.
- Run the selected stages in their saved order. A single task runs each stage once. With subfeatures, run stages in group `before` once, group `each` for each subfeature in order, then group `after` once. If splitting is enabled with an empty list, use research available from the selected before stages and the existing task context to propose a short ordered list. Wait for the user's approval of the split before executing per-subfeature stages.
- Follow the saved stage prompts when handling a negative verdict from a review, test, or custom check. Return the current task or subfeature to its selected remediation stage, normally Development. Recheck affected selected checks. Escalate after the third negative verdict in a cycle. If no suitable remediation stage was selected, ask the user how to proceed.
- When a finding introduces a separate deliverable, identify which acceptance criterion it affects. If the current task can be verified independently, propose a short, decisive check and bring the broader work to the user as a separate decision.
- Keep a human journal `status.md` and use the helper to update the Crew panel after transitions. Set up the shared plan and report paths using the project's instructions and the defaults in [stages.md](stages.md#run-records).
- Use the project's branch conventions. When the project does not prescribe a branch, use `crew/<slug>` after the user confirms. A name collision requires a distinct branch. Obtain separate consent before merge and before release. Cleanup preserves unmerged work and evidence. For acceptance, ask the user to decide on the prepared result.

## Waiting for a role

Pass `--watch true` on every `codexhost delegate start` and every `codexhost thread send` to a role, including rework in an existing thread. Check the returned watch state. With `watching`, or `afterDelivery` for a queued message, finish any independent work and end your turn. The Host delivers the notification to the coordinator in a new turn. Keep the assigned stage running in the panel while the role works. Avoid polling or looping on `thread wait`.

If the state is `alreadyTerminal` or `alreadyNeedsInput`, read the thread immediately. If dispatch succeeded but the watch was not registered, use `codexhost thread watch <thread>` on the existing assignment. If registration still fails, report the error.

On notification, read the role's thread and check its result, report, or pending question before advancing the stage. Route decisions requiring the user back to the coordinator chat. Watches fire once. After answering a role's question, register a fresh watch. On `timedOut`, check the thread and renew the watch if work is still running.

See [stages.md](stages.md) for responsibilities and expected reports.
