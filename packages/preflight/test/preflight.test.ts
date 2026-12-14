import { type Project, compileProject } from "@opentex/engine";
import { describe, expect, it } from "vitest";
import { inferVenueProfileId, runSubmissionPreflight } from "../src/index.js";

function makeSamplePaper(overrides?: {
	name?: string;
	templateId?: string;
	tex?: string;
	bib?: string;
	toml?: string;
}): Project {
	const now = Date.now();
	const files: Project["files"] = [
		{
			path: "main.tex",
			kind: "tex",
			updatedAt: now,
			content:
				overrides?.tex ??
				`\\documentclass{article}
\\title{Efficient Sparse Attention}
\\author{Anonymous Author(s)}
\\begin{document}
\\maketitle
\\begin{abstract}
We present an efficient sparse attention mechanism evaluated on standard benchmarks.
\\end{abstract}
\\section{Introduction}
Prior work on sequence modeling~\\cite{vaswani2017} established self-attention as a strong baseline.
\\section{Method}
We formulate a block-sparse operator that preserves quality while reducing memory.
\\bibliography{references}
\\end{document}
`,
		},
		{
			path: "references.bib",
			kind: "bib",
			updatedAt: now,
			content:
				overrides?.bib ??
				`@inproceedings{vaswani2017,
  author = {Vaswani, Ashish and Shazeer, Noam},
  title = {Attention Is All You Need},
  booktitle = {NeurIPS},
  year = {2017}
}
`,
		},
	];
	if (overrides?.toml) {
		files.push({
			path: "opentex.toml",
			kind: "config",
			updatedAt: now,
			content: overrides.toml,
		});
	}
	return {
		id: "preflight-test",
		name: overrides?.name ?? "NeurIPS Paper",
		templateId: overrides?.templateId ?? "neurips-paper",
		rootFile: "main.tex",
		activeFile: "main.tex",
		createdAt: now,
		updatedAt: now,
		files,
	};
}

describe("@opentex/preflight", () => {
	it("infers venue profiles from template ids and project names", () => {
		expect(inferVenueProfileId(makeSamplePaper({ templateId: "neurips-paper" }))).toBe("neurips");
		expect(
			inferVenueProfileId(makeSamplePaper({ templateId: "cvpr-paper", name: "CVPR Study" })),
		).toBe("cvpr");
		expect(
			inferVenueProfileId(makeSamplePaper({ templateId: "nature-article", name: "Nature Draft" })),
		).toBe("nature");
	});

	it("scores a clean anonymous NeurIPS manuscript as ready to submit", () => {
		const project = makeSamplePaper();
		const compiled = compileProject(project);
		const report = runSubmissionPreflight(project, compiled, {
			profileId: "neurips",
			doubleBlind: true,
		});
		expect(report.ready).toBe(true);
		expect(report.failCount).toBe(0);
		expect(report.score).toBeGreaterThanOrEqual(85);
	});

	it("catches TODO markers, double-blind leaks, and unused BibTeX entries", () => {
		const project = makeSamplePaper({
			tex: `\\documentclass{article}
\\title{Efficient Sparse Attention}
\\author{Anonymous Author(s)}
\\begin{document}
\\maketitle
\\section{Introduction}
TODO: add ablation table from https://github.com/my-lab/secret-repo and contact alice@stanford.edu.
See~\\cite{vaswani2017}.
\\bibliography{references}
\\end{document}`,
			bib: `@inproceedings{vaswani2017,
  author = {Vaswani, Ashish},
  title = {Attention Is All You Need},
  year = {2017}
}
@article{unused2026,
  author = {Nobody},
  title = {Uncited},
  year = {2026}
}`,
		});

		const compiled = compileProject(project);
		const report = runSubmissionPreflight(project, compiled, {
			profileId: "neurips",
			doubleBlind: true,
		});

		const drafts = report.checks.find((c) => c.id === "drafts");
		expect(drafts?.status).toBe("warn");
		expect(drafts?.findings.length).toBeGreaterThanOrEqual(1);

		const anon = report.checks.find((c) => c.id === "anonymization");
		expect(anon?.status).toBe("warn");
		expect(anon?.findings.length).toBeGreaterThanOrEqual(2);

		const cites = report.checks.find((c) => c.id === "citations");
		expect(cites?.status).toBe("warn");
		expect(cites?.findings.some((f) => f.message.includes("unused2026"))).toBe(true);
	});

	it("inspects Markdown frontmatter author/institute, Acknowledgements heading, and narrative @key citations", () => {
		const now = Date.now();
		const mdProject: Project = {
			id: "md-preflight",
			name: "MD Paper",
			templateId: "markdown-paper",
			rootFile: "main.md",
			activeFile: "main.md",
			createdAt: now,
			updatedAt: now,
			files: [
				{
					path: "main.md",
					kind: "md",
					updatedAt: now,
					content: `---
title: "My Study"
author: "Dr. Jane Smith"
institute: "MIT CSAIL"
---

As shown by @knuth1984texbook, typesetting matters.

## Acknowledgements

Thanks to our lab.
`,
				},
				{
					path: "refs.bib",
					kind: "bib",
					updatedAt: now,
					content: "@article{knuth1984texbook, author={Knuth}, title={TeXbook}, year={1984}}",
				},
			],
		};

		const compiled = compileProject(mdProject);
		const report = runSubmissionPreflight(mdProject, compiled, {
			profileId: "neurips",
			doubleBlind: true,
		});

		const anon = report.checks.find((c) => c.id === "anonymization");
		expect(anon?.status).toBe("warn");
		expect(anon?.findings.some((f) => f.message.includes("Frontmatter author"))).toBe(true);
		expect(anon?.findings.some((f) => f.message.includes("Frontmatter institute"))).toBe(true);
		expect(anon?.findings.some((f) => f.message.includes("Acknowledgements"))).toBe(true);

		const cites = report.checks.find((c) => c.id === "citations");
		expect(cites?.status).toBe("pass");
		expect(cites?.findings).toEqual([]);
	});

	it("honors [preflight] overrides from opentex.toml", () => {
		const project = makeSamplePaper({
			toml: `
[preflight]
venue = "icml"
page_limit = 6
double_blind = false
`,
		});
		const compiled = compileProject(project);
		const report = runSubmissionPreflight(project, compiled);
		expect(report.profile.id).toBe("icml");
		expect(report.doubleBlind).toBe(false);
	});
});
