import { describe, expect, it } from "vitest";
import {
	BUILT_IN_PROFILES,
	DEFAULT_OUTPUT_CONFIG,
	OUTPUT_CONFIG_SCHEMA,
	OUTPUT_PRESETS,
	TYPOGRAPHY_PRESETS,
	computeMeasureEstimate,
	computePageMetrics,
	formatPageNumber,
	parseProjectConfigToml,
	patchProjectConfigToml,
	resolveOutputConfig,
	serializeProjectConfigToml,
	stripUntrustedOutputConfig,
} from "../src/index.js";

describe("project-config schema, validation, precedence, and security", () => {
	it("parses and validates all 16 schema sections cleanly", () => {
		const fullToml = `
[document]
class = "IEEEtran"
class_options = ["conference"]
preamble_mode = "override-inline"
language = "en-US"

[layout]
paper = "letter"
orientation = "portrait"
columns = 2
column_gap = "0.25in"
margin_top = "0.75in"
margin_right = "0.625in"
margin_bottom = "1in"
margin_left = "0.625in"
par_indent = "1em"
par_skip = "2pt"
line_spacing = 1.1
text_align = "justify"

[typography]
font = "times"
sans_font = "Inter"
mono_font = "JetBrains Mono"
font_size = 10
microtype = true
hyphenation = true
french_spacing = true

[math]
equation_numbering = "section"
equation_align = "left"
theorem_numbering = "per-type"
theorem_style = "definition"

[math.macros]
R = '\\mathbb{R}'

[math.operators]
argmax = 'arg\\,max'

[structure]
sec_num_depth = 2
toc = true
toc_depth = 2
page_style = "fancy"
page_numbering = "roman"
header_left = "{shortTitle}"
footer_center = "{page}"
header_rule = true
title_style = "rule"
abstract_style = "ruled"
line_numbers = true
anonymous = true

[bibliography]
style = "apa"
engine = "natbib"
natbib_options = ["numbers", "compress"]
files = ["refs.bib"]
sort_order = "alphabetical"
heading = "Works Cited"
link_color = "#1d4ed8"
cite_color = "#0f766e"
url_color = "#1d4ed8"
backref = true

[floats]
placement = "!htbp"
figure_max_width = "85%"
graphics_paths = ["figs"]
caption_style = "small-caps"
caption_separator = "period"
caption_align = "left"
table_caption_position = "top"
figure_caption_position = "bottom"

[tables]
style = "striped"
row_stretch = 1.25
font_size = "small"

[code]
theme = "dark"
line_numbers = true
tab_size = 2
wrap_lines = false
font_size = "0.82em"

[build]
engine = "opentex-fast"
tex_flavor = "xelatex"
draft_mode = false
strict_lint = true
tex_flags = ["-synctex=1", "-file-line-error"]

[preflight]
venue = "neurips"
page_limit = 9
double_blind = true
fail_on_warnings = true
ignore_draft_markers = false

[arxiv]
flatten_inputs = true
strip_comments = false
embed_preamble = true
exclude = ["*.md", "scratch/*"]
emit_readme = true

[metadata]
title = "Declarative TeX"
short_title = "Decl TeX"
author = "Ada Lovelace"
subject = "Typesetting"
keywords = ["LaTeX", "TOML"]
creator = "OpenTeX"

[latex]
packages = ["[ruled]{algorithm2e}", "tikz"]
preamble = "\\\\newcommand{\\\\foo}{bar}"
`;
		const parsed = parseProjectConfigToml(fullToml);
		expect(parsed.hasSyntaxErrors).toBe(false);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.config.document?.class).toBe("IEEEtran");
		expect(parsed.config.layout?.columns).toBe(2);
		expect(parsed.config.math?.macros?.R).toBe("\\mathbb{R}");
		expect(parsed.config.math?.operators?.argmax).toBe("arg\\,max");
		expect(parsed.config.bibliography?.linkColor).toBe("#1d4ed8");
		expect(parsed.config.build?.texFlags).toEqual(["-synctex=1", "-file-line-error"]);
	});

	it("reports helpful validation diagnostics with closest-match suggestions and blocks unsafe lengths/flags", () => {
		const badToml = `
[layuot]
paper = "a4"

[layout]
paper = "leter"
margin_top = "url(https://evil.test)"
margin_left = "1in; background:red"
line_spacing = 9.5
margin_tpo = "1in"

[bibliography]
link_color = "javascript:alert(1)"

[build]
tex_flags = ["-synctex=1", "--shell-escape", "-output-directory=/tmp"]

[profiles.a]
extends = "b"

[profiles.b]
extends = "a"
`;
		const parsed = parseProjectConfigToml(badToml);
		const codes = parsed.diagnostics.map((d) => d.code);
		expect(codes).toContain("W_CONFIG_UNKNOWN_SECTION");
		expect(codes).toContain("W_CONFIG_UNKNOWN_KEY");
		expect(codes).toContain("E_CONFIG_ENUM");
		expect(codes).toContain("E_CONFIG_LENGTH");
		expect(codes).toContain("E_CONFIG_RANGE");
		expect(codes).toContain("E_CONFIG_COLOR");
		expect(codes).toContain("W_CONFIG_DISALLOWED_FLAG");
		expect(codes).toContain("E_CONFIG_PROFILE_CYCLE");

		const enumDiag = parsed.diagnostics.find((d) => d.code === "E_CONFIG_ENUM");
		expect(enumDiag?.hint).toContain("letter");
		const keyDiag = parsed.diagnostics.find((d) => d.code === "W_CONFIG_UNKNOWN_KEY");
		expect(keyDiag?.hint).toContain("margin_top");
		// Disallowed flags stripped; only allowlisted flag kept
		expect(parsed.config.build?.texFlags).toEqual(["-synctex=1"]);
	});

	it("enforces exact 7-layer precedence, respect-inline reversal, additive merges, and conflict reporting", () => {
		const tomlText = `
[layout]
paper = "a4"
margin_top = "0.9in"

[math.macros]
R = '\\mathbb{R}'

[profiles.custom]
extends = "review"

[profiles.custom.layout]
margin_top = "1.2in"
`;
		const inlineMeta = {
			partial: {
				layout: { paper: "letter" as const, marginLeft: "0.7in" },
				math: { macros: { N: "\\mathbb{N}" } },
			},
			sources: {
				"layout.paper": {
					file: "main.tex",
					line: 1,
					directive: "\\documentclass[letterpaper]{article}",
					rawValue: "letterpaper",
				},
				"layout.marginLeft": {
					file: "main.tex",
					line: 2,
					directive: "\\geometry{left=0.7in}",
					rawValue: "0.7in",
				},
			},
		};

		// Default preamble_mode = "override-inline": toml beats inline; profile beats toml; runtime beats profile
		const res = resolveOutputConfig({
			tomlText,
			activeProfile: "custom",
			workspaceDefaults: { paperSize: "letter", citationStyle: "chicago" },
			inlineMeta,
			runtimeOverrides: { layout: { marginBottom: "0.5in" } },
		});

		expect(res.config.layout.paper).toBe("a4"); // toml overrides inline
		expect(res.config.layout.marginLeft).toBe("0.7in"); // inline wins where toml didn't set it
		expect(res.config.layout.marginTop).toBe("1.2in"); // custom profile wins
		expect(res.config.layout.marginBottom).toBe("0.5in"); // runtime override wins
		expect(res.config.structure.anonymous).toBe(true); // inherited from extends = "review"
		expect(res.config.bibliography.style).toBe("chicago"); // from workspaceDefaults
		expect(res.config.math.macros).toEqual({ N: "\\mathbb{N}", R: "\\mathbb{R}" }); // additive merge
		expect(res.conflicts).toHaveLength(1);
		expect(res.conflicts[0]?.field).toBe("layout.paper");
		expect(res.conflicts[0]?.overriddenByConfig).toBe(true);
		expect(res.conflicts[0]?.inlineLine).toBe(1);

		// Reversed precedence with preamble_mode = "respect-inline"
		const respectRes = resolveOutputConfig({
			tomlText: `[document]\npreamble_mode = "respect-inline"\n${tomlText}`,
			inlineMeta,
		});
		expect(respectRes.config.layout.paper).toBe("letter");
		expect(respectRes.provenance["layout.paper"]?.layer).toBe("inline");
	});

	it("strips untrusted remote/shell-escape/tex_flags fields in browser mode with warning diagnostics", () => {
		const untrustedToml = `
[build]
engine = "remote-tex"
remote_endpoint = "https://evil.example/compile"
shell_escape = true
tex_flags = ["-synctex=1"]
draft_mode = true

[profiles.ci.build]
shell_escape = true
remote_endpoint = "https://ci.example/tex"
`;
		const parsed = parseProjectConfigToml(untrustedToml);
		const stripped = stripUntrustedOutputConfig(parsed.config);
		expect(stripped.strippedFields).toEqual(
			expect.arrayContaining([
				"build.engine",
				"build.remote_endpoint",
				"build.shell_escape",
				"build.tex_flags",
				"profiles.ci.build.shell_escape",
				"profiles.ci.build.remote_endpoint",
			]),
		);

		const browserResolved = resolveOutputConfig({
			tomlText: untrustedToml,
			trustLocalBuild: false,
		});
		expect(browserResolved.config.build.engine).toBe("opentex-fast");
		expect(browserResolved.config.build.remoteEndpoint).toBe("");
		expect(browserResolved.config.build.shellEscape).toBe(false);
		expect(browserResolved.config.build.texFlags).toEqual([]);
		expect(browserResolved.config.build.draftMode).toBe(true);
		expect(browserResolved.diagnostics.some((d) => d.code === "W_CONFIG_TRUST_STRIPPED")).toBe(
			true,
		);

		// Trusted CLI mode keeps local build keys
		const cliResolved = resolveOutputConfig({
			tomlText: untrustedToml,
			trustLocalBuild: true,
		});
		expect(cliResolved.config.build.shellEscape).toBe(true);
		expect(cliResolved.config.build.texFlags).toEqual(["-synctex=1"]);
	});

	it("patches base and profile-scoped fields while preserving comments and supports key removal", () => {
		const initial = `# Author layout notes
[layout]
paper = "a4"
columns = 1
`;
		const patchedBase = patchProjectConfigToml(initial, {
			layout: { paper: "letter", marginTop: "0.85in" },
			math: { macros: { R: "\\mathbb{R}" } },
		});
		expect(patchedBase).toContain("# Author layout notes");
		expect(patchedBase).toContain('paper = "letter"');
		expect(patchedBase).toContain("R = '\\mathbb{R}'");

		const patchedProfile = patchProjectConfigToml(
			patchedBase,
			{ structure: { anonymous: true, lineNumbers: true } },
			"review",
		);
		expect(patchedProfile).toContain("[profiles.review.structure]");
		expect(patchedProfile).toContain("anonymous = true");

		const removedKey = patchProjectConfigToml(patchedProfile, {
			layout: { marginTop: undefined },
		});
		expect(removedKey).not.toContain("margin_top");
		expect(parseProjectConfigToml(removedKey).diagnostics).toEqual([]);
	});

	it("computes exact 96dpi page metrics, formats page numbers, and validates all 5 quick presets", () => {
		const a4Portrait = computePageMetrics({
			paper: "a4",
			orientation: "portrait",
			marginTop: "1in",
		});
		expect(a4Portrait.widthPx).toBe(794);
		expect(a4Portrait.heightPx).toBe(1123);
		expect(a4Portrait.marginTopPx).toBe(96);

		const a4Landscape = computePageMetrics({ paper: "a4", orientation: "landscape" });
		expect(a4Landscape.widthPx).toBe(1123);
		expect(a4Landscape.heightPx).toBe(794);

		const custom = computePageMetrics({
			paper: "custom",
			paperWidth: "200mm",
			paperHeight: "250mm",
			marginLeft: "25.4mm",
		});
		expect(custom.widthPx).toBe(756);
		expect(custom.heightPx).toBe(945);
		expect(custom.marginLeftPx).toBe(96);

		expect(formatPageNumber(4, "arabic")).toBe("4");
		expect(formatPageNumber(4, "roman")).toBe("iv");
		expect(formatPageNumber(14, "Roman")).toBe("XIV");
		expect(formatPageNumber(3, "alph")).toBe("c");
		expect(formatPageNumber(3, "none")).toBe("");

		expect(OUTPUT_PRESETS).toHaveLength(5);
		for (const preset of OUTPUT_PRESETS) {
			const toml = serializeProjectConfigToml(preset.config);
			const reparsed = parseProjectConfigToml(toml);
			expect(reparsed.diagnostics).toEqual([]);
		}

		expect(Object.keys(BUILT_IN_PROFILES)).toEqual([
			"default",
			"draft",
			"review",
			"camera-ready",
			"preprint",
			"slides",
		]);
		expect(OUTPUT_CONFIG_SCHEMA.length).toBe(16);
		expect(DEFAULT_OUTPUT_CONFIG.layout.paper).toBe("a4");
	});

	it("validates advanced typography controls, presets, CSS variables, doc classes, and measure estimates", () => {
		const typoToml = `
[typography]
font = "source-serif"
heading_font = "sans"
sans_font = "IBM Plex Sans"
mono_font = "JetBrains Mono"
font_size = 11
heading_scale = "editorial"
heading_weight = "semibold"
letter_spacing = 0.015
heading_tracking = -0.02
math_scale = 1.05
numeral_style = "oldstyle"
ligatures = "discretionary"
optical_sizing = false
hanging_punctuation = true
indent_first = true
microtype = true
microtype_expansion = false
french_spacing = true
`;
		const parsed = parseProjectConfigToml(typoToml);
		expect(parsed.diagnostics).toEqual([]);
		const resolved = resolveOutputConfig({ tomlText: typoToml });

		expect(resolved.config.typography.headingFont).toBe("sans");
		expect(resolved.config.typography.headingScale).toBe("editorial");
		expect(resolved.config.typography.headingWeight).toBe("semibold");
		expect(resolved.config.typography.letterSpacing).toBe(0.015);
		expect(resolved.config.typography.headingTracking).toBe(-0.02);
		expect(resolved.config.typography.mathScale).toBe(1.05);
		expect(resolved.config.typography.numeralStyle).toBe("oldstyle");
		expect(resolved.config.typography.ligatures).toBe("discretionary");
		expect(resolved.config.typography.opticalSizing).toBe(false);
		expect(resolved.config.typography.hangingPunctuation).toBe(true);
		expect(resolved.config.typography.indentFirst).toBe(true);
		expect(resolved.config.typography.microtypeExpansion).toBe(false);

		expect(resolved.cssVars["--tex-font-heading"]).toContain("IBM Plex Sans");
		expect(resolved.cssVars["--tex-heading-scale"]).toBe("1.12");
		expect(resolved.cssVars["--tex-heading-weight"]).toBe("600");
		expect(resolved.cssVars["--tex-letter-spacing"]).toBe("0.015em");
		expect(resolved.cssVars["--tex-heading-tracking"]).toBe("-0.02em");
		expect(resolved.cssVars["--tex-math-scale"]).toBe("1.05em");

		expect(resolved.docClasses).toContain("tex-numerals-oldstyle");
		expect(resolved.docClasses).toContain("tex-ligatures-discretionary");
		expect(resolved.docClasses).toContain("tex-optical-off");
		expect(resolved.docClasses).toContain("tex-hanging-punct");
		expect(resolved.docClasses).toContain("tex-indent-first");

		// Reject out-of-range tracking / math scale
		const invalid = parseProjectConfigToml(`
[typography]
letter_spacing = 0.5
math_scale = 2.5
`);
		expect(invalid.diagnostics.filter((d) => d.code === "E_CONFIG_RANGE")).toHaveLength(2);

		// All 5 curated typography presets serialize cleanly with zero diagnostics
		expect(TYPOGRAPHY_PRESETS).toHaveLength(5);
		for (const preset of TYPOGRAPHY_PRESETS) {
			const toml = serializeProjectConfigToml(preset.config);
			expect(parseProjectConfigToml(toml).diagnostics).toEqual([]);
		}

		// Measure estimate reflects margins and column count
		const wide = computeMeasureEstimate(
			{ paper: "a4", marginLeft: "0.4in", marginRight: "0.4in", columns: 1 },
			{ fontSize: 10 },
		);
		const narrow = computeMeasureEstimate(
			{ paper: "a5", marginLeft: "1.4in", marginRight: "1.4in", columns: 1 },
			{ fontSize: 12 },
		);
		expect(wide.band).toBe("wide");
		expect(narrow.band).toBe("narrow");
		expect(wide.charsPerLine).toBeGreaterThan(narrow.charsPerLine);
	});
});
