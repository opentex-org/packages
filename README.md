# OpenTeX Packages

Open-source LaTeX, BibTeX, TikZ/PGFPlots, TOML configuration, CodeMirror 6, and real-time collaboration engines extracted from [OpenTeX](https://opentex.org).

Every package ships as native ESM with TypeScript declarations under the MIT license.

## Packages

| Package | Purpose | Runtime dependencies |
| --- | --- | --- |
| [`@opentex/bibtex`](./packages/bibtex) | BibTeX parser and IEEE, APA, Chicago, ACM, and Plain citation formatter | None |
| [`@opentex/tikz`](./packages/tikz) | TikZ and PGFPlots to SVG compiler | None |
| [`@opentex/config`](./packages/config) | Format-preserving TOML parser/patcher, `opentex.toml` schema, portable LaTeX preamble emitter, and project composer | None |
| [`@opentex/engine`](./packages/engine) | Incremental multi-file LaTeX and Markdown to HTML/SVG compiler and linter | `katex`, `@opentex/bibtex`, `@opentex/tikz`, `@opentex/config` |
| [`@opentex/preflight`](./packages/preflight) | Academic venue submission checker (NeurIPS, ICLR, ICML, CVPR, ACL, IEEE, Nature, arXiv) | `@opentex/bibtex`, `@opentex/config`, `@opentex/engine` |
| [`@opentex/codemirror`](./packages/codemirror) | CodeMirror 6 LaTeX and `opentex.toml` language modes, folding, completion, and linting | `@codemirror/*` (peer), `@opentex/config`, `@opentex/preflight` |
| [`@opentex/collab`](./packages/collab) | Operational Transformation sync hub and conflict-safe per-file project merge | `@codemirror/state` |

## Development

```sh
pnpm install
./scripts/task check
```

## License

MIT. See [LICENSE](./LICENSE).
