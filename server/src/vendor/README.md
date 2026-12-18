# Vendored code

Third-party code copied into the repository instead of installed from npm, so nothing is fetched at install time and an update only happens as a deliberate, reviewed copy (see `docs/IGNORE_RULES.md`, "The patterns"). Each file is copied unchanged; don't edit it here.

## ignore

The `.gitignore` matcher behind the ignore rules, used only through `src/ignore-rules.ts`.

- version: 7.0.18, from the npm tarball (published from GitHub Actions with a provenance record), read in full before it was copied
- `ignore.cjs` is the package's `index.js`, renamed because it is CommonJS and the server is ESM. TypeScript doesn't compile it (it would rewrite it); the `build` script in `package.json` copies it into `dist` unchanged
- `ignore.d.cts` is the package's `index.d.ts`
- `LICENSE-ignore` is the package's `LICENSE-MIT`
- sha256 of `ignore.cjs`: `fc03cd204a45b8a1f2014f0a2bcb3b85d01c62390aadd042cdefb518e65f8a10`

To update: download the tarball with `npm pack ignore@<version>` (which runs nothing), read the changes against this copy, copy the three files over, update this note, and run the tests, including the comparison against git in `test/ignore-rules.test.ts`.
