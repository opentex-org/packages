import { describe, expect, it } from "vitest";
import { formatTomlValue, parseToml, patchToml, serializeToml } from "../src/index.js";

describe("toml-core parser, serializer, and comment-preserving patcher", () => {
	it("parses core TOML constructs including literal LaTeX strings and multiline blocks", () => {
		const src = `
# Project configuration
[document]
class = "article"
class_options = ["11pt", "final",] # trailing comma

[layout]
columns = 2
line_spacing = 1.25
margin_top = '1in'

[math.macros]
R = '\\mathbb{R}'
E = '\\mathbb{E}'

[latex]
preamble = '''
\\usepackage{tikz}
\\usetikzlibrary{arrows.meta}
'''

[profiles.review]
description = "Blind review"
layout = { line_spacing = 1.5, text_align = "left" }
`;
		const res = parseToml(src);
		expect(res.errors).toEqual([]);
		expect(res.data.document).toEqual({
			class: "article",
			class_options: ["11pt", "final"],
		});
		expect(res.data.layout).toEqual({
			columns: 2,
			line_spacing: 1.25,
			margin_top: "1in",
		});
		expect((res.data.math as Record<string, unknown>).macros).toEqual({
			R: "\\mathbb{R}",
			E: "\\mathbb{E}",
		});
		expect((res.data.latex as Record<string, unknown>).preamble).toBe(
			"\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta}\n",
		);
		expect(
			((res.data.profiles as Record<string, unknown>).review as Record<string, unknown>).layout,
		).toEqual({
			line_spacing: 1.5,
			text_align: "left",
		});
		// Exact 1-based location tracking
		expect(res.locations["document.class"]?.line).toBe(4);
		expect(res.locations["math.macros.R"]?.line).toBe(13);
	});

	it("reports accurate 1-based line and column diagnostics for syntax and duplicate key errors", () => {
		const broken = `
[layout]
paper = "a4"
paper = "letter"
margin_top = "unterminated
[broken
`;
		const res = parseToml(broken);
		expect(res.errors.length).toBeGreaterThanOrEqual(3);
		const dupErr = res.errors.find((e) => e.code === "E_TOML_DUPLICATE_KEY");
		expect(dupErr?.line).toBe(4);
		const strErr = res.errors.find((e) => e.code === "E_TOML_UNTERMINATED_STRING");
		expect(strErr?.line).toBe(5);
		const headerErr = res.errors.find((e) => e.code === "E_TOML_UNTERMINATED_TABLE");
		expect(headerErr?.line).toBe(6);
	});

	it("blocks prototype pollution keys in tables and assignments", () => {
		const malicious = `
[__proto__]
polluted = true

[layout]
constructor = "bad"
prototype = "bad"
paper = "a4"
`;
		const res = parseToml(malicious);
		expect(res.errors.some((e) => e.code === "E_TOML_FORBIDDEN_KEY")).toBe(true);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(res.data.layout).toEqual({ paper: "a4" });
	});

	it("formats values using literal strings when LaTeX backslashes are present", () => {
		expect(formatTomlValue("\\mathbb{R}")).toBe("'\\mathbb{R}'");
		expect(formatTomlValue("simple")).toBe('"simple"');
		expect(formatTomlValue("line1\n\\cmd{a}")).toBe("'''\nline1\n\\cmd{a}\n'''");
	});

	it("serializes deterministically and round-trips cleanly", () => {
		const obj = {
			layout: { paper: "letter", columns: 2, margin_top: "0.75in" },
			math: {
				equation_numbering: "section",
				macros: { R: "\\mathbb{R}", norm: "\\left\\|#1\\right\\|" },
			},
			document: { class: "IEEEtran" },
		};
		const toml = serializeToml(obj, {
			sectionOrder: ["document", "layout", "math", "math.macros"],
		});
		expect(toml.indexOf("[document]")).toBeLessThan(toml.indexOf("[layout]"));
		expect(toml.indexOf("[layout]")).toBeLessThan(toml.indexOf("[math]"));
		expect(toml).toContain("R = '\\mathbb{R}'");
		const reparsed = parseToml(toml);
		expect(reparsed.errors).toEqual([]);
		expect(reparsed.data).toEqual(obj);
	});

	it("patches existing keys, inserts new keys, and deletes keys while preserving comments", () => {
		const original = `# Top project note
[layout]
# Keep this comment
paper = "a4" # inline note
columns = 1

[typography]
font = "computer-modern"
`;
		const patched = patchToml(original, [
			{ section: ["layout"], key: "paper", value: "letter" },
			{ section: ["layout"], key: "margin_top", value: "0.8in" },
			{ section: ["typography"], key: "font", value: undefined },
			{ section: ["profiles", "review", "structure"], key: "anonymous", value: true },
		]);

		expect(patched).toContain("# Top project note");
		expect(patched).toContain("# Keep this comment");
		expect(patched).toContain('paper = "letter" # inline note');
		expect(patched).toContain('margin_top = "0.8in"');
		expect(patched).not.toContain("[typography]");
		expect(patched).toContain("[profiles.review.structure]");
		expect(patched).toContain("anonymous = true");

		const parsed = parseToml(patched);
		expect(parsed.errors).toEqual([]);
		expect(parsed.data.layout).toEqual({
			paper: "letter",
			columns: 1,
			margin_top: "0.8in",
		});
	});
});
