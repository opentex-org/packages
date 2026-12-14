import { parseBibTeX } from "@opentex/bibtex";
import { describe, expect, it } from "vitest";
import {
	type Project,
	compileProject,
	isAllowedRemoteEndpoint,
	isSafeRegexPattern,
	lintTexFile,
	runExtensionLintRules,
} from "../src/index.js";

function makeProject(
	files: Array<{
		path: string;
		kind: "tex" | "bib" | "config" | "asset" | "data";
		content: string;
		binaryDataUrl?: string;
	}>,
	extra?: Partial<Project>,
): Project {
	const now = Date.now();
	return {
		id: "test-proj",
		name: "Test Project",
		templateId: "custom",
		rootFile: files[0]!.path,
		activeFile: files[0]!.path,
		files: files.map((f) => ({ ...f, updatedAt: now })),
		createdAt: now,
		updatedAt: now,
		...extra,
	};
}

describe("@opentex/engine compiler pipeline", () => {
	it("resolves multi-file \\input graphs, forward \\ref, \\eqref, and BibTeX \\cite", () => {
		const project = makeProject([
			{
				path: "main.tex",
				kind: "tex",
				content: `\\documentclass{article}
\\newcommand{\\R}{\\mathbb{R}}
\\title{Multi-file Test}
\\begin{document}
\\maketitle
See Section~\\ref{sec:sub} and Equation~\\eqref{eq:main} and \\cite{knuth84}.
\\input{sections/sub}
\\bibliography{refs}
\\end{document}`,
			},
			{
				path: "sections/sub.tex",
				kind: "tex",
				content: `\\section{Submodule}\\label{sec:sub}
\\begin{equation}\\label{eq:main}
  x \\in \\R
\\end{equation}`,
			},
			{
				path: "refs.bib",
				kind: "bib",
				content: `@book{knuth84,
  author = {Knuth, Donald E.},
  title = {The TeXbook},
  year = {1984}
}`,
			},
		]);

		const res = compileProject(project);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.outline).toHaveLength(1);
		expect(res.outline[0]!.file).toBe("sections/sub.tex");
		expect(res.html).toContain('href="#label-sec:sub">1</a>');
		expect(res.html).toContain('href="#label-eq:main">(1)</a>');
		expect(res.html).toContain('href="#bib-knuth84"');
		expect(res.html).toContain("Donald E. Knuth");
		expect(res.html).toContain("katex");
	});

	it("applies declarative opentex.toml output configuration and profile overrides", () => {
		const project = makeProject([
			{
				path: "main.tex",
				kind: "tex",
				content: `\\documentclass{article}
\\title{Unified Config Paper}
\\author{Ada Lovelace}
\\begin{document}
\\maketitle
\\section{Intro}
Let $x \\in \\R$.
\\end{document}`,
			},
			{
				path: "opentex.toml",
				kind: "config",
				content: `
[layout]
paper = "letter"
columns = 2
margin_top = "0.75in"

[typography]
font = "stix"
font_size = 10

[math.macros]
R = '\\mathbb{R}'

[profiles.review]
structure = { anonymous = true, line_numbers = true }
`,
			},
		]);

		const defaultRes = compileProject(project);
		expect(defaultRes.ok).toBe(true);
		expect(defaultRes.outputConfig?.hasTomlFile).toBe(true);
		expect(defaultRes.html).toContain("Ada Lovelace");
		expect(defaultRes.effectivePreamble).toContain("twocolumn");

		const reviewRes = compileProject(project, { activeProfile: "review" });
		expect(reviewRes.ok).toBe(true);
		expect(reviewRes.outputConfig?.activeProfile).toBe("review");
		expect(reviewRes.html).toContain("Anonymous Author(s)");
		expect(reviewRes.html).not.toContain("Ada Lovelace");
	});

	it("detects circular \\input directives without hanging", () => {
		const project = makeProject([
			{
				path: "main.tex",
				kind: "tex",
				content: "\\documentclass{article}\n\\begin{document}\n\\input{a}\n\\end{document}",
			},
			{ path: "a.tex", kind: "tex", content: "\\input{b}" },
			{ path: "b.tex", kind: "tex", content: "\\input{a}" },
		]);

		const res = compileProject(project);
		expect(res.ok).toBe(false);
		expect(res.diagnostics.some((d) => d.code === "E_CIRCULAR_INPUT")).toBe(true);
	});

	it("reports undefined \\ref and \\cite keys as warnings with line numbers", () => {
		const project = makeProject([
			{
				path: "main.tex",
				kind: "tex",
				content: `\\documentclass{article}
\\begin{document}
Missing \\ref{sec:nope} and \\cite{ghost2099}.
\\end{document}`,
			},
		]);

		const res = compileProject(project);
		expect(res.diagnostics.some((d) => d.code === "W_UNDEFINED_REF" && d.line === 3)).toBe(true);
		expect(res.diagnostics.some((d) => d.code === "W_UNDEFINED_CITE" && d.line === 3)).toBe(true);
	});

	it("escapes untrusted HTML and blocks javascript: URLs in \\href", () => {
		const project = makeProject([
			{
				path: "main.tex",
				kind: "tex",
				content: `\\documentclass{article}
\\begin{document}
<script>alert(1)</script>
\\href{javascript:alert(2)}{click}
\\end{document}`,
			},
		]);

		const res = compileProject(project);
		expect(res.html).not.toContain("<script>");
		expect(res.html).toContain("&lt;script&gt;");
		expect(res.html).not.toContain("javascript:");
	});
});

