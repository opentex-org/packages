# @opentex/preflight

Camera-ready academic submission preflight checker for LaTeX and Markdown manuscripts.

## Install

```sh
pnpm add @opentex/preflight
```

## Usage

```ts
import { compileProject } from "@opentex/engine";
import { runSubmissionPreflight } from "@opentex/preflight";

const compiled = compileProject(project);
const report = runSubmissionPreflight(project, compiled, {
  profileId: "neurips",
  doubleBlind: true,
});

console.log(report.ready, report.score, report.checks);
```

## Checks included

- Venue page limit enforcement (NeurIPS, ICLR, ICML, CVPR, ACL, Nature, IEEE, arXiv)
- Double-blind anonymization audits (author names, emails, GitHub URLs, acknowledgments)
- Draft marker detection (`TODO`, `FIXME`, `TBD`, `XXX`, `lorem ipsum`)
- Citation and bibliography hygiene (missing citations, uncited `.bib` entries, missing titles/years)
- `opentex.toml` `[preflight]` configuration overrides

## License

MIT
