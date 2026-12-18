# Aconex plugin for Claude

Lets Claude collect a project's Aconex mail and document details into a local library, report what changed across all your projects, and save replies and RFIs to your Aconex Drafts. It cannot send mail or upload documents.

**[User guide](aconex/README.md)**: what you need, setup and everyday use.

## Install

1. Download **[aconex-plugin.zip](https://github.com/vincentlogarzo/aconex/releases/latest/download/aconex-plugin.zip)**, the latest release. Do not use the "Source code" downloads on the Releases page: they are not a plugin.
2. In Claude, open **Customize > Plugins > Add > Upload plugin** and choose the zip.
3. The first time you use it, a page on your own computer asks for your organisation's Aconex Client ID. Ask your Aconex Lobby admin for it. It is saved on your computer only.

## What is here

| Folder | Contents |
|---|---|
| `aconex/` | The plugin |
| `test/` | Tests against a simulated Aconex. Nothing real is contacted |
| `scripts/` | Builds the zip and checks a release |
| `docs/` | Instructions for detailed RFI tracking on one project, and checks to run by hand in Claude |

## Change and release

Needs Node.js 18.17 or later. There are no packages to install.

1. Make the change and run `node scripts/check-safe.js` and `node test/run.js`. The tests take a couple of minutes.
2. Raise `version` in `aconex/.claude-plugin/plugin.json`.
3. Commit, push, and wait for the tests to pass on GitHub.
4. Tag that commit with the same version and push the tag, for example `git tag v0.8.2` then `git push origin v0.8.2`. GitHub tests it, builds the zip and publishes the release.

## Never commit

- A Client ID, client secret or sign-in details. Each person enters the Client ID on their own computer. `scripts/check-safe.js` runs on every push, but anything pushed to a public repository must be treated as seen, so run it before you commit.
- Anything collected from Aconex: registers, mail, drawings, RFI records or reports.