describe("Static LaTeX Linter & Extension Lint Rules", () => {
	it("catches mismatched environments, unclosed braces, and unmatched inline math", () => {
		const diags = lintTexFile({
			path: "broken.tex",
			kind: "tex",
			updatedAt: 0,
			content: `\\begin{document}
\\begin{itemize}
  \\item $x + y
\\end{enumerate}
\\textbf{unclosed
\\end{document}`,
		});

		expect(diags.some((d) => d.code === "W_UNCLOSED_MATH" && d.line === 3)).toBe(true);
		expect(diags.some((d) => d.code === "E_MISMATCHED_END" && d.line === 4)).toBe(true);
		expect(diags.some((d) => d.code === "E_UNCLOSED_BRACE")).toBe(true);
	});

	it("rejects catastrophic-backtracking regex patterns and runs safe lint rules", () => {
		expect(isSafeRegexPattern("(a+)+$")).toBe(false);
		expect(isSafeRegexPattern("([a-zA-Z]+)*")).toBe(false);
		expect(isSafeRegexPattern("\\bTODO\\b")).toBe(true);

		const diags = runExtensionLintRules(
			{
				path: "main.tex",
				kind: "tex",
				content: "% TODO ignored in comment\nVisible TODO here.\n",
			},
			[
				{
					id: "no-todo",
					code: "W_TODO",
					severity: "warning",
					pattern: "\\bTODO\\b",
					message: "Remove TODO marker before submission.",
				},
			],
		);
		expect(diags).toHaveLength(1);
		expect(diags[0]!.line).toBe(2);
	});
});

