import type { InlineOverrideConflict } from "@opentex/config";
import { CompletionContext } from "@codemirror/autocomplete";
import { ensureSyntaxTree, foldable } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { highlightTree, tags as t, tagHighlighter } from "@lezer/highlight";
import { describe, expect, it } from "vitest";
import {
	type CompletionProjectIndex,
	type Diagnostic,
	configDiagnosticToCmRange,
	createTomlCompletionSource,
	createTomlLinter,
	lintTomlDocument,
	tomlFoldService,
	tomlLanguage,
} from "../src/index.js";

const TEST_HIGHLIGHTER = tagHighlighter([
	{ tag: t.comment, class: "comment" },
	{ tag: t.keyword, class: "keyword" },
	{ tag: t.typeName, class: "typeName" },
	{ tag: t.propertyName, class: "propertyName" },
	{ tag: t.string, class: "string" },
	{ tag: t.escape, class: "escape" },
	{ tag: t.atom, class: "atom" },
	{ tag: t.number, class: "number" },
	{ tag: t.operator, class: "operator" },
	{ tag: t.bracket, class: "bracket" },
]);

function tokenizeToml(source: string): Array<{ text: string; token: string }> {
	const state = EditorState.create({
		doc: source,
		extensions: [tomlLanguage],
	});
	const tree = ensureSyntaxTree(state, source.length, 5000);
	expect(tree).not.toBeNull();
	const tokens: Array<{ text: string; token: string }> = [];
	highlightTree(tree!, TEST_HIGHLIGHTER, (from, to, cls) => {
		tokens.push({ text: source.slice(from, to), token: cls });
	});
	return tokens;
}

function getFoldRangeForLine(source: string, lineNumber: number) {
	const state = EditorState.create({
		doc: source,
		extensions: [tomlLanguage, tomlFoldService],
	});
	const line = state.doc.line(lineNumber);
	return foldable(state, line.from, line.to);
}

function runCompletion(
	doc: string,
	cursorPos: number,
	index: CompletionProjectIndex = { labels: [], citations: [], files: [] },
	explicit = false,
) {
	const state = EditorState.create({
		doc,
		selection: { anchor: cursorPos },
		extensions: [tomlLanguage],
	});
	const source = createTomlCompletionSource(() => index);
	const context = new CompletionContext(state, cursorPos, explicit);
	return source(context);
}

describe("toml-language tokenizer", () => {
	it("tokenizes section headers, subtables, keys, strings, escapes, numbers, booleans, and comments", () => {
		const sample = [
			"# OpenTeX project configuration",
			"[document]",
			'class = "IEEEtran"',
			'"quoted.key" = true',
			"[layout]",
			"columns = 2",
			"line_spacing = 1.15",
			"margin_top = 25mm",
			'margins = { top = "1in", left = "0.75in" }',
			"[profiles.review]",
			'description = "Line 1\\nLine 2"',
		].join("\n");

		const tokens = tokenizeToml(sample);
		const findToken = (text: string) => tokens.find((tok) => tok.text === text)?.token;

		expect(findToken("# OpenTeX project configuration")).toBe("comment");
		expect(findToken("document")).toBe("keyword");
		expect(findToken("class")).toBe("propertyName");
		expect(findToken('"IEEEtran"')).toBe("string");
		expect(findToken('"quoted.key"')).toBe("propertyName");
		expect(findToken("true")).toBe("atom");
		expect(findToken("columns")).toBe("propertyName");
		expect(findToken("2")).toBe("number");
		expect(findToken("1.15")).toBe("number");
		expect(findToken("25mm")).toBe("number");
		expect(findToken("top")).toBe("propertyName");
		expect(findToken("left")).toBe("propertyName");
		expect(findToken("profiles")).toBe("keyword");
		expect(findToken("review")).toBe("typeName");
		expect(findToken("\\n")).toBe("escape");
	});

	it("tokenizes literal strings and multiline literal/basic strings across lines", () => {
		const sample = [
			"[math.macros]",
			"R = '\\mathbb{R}'",
			"[latex]",
			"preamble = '''",
			"\\usepackage[margin=1in]{geometry}",
			"[not-a-section]",
			"'''",
			'note = """',
			"hello \\t world",
			'"""',
		].join("\n");

		const tokens = tokenizeToml(sample);

		expect(tokens.find((tok) => tok.text === "macros")?.token).toBe("typeName");
		expect(tokens.find((tok) => tok.text === "'\\mathbb{R}'")?.token).toBe("string");
		expect(tokens.find((tok) => tok.text === "[not-a-section]")?.token).toBe("string");
		expect(tokens.find((tok) => tok.text === "\\t")?.token).toBe("escape");
	});
});

