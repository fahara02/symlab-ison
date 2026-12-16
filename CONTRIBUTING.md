# Contributing

Thanks for improving Symlab Ison. Use Node 22 or newer:

```sh
npm ci
npm run check
```

`npm run check` builds, typechecks, lints, checks import layers and formatting, and runs every test.

## Changes

- Keep the public API in `src/index.ts`, and imports pointing down the layers.
- Give every change in behaviour a test. Attacks on a guarantee go in `test/guarantees/`.
- If a message between the page, the worker and the worklet changes shape, raise `protocolVersion` in `src/protocol.ts`.
- The tests simulate the browser. Before a release, also run `npm run lab:build`, serve `site/`, and cut, freeze and play
  a record.
- Add user-visible changes to `CHANGELOG.md`.

## Release checklist

1. Update the version and `CHANGELOG.md`.
2. Run `npm run check` and `npm pack --dry-run`.
3. Tag the release (`vX.Y.Z`) and publish to npm.
