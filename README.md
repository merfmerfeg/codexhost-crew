# Crew for CodexHost

Crew coordinates coding agents through the stages you select and shows their progress beside the chat.

## Install

In standalone CodexHost or CodexHost Web, open **Plugins → Marketplace**, search for **Crew**, and select **Install**. Use the [installation guide](docs/operation.md) to import a local build.

## First run

Open a local project with an available Codex harness. Select **Crew** next to the composer and try the **Bug fix** preset for development, review, testing, and cleanup.

Choose the roles, providers, and models for your run. **Crew** beside the composer uses the open conversation as the coordinator, so it can build on the discussion there. Leave the task description blank to use that discussion. **New crew** in the sidebar starts a separate coordinator chat. The coordinator asks you to confirm the plan before sending work to the team.

Split tasks get a coordinator for each subfeature. Enable parallel execution to have the main architect group independent work. The Crew panel shows the status of each subfeature as it runs.

Use **Edit roles** and **Edit stages** in the launcher to customize prompts, add roles and stages, or change the order of work.

[Launch dialog](assets/crew-launch.png) · [Role editor](assets/crew-roles.png) · [Stage editor](assets/crew-stages.png) · [Progress panel](assets/crew-progress.png)

## Documentation

- [Documentation index](docs/index.md)
- [Installation, testing, and publishing](docs/operation.md)
- [Release notes](docs/release-notes.md)
