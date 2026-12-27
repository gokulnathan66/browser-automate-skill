# Contributing

Issues and pull requests are welcome.

## Setup

Requirements are listed in the [README](README.md#install). Run `./install.sh`, then load `extension/` as an unpacked extension.

## Before opening a pull request

```bash
npm run check
npm run test:extension   # if you changed the extension or the bridge
```

## Ground rules

- Keep the safety boundaries: loopback-only bridge, no cookie or password access, confirmation before risky actions.
- Add a test for each behaviour change.
- Never commit credentials, tokens, `extension/config.js`, or personal data. Use `example.com` and made-up values in tests and docs.

Report security problems privately through GitHub's security advisories, not in a public issue.
