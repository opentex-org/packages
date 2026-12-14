# @opentex/config

Zero-dependency TOML 1.0 subset parser, `opentex.toml` schema resolver, and LaTeX preamble emitter.

## Install

```sh
pnpm add @opentex/config
```

## Usage

```ts
import {
  emitLatexPreamble,
  extractInlinePreambleToConfig,
  parseToml,
  patchToml,
  resolveOutputConfig,
} from "@opentex/config";

const resolved = resolveOutputConfig({
  tomlText: `
[document]
class = "article"

[layout]
paper = "letter"
columns = 2
margin_top = "0.75in"

[typography]
font = "stix"
font_size = 10
microtype = true
`,
});

const preamble = emitLatexPreamble(resolved, { texFlavor: "pdflatex" });
```

## Subpath exports

- `@opentex/config` — full API (TOML parser, schema resolver, presets, and LaTeX preamble emitter)
- `@opentex/config/toml` — standalone TOML parser, serializer, and comment-preserving patcher
- `@opentex/config/preamble` — standalone LaTeX preamble parser, emitter, and extractor

## Security guarantees

- All parsed tables use prototype-free objects (`Object.create(null)`) and reject `__proto__`, `constructor`, and `prototype`.
- `isSafeLatexMacroDef` blocks shell-escape and file I/O primitives such as `\write18`, `\immediate`, `\openout`, and `\directlua`.
- `stripUntrustedOutputConfig` removes untrusted remote endpoints and build flags from shared configuration files.

## License

MIT
