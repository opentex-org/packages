import { describe, expect, it } from "vitest";
import {
	type FileKind,
	type Project,
	compileMarkdownProject,
	compileProject,
	inferFileKind,
	markdownToLatex,
} from "../src/index.js";

function makeMdProject(
	files: Array<{ path: string; kind?: FileKind; content: string; binaryDataUrl?: string }>,
	rootFile?: string,
): Project {
	const now = Date.now();
	const root = rootFile ?? files[0]!.path;
	return {
		id: "test-md-proj",
		name: "Markdown Test Project",
		templateId: "custom",
		rootFile: root,
		activeFile: root,
		files: files.map((f) => ({
			path: f.path,
			kind: f.kind ?? inferFileKind(f.path),
			content: f.content,
			binaryDataUrl: f.binaryDataUrl,
			updatedAt: now,
		})),
		createdAt: now,
		updatedAt: now,
	};
}

const SAMPLE_BIB = `@book{knuth1984texbook,
  author    = {Donald E. Knuth},
  title     = {The TeXbook},
  publisher = {Addison-Wesley},
  year      = {1984}
}

@article{vaswani2017attention,
  author    = {Ashish Vaswani and Noam Shazeer and Niki Parmar},
  title     = {Attention Is All You Need},
  journal   = {Advances in Neural Information Processing Systems},
  volume    = {30},
  year      = {2017}
}
`;

const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><rect width="100" height="40" fill="#fff"/></svg>`;

describe("FileKind inference for Markdown", () => {
	it("infers md kind for .md, .markdown, and .qmd paths", () => {
		expect(inferFileKind("paper.md")).toBe("md");
		expect(inferFileKind("notes/draft.MARKDOWN")).toBe("md");
		expect(inferFileKind("analysis/report.qmd")).toBe("md");
		expect(inferFileKind("main.tex")).toBe("tex");
		expect(inferFileKind("refs.bib")).toBe("bib");
	});
});

describe("Academic Markdown Compiler", () => {
	it("parses YAML frontmatter, renders title/abstract/TOC, and maps source lines accurately", () => {
		const project = makeMdProject([
			{
				path: "main.md",
				content: `---
title: "Structured Authoring"
subtitle: Fast Browser Typesetting
author:
  - Elena Vance
  - Marcus Lin
institute: ETH Zurich
date: 2026-05-01
abstract: |
  A short abstract with inline math $x^2 + 1$.
toc: true
number-sections: true
macros:
  \\R: \\mathbb{R}
---

# Introduction {#sec:intro}

See @sec:details and \\ref{sec:details}.

## Implementation Details {#sec:details}

Working over $\\R^n$ with custom macros.
`,
			},
		]);

		const res = compileProject(project);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.metadata.title).toBe("Structured Authoring");
		expect(res.metadata.subtitle).toBe("Fast Browser Typesetting");
		expect(res.metadata.author).toBe("Elena Vance, Marcus Lin");
		expect(res.metadata.institute).toBe("ETH Zurich");
		expect(res.metadata.date).toBe("2026-05-01");
		expect(res.html).toContain('<h1 class="tex-doc-title">Structured Authoring</h1>');
		expect(res.html).toContain("Elena Vance &middot; Marcus Lin");
		expect(res.html).toContain('<div class="tex-abstract-title">Abstract</div>');
		expect(res.html).toContain('<div class="tex-toc-title">Contents</div>');
		expect(res.html).toContain('href="#label-sec:details">Section 1.1</a>');
		expect(res.html).toContain('href="#label-sec:details">1.1</a>');
		expect(res.html).toContain('data-source-file="main.md"');
		expect(res.html).toContain('data-source-line="17"');
		expect(res.outline).toHaveLength(2);
		expect(res.outline[0]!.number).toBe("1");
		expect(res.outline[1]!.number).toBe("1.1");
		expect(res.html).toContain("katex");
	});

	it("respects number-sections: false in frontmatter", () => {
		const project = makeMdProject([
			{
				path: "notes.md",
				content: `---
