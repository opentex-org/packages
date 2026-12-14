import { CompletionContext } from "@codemirror/autocomplete";
import { ensureSyntaxTree, foldable } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
	type CompletionProjectIndex,
	bibtexLanguage,
	createLatexCompletionSource,
	latexFoldService,
	latexLanguage,
} from "../src/index.js";

describe("@opentex/codemirror LaTeX & BibTeX extensions", () => {
	it("parses LaTeX and BibTeX streams cleanly and folds environments", () => {
		const latexDoc = `\\begin{equation}
  E = mc^2
\\end{equation}
\\section{Intro}
Hello world.
\\section{Method}
Body.
`;
		const state = EditorState.create({
			doc: latexDoc,
			extensions: [latexLanguage, latexFoldService],
		});
		const tree = ensureSyntaxTree(state, latexDoc.length, 5000);
		expect(tree).not.toBeNull();

		const envLine = state.doc.line(1);
		const fold = foldable(state, envLine.from, envLine.to);
		expect(fold).not.toBeNull();
		expect(fold!.to).toBe(state.doc.line(2).to);

		const bibState = EditorState.create({
			doc: "@article{knuth84,\n  author = {Knuth},\n  year = {1984}\n}\n",
			extensions: [bibtexLanguage],
		});
		expect(ensureSyntaxTree(bibState, bibState.doc.length, 5000)).not.toBeNull();
	});

	it("provides citation, label, environment, and slash-command completions", () => {
		const index: CompletionProjectIndex = {
			labels: [
				{
					key: "eq:energy",
					kind: "equation",
					number: "1",
					file: "main.tex",
					line: 5,
				},
			],
			citations: [
				{
					key: "vaswani2017",
					type: "inproceedings",
					fields: { author: "Vaswani", title: "Attention Is All You Need", year: "2017" },
					file: "refs.bib",
					line: 1,
				},
			],
			files: [{ path: "sections/intro.tex", kind: "tex", content: "" }],
			extensionSlashCommands: [
				{
					label: "/note",
					detail: "Insert callout note",
					snippet: "\\begin{note}\n  ${1:Text}\n\\end{note}",
				},
			],
		};

		const source = createLatexCompletionSource(() => index);

		const citeDoc = "See \\cite{vas";
		const citeState = EditorState.create({ doc: citeDoc, extensions: [latexLanguage] });
		const citeResult = source(new CompletionContext(citeState, citeDoc.length, true));
		expect(citeResult?.options.some((o) => o.label === "vaswani2017")).toBe(true);

		const refDoc = "Equation \\eqref{eq:";
		const refState = EditorState.create({ doc: refDoc, extensions: [latexLanguage] });
		const refResult = source(new CompletionContext(refState, refDoc.length, true));
		expect(refResult?.options.some((o) => o.label === "eq:energy")).toBe(true);

		const cmdDoc = "\\sec";
		const cmdState = EditorState.create({ doc: cmdDoc, extensions: [latexLanguage] });
		const cmdResult = source(new CompletionContext(cmdState, cmdDoc.length, true));
		expect(cmdResult?.options.some((o) => o.label === "\\section")).toBe(true);
	});
});
