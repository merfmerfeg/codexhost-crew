# Crew launcher and progress

**Crew** copies draft text and images from the chat composer into the launcher. Review images beside **Attach** and remove any you do not need. Use **Attach** to add other files. **New crew** opens the launcher from the sidebar without importing a draft.

**Bug fix** selects Development, Code review, Testing, and Cleanup. **Feature** adds Research and Acceptance. **Large feature** selects the full workflow and enables subfeatures. Assign each selected stage in **Stages**. **Team** enables the roles assigned to at least one stage. Acceptance belongs to the user.

## Launch and storage

The launcher lists providers that have available models in the local Host. After **Launch crew**, the backend sends the description and subfeature names to the installed Codex CLI for a title. It uses a short local title if the CLI is unavailable or the request exceeds seven seconds. The title and slug are part of the saved plan. Retries reuse them. [Codex CLI documentation](https://learn.chatgpt.com/docs/developer-commands#codex-exec)

Before opening the coordinator thread, the backend saves `crew-launches/<id>/launch.json` under the extension's local data directory. The same directory holds the attachments. The maximum is 12 files and 32 MiB in total. The coordinator retrieves the plan and attachment paths with `claim` and asks for confirmation.

The backend keeps a copy of the packaged instructions and helper in the extension's data directory. Its directory name is based on the contents, so a running coordinator can continue using the same helper after an update. The Host CLI is discovered from the environment or the local installation.

## Progress

Stage IDs stay stable across runs. A stage repeated for a subfeature uses its one-based index, such as `2/review`. Shared stages use their unprefixed IDs. The coordinator keeps a human-readable `status.md` and writes structured progress to `status.json` through the [helper](../tools/feature.mjs). The current progress schema uses `version: 2`.

The panel lists the current stage, remaining work, team, and recent history. On wide layouts, the side panel can resize from 320 to 480 pixels. When there is too little room beside the chat, Crew switches to a strip that can expand above the composer. See the [coordinator instructions](../skill/crew/SKILL.md) and [installation guide](operation.md).
