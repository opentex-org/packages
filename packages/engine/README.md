# @opentex/engine

Fast in-process LaTeX and Academic Markdown compiler for browsers, Web Workers, and Node.js.

## Install

```sh
pnpm add @opentex/engine
```

## Usage

```ts
import { compileProject } from "@opentex/engine";

const result = compileProject({
  name: "Scaling Laws",
  rootFile: "main.tex",
  files: [
    {
      path: "main.tex",
      kind: "tex",
      content: `\\documentclass{article}
\\title{Scaling Laws}
\\author{Ada Lovelace}
\\begin{document}
\\maketitle
\\section{Introduction}
We evaluate $E = mc^2$ across regimes.
\\end{document}`,
    },
  ],
});

console.log(result.ok, result.outline, result.diagnostics, result.stats);
```

## Features

- Multi-file LaTeX preprocessing (`\input`, `\include`, `\newcommand`, `\newtheorem`, preamble extraction)
- KaTeX math rendering with bounded LRU caching
- Academic Markdown compiler (`compileMarkdownProject`) and Markdown-to-LaTeX converter (`markdownToLatex`)
- Declarative `opentex.toml` integration via `@opentex/config`
- BibTeX citation resolution via `@opentex/bibtex` and inline TikZ/PGFPlots SVG rendering via `@opentex/tikz`
- Structural LaTeX linter (`lintTexFile`) and ReDoS-hardened declarative lint runner (`runExtensionLintRules`)

## License

MIT
