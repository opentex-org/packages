# `@opentex/bibtex`

Zero-dependency BibTeX parser, serializer, and citation formatter for IEEE, APA, Chicago, ACM, and Plain styles.

## Install

```sh
pnpm add @opentex/bibtex
```

## Usage

```ts
import {
	formatBibliographyItem,
	formatInlineCitation,
	parseBibTeX,
} from "@opentex/bibtex";

const entries = parseBibTeX(
	`@article{knuth1984,
	  author = {Donald E. Knuth},
	  title = {Literate Programming},
	  journal = {The Computer Journal},
	  year = {1984},
	  volume = {27},
	  number = {2},
	  pages = {97--111}
	}`,
	"refs.bib",
);

const inlineHtml = formatInlineCitation("cite", [{ entry: entries[0], num: 1 }], "apa");
const bibHtml = formatBibliographyItem(entries[0], 1, "ieee");
```

## License

MIT