describe("tomlFoldService", () => {
	it("folds [table] sections up to the next table header and trims trailing blank lines", () => {
		const doc = [
			"[layout]",
			'paper = "letter"',
			"columns = 2",
			"",
			"[typography]",
			'font = "stix"',
			"font_size = 10",
		].join("\n");

		const layoutFold = getFoldRangeForLine(doc, 1);
		expect(layoutFold).not.toBeNull();
		const text = Text.of(doc.split("\n"));
		expect(layoutFold).toEqual({
			from: text.line(1).to,
			to: text.line(3).to,
		});

		const typoFold = getFoldRangeForLine(doc, 5);
		expect(typoFold).toEqual({
			from: text.line(5).to,
			to: text.line(7).to,
		});
	});

	it("folds multiline '''...''' and \"\"\"...\"\"\" string blocks and ignores [brackets] inside them", () => {
		const doc = [
			"[latex]",
			"preamble = '''",
			"\\usepackage[utf8]{inputenc}",
			"[fake_header]",
			"'''",
			'extra = """',
			"line A",
			"line B",
			'"""',
			"",
			"[build]",
			"draft_mode = true",
		].join("\n");

		const text = Text.of(doc.split("\n"));

		// Multiline literal string folds lines 2..5
		expect(getFoldRangeForLine(doc, 2)).toEqual({
			from: text.line(2).to,
			to: text.line(5).to,
		});

		// Lines inside multiline string do not start a fold
		expect(getFoldRangeForLine(doc, 4)).toBeNull();

		// Multiline basic string folds lines 6..9
		expect(getFoldRangeForLine(doc, 6)).toEqual({
			from: text.line(6).to,
			to: text.line(9).to,
		});

		// [latex] table fold spans past [fake_header] all the way to line 9 (before [build])
		expect(getFoldRangeForLine(doc, 1)).toEqual({
			from: text.line(1).to,
			to: text.line(9).to,
		});
	});

	it("folds multiline arrays", () => {
		const doc = ["[bibliography]", "files = [", '  "refs.bib",', '  "extra.bib",', "]"].join("\n");

		const text = Text.of(doc.split("\n"));
		expect(getFoldRangeForLine(doc, 2)).toEqual({
			from: text.line(2).to,
			to: text.line(5).to,
		});
	});
});

