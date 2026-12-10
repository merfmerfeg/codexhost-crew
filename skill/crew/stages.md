# Stages and roles

Match each stage to its assigned role. Send the full saved role prompt and initial stage prompt once per executor thread, in that order and verbatim. Skip blank prompts. With `launch-executor`, pass the assignment body in `--task` and the helper adds the prompts at thread creation. Use the same helper for roles in [subfeatures](subfeatures.md#subfeature-coordinator).

For an existing thread, send the current task and relevant changes. Use the saved stage prompt as a reference for the assignment's goal, output and verification. Include applicable project rules, the revision, relevant findings and report paths. The helper compacts the existing chat before sending the next assignment. Restate essential instructions and decisions the executor needs to resume. For an informational message about an assignment already underway, use a regular Host message. A role returns a concise verdict and a report path to the coordinator. The coordinator handles user questions and handoffs.

When the plan includes the stage with ID `acceptance`, run it once at the end. Use its saved prompt to prepare the acceptance checklist and ask the user for their decision in chat.

## Run records

Follow the project's rules for report location, file names, and what goes into Git. Use the defaults below for anything the project leaves open. After the user confirms, create one folder at `features/YYYY-MM-DD-<slug>/` in the coordinator's project. Use the start date and the slug from the saved plan. Keep the folder in the original checkout when using disposable worktrees for implementation. If another run already uses the path, add a numeric suffix. For a project that stores reports outside the original Crew workspace, keep the panel's `status.md` inside the workspace and link it to the report folder.

Keep the shared plan and one-time reports in the run folder. In a split run, write each repeated stage's reports under its subfeature's numbered folder, such as `01-keyboard-navigation/05-review.md`. Create reports as the work happens and leave out reports for skipped stages. Use the built-in stage IDs below to choose file names even when stage labels or order change.

| File | When to write it and what to include |
| --- | --- |
| `status.md` | The coordinator records the task, agreed roles and models, start confirmation, current stage, and a log of transitions and decisions. |
| `01-research.md` | Stage `research` records current behavior, evidence, dependencies, and risks. |
| `02-decisions.md` | Record material questions, answers, and rationale as decisions are made. |
| `03-spec.md` | Keep the shared scope, proposed behavior, acceptance criteria, and verification plan. The coordinator keeps it current with contributions from the assigned roles. |
| `04-dev-notes.md` | Stage `development` records changes, branch and revisions, and how to run and verify the work. |
| `05-review.md` | Stage `review` records blocking and non-blocking findings, checks, and a verdict for each round. |
| `05-architecture-review.md` | Stage `architecture-review` checks the implemented boundaries, contracts, and assumptions against the agreed design and records the architect's verdict. |
| `06-test-report.md` | Stage `testing` records the tested revision, results by criterion, evidence, and any check that could not run. Keep results by round. |
| `07-acceptance.md` | At stage `acceptance`, the coordinator records the evidence by criterion and the user's decision. |
| `08-docs.md` | If the run updates project documentation, record the pages and what changed. |
| `09-release.md` | If merge or release work is separately authorized, record what was merged, built, published, and verified. |
| `10-cleanup.md` | Stage `cleanup` records what was removed, what was preserved, and any verification or pending work. |
| `evidence/` | Use for small supporting logs, screenshots, and verification results. Keep secrets, personal data, and large artifacts out of the run folder. |

Give each assigned executor the report path it owns and the paths of relevant prior reports. Use a short, distinct `stage-<name>.md` for a custom stage without a project-defined report path. Append a new section for each round so the history survives rework. Keep durable project documentation in the project's usual documentation location.

## Plans without saved prompts

Use these defaults for older plans. Research and Architecture use group `before`. Development, Code review and Testing use group `each`. Cleanup and Acceptance use group `after`.

| Stage | Work and output |
| --- | --- |
| Research | Read the relevant code and documentation. Report current behavior with evidence, options and risks, and propose verifiable task boundaries. A Researcher prepares the evidence without changing sources. |
| Architecture | Assess the proposed behavior, boundaries, risks, compatibility and acceptance criteria using the task and whichever inputs exist. An Architect records a verdict and asks for concrete decisions when needed. |
| Development | The Developer implements the selected task or subfeature in the work branch, adds appropriate tests, runs the agreed checks, and records the affected files, revision and how to verify. If Research was skipped, use the confirmed task and existing project context. |
| Code review | The Reviewer independently checks correctness, tests, compatibility and project rules when the assignment provides independence. Record concrete blockers, non-blocking observations and a verdict. |
| Testing | The Tester checks the task's criteria and nearby scenarios. Record the revision, result and evidence or reason for any omission. Report failures with reproducible steps. |
| Cleanup | The assigned role preserves necessary artifacts and removes only run-specific temporary resources whose removal is authorized and safe. Verify merged changes before removing branches or working trees. |
| Acceptance | The coordinator presents the evidence, remaining limits and actual delivery state. The user decides whether to accept the work. |

Separate consent is required for merge and release even after review or acceptance.
