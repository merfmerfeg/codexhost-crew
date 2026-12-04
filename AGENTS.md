# Crew for CodexHost

- Start with [README.md](README.md) and the [documentation index](docs/index.md).
- Update the relevant documentation in English when behavior, Host contracts, stored state, or installation changes.
- Keep launch confirmation in the coordinator thread. The launcher records the stages, subfeatures, and team. The coordinator manages transitions, delegation, and approval for merging or releasing.
- Use supported Host extension APIs. Check compatibility with Codex Desktop and Sidebar Thread Tree when changing active-thread detection or installation.
- Run `npm test` and check the syntax of `desktop.js` and `backend.mjs`. Verify launcher and progress changes on a local Host.
- Use synthetic projects and tasks for public examples and screenshots. Keep personal workspace references, local data, and unpublished design files out of the repository.