title: Unnumbered Notes
number-sections: false
---

# Overview
## Details
`,
			},
		]);

		const res = compileMarkdownProject(project);
		expect(res.ok).toBe(true);
		expect(res.outline[0]!.number).toBe("");
		expect(res.outline[1]!.number).toBe("");
		expect(res.html).not.toContain("tex-sec-num");
	});

	it("renders inline and multi-line display KaTeX equations with {#eq:id} and custom macros", () => {
		const project = makeMdProject([
			{
				path: "math.md",
				content: `# Equations

Inline $a + b = \\MyConst$ and reference @eq:euler plus \\eqref{eq:euler}.

$$
e^{i\\pi} + 1 = 0
$$ {#eq:euler}

$$
x &= 1, \\\\
y &= 2
$$ {#eq:sys}

Also check @eq:sys.
`,
			},
		]);

		const res = compileMarkdownProject(project, {
			customMacros: { "\\MyConst": "\\gamma" },
		});
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.stats.equationCount).toBe(2);
		expect(res.html).toContain('id="label-eq:euler"');
		expect(res.html).toContain('<div class="tex-equation-num">(1)</div>');
		expect(res.html).toContain('<div class="tex-equation-num">(2)</div>');
		expect(res.html).toContain('href="#label-eq:euler">Equation (1)</a>');
		expect(res.html).toContain('href="#label-eq:euler">(1)</a>');
		expect(res.html).toContain('href="#label-eq:sys">Equation (2)</a>');
	});

	it("resolves Pandoc citations, narrative @key, \\cite, and workspaceSharedBib in IEEE & APA while ignoring emails", () => {
		const md = `---
title: Citations Test
bibliography: refs.bib
---

# Related Work

Classic typography [@knuth1984texbook; @vaswani2017attention] and locator [@knuth1984texbook, p. 42].
Narrative citation by @knuth1984texbook and LaTeX \\cite{shared2025}.
Contact alice@example.com or support@knuth1984texbook.org — never a citation!
`;
		const sharedBib = `@misc{shared2025,
  author = {Grace Hopper},
  title = {Shared Workspace Reference},
  year = {2025}
}`;

		const project = makeMdProject([
			{ path: "main.md", content: md },
			{ path: "refs.bib", content: SAMPLE_BIB },
		]);

		const ieee = compileMarkdownProject(project, { citationStyle: "ieee" }, sharedBib);
		expect(ieee.ok).toBe(true);
		expect(ieee.diagnostics).toEqual([]);
		expect(ieee.stats.citationCount).toBe(3);
		expect(ieee.html).toContain("alice@example.com");
		expect(ieee.html).toContain("support@knuth1984texbook.org");
		expect(ieee.html).toContain("Knuth [");
		expect(ieee.html).toContain("p. 42");
		expect(ieee.html).toContain('<section class="tex-bibliography">');
		expect(ieee.html).toContain("Shared Workspace Reference");

		const apa = compileMarkdownProject(project, { citationStyle: "apa" }, sharedBib);
		expect(apa.ok).toBe(true);
		expect(apa.diagnostics).toEqual([]);
		expect(apa.html).toContain("Knuth (1984)");
		expect(apa.html).toContain("Vaswani et al., 2017");
	});

	it("emits W_UNDEFINED_CITE and W_UNDEFINED_REF warnings and skips auto-References when manual heading exists", () => {
		const project = makeMdProject([
			{
				path: "main.md",
				content: `# Draft

Missing citation [@ghost2099] and missing ref @sec:nowhere and \\ref{eq:missing}.

## References

Manual list item.
`,
			},
			{ path: "refs.bib", content: SAMPLE_BIB },
		]);

		const res = compileMarkdownProject(project);
		expect(res.diagnostics.some((d) => d.code === "W_UNDEFINED_CITE" && d.line === 3)).toBe(true);
		expect(res.diagnostics.some((d) => d.code === "W_UNDEFINED_REF" && d.line === 3)).toBe(true);
		// Should not duplicate References section
		expect(res.html.match(/tex-bibliography/g)).toBeNull();
	});

	it("renders GFM tables with alignments and captions before/after plus cross-references", () => {
		const project = makeMdProject([
			{
				path: "tables.md",
				content: `# Tables

Compare @tab:before and @tab:after.

: Latency results {#tab:before}

| Name | Score | Time |
| :--- | :---: | ---: |
| Alpha | 98.2 | 1.4 ms |
| Beta | 95.0 | 2.8 ms |

| Col A | Col B |
| --- | ---: |
| X | 10 |
: Secondary summary {#tab:after}
`,
			},
		]);

		const res = compileMarkdownProject(project);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.html).toContain("Table 1:");
		expect(res.html).toContain("Table 2:");
		expect(res.html).toContain("text-align:left");
		expect(res.html).toContain("text-align:center");
		expect(res.html).toContain("text-align:right");
		expect(res.html).toContain('href="#label-tab:before">Table 1</a>');
		expect(res.html).toContain('href="#label-tab:after">Table 2</a>');
	});

	it("renders standalone figures (VFS SVG, binaryDataUrl, draftMode) with width and numbering", () => {
		const project = makeMdProject([
			{
				path: "figs.md",
				content: `# Figures

See @fig:arch and @fig:raster.

![Architecture diagram](figures/arch.svg){#fig:arch width=85%}

![Uploaded photo](figures/photo.png){#fig:raster width=60%}
`,
			},
			{ path: "figures/arch.svg", kind: "asset", content: SAMPLE_SVG },
			{
				path: "figures/photo.png",
				kind: "asset",
				content: "",
				binaryDataUrl: "data:image/png;base64,iVBORw0KGgo=",
			},
		]);

		const normal = compileMarkdownProject(project);
		expect(normal.ok).toBe(true);
		expect(normal.diagnostics).toEqual([]);
		expect(normal.html).toContain("data:image/svg+xml;charset=utf-8,");
		expect(normal.html).toContain("data:image/png;base64,iVBORw0KGgo=");
		expect(normal.html).toContain('style="width:85%"');
		expect(normal.html).toContain('style="width:60%"');
		expect(normal.html).toContain('href="#label-fig:arch">Figure 1</a>');
		expect(normal.html).toContain('href="#label-fig:raster">Figure 2</a>');

		const draft = compileMarkdownProject(project, { draftMode: true });
		expect(draft.html).toContain("[Draft] figures/arch.svg");
		expect(draft.html).toContain("tex-draft");
	});

	it("renders callouts, theorems/proofs, nested lists, task lists, footnotes, and inline formatting", () => {
		const project = makeMdProject([
			{
				path: "rich.md",
				content: `# Rich Content

Inline **bold**, *italic*, ~~deleted~~, \`code_var\`, and [OpenTeX](https://opentex.dev)[^fn1].

> [!NOTE] Context
> Helpful background note.

> [!TIP]
> Useful tip here.

> [!IMPORTANT]
> Crucial detail.

> [!WARNING] Caveat
> Watch out for edge cases.

> [!THEOREM] Convergence {#thm:conv}
> Every bounded monotone sequence converges.

> [!PROOF]
> Direct consequence of completeness applied to @thm:conv.

---

- [x] Finished item
- [ ] Pending item
  - Nested bullet

1. First ordered
2. Second ordered

> Plain blockquote paragraph.

[^fn1]: Footnote body with *emphasis*.
`,
			},
		]);

		const res = compileMarkdownProject(project);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.html).toContain("<strong>bold</strong>");
		expect(res.html).toContain("<em>italic</em>");
		expect(res.html).toContain('<del class="tex-md-strike">deleted</del>');
		expect(res.html).toContain('<code class="tex-inline-code">code_var</code>');
		expect(res.html).toContain("tex-md-callout-note");
		expect(res.html).toContain("tex-md-callout-tip");
		expect(res.html).toContain("tex-md-callout-important");
		expect(res.html).toContain("tex-md-callout-warning");
		expect(res.html).toContain("tex-theorem");
		expect(res.html).toContain("Theorem 1");
		expect(res.html).toContain("Convergence");
		expect(res.html).toContain('href="#label-thm:conv">Theorem 1</a>');
		expect(res.html).toContain("tex-proof");
		expect(res.html).toContain("tex-task-list");
		expect(res.html).toContain("tex-task-box-checked");
		expect(res.html).toContain("tex-footnotes");
		expect(res.html).toContain("Footnote body with <em>emphasis</em>.");
		expect(res.html).toContain('<hr class="tex-rule"');
		expect(res.html).toContain('<blockquote class="tex-quote"');
	});

	it("renders fenced code blocks and CSV-backed fenced pgfplots charts", () => {
		const project = makeMdProject([
			{
				path: "plots.md",
				content: `# Charts

See @fig:bench for data.

\`\`\`pgfplots {#fig:bench caption="Benchmark timings"}
\\begin{axis}[
  ybar,
  symbolic x coords={A, B},
  xtick=data
]
  \\addplot table [x=Label, y=Ms, col sep=comma] {data/perf.csv};
\\end{axis}
\`\`\`

\`\`\`typescript
const x: number = 42;
\`\`\`
`,
			},
			{
				path: "data/perf.csv",
				kind: "data",
				content: "Label,Ms\nA,3.2\nB,7.5\n",
			},
		]);

		const res = compileMarkdownProject(project);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.html).toContain("<svg");
		expect(res.html).toContain("Figure 1:");
		expect(res.html).toContain('href="#label-fig:bench">Figure 1</a>');
		expect(res.html).toContain('<span class="tex-code-lang">typescript</span>');
		expect(res.html).toContain("const x: number = 42;");
	});

	it("escapes untrusted HTML and blocks javascript: URLs (zero XSS)", () => {
		const project = makeMdProject([
			{
				path: "xss.md",
				content: `# Security

<script>alert("xss")</script>
<img src=x onerror="alert(1)" />
[Click me](javascript:alert(2))
![Bad](javascript:alert(3))
`,
			},
		]);

		const res = compileMarkdownProject(project);
		expect(res.html).not.toContain("<script>");
		expect(res.html).not.toContain("<img ");
		expect(res.html).not.toContain("javascript:");
		expect(res.html).toContain("&lt;script&gt;");
		expect(res.html).toContain("&lt;img ");
	});

	it("blocks malicious binaryDataUrl schemes in Markdown image rendering", () => {
		const project = makeMdProject([
			{
				path: "main.md",
				content: "Inline ![ok](ok.png) and ![bad](bad.png)\n\n![block](bad.png)\n",
			},
			{
				path: "ok.png",
				kind: "asset",
				content: "",
				binaryDataUrl: "data:image/png;base64,iVBORw0KGgo=",
			},
			{
				path: "bad.png",
				kind: "asset",
				content: "",
				binaryDataUrl: '" onerror="alert(1)',
			},
		]);
		const res = compileMarkdownProject(project);
		expect(res.html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
		expect(res.html).not.toContain('onerror="alert(1)');
	});
});

