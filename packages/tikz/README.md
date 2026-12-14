# `@opentex/tikz`

Zero-dependency TikZ and PGFPlots to SVG compiler for browsers and Node.js. Supports `axis` plots, CSV/TSV `addplot table`, coordinate graphs, node/edge diagrams, math expressions, and safe SVG output.

## Install

```sh
pnpm add @opentex/tikz
```

## Usage

```ts
import { renderTikzPictureSvg } from "@opentex/tikz";

const svg = renderTikzPictureSvg(`
\\begin{axis}[xlabel={Epoch}, ylabel={Loss}]
  \\addplot coordinates {(1, 0.92) (2, 0.48) (3, 0.24) (4, 0.14)};
\\end{axis}
`);
```

## License

MIT
