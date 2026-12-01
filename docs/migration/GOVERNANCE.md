# Additive verification bootstrap

The maintainer's instruction to continue after the audit authorizes isolated implementation. This change introduces a PR-only verification workflow, agent rules and maintainer ownership in a separate governance PR. It does not change the two production synchronization workflows, repository settings, secrets, deployment bindings or production data.

The workflow has read-only repository permissions, SHA-pinned actions, no persisted checkout credential, no deploy step and no schedule/manual dispatch. It reproduces the pinned inventory, checks evidence hashes, runs preservation tests and rejects changes to the seven legacy files during shadow implementation. When a locked Node project is present, it installs with lifecycle scripts disabled, runs `npm run verify` and checks dependency advisories. Both the PR merge result and its changes to legacy paths are checked. No private API fixtures or provider credentials are supplied to CI.

The initial policy deliberately permits additive implementation under independent review. The maintainer still controls merging, policy changes, budget activation and cutover. CODEOWNERS is an ownership declaration, **not evidence that required review or branch protection is configured**. Those settings were partially inaccessible during audit and remain a maintainer prerequisite before automated publication is introduced.

This workflow executes untrusted PR code in an ordinary unprivileged `pull_request` job. It is not an independent enforcement boundary against a contributor rewriting their own workflow. Enforce required checks/reviews with protected rules before relying on a data publisher, and verify those settings with adequate read access. Never use `pull_request_target` with candidate code and release secrets.

The preservation guard compares the PR's merge base to its proposed head, so unrelated scheduled updates on the base branch do not falsely appear to be edits by this PR. When approved migration publication eventually needs to change legacy outputs, revise the guard in a separately reviewed policy change; do not bypass it in a data-update PR.