describe("createTomlCompletionSource", () => {
	const projectIndex: CompletionProjectIndex = {
		labels: [],
		citations: [],
		files: [
			{ path: "main.tex", kind: "tex", content: "", updatedAt: 0 },
			{ path: "references.bib", kind: "bib", content: "", updatedAt: 0 },
			{ path: "bib/extra.bib", kind: "bib", content: "", updatedAt: 0 },
			{ path: "figures/arch.svg", kind: "asset", content: "", updatedAt: 0 },
		],
	};

	it("completes all schema table headers and built-in profiles on `[`", () => {
		const doc = "[";
		const result = runCompletion(doc, doc.length, projectIndex);
		expect(result).not.toBeNull();
		const labels = result!.options.map((o) => o.label);

		for (const expected of [
			"[document]",
			"[layout]",
			"[typography]",
			"[math]",
			"[math.macros]",
			"[math.operators]",
			"[structure]",
			"[bibliography]",
			"[floats]",
			"[tables]",
			"[code]",
			"[build]",
			"[preflight]",
			"[arxiv]",
			"[metadata]",
			"[latex]",
			"[profiles.draft]",
			"[profiles.review]",
			"[profiles.camera-ready]",
			"[profiles.preprint]",
			"[profiles.slides]",
		]) {
			expect(labels).toContain(expected);
		}
	});

	it("filters out already-declared table headers and completes profile sub-sections", () => {
		const docWithLayout = '[layout]\npaper = "a4"\n[';
		const res1 = runCompletion(docWithLayout, docWithLayout.length, projectIndex);
		expect(res1).not.toBeNull();
		const labels1 = res1!.options.map((o) => o.label);
		expect(labels1).not.toContain("[layout]");
		expect(labels1).toContain("[typography]");

		const docProfileSub = "[profiles.review.";
		const res2 = runCompletion(docProfileSub, docProfileSub.length, projectIndex);
		expect(res2).not.toBeNull();
		const labels2 = res2!.options.map((o) => o.label);
		expect(labels2).toContain("[profiles.review.layout]");
		expect(labels2).toContain("[profiles.review.structure]");
	});

	it("completes keys in active [section], filters duplicate keys, and includes type, default, and LaTeX info", () => {
		const doc = ["[layout]", 'paper = "letter"', "columns = 2", "m"].join("\n");

		const result = runCompletion(doc, doc.length, projectIndex);
		expect(result).not.toBeNull();

		const labels = result!.options.map((o) => o.label);
		// Existing keys in [layout] must be omitted
		expect(labels).not.toContain("paper");
		expect(labels).not.toContain("columns");
		// Remaining [layout] keys must be offered
		expect(labels).toContain("margin_top");
		expect(labels).toContain("line_spacing");

		const marginOpt = result!.options.find((o) => o.label === "margin_top");
		expect(marginOpt?.detail).toContain("length");
		expect(marginOpt?.detail).toContain('"1in"');
		expect(String(marginOpt?.info)).toContain("LaTeX: top=<len>");
	});

	it("completes enum values, booleans, .bib files (with deduping), and venue IDs", () => {
		// Enum value outside quotes
		const enumDoc = "[layout]\npaper = ";
		const enumRes = runCompletion(enumDoc, enumDoc.length, projectIndex);
		expect(enumRes?.options.map((o) => o.label)).toContain('"letter"');
		expect(enumRes?.options.map((o) => o.label)).toContain('"a4"');

		// Enum value inside quotes (unquoted labels so no double quotes)
		const quotedEnumDoc = '[layout]\npaper = "le';
		const quotedRes = runCompletion(quotedEnumDoc, quotedEnumDoc.length, projectIndex);
		expect(quotedRes?.options.map((o) => o.label)).toContain("letter");
		expect(quotedRes?.from).toBe(quotedEnumDoc.length - 2);

		// Numeric enum
		const colsDoc = "[layout]\ncolumns = ";
		const colsRes = runCompletion(colsDoc, colsDoc.length, projectIndex);
		expect(colsRes?.options.map((o) => o.label)).toEqual(["1", "2"]);

		// Boolean values
		const boolDoc = "[typography]\nmicrotype = ";
		const boolRes = runCompletion(boolDoc, boolDoc.length, projectIndex);
		expect(boolRes?.options.map((o) => o.label)).toEqual(["true", "false"]);

		// Project .bib files inside array, skipping already-listed file
		const bibDoc = '[bibliography]\nfiles = ["references.bib", "';
		const bibRes = runCompletion(bibDoc, bibDoc.length, projectIndex);
		const bibLabels = bibRes?.options.map((o) => o.label) ?? [];
		expect(bibLabels).toContain("bib/extra.bib");
		expect(bibLabels).not.toContain("references.bib");

		// Project .bib files inside unclosed multiline array
		const multiBibDoc = '[bibliography]\nfiles = [\n  "references.bib",\n  "';
		const multiBibRes = runCompletion(multiBibDoc, multiBibDoc.length, projectIndex);
		expect(multiBibRes?.options.map((o) => o.label)).toEqual(["bib/extra.bib"]);

		// Venue IDs in [preflight]
		const venueDoc = "[preflight]\nvenue = ";
		const venueRes = runCompletion(venueDoc, venueDoc.length, projectIndex);
		const venueLabels = venueRes?.options.map((o) => o.label) ?? [];
		expect(venueLabels).toContain('"neurips"');
		expect(venueLabels).toContain('"ieee"');
		expect(venueLabels).toContain('"arxiv"');
		const neuripsOpt = venueRes?.options.find((o) => o.label === '"neurips"');
		expect(neuripsOpt?.detail).toContain("NeurIPS");
	});

	it("completes profile root keys, profile sub-section keys, and dotted-key values", () => {
		const profileRoot = "[profiles.custom]\ne";
		const rootRes = runCompletion(profileRoot, profileRoot.length, projectIndex);
		expect(rootRes?.options.map((o) => o.label)).toContain("extends");
		expect(rootRes?.options.map((o) => o.label)).toContain("description");

		const extendsDoc = "[profiles.custom]\nextends = ";
		const extRes = runCompletion(extendsDoc, extendsDoc.length, projectIndex);
		const extLabels = extRes?.options.map((o) => o.label) ?? [];
		expect(extLabels).toContain('"review"');
		expect(extLabels).toContain('"draft"');
		expect(extLabels).not.toContain('"custom"');
		expect(extLabels).not.toContain('"default"');

		const profileSub = '[profiles.review.layout]\npaper = "a4"\nc';
		const subRes = runCompletion(profileSub, profileSub.length, projectIndex);
		const subLabels = subRes?.options.map((o) => o.label) ?? [];
		expect(subLabels).toContain("columns");
		expect(subLabels).not.toContain("paper");

		const dottedVal = "[profiles.review]\nlayout.orientation = ";
		const dottedRes = runCompletion(dottedVal, dottedVal.length, projectIndex);
		expect(dottedRes?.options.map((o) => o.label)).toEqual(['"portrait"', '"landscape"']);
	});

	it("does not trigger completions inside comments or multiline strings", () => {
		const commentDoc = "[layout]\n# paper = ";
		expect(runCompletion(commentDoc, commentDoc.length, projectIndex, true)).toBeNull();

		const multilineDoc = "[latex]\npreamble = '''\n[layout]\npaper = ";
		expect(runCompletion(multilineDoc, multilineDoc.length, projectIndex, true)).toBeNull();

		// Freeform tables do not spam key completions
		const macroDoc = "[math.macros]\nR";
		expect(runCompletion(macroDoc, macroDoc.length, projectIndex, false)).toBeNull();
	});
});

