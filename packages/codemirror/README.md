# @opentex/codemirror

CodeMirror 6 language modes, folding, context-aware autocomplete, and schema-driven linting for LaTeX, BibTeX, and `opentex.toml`.

## Install

```sh
pnpm add @opentex/codemirror @codemirror/autocomplete @codemirror/language @codemirror/lint @codemirror/state @codemirror/view
```

## Usage

```ts
import { autocompletion } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import {
  bibtexLanguage,
  createLatexCompletionSource,
  createTomlCompletionSource,
  createTomlLinter,
  latexFoldService,
  latexLanguage,
  tomlFoldService,
  tomlLanguage,
} from "@opentex/codemirror";

const latexState = EditorState.create({
  doc: "\\section{Introduction}\nSee \\cite{knuth84}.",
  extensions: [
    latexLanguage,
    latexFoldService,
    autocompletion({
      override: [
        createLatexCompletionSource(() => ({
          labels: [],
          citations: [],
          files: [],
        })),
      ],
    }),
  ],
});

const tomlState = EditorState.create({
  doc: "[layout]\npaper = \"letter\"\n",
  extensions: [tomlLanguage, tomlFoldService, createTomlLinter()],
});
```

## License

MIT
