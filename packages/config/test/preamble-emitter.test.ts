import { describe, expect, it } from "vitest";
import {
	buildArxivReadme,
	composePortableLatexProject,
	ejectConfigToInlineLatex,
	emitLatexPreamble,
	extractInlinePreambleToConfig,
	isSafeLatexMacroDef,
	parseInlinePreambleConfig,
	resolveOutputConfig,
} from "../src/index.js";

describe("preamble-emitter: portable LaTeX generation, extraction, ejection, and security", () => {
	it("emits engine-aware portable preambles for pdflatex vs xelatex/lualatex with hyperref loaded last", () => {
		const pdflatexResolved = resolveOutputConfig({
			tomlText: `
[document]
class = "article"
language = "de"

[layout]
paper = "letter"
columns = 2
margin_top = "0.75in"
line_spacing = 1.5
par_skip = "4pt"

[typography]
font = "palatino"
font_size = 10
microtype = true

[math]
equation_numbering = "section"

[math.macros]
R = '\\mathbb{R}'
Evil = '\\immediate\\write18{rm -rf /}'

[math.operators]
argmax = 'arg\\,max'

[structure]
page_style = "fancy"
header_left = "{shortTitle}"
footer_right = "{page}/{pages}"
header_rule = true
line_numbers = true

[bibliography]
engine = "natbib"
natbib_options = ["numbers", "compress"]
link_color = "#1d4ed8"

[metadata]
title = "Declarative TeX"
short_title = "Decl TeX"
author = "Grace Hopper"
keywords = ["TeX", "TOML"]

[latex]
packages = ["[ruled]{algorithm2e}"]
`,
		});

		const pdfPreamble = emitLatexPreamble(pdflatexResolved);
		expect(pdfPreamble).toContain("\\documentclass[10pt,twocolumn]{article}");
		expect(pdfPreamble).toContain("\\usepackage[utf8]{inputenc}");
		expect(pdfPreamble).toContain("\\usepackage[T1]{fontenc}");
		expect(pdfPreamble).toContain("\\usepackage{mathpazo}");
		expect(pdfPreamble).toContain("\\usepackage[ngerman]{babel}");
		expect(pdfPreamble).toContain("\\usepackage{microtype}");
		expect(pdfPreamble).toContain(
			"\\usepackage[letterpaper,top=0.75in,right=1in,bottom=1in,left=1in]{geometry}",
		);
		expect(pdfPreamble).toContain("\\onehalfspacing");
		expect(pdfPreamble).toContain("\\numberwithin{equation}{section}");
		expect(pdfPreamble).toContain("\\newcommand{\\R}{\\mathbb{R}}");
		expect(pdfPreamble).toContain("\\DeclareMathOperator{\\argmax}{arg\\,max}");
		expect(pdfPreamble).not.toContain("write18");
		expect(pdfPreamble).toContain("\\usepackage{fancyhdr}");
		expect(pdfPreamble).toContain("\\usepackage{lastpage}");
		expect(pdfPreamble).toContain("\\usepackage{lineno}");
		expect(pdfPreamble).toContain("\\usepackage[numbers,compress]{natbib}");
		expect(pdfPreamble).toContain("\\usepackage[ruled]{algorithm2e}");
		expect(pdfPreamble).toContain("\\definecolor{otLinkColor}{HTML}{1D4ED8}");
		expect(pdfPreamble).toContain("pdftitle={Declarative TeX}");
		expect(pdfPreamble).toContain("pdfauthor={Grace Hopper}");
		// hyperref must load after algorithm2e / other packages
		expect(pdfPreamble.indexOf("\\usepackage[ruled]{algorithm2e}")).toBeLessThan(
			pdfPreamble.indexOf("\\usepackage{hyperref}"),
		);

		const xelatexResolved = resolveOutputConfig({
			tomlText: `
[build]
tex_flavor = "xelatex"

[typography]
font = "source-serif"
sans_font = "Inter"
mono_font = "JetBrains Mono"
`,
			trustLocalBuild: true,
		});
		const xePreamble = emitLatexPreamble(xelatexResolved);
		expect(xePreamble).toContain("\\usepackage{fontspec}");
		expect(xePreamble).toContain("\\setmainfont{Source Serif 4}");
		expect(xePreamble).toContain("\\setsansfont{Inter}");
		expect(xePreamble).toContain("\\setmonofont{JetBrains Mono}");
		expect(xePreamble).not.toContain("inputenc");
	});

	it("validates macro definitions strictly against dangerous TeX primitives", () => {
		expect(isSafeLatexMacroDef("R", "\\mathbb{R}")).toBe(true);
		expect(isSafeLatexMacroDef("\\norm", "\\left\\|#1\\right\\|")).toBe(true);
		expect(isSafeLatexMacroDef("bad", "\\write18{id}")).toBe(false);
		expect(isSafeLatexMacroDef("bad", "\\directlua{os.execute('id')}")).toBe(false);
		expect(isSafeLatexMacroDef("bad", "\\input{/etc/passwd}")).toBe(false);
		expect(isSafeLatexMacroDef("bad", "\\catcode`\\@=11")).toBe(false);
		expect(isSafeLatexMacroDef("bad", "\\mathbb{R")).toBe(false); // unbalanced brace
		expect(isSafeLatexMacroDef("123", "x")).toBe(false);
	});

	it("losslessly extracts inline LaTeX preamble into opentex.toml while preserving title/author and unknown packages", () => {
		const inlineTex = `\\documentclass[10pt,twocolumn,letterpaper]{IEEEtran}
\\usepackage[top=0.75in,left=0.625in,right=0.625in,bottom=1in]{geometry}
\\usepackage{mathpazo}
\\usepackage[numbers]{natbib}
\\usepackage[ruled,vlined]{algorithm2e}
\\numberwithin{equation}{section}
\\newcommand{\\R}{\\mathbb{R}}
\\DeclareMathOperator{\\argmin}{arg\\,min}
\\tikzset{every node/.style={font=\\small}}
\\title{My Paper}
\\author{Ada Lovelace}
\\date{2026}

\\begin{document}
\\maketitle
\\section{Intro}
Hello $\\R$.
\\end{document}
`;
		const extracted = extractInlinePreambleToConfig(inlineTex);
		expect(extracted.config.document?.class).toBe("IEEEtran");
		expect(extracted.config.layout?.paper).toBe("letter");
		expect(extracted.config.layout?.columns).toBe(2);
		expect(extracted.config.layout?.marginTop).toBe("0.75in");
		expect(extracted.config.typography?.font).toBe("palatino");
		expect(extracted.config.typography?.fontSize).toBe(10);
		expect(extracted.config.bibliography?.engine).toBe("natbib");
		expect(extracted.config.math?.equationNumbering).toBe("section");
		expect(extracted.config.math?.macros?.R).toBe("\\mathbb{R}");
		expect(extracted.config.math?.operators?.argmin).toBe("arg\\,min");
		expect(extracted.preservedPackages).toEqual(["[ruled,vlined]algorithm2e"]);
		expect(extracted.preservedRawLines).toEqual(["\\tikzset{every node/.style={font=\\small}}"]);

		// Identity metadata and body preserved in cleanedTex
		expect(extracted.cleanedTex).toContain("\\title{My Paper}");
		expect(extracted.cleanedTex).toContain("\\author{Ada Lovelace}");
		expect(extracted.cleanedTex).toContain("\\begin{document}");
		expect(extracted.cleanedTex).not.toContain("\\usepackage[top=0.75in");

		// Parsed inline locations work directly too
		const parsedInline = parseInlinePreambleConfig(inlineTex, "main.tex");
		expect(parsedInline.sources["layout.paper"]?.line).toBe(1);
		expect(parsedInline.sources["layout.marginTop"]?.line).toBe(2);
	});

	it("ejects opentex.toml idempotently, wraps preamble-less TeX, anonymizes review builds, and generates 00README.XXX", () => {
		const reviewResolved = resolveOutputConfig({
			tomlText: `
[layout]
paper = "letter"

[build]
tex_flavor = "xelatex"
`,
			activeProfile: "review",
			trustLocalBuild: true,
		});

		const mainTex = `\\documentclass{article}
\\title{Blind Study}
\\author{Ada Lovelace}
\\institute{Analytical Engine Lab}
\\begin{document}
\\maketitle
Body text\\thanks{Grant 123}.
\\end{document}
`;
		const ejected1 = ejectConfigToInlineLatex(mainTex, reviewResolved);
		const ejected2 = ejectConfigToInlineLatex(ejected1, reviewResolved);
		expect(ejected1).toBe(ejected2); // strictly idempotent!
		expect(ejected1).toContain("% --- BEGIN opentex.toml (profile: review) ---");
		expect(ejected1).toContain("% --- END opentex.toml ---");
		expect(ejected1).toContain("\\author{Anonymous Author(s)}");
		expect(ejected1).toContain("\\institute{Anonymous Institution}");
		expect(ejected1).not.toContain("Grant 123");
		expect(ejected1).toContain("pdfauthor={Anonymous}");

		// Preamble-less main.tex gets wrapped cleanly
		const bareTex = "\\section{Intro}\nJust prose.";
		const wrapped = ejectConfigToInlineLatex(bareTex, reviewResolved);
		expect(wrapped).toContain("\\documentclass");
		expect(wrapped).toContain("\\begin{document}");
		expect(wrapped).toContain("\\end{document}");

		// arXiv 00README.XXX generation
		expect(buildArxivReadme(reviewResolved, "main.tex")).toBe("main.tex xelatex\n");
		const defaultResolved = resolveOutputConfig({});
		expect(buildArxivReadme(defaultResolved, "main.tex")).toBeNull();
		expect(buildArxivReadme(defaultResolved, "paper.tex")).toBe("paper.tex toplevelfile\n");

		// Portable project composition
		const composed = composePortableLatexProject(
			{
				rootFile: "main.tex",
				files: [{ path: "main.tex", kind: "tex", content: mainTex, updatedAt: 1 }],
			},
			reviewResolved,
			{ includeReadme: true },
		);
		expect(composed.readmeContent).toBe("main.tex xelatex\n");
		expect(composed.project.files.some((f) => f.path === "00README.XXX")).toBe(true);
	});

	it("emits and extracts advanced typography directives for pdflatex and xelatex", () => {
		const pdfResolved = resolveOutputConfig({
			tomlText: `
[typography]
font = "palatino"
heading_font = "sans"
heading_weight = "regular"
letter_spacing = 0.02
ligatures = "none"
indent_first = true
microtype = true
microtype_expansion = false
french_spacing = true
`,
		});
		const pdfOut = emitLatexPreamble(pdfResolved);
		expect(pdfOut).toContain(
			"\\usepackage[protrusion=true,expansion=false,tracking=true]{microtype}",
		);
		expect(pdfOut).toContain("\\SetTracking{encoding=*}{20}");
		expect(pdfOut).toContain("\\DisableLigatures{encoding = *, family = *}");
		expect(pdfOut).toContain("\\usepackage{indentfirst}");
		expect(pdfOut).toContain("\\frenchspacing");
		expect(pdfOut).toContain("\\usepackage{sectsty}");
		expect(pdfOut).toContain("\\allsectionsfont{\\sffamily\\mdseries}");

		const xeResolved = resolveOutputConfig({
			tomlText: `
[build]
tex_flavor = "xelatex"

[typography]
font = "source-serif"
numeral_style = "oldstyle"
ligatures = "discretionary"
letter_spacing = 0.015
`,
			trustLocalBuild: true,
		});
		const xeOut = emitLatexPreamble(xeResolved);
		expect(xeOut).toContain(
			"\\setmainfont[Numbers=OldStyle,Ligatures={TeX,Rare},LetterSpace=1.5]{Source Serif 4}",
		);

		// Inline extraction round-trips indentfirst, frenchspacing, microtype expansion, and DisableLigatures
		const extracted = parseInlinePreambleConfig(`
\\documentclass{article}
\\usepackage[protrusion=true,expansion=false]{microtype}
\\usepackage{indentfirst}
\\frenchspacing
\\DisableLigatures{encoding = *, family = *}
\\begin{document}
Hello
\\end{document}
`);
		expect(extracted.partial.typography?.microtype).toBe(true);
		expect(extracted.partial.typography?.microtypeExpansion).toBe(false);
		expect(extracted.partial.typography?.indentFirst).toBe(true);
		expect(extracted.partial.typography?.frenchSpacing).toBe(true);
		expect(extracted.partial.typography?.ligatures).toBe("none");
	});
});