describe("Compiler Security & Hardening", () => {
	function makeTexProject(tex: string, extraFiles: Project["files"] = []): Project {
		const now = Date.now();
		return {
			id: "sec-test",
			name: "Security Test",
			templateId: "blank-latex",
			rootFile: "main.tex",
			activeFile: "main.tex",
			createdAt: now,
			updatedAt: now,
			files: [{ path: "main.tex", kind: "tex", content: tex, updatedAt: now }, ...extraFiles],
		};
	}

	it("escapes HTML inside \\tag{...} equation numbers to prevent XSS", () => {
		const proj = makeTexProject(`\\documentclass{article}
\\begin{document}
\\begin{equation}
x = 1 \\tag{<img src=x onerror=alert(1)>}
\\end{equation}
\\end{document}`);
		const res = compileProject(proj);
		expect(res.html).not.toContain("<img src=x");
		expect(res.html).not.toContain("onerror=alert(1)>");
		expect(res.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
	});

	it("enforces strict binaryDataUrl allowlist and escapes attribute output on images", () => {
		const now = Date.now();
		const proj = makeTexProject(
			`\\documentclass{article}
\\begin{document}
\\includegraphics{ok.png}
\\includegraphics{bad1.png}
\\includegraphics{bad2.png}
\\includegraphics{bad3.png}
\\end{document}`,
			[
				{
					path: "ok.png",
					kind: "asset",
					content: "",
					binaryDataUrl: "data:image/png;base64,iVBORw0KGgo=",
					updatedAt: now,
				},
				{
					path: "bad1.png",
					kind: "asset",
					content: "",
					binaryDataUrl: '" onerror="alert(1)',
					updatedAt: now,
				},
				{
					path: "bad2.png",
					kind: "asset",
					content: "",
					binaryDataUrl: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
					updatedAt: now,
				},
				{
					path: "bad3.png",
					kind: "asset",
					content: "",
					binaryDataUrl: "javascript:alert(1)",
					updatedAt: now,
				},
			],
		);
		const res = compileProject(proj);
		expect(res.html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
		expect(res.html).not.toContain('onerror="alert(1)');
		expect(res.html).not.toContain("data:text/html");
		expect(res.html).not.toContain("javascript:alert(1)");
	});

	it("safely handles Object.prototype keys in environments, accents, colors, and packages", () => {
		const proj = makeTexProject(`\\documentclass{article}
\\usepackage{toString}
\\begin{document}
\\begin{toString}
Safe body inside toString env.
\\end{toString}
Accent test: \\'{constructor} and \\c{toString} and \\textcolor{constructor}{Colored}.
\\end{document}`);
		const res = compileProject(proj);
		expect(res.html).toContain("Safe body inside toString env.");
		expect(res.html).not.toContain("[native code]");
		expect(res.html).toContain("constructor");
		expect(res.html).toContain("Colored");
	});

	it("caps exponential macro expansion and preserves \\newcommand [argc] and [default]", () => {
		const bombProj = makeTexProject(`\\documentclass{article}
\\newcommand{\\ma}{xxxxxxxxxx}
\\newcommand{\\mb}{\\ma\\ma\\ma\\ma\\ma\\ma\\ma\\ma\\ma\\ma}
\\newcommand{\\mc}{\\mb\\mb\\mb\\mb\\mb\\mb\\mb\\mb\\mb\\mb}
\\newcommand{\\md}{\\mc\\mc\\mc\\mc\\mc\\mc\\mc\\mc\\mc\\mc}
\\newcommand{\\me}{\\md\\md\\md\\md\\md\\md\\md\\md\\md\\md}
\\begin{document}
\\me
\\end{document}`);
		const bombRes = compileProject(bombProj);
		expect(bombRes.diagnostics.some((d) => d.code === "W_MACRO_LIMIT")).toBe(true);
		expect(bombRes.html.length).toBeLessThan(300_000);

		const argProj = makeTexProject(`\\documentclass{article}
\\newcommand{\\eat}[1]{CONSUMED}
\\newcommand{\\greet}[2][World]{Hello #1 from #2}
\\begin{document}
\\eat{discarded} | \\greet{Alice} | \\greet[Bob]{Carol}
\\end{document}`);
		const argRes = compileProject(argProj);
		expect(argRes.html).toContain("CONSUMED");
		expect(argRes.html).not.toContain("discarded");
		expect(argRes.html).toContain("Hello World from Alice");
		expect(argRes.html).toContain("Hello Bob from Carol");
	});

	it("renders custom extension environments without built-in shadowing", () => {
		const proj = makeTexProject(`\\documentclass{article}
\\begin{document}
\\begin{tcolorbox}[title=Main Finding]
Important takeaway.
\\end{tcolorbox}
\\begin{remark}
Helpful note.
\\end{remark}
\\end{document}`);
		const res = compileProject(proj, {
			extensionEnvironments: [
				{ env: "tcolorbox", title: "Key Takeaway", accent: "info", numbered: false },
				{ env: "remark", title: "Remark", accent: "neutral", numbered: true },
			],
		});
		expect(res.html).toContain("tex-ext-env--info");
		expect(res.html).toContain("Key Takeaway: Main Finding");
		expect(res.html).toContain("tex-ext-env--neutral");
		expect(res.html).toContain("Remark 1");
	});

	it("protects pass-2 TOC/BIBLIOGRAPHY/REF against verbatim hijacking, $& corruption, and special ref keys", () => {
		const proj = makeTexProject(`\\documentclass{article}
\\begin{document}
\\tableofcontents
\\section{Revenue \\$100 and \\$& Growth}\\label{sec:a&b'c}
See Section \\ref{sec:a&b'c}.
\\begin{verbatim}
Literal {{TOC}} and {{BIBLIOGRAPHY}} stay literal.
\\end{verbatim}
\\end{document}`);
		const res = compileProject(proj);
		expect(res.html).toContain("Literal {{TOC}} and {{BIBLIOGRAPHY}} stay literal.");
		expect(res.html).toContain('href="#label-sec:a&amp;b&#39;c">1</a>');
		expect(res.diagnostics.some((d) => d.code === "W_UNDEFINED_REF")).toBe(false);
	});

	it("blocks SSRF private/loopback remote TeX endpoints", () => {
		expect(isAllowedRemoteEndpoint("https://127.0.0.1/compile")).toBe(false);
		expect(isAllowedRemoteEndpoint("https://169.254.169.254/latest")).toBe(false);
		expect(isAllowedRemoteEndpoint("http://tex.example.com/compile")).toBe(false);
		expect(isAllowedRemoteEndpoint("https://tex.example.com/compile")).toBe(true);
		expect(parseBibTeX("@misc{a, title={Ok}}", "a.bib")).toHaveLength(1);
	});
});
