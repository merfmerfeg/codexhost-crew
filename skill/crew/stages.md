# Stages and roles

Give each assigned role the project rules, relevant inputs, exact stage and subfeature, output path, and verification expected. A role returns a concise verdict and a report path to the coordinator. The coordinator handles user questions and all handoffs.

| Stage | Work and output |
| --- | --- |
| Research | Read the relevant code and documentation. Report current behavior with evidence, options and risks, and propose verifiable task boundaries. A Researcher prepares the evidence without changing sources. |
| Architecture | Assess the proposed behavior, boundaries, risks, compatibility and acceptance criteria using the task and whichever inputs exist. An Architect records a verdict and asks for concrete decisions when needed. |
| Development | The Developer implements the selected task or subfeature in the work branch, adds appropriate tests, runs the agreed checks, and records the affected files, revision and how to verify. If Research was skipped, use the confirmed task and existing project context. |
| Code review | The Reviewer independently checks correctness, tests, compatibility and project rules when the assignment provides independence. Record concrete blockers, non-blocking observations and a verdict. |
| Testing | The Tester checks the task's criteria and nearby scenarios. Record the revision, result and evidence or reason for any omission. Report failures with reproducible steps. |
| Cleanup | The assigned role preserves necessary artifacts and removes only run-specific temporary resources whose removal is authorized and safe. Verify merged changes before removing branches or working trees. |
| Acceptance | The coordinator presents the evidence, remaining limits and actual delivery state. The user decides whether to accept the work. |

Use project-defined paths for reports. When the project does not prescribe report layout, keep common reports in the run folder and use numbered subdirectories for per-subfeature reports. Do not treat a review or acceptance verdict as authorization for merge, release, or unrelated changes.
