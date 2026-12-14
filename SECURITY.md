# Security Policy

## Reporting a vulnerability

Report security vulnerabilities privately to `security@opentex.org`. Do not open a public GitHub issue for security bugs.

Include:

- The affected package and version.
- Minimal reproduction input (for example, a `.tex`, `.bib`, or `.toml` snippet).
- Expected versus observed behaviour.

## Security invariants

These packages parse untrusted author input in browsers and servers:

- Use prototype-safe maps (`Object.create(null)`) for user-controlled keys.
- Escape HTML and SVG text and attributes; never emit raw `<script>` or `javascript:` URLs.
- Reject unsafe TeX primitives (`\write18`, `\immediate`, `\input`, `\directlua`, `\catcode`) in macro definitions emitted to preambles.
- Bound loops, nesting depth, and regex execution to prevent denial of service.