describe("toml-lint diagnostics and line/column mapping", () => {
	it("returns zero diagnostics for a valid opentex.toml", () => {
		const valid = [
			"[document]",
			'class = "article"',
			"[layout]",
			'paper = "letter"',
			"columns = 2",
			'margin_top = "0.75in"',
			"[bibliography]",
			'style = "ieee"',
			'files = ["references.bib"]',
		].join("\n");

		const diags = lintTomlDocument(Text.of(valid.split("\n")));
		expect(diags).toEqual([]);
	});

	it("maps syntax errors, unknown keys (with suggestion), invalid enums/lengths, and duplicate keys to exact offsets", () => {
		const broken = [
			"[layout]",
			'papaer = "a4"',
			'paper = "a4"',
			'paper = "letter"',
			'orientation = "sideways"',
			'margin_top = "huge"',
		].join("\n");

		const doc = Text.of(broken.split("\n"));
		const diags = lintTomlDocument(doc);

		// Unknown key with suggestion + quick-fix action on line 2
		const unknownKey = diags.find((d) => d.source === "W_CONFIG_UNKNOWN_KEY");
		expect(unknownKey).toBeDefined();
		expect(unknownKey!.severity).toBe("warning");
		expect(unknownKey!.message).toContain("Did you mean 'paper'?");
		expect(doc.lineAt(unknownKey!.from).number).toBe(2);
		expect(unknownKey!.actions?.length).toBe(1);

		// Duplicate key on line 4
		const dupKey = diags.find((d) => d.source === "E_TOML_DUPLICATE_KEY");
		expect(dupKey).toBeDefined();
		expect(dupKey!.severity).toBe("error");
		expect(doc.lineAt(dupKey!.from).number).toBe(4);
		expect(doc.sliceString(dupKey!.from, dupKey!.to)).toBe("paper");

		// Invalid enum on line 5
		const badEnum = diags.find((d) => d.source === "E_CONFIG_ENUM");
		expect(badEnum).toBeDefined();
		expect(badEnum!.severity).toBe("error");
		expect(doc.lineAt(badEnum!.from).number).toBe(5);

		// Invalid length on line 6
		const badLength = diags.find((d) => d.source === "E_CONFIG_LENGTH");
		expect(badLength).toBeDefined();
		expect(badLength!.severity).toBe("error");
		expect(doc.lineAt(badLength!.from).number).toBe(6);
	});

	it("reports TOML syntax errors at exact line and column", () => {
		const badSyntax = ["[layout]", 'paper = "unterminated'].join("\n");
		const doc = Text.of(badSyntax.split("\n"));
		const diags = lintTomlDocument(doc);
		const syntaxErr = diags.find((d) => d.source === "E_TOML_UNTERMINATED_STRING");
		expect(syntaxErr).toBeDefined();
		expect(doc.lineAt(syntaxErr!.from).number).toBe(2);
		// `"unterminated` begins at column 9 (0-based offset 8 on line 2)
		expect(syntaxErr!.from - doc.line(2).from).toBe(8);
	});

	it("surfaces inline-override conflicts and deduplicates external worker diagnostics", () => {
		const raw = ["[layout]", 'paper = "letter"', "columns = 2"].join("\n");
		const doc = Text.of(raw.split("\n"));
		const conflicts: InlineOverrideConflict[] = [
			{
				field: "layout.columns",
				tomlPath: "layout.columns",
				inlineDirective: "\\documentclass[onecolumn]{article}",
				inlineValue: 1,
				inlineFile: "main.tex",
				inlineLine: 1,
				effectiveValue: 2,
				effectiveLayer: "toml",
				overriddenByConfig: true,
			},
		];
		const externalDiagnostics: Diagnostic[] = [
			{
				id: "w1",
				severity: "warning",
				code: "W_CONFIG_TRUST_STRIPPED",
				file: "opentex.toml",
				line: 2,
				column: 1,
				endColumn: 17,
				message: "Remote build option stripped in browser context.",
			},
			{
				id: "other-file",
				severity: "error",
				code: "E_TEX_SYNTAX",
				file: "main.tex",
				line: 1,
				column: 1,
				message: "Unrelated file error",
			},
		];

		const diags = lintTomlDocument(doc, {
			conflicts,
			externalDiagnostics,
			filePath: "opentex.toml",
		});

		const conflictDiag = diags.find((d) => d.source === "I_CONFIG_INLINE_CONFLICT");
		expect(conflictDiag).toBeDefined();
		expect(conflictDiag!.severity).toBe("info");
		expect(doc.lineAt(conflictDiag!.from).number).toBe(3);

		const trustDiag = diags.find((d) => d.source === "W_CONFIG_TRUST_STRIPPED");
		expect(trustDiag).toBeDefined();
		expect(doc.lineAt(trustDiag!.from).number).toBe(2);

		// Diagnostics from other files are ignored
		expect(diags.find((d) => d.source === "E_TEX_SYNTAX")).toBeUndefined();
	});

	it("clamps out-of-bounds diagnostic coordinates safely and constructs a CM6 linter extension", () => {
		const doc = Text.of(["[layout]", 'paper = "a4"']);
		const clamped = configDiagnosticToCmRange(doc, { line: 99, column: 999, endColumn: 1005 });
		expect(clamped.from).toBe(doc.line(2).to - 1);
		expect(clamped.to).toBe(doc.line(2).to);
		expect(clamped.to).toBeLessThanOrEqual(doc.length);

		// Compose all TOML extensions together in a single EditorState without conflicts
		const state = EditorState.create({
			doc: doc.toString(),
			extensions: [tomlLanguage, tomlFoldService, createTomlLinter()],
		});
		expect(state.doc.lines).toBe(2);
	});
});
