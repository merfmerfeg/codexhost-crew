# Install, test, and publish Crew

## Install from Marketplace

In standalone CodexHost or CodexHost Web, open **Plugins → Marketplace**, search for **Crew**, and select **Install**. For a newer version, open Crew in **Plugins** and select **Update** when it appears.

Crew launches from a local project with an available Codex harness. If the provider list is empty, run `codexhost harness list` to check local CLI connectivity.

## Import a local build

In the Web **Plugins** workspace or Desktop **Settings → Plugins**, choose **Import plugin → Local .zip** and select `crew.zip`. Use [GitHub Releases](https://github.com/merfmerfeg/codexhost-crew/releases) for published ZIPs. Accept the update prompt if Crew is already installed. To import an extracted build, choose **Local folder** and select the folder containing `manifest.json`.

The ZIP bundles the coordinator instructions and helper. When testing more than one Host on a machine, use separate data directories and a different `CODEXHOST_EXTERNAL_CLIENT_PORT` for each instance.

Crew 1.5.0 requires a CodexHost build and harness that support `--base-instructions-file` for new executor chats. Check the CLI with `codexhost delegate start --help`. The standard CodexHost 0.42.0 release lacks this option. Install the 1.5.0 preview ZIP on a compatible Host and start a new run to use the updated helper.

## Verify

With Node.js 24, run `npm test`, `node --check desktop.js`, and `node --check backend.mjs` from the repository root. On Windows, `pwsh -File ./tools/install.ps1 -BuildOnly` builds `dist/crew.zip`. The installer can also import the ZIP through the local `codexhost console`. ZIP import and model discovery were verified in CodexHost Web 0.34.0 on Windows.

- Open **Crew** beside the composer and check that draft text and images appear. Select **Bug fix** and verify four stages and three roles. Open a stage picker and verify that each role icon and label fit on a single line.
- Open **Crew** in an existing local chat and leave the task description blank. Verify that the coordinator uses that chat's discussion when proposing the plan and that the chat keeps its title. While the chat is busy, verify that the launch waits in its mailbox. Use **New crew** to verify a separate launch.
- Select **Large feature** and add subfeatures. Check the three stage groups and the **Task**, **Stages**, and **Team** tabs on a narrow viewport.
- Enable **Run subfeatures in parallel when possible** and check that Team includes the main architect. In a split with two independent items and a third that depends on both, verify that the first two show separate active stages in the panel. Check that the third stays queued until both handoffs arrive.
- Use **Edit roles** and **Edit stages** in both layouts. Create a role and stage, assign the role to the stage, and enable the stage in the launcher. Verify the draft survives the editors and that the stage stays unchecked in built-in presets. Save a preset using the custom role, then delete the role with a replacement and verify the preset and draft both use it.
- In a test project, launch a task with multiple goals and confirm a narrower scope. Check that the coordinator's chat title reflects the confirmed work when Development starts and that new child chats show their assigned role and model. Verify progress, rework, and completion in the panel. On a Host with native right sidebar tabs, verify that Crew opens automatically in a chat with a saved run, stays closed after closing its tab and returning to the chat, and can be reopened from the right sidebar toolbar. Verify that the floating **Changes** summary is available when the sidebar is collapsed. On older versions, expand the Crew strip at a narrow viewport and confirm the composer is accessible.

See the [coordinator guide](../skill/crew/host-panel.md) for shared progress and the [subfeature guide](../skill/crew/subfeatures.md) for scheduling, dispatch and handoffs.

## Publish

1. Bump the version in `manifest.json` whenever the release ZIP changes. Build from the commit you plan to tag.
2. Create a public GitHub Release whose tag matches the manifest version. Use the [release notes](release-notes.md). Upload `crew.zip` and the icon and screenshots from `assets/` as separate assets. The image names and bytes should match those inside the ZIP.
3. For a stable release, verify that the version appears in the [CodexHost catalog](https://github.com/BytePioneer-AI/codexhost-extensions-registry/blob/main/catalog.v2.json). The registry tracks stable GitHub Releases. Preview ZIPs are available from GitHub Releases for manual installation.

The backend invokes `codexhost harness list`, `codexhost harness inspect`, and `codexhost delegate start` with argument arrays. For an existing coordinator chat it uses `codexhost thread read` to verify the workspace and `codexhost thread send --mailbox true` to deliver the plan. A separate coordinator chat uses `codex exec` for the provisional title. The helper reuses recorded executor chats. A second assignment requests compaction and waits for the result before sending the task. The normal Host message path is used for informational updates. Verify a first launch, an informational message, and a second assignment in the same chat. Cover Codex's standalone checkpoint and an external adapter's explicit command turn, plus a busy thread that must not accept a new assignment. The archive bundles the executor, compaction and Host client modules. Attachments stay in the local Crew data directory.

[CodexHost authoring guide](https://raw.githubusercontent.com/BytePioneer-AI/codex-host/main/.agents/skills/codexhost-add-desktop-extension/SKILL.md) · [Registry requirements](https://github.com/BytePioneer-AI/codexhost-extensions-registry#english-guide)
