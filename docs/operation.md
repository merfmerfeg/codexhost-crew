# Install, test, and publish Crew

## Import

In the Web **Plugins** workspace or Desktop **Settings → Plugins**, choose **Import plugin → Local .zip** and select `crew.zip`. Accept the update prompt if Crew is already installed. For development, extract the ZIP and select the folder containing `manifest.json` through **Local folder**.

Crew launches from a local project in standalone CodexHost or CodexHost Web. It requires an available Codex harness. The ZIP bundles the coordinator instructions and helper. If the provider list is empty, run `codexhost harness list` to check local CLI connectivity. When testing more than one Host on a machine, use separate data directories and a different `CODEXHOST_EXTERNAL_CLIENT_PORT` for each instance.

## Verify

Run `npm test`, `node --check desktop.js`, and `node --check backend.mjs` from the repository root. On Windows, `pwsh -File ./tools/install.ps1 -BuildOnly` builds `dist/crew.zip`. The installer can also import the ZIP through the local `codexhost console`.

- Open **Crew** beside the composer and check that draft text and images appear. Select **Bug fix** and verify four stages and three roles. Open a stage picker and verify that each role icon and label fit on a single line.
- Select **Large feature** and add subfeatures. Check the three stage groups and the **Task**, **Stages**, and **Team** tabs on a narrow viewport.
- In a test project, launch a task with multiple goals and check that the title summarizes the work. Check that the coordinator asks for confirmation and that the panel shows progress, rework, and completion. On a narrow viewport, expand the Crew strip and confirm the composer is accessible.

See the [coordinator guide](../skill/crew/host-panel.md) for `claim`, `bind`, `split`, and `progress`.

## Publish

1. Bump the version in `manifest.json` whenever the release ZIP changes. Build from the commit you plan to tag.
2. Create a public GitHub Release whose tag matches the manifest version. Use the [release notes](release-notes.md). Upload `crew.zip` and the icon and screenshots from `assets/` as separate assets. The image names and bytes should match those inside the ZIP.
3. Submit the repository for [manual review](https://github.com/BytePioneer-AI/codexhost-extensions-registry/issues/new?template=manual-review.yml) to list it in Plugin Center. The backend invokes `codexhost harness list`, `codexhost harness inspect`, and `codexhost delegate start` with argument arrays. It uses a separate `codex exec` call to generate titles. Attachments are stored in the local Crew data directory.

[CodexHost authoring guide](https://raw.githubusercontent.com/BytePioneer-AI/codex-host/main/.agents/skills/codexhost-add-desktop-extension/SKILL.md) · [Registry requirements](https://github.com/BytePioneer-AI/codexhost-extensions-registry#english-guide)
