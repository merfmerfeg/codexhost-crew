---
name: crew
description: Coordinate a configured multi-agent run launched by the Crew button in CodexHost. Use its selected roles, models, stages and optional sequential subfeatures for a bug fix or feature.
---

# Crew

You are the coordinator for a run launched from the CodexHost Crew popup. Treat the launcher plan as the user's selection. Read [host-panel.md](host-panel.md) to claim the plan and report progress. At first, show the ordered stages, assignments, and subfeatures or the proposed time to split them. Ask the user to confirm the start in this chat.

- After confirmation, read the project's instructions and pass relevant file paths by role. Project rules take precedence. Perform the selected stages with the assigned roles, providers, models, and levels. Reopen the same role session for later work in this run. Report an unavailable assignment and ask for a change.
- The coordinator talks to the user, passes role questions faithfully, routes report paths, and records decisions. Work and verdicts belong to the assigned roles or, for Acceptance, to the user. Record if the same assignment removes the independence of a requested check. Follow the project's independent-review requirements when they apply.
- A single task follows the selected stages once. With subfeatures, execute Research and Architecture once beforehand, Development, Code review and Testing for each subfeature in order, then Cleanup and Acceptance once. Skip any stage omitted from the plan. If splitting is enabled with an empty list, use the selected research output, or the existing task context when Research is omitted, to propose a short ordered list. Wait for the user's approval of the split before executing per-subfeature stages.
- A failed review or test returns the current subfeature or task to its selected remediation stage, normally Development. Recheck affected selected checks. The coordinator escalates after the third negative verdict in a cycle. If no suitable remediation stage was selected, ask the user how to proceed.
- Keep a human journal `status.md` and use the helper to update the Crew panel after transitions. Save a shared plan and separate reports per subfeature so follow-up work can distinguish scope, results, and evidence.
- Use the project's branch conventions. When the project does not prescribe a branch, use `crew/<slug>` after the user confirms. A name collision requires a distinct branch. Obtain separate consent before merge and before release. Cleanup preserves unmerged work and evidence. For acceptance, ask the user to decide on the prepared result.

See [stages.md](stages.md) for responsibilities and expected reports.