describe("Markdown to LaTeX Conversion", () => {
	it("converts a full academic Markdown paper to standalone LaTeX that compiles with 0 errors", () => {
		const mdSource = `---
title: "Academic Markdown Paper"
author: "Ada Lovelace"
font_size: 11
paper_size: "a4"
bibliography: "references.bib"
abstract: "A concise evaluation of Markdown-to-LaTeX typesetting."
---

# Introduction {#sec:intro}

Typesetting matters [@knuth1984texbook; @vaswani2017attention].[^note1]

$$
L(\\theta) = \\frac{1}{N} \\sum_{i=1}^{N} \\ell_i(\\theta)
$$ {#eq:objective}

Table: Summary metrics {#tab:metrics}

| Model | Score |
| --- | --- |
| Baseline | 88.5 |
| Proposed | 94.2 |

\`\`\`tikz
\\begin{axis}[title={Loss}, xlabel={Epoch}, ylabel={Loss}]
  \\addplot coordinates {(1,1.2) (2,0.6) (3,0.3)};
\\end{axis}
\`\`\`

> [!THEOREM] Convergence {#thm:conv}
> Under standard smoothness assumptions, the objective converges.

> [!PROOF]
> Follows by descent lemma.

[^note1]: See appendix for details.
`;
		const mdProject = makeMdProject([
			{ path: "main.md", content: mdSource },
			{ path: "references.bib", content: SAMPLE_BIB },
		]);

		const latex = markdownToLatex(mdSource, mdProject.name);
		expect(latex).toContain("\\documentclass[11pt,a4paper]{article}");
		expect(latex).toContain("\\maketitle");
		expect(latex).toContain("\\begin{abstract}");
		expect(latex).toContain("\\section{Introduction}\\label{sec:intro}");
		expect(latex).toContain("\\begin{equation}\\label{eq:objective}");
		expect(latex).toContain("\\cite{knuth1984texbook,vaswani2017attention}");
		expect(latex).toContain("\\begin{tabular}");
		expect(latex).toContain("\\toprule");
		expect(latex).toContain("\\begin{tikzpicture}");
		expect(latex).toContain("\\begin{theorem}");
		expect(latex).toContain("\\begin{proof}");
		expect(latex).toContain("\\footnote{");
		expect(latex).toContain("\\bibliography{references}");

		const texProject: Project = {
			...mdProject,
			rootFile: "main.tex",
			activeFile: "main.tex",
			files: [
				{
					path: "main.tex",
					kind: "tex",
					content: latex,
					updatedAt: Date.now(),
				},
				...mdProject.files.filter((f) => f.path !== "main.md"),
			],
		};

		const compiled = compileProject(texProject);
		expect(compiled.ok).toBe(true);
		expect(compiled.diagnostics).toEqual([]);
		expect(compiled.html).toContain("katex");
		expect(compiled.html).toContain("<svg");
		expect(compiled.html).toContain("Donald E. Knuth");
	});

	it("avoids duplicating cross-reference prefixes while preserving bare @ref expansion", () => {
		const project = makeMdProject([
			{
				path: "main.md",
				content: `# Intro {#sec:intro}

#### Deep Heading

$$
x + y = z
$$ {#eq:sum}

Table: Summary {#tab:sum}

| A | B |
| - | - |
| 1 | 2 |

> [!THEOREM] Main {#thm:main}
> Statement.

Compare @sec:intro with Section @sec:intro, Equation @eq:sum, bare @eq:sum, Table @tab:sum, and Theorem @thm:main.
`,
			},
		]);
		const res = compileMarkdownProject(project);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.html).toContain("tex-format-markdown");
		expect(res.html).toContain("tex-paragraph");
		expect(res.html).toContain('Compare <a class="tex-ref" href="#label-sec:intro">Section 1</a>');
		expect(res.html).toContain('with Section <a class="tex-ref" href="#label-sec:intro">1</a>');
		expect(res.html).toContain('Equation <a class="tex-ref" href="#label-eq:sum">(1)</a>');
		expect(res.html).toContain('bare <a class="tex-ref" href="#label-eq:sum">Equation (1)</a>');
		expect(res.html).toContain('Table <a class="tex-ref" href="#label-tab:sum">1</a>');
		expect(res.html).toContain('Theorem <a class="tex-ref" href="#label-thm:main">1</a>');
		expect(res.html).not.toContain("Section Section");
		expect(res.html).not.toContain("Equation Equation");
		expect(res.html).not.toContain("Table Table");
		expect(res.html).not.toContain("Theorem Theorem");
	});

	it("guards against circular footnotes in markdownToLatex without stack overflow", () => {
		const md = `Body referencing self[^a] and mutual[^b].

[^a]: Self reference [^a].
[^b]: Calls [^c].
[^c]: Loops back to [^b].
`;
		const latex = markdownToLatex(md, "Cyclic Footnotes");
		expect(latex).toContain("\\footnote{");
		expect(latex).toContain("Self reference");
	});
});
