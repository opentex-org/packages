import { patchToml, parseToml, serializeToml } from "./toml-core.mjs";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Valid CSS/TeX length literal (strict allowlist; never permits url()/calc()/expression()). */
const LENGTH_RE = /^[0-9]+(?:\.[0-9]+)?(?:pt|bp|mm|cm|in|em|ex|px|%)$/;

/** Valid hex color or "inherit". */
const COLOR_RE = /^(?:inherit|#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}))$/;

/** Safe LaTeX class name. */
const LATEX_CLASS_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

/** Safe BCP47-like language code. */
const LANGUAGE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** Safe float placement string. */
const FLOAT_PLACEMENT_RE = /^[htbpH!]{1,6}$/;

/** Safe profile name. */
const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Safe TeX flag allowlist for local CLI builds. */
export const ALLOWED_TEX_FLAGS = Object.freeze([
	"-synctex=1",
	"-interaction=nonstopmode",
	"-halt-on-error",
	"-file-line-error",
]);

const ALLOWED_TEX_FLAG_SET = new Set(ALLOWED_TEX_FLAGS);

export const VENUE_IDS = Object.freeze([
	"auto",
	"neurips",
	"iclr",
	"icml",
	"cvpr",
	"acl",
	"nature",
	"ieee",
	"arxiv",
]);

export const PAPER_DIMENSIONS_PX = Object.freeze({
	a4: Object.freeze({ width: 794, height: 1123, label: "A4 (210 × 297 mm)" }),
	letter: Object.freeze({ width: 816, height: 1056, label: "US Letter (8.5 × 11 in)" }),
	b5: Object.freeze({ width: 665, height: 945, label: "B5 (176 × 250 mm)" }),
	legal: Object.freeze({ width: 816, height: 1344, label: "US Legal (8.5 × 14 in)" }),
	executive: Object.freeze({ width: 696, height: 1008, label: "Executive (7.25 × 10.5 in)" }),
	a5: Object.freeze({ width: 559, height: 794, label: "A5 (148 × 210 mm)" }),
});

/** Canonical default configuration covering all 14 config sections. */
export const DEFAULT_OUTPUT_CONFIG = Object.freeze({
	document: Object.freeze({
		class: "article",
		classOptions: Object.freeze([]),
		preambleMode: "override-inline",
		language: "en",
	}),
	layout: Object.freeze({
		paper: "a4",
		paperWidth: "",
		paperHeight: "",
		orientation: "portrait",
		columns: 1,
		columnGap: "0.25in",
		marginTop: "1in",
		marginRight: "1in",
		marginBottom: "1in",
		marginLeft: "1in",
		parIndent: "1.5em",
		parSkip: "0pt",
		lineSpacing: 1.0,
		textAlign: "justify",
	}),
	typography: Object.freeze({
		font: "auto",
		headingFont: "match-body",
		sansFont: "",
		monoFont: "",
		customSerifFont: "",
		fontSize: 11,
		headingScale: "standard",
		headingWeight: "bold",
		letterSpacing: 0,
		headingTracking: -0.015,
		mathScale: 1.03,
		numeralStyle: "lining",
		ligatures: "standard",
		opticalSizing: true,
		hangingPunctuation: false,
		indentFirst: false,
		microtype: true,
		microtypeExpansion: true,
		hyphenation: true,
		frenchSpacing: false,
	}),
	math: Object.freeze({
		equationNumbering: "global",
		equationAlign: "center",
		theoremNumbering: "global",
		theoremStyle: "plain",
		macros: Object.freeze({}),
		operators: Object.freeze({}),
	}),
	structure: Object.freeze({
		secNumDepth: 3,
		toc: false,
		tocDepth: 3,
		pageStyle: "plain",
		pageNumbering: "arabic",
		headerLeft: "",
		headerCenter: "",
		headerRight: "",
		footerLeft: "",
		footerCenter: "{page}",
		footerRight: "",
		headerRule: false,
		footerRule: false,
		titleStyle: "centered",
		abstractStyle: "boxed",
		lineNumbers: false,
		anonymous: false,
	}),
	bibliography: Object.freeze({
		style: "ieee",
		engine: "bibtex",
		natbibOptions: Object.freeze([]),
		files: Object.freeze([]),
		sortOrder: "appearance",
		heading: "References",
		linkColor: "inherit",
		citeColor: "inherit",
		urlColor: "inherit",
		backref: false,
	}),
	floats: Object.freeze({
		placement: "htbp",
		figureMaxWidth: "100%",
		graphicsPaths: Object.freeze([]),
		captionStyle: "bold-label",
		captionSeparator: "colon",
		captionAlign: "center",
		tableCaptionPosition: "top",
		figureCaptionPosition: "bottom",
	}),
	tables: Object.freeze({
		style: "booktabs",
		rowStretch: 1.1,
		fontSize: "normal",
	}),
	code: Object.freeze({
		theme: "subtle",
		lineNumbers: false,
		tabSize: 4,
		wrapLines: true,
		fontSize: "0.86em",
	}),
	build: Object.freeze({
		engine: "opentex-fast",
		texFlavor: "pdflatex",
		remoteEndpoint: "",
		draftMode: false,
		strictLint: false,
		shellEscape: false,
		texFlags: Object.freeze([]),
	}),
	preflight: Object.freeze({
		venue: "auto",
		pageLimit: null,
		doubleBlind: null,
		failOnWarnings: false,
		ignoreDraftMarkers: false,
	}),
	arxiv: Object.freeze({
		flattenInputs: true,
		stripComments: true,
		embedPreamble: true,
		exclude: Object.freeze(["*.md", "notes/*", "drafts/*", "opentex.toml"]),
		emitReadme: true,
	}),
	metadata: Object.freeze({
		title: "",
		shortTitle: "",
		author: "",
		subject: "",
		keywords: Object.freeze([]),
		creator: "OpenTeX",
	}),
	latex: Object.freeze({
		packages: Object.freeze([]),
		preamble: "",
	}),
});

/** Six built-in output profiles available without editing opentex.toml. */
export const BUILT_IN_PROFILES = Object.freeze({
	default: Object.freeze({
		description: "Standard document output from opentex.toml base settings",
	}),
	draft: Object.freeze({
		description: "Fast writing draft with 1.5x line spacing and margin line numbers",
		layout: Object.freeze({ lineSpacing: 1.5 }),
		structure: Object.freeze({ lineNumbers: true }),
		build: Object.freeze({ draftMode: true }),
		preflight: Object.freeze({ ignoreDraftMarkers: true }),
	}),
	review: Object.freeze({
		description: "Double-blind peer review with line numbers and anonymized author block",
		layout: Object.freeze({ lineSpacing: 1.35 }),
		structure: Object.freeze({
			anonymous: true,
			lineNumbers: true,
			pageStyle: "headings",
		}),
		preflight: Object.freeze({ doubleBlind: true }),
	}),
	"camera-ready": Object.freeze({
		description: "Final venue submission with strict lint, microtype, and clean arXiv export",
		typography: Object.freeze({ microtype: true }),
		structure: Object.freeze({ anonymous: false, lineNumbers: false }),
		build: Object.freeze({ draftMode: false, strictLint: true }),
		preflight: Object.freeze({ doubleBlind: false, failOnWarnings: true }),
		arxiv: Object.freeze({
			flattenInputs: true,
			stripComments: true,
			embedPreamble: true,
		}),
	}),
	preprint: Object.freeze({
		description: "Single-column preprint with running header and clickable blue links",
		layout: Object.freeze({
			columns: 1,
			marginTop: "1in",
			marginRight: "1in",
			marginBottom: "1in",
			marginLeft: "1in",
		}),
		structure: Object.freeze({
			anonymous: false,
			lineNumbers: false,
			pageStyle: "fancy",
			headerLeft: "{shortTitle}",
			headerRight: "Preprint",
			headerRule: true,
		}),
		bibliography: Object.freeze({
			linkColor: "#1d4ed8",
			citeColor: "#1d4ed8",
			urlColor: "#1d4ed8",
		}),
	}),
	slides: Object.freeze({
		description: "Widescreen landscape presentation layout",
		document: Object.freeze({ class: "beamer" }),
		layout: Object.freeze({
			orientation: "landscape",
			columns: 1,
			marginTop: "0.5in",
			marginRight: "0.6in",
			marginBottom: "0.5in",
			marginLeft: "0.6in",
		}),
		structure: Object.freeze({
			pageStyle: "empty",
			titleStyle: "centered",
		}),
	}),
});

export const BUILT_IN_PROFILE_NAMES = Object.freeze(Object.keys(BUILT_IN_PROFILES));

/** Five curated quick presets for onboarding and one-click reconfiguration. */
export const OUTPUT_PRESETS = Object.freeze([
	Object.freeze({
		id: "neurips-icml",
		name: "NeurIPS / ICML",
		tagline: "Single-column Letter, 10pt, natbib citations, double-blind ready",
		badges: Object.freeze(["Letter", "1-col", "10pt", "natbib"]),
		config: Object.freeze({
			document: Object.freeze({ class: "article", language: "en" }),
			layout: Object.freeze({
				paper: "letter",
				columns: 1,
				marginTop: "1in",
				marginRight: "1.25in",
				marginBottom: "1in",
				marginLeft: "1.25in",
				lineSpacing: 1.0,
			}),
			typography: Object.freeze({
				font: "times",
				fontSize: 10,
				microtype: true,
				hyphenation: true,
			}),
			structure: Object.freeze({
				titleStyle: "rule",
				abstractStyle: "classic",
				pageStyle: "plain",
			}),
			bibliography: Object.freeze({
				style: "apa",
				engine: "natbib",
				natbibOptions: Object.freeze(["numbers", "compress"]),
				sortOrder: "alphabetical",
			}),
			tables: Object.freeze({ style: "booktabs", rowStretch: 1.15 }),
			preflight: Object.freeze({ venue: "neurips", pageLimit: 9 }),
		}),
	}),
	Object.freeze({
		id: "ieee-twocol",
		name: "IEEE Two-Column",
		tagline: "IEEEtran compact two-column proceedings layout with numbered citations",
		badges: Object.freeze(["Letter", "2-col", "10pt", "IEEE"]),
		config: Object.freeze({
			document: Object.freeze({ class: "IEEEtran", language: "en" }),
			layout: Object.freeze({
				paper: "letter",
				columns: 2,
				columnGap: "0.25in",
				marginTop: "0.75in",
				marginRight: "0.625in",
				marginBottom: "1in",
				marginLeft: "0.625in",
				lineSpacing: 1.0,
			}),
			typography: Object.freeze({
				font: "times",
				fontSize: 10,
				microtype: true,
				hyphenation: true,
			}),
			structure: Object.freeze({
				titleStyle: "centered",
				abstractStyle: "inline",
				pageStyle: "headings",
			}),
			bibliography: Object.freeze({
				style: "ieee",
				engine: "bibtex",
				sortOrder: "appearance",
			}),
			floats: Object.freeze({
				captionStyle: "small-caps",
				captionSeparator: "period",
				tableCaptionPosition: "top",
			}),
			tables: Object.freeze({ style: "booktabs", fontSize: "footnotesize" }),
			preflight: Object.freeze({ venue: "ieee", pageLimit: 10 }),
		}),
	}),
	Object.freeze({
		id: "nature-preprint",
		name: "Nature / Preprint",
		tagline: "Refined single-column A4 preprint with colored links and running header",
		badges: Object.freeze(["A4", "1-col", "11pt", "Preprint"]),
		config: Object.freeze({
			document: Object.freeze({ class: "article", language: "en" }),
			layout: Object.freeze({
				paper: "a4",
				columns: 1,
				marginTop: "0.9in",
				marginRight: "0.9in",
				marginBottom: "0.95in",
				marginLeft: "0.9in",
				lineSpacing: 1.1,
			}),
			typography: Object.freeze({
				font: "source-serif",
				fontSize: 11,
				microtype: true,
				hyphenation: true,
			}),
			structure: Object.freeze({
				titleStyle: "journal",
				abstractStyle: "ruled",
				pageStyle: "fancy",
				headerLeft: "{shortTitle}",
				headerRight: "Preprint",
				headerRule: true,
			}),
			bibliography: Object.freeze({
				style: "ieee",
				engine: "bibtex",
				sortOrder: "appearance",
				linkColor: "#1d4ed8",
				citeColor: "#1d4ed8",
				urlColor: "#1d4ed8",
			}),
			tables: Object.freeze({ style: "booktabs", rowStretch: 1.15 }),
			preflight: Object.freeze({ venue: "nature", pageLimit: 5 }),
		}),
	}),
	Object.freeze({
		id: "monograph",
		name: "Thesis / Monograph",
		tagline: "Long-form report with TOC, chapter equation numbering, and generous margins",
		badges: Object.freeze(["A4", "Report", "TOC", "Chapter #"]),
		config: Object.freeze({
			document: Object.freeze({ class: "report", language: "en" }),
			layout: Object.freeze({
				paper: "a4",
				columns: 1,
				marginTop: "1.1in",
				marginRight: "1.2in",
				marginBottom: "1.15in",
				marginLeft: "1.25in",
				lineSpacing: 1.15,
			}),
			typography: Object.freeze({
				font: "palatino",
				fontSize: 11,
				microtype: true,
				hyphenation: true,
			}),
			math: Object.freeze({
				equationNumbering: "chapter",
				theoremNumbering: "chapter",
			}),
			structure: Object.freeze({
				secNumDepth: 3,
				toc: true,
				tocDepth: 3,
				pageStyle: "fancy",
				headerLeft: "{section}",
				headerRight: "{page}",
				footerCenter: "",
				headerRule: true,
				titleStyle: "left",
				abstractStyle: "classic",
			}),
			bibliography: Object.freeze({
				style: "chicago",
				engine: "biblatex",
				sortOrder: "alphabetical",
			}),
			preflight: Object.freeze({ venue: "arxiv" }),
		}),
	}),
	Object.freeze({
		id: "clean-draft",
		name: "Clean Draft",
		tagline: "Comfortable 1.5x reading cadence with margin line numbers for editing",
		badges: Object.freeze(["A4", "1.5x", "Line #", "Draft"]),
		config: Object.freeze({
			document: Object.freeze({ class: "article", language: "en" }),
			layout: Object.freeze({
				paper: "a4",
				columns: 1,
				marginTop: "1in",
				marginRight: "1.1in",
				marginBottom: "1in",
				marginLeft: "1.1in",
				lineSpacing: 1.5,
				textAlign: "left",
			}),
			typography: Object.freeze({
				font: "ibm-plex-sans",
				fontSize: 11,
				microtype: false,
				hyphenation: false,
			}),
			structure: Object.freeze({
				titleStyle: "left",
				abstractStyle: "ruled",
				lineNumbers: true,
				pageStyle: "plain",
			}),
			code: Object.freeze({ theme: "subtle", lineNumbers: true }),
			build: Object.freeze({ draftMode: true }),
			preflight: Object.freeze({ ignoreDraftMarkers: true }),
		}),
	}),
]);

/** Five curated typography pairings that update typeface, hierarchy, and rhythm without altering geometry. */
export const TYPOGRAPHY_PRESETS = Object.freeze([
	Object.freeze({
		id: "classic-tex",
		name: "Classic TeX",
		summary: "Computer Modern, 11 pt, lining figures, indented paragraphs",
		config: Object.freeze({
			typography: Object.freeze({
				font: "computer-modern",
			}),
		}),
	}),
	Object.freeze({
		id: "academic-times",
		name: "Academic Times",
		summary: "STIX Two serif, 10 pt, dense conference cadence",
		config: Object.freeze({
			layout: Object.freeze({
				parIndent: "1.25em",
			}),
			typography: Object.freeze({
				font: "stix",
				sansFont: "IBM Plex Sans",
				monoFont: "IBM Plex Mono",
				fontSize: 10,
				headingScale: "compact",
				headingTracking: -0.01,
				mathScale: 1.0,
				frenchSpacing: true,
			}),
		}),
	}),
	Object.freeze({
		id: "editorial-serif",
		name: "Editorial serif",
		summary: "Source Serif 4 with IBM Plex Sans headings and oldstyle numerals",
		config: Object.freeze({
			layout: Object.freeze({
				lineSpacing: 1.15,
			}),
			typography: Object.freeze({
				font: "source-serif",
				headingFont: "sans",
				sansFont: "IBM Plex Sans",
				monoFont: "IBM Plex Mono",
				headingScale: "editorial",
				headingWeight: "semibold",
				headingTracking: -0.02,
				numeralStyle: "oldstyle",
				ligatures: "discretionary",
				hangingPunctuation: true,
				frenchSpacing: true,
			}),
		}),
	}),
	Object.freeze({
		id: "swiss-technical",
		name: "Swiss technical",
		summary: "IBM Plex Sans and Mono, tabular figures, spaced blocks",
		config: Object.freeze({
			layout: Object.freeze({
				lineSpacing: 1.15,
				parIndent: "0pt",
				parSkip: "0.65em",
				textAlign: "left",
			}),
			typography: Object.freeze({
				font: "ibm-plex-sans",
				sansFont: "IBM Plex Sans",
				monoFont: "JetBrains Mono",
				fontSize: 10,
				headingWeight: "semibold",
				headingTracking: -0.02,
				numeralStyle: "tabular",
				microtypeExpansion: false,
				hyphenation: false,
				frenchSpacing: true,
			}),
		}),
	}),
	Object.freeze({
		id: "book-monograph",
		name: "Book monograph",
		summary: "Palatino body, generous leading, hanging punctuation",
		config: Object.freeze({
			layout: Object.freeze({
				lineSpacing: 1.2,
			}),
			typography: Object.freeze({
				font: "palatino",
				sansFont: "IBM Plex Sans",
				monoFont: "IBM Plex Mono",
				headingScale: "editorial",
				headingWeight: "regular",
				letterSpacing: 0.005,
				headingTracking: -0.01,
				numeralStyle: "oldstyle",
				ligatures: "discretionary",
				hangingPunctuation: true,
			}),
		}),
	}),
]);

function field(section, tomlKey, propKey, type, defaultValue, description, extra = {}) {
	return Object.freeze({
		tomlKey,
		propKey,
		path: `${section}.${tomlKey}`,
		type,
		defaultValue,
		description,
		...extra,
	});
}

/**
 * Single source of truth for opentex.toml schema:
 * drives validation, snake_case <-> camelCase conversion, and CodeMirror completions.
 */
export const OUTPUT_CONFIG_SCHEMA = Object.freeze([
	Object.freeze({
		section: "document",
		propKey: "document",
		description: "Document class, options, language, and preamble precedence mode",
		fields: Object.freeze([
			field("document", "class", "class", "string", "article", "LaTeX document class name", {
				enumValues: [
					"article",
					"report",
					"book",
					"beamer",
					"letter",
					"IEEEtran",
					"acmart",
					"llncs",
					"revtex4-2",
					"elsarticle",
					"scrartcl",
					"memoir",
				],
				completionHint: "class",
				latexEquivalent: "\\documentclass{<class>}",
			}),
			field(
				"document",
				"class_options",
				"classOptions",
				"string[]",
				[],
				"Extra options passed to \\documentclass[...]",
				{ latexEquivalent: "\\documentclass[<opts>]{...}" },
			),
			field(
				"document",
				"preamble_mode",
				"preambleMode",
				"enum",
				"override-inline",
				"Whether opentex.toml overrides or defers to inline preamble directives",
				{ enumValues: ["override-inline", "respect-inline"] },
			),
			field(
				"document",
				"language",
				"language",
				"string",
				"en",
				"Document language for babel/hyphenation",
				{
					enumValues: ["en", "en-US", "en-GB", "de", "fr", "es", "it", "pt", "ja", "zh"],
					latexEquivalent: "\\usepackage[<lang>]{babel}",
				},
			),
		]),
	}),
	Object.freeze({
		section: "layout",
		propKey: "layout",
		description: "Paper size, orientation, columns, margins, indentation, and spacing",
		fields: Object.freeze([
			field("layout", "paper", "paper", "enum", "a4", "Page paper size", {
				enumValues: ["a4", "letter", "b5", "legal", "executive", "a5", "custom"],
				latexEquivalent: "\\usepackage[a4paper]{geometry}",
			}),
			field(
				"layout",
				"paper_width",
				"paperWidth",
				"length",
				"",
				"Custom paper width (used when paper = 'custom')",
				{ latexEquivalent: "paperwidth=<len>" },
			),
			field(
				"layout",
				"paper_height",
				"paperHeight",
				"length",
				"",
				"Custom paper height (used when paper = 'custom')",
				{ latexEquivalent: "paperheight=<len>" },
			),
			field("layout", "orientation", "orientation", "enum", "portrait", "Page orientation", {
				enumValues: ["portrait", "landscape"],
				latexEquivalent: "\\usepackage[landscape]{geometry}",
			}),
			field("layout", "columns", "columns", "enum", 1, "Number of text columns", {
				enumValues: [1, 2],
				latexEquivalent: "onecolumn / twocolumn",
			}),
			field(
				"layout",
				"column_gap",
				"columnGap",
				"length",
				"0.25in",
				"Gap between columns in 2-column layout",
				{
					latexEquivalent: "\\setlength{\\columnsep}{<len>}",
				},
			),
			field("layout", "margin_top", "marginTop", "length", "1in", "Top page margin", {
				latexEquivalent: "top=<len>",
			}),
			field("layout", "margin_right", "marginRight", "length", "1in", "Right page margin", {
				latexEquivalent: "right=<len>",
			}),
			field("layout", "margin_bottom", "marginBottom", "length", "1in", "Bottom page margin", {
				latexEquivalent: "bottom=<len>",
			}),
			field("layout", "margin_left", "marginLeft", "length", "1in", "Left page margin", {
				latexEquivalent: "left=<len>",
			}),
			field(
				"layout",
				"par_indent",
				"parIndent",
				"length",
				"1.5em",
				"First-line paragraph indentation",
				{
					latexEquivalent: "\\setlength{\\parindent}{<len>}",
				},
			),
			field("layout", "par_skip", "parSkip", "length", "0pt", "Vertical gap between paragraphs", {
				latexEquivalent: "\\setlength{\\parskip}{<len>}",
			}),
			field(
				"layout",
				"line_spacing",
				"lineSpacing",
				"number",
				1.0,
				"Line spacing multiplier (0.8 to 2.5)",
				{
					min: 0.8,
					max: 2.5,
					latexEquivalent: "\\setstretch{<ratio>}",
				},
			),
			field("layout", "text_align", "textAlign", "enum", "justify", "Body text alignment", {
				enumValues: ["justify", "left"],
				latexEquivalent: "\\raggedright",
			}),
		]),
	}),
	Object.freeze({
		section: "typography",
		propKey: "typography",
		description: "Font families, base font size, microtype, and hyphenation",
		fields: Object.freeze([
			field("typography", "font", "font", "enum", "auto", "Primary body font preset", {
				enumValues: [
					"auto",
					"computer-modern",
					"stix",
					"source-serif",
					"ibm-plex-sans",
					"palatino",
					"times",
					"libertinus",
					"charter",
					"custom",
				],
				latexEquivalent: "fontspec / mathpazo / newtxtext / lmodern",
			}),
			field(
				"typography",
				"heading_font",
				"headingFont",
				"enum",
				"match-body",
				"Heading typeface pairing",
				{
					enumValues: [
						"match-body",
						"sans",
						"computer-modern",
						"stix",
						"source-serif",
						"palatino",
						"ibm-plex-sans",
					],
					latexEquivalent: "\\allsectionsfont{\\sffamily}",
				},
			),
			field("typography", "sans_font", "sansFont", "string", "", "Sans-serif font family name", {
				latexEquivalent: "\\setsansfont{<name>}",
			}),
			field("typography", "mono_font", "monoFont", "string", "", "Monospace font family name", {
				latexEquivalent: "\\setmonofont{<name>}",
			}),
			field(
				"typography",
				"custom_serif_font",
				"customSerifFont",
				"string",
				"",
				"Custom serif font family when font = 'custom'",
				{ latexEquivalent: "\\setmainfont{<name>}" },
			),
			field("typography", "font_size", "fontSize", "enum", 11, "Base body font size in points", {
				enumValues: [9, 10, 11, 12],
				latexEquivalent: "\\documentclass[11pt]{...}",
			}),
			field(
				"typography",
				"heading_scale",
				"headingScale",
				"enum",
				"standard",
				"Section heading size progression",
				{
					enumValues: ["compact", "standard", "editorial"],
				},
			),
			field(
				"typography",
				"heading_weight",
				"headingWeight",
				"enum",
				"bold",
				"Heading font weight",
				{
					enumValues: ["regular", "semibold", "bold"],
					latexEquivalent: "\\allsectionsfont{\\bfseries}",
				},
			),
			field(
				"typography",
				"letter_spacing",
				"letterSpacing",
				"number",
				0,
				"Body letter tracking in em (-0.02 to 0.06)",
				{
					min: -0.02,
					max: 0.06,
					latexEquivalent: "\\usepackage[tracking=true]{microtype}",
				},
			),
			field(
				"typography",
				"heading_tracking",
				"headingTracking",
				"number",
				-0.015,
				"Heading letter tracking in em (-0.04 to 0.06)",
				{
					min: -0.04,
					max: 0.06,
				},
			),
			field(
				"typography",
				"math_scale",
				"mathScale",
				"number",
				1.03,
				"Optical scale factor for inline and display math (0.85 to 1.2)",
				{
					min: 0.85,
					max: 1.2,
				},
			),
			field(
				"typography",
				"numeral_style",
				"numeralStyle",
				"enum",
				"lining",
				"OpenType figure style for body text numerals",
				{
					enumValues: ["lining", "oldstyle", "tabular"],
					latexEquivalent: "Numbers=OldStyle / Monospaced",
				},
			),
			field(
				"typography",
				"ligatures",
				"ligatures",
				"enum",
				"standard",
				"OpenType and TeX ligature mode",
				{
					enumValues: ["standard", "discretionary", "none"],
					latexEquivalent: "Ligatures={TeX,Rare} / \\DisableLigatures",
				},
			),
			field(
				"typography",
				"optical_sizing",
				"opticalSizing",
				"boolean",
				true,
				"Enable optical font sizing when supported by the typeface",
			),
			field(
				"typography",
				"hanging_punctuation",
				"hangingPunctuation",
				"boolean",
				false,
				"Hang quotes and punctuation optically into the margin",
				{ latexEquivalent: "\\usepackage[protrusion=true]{microtype}" },
			),
			field(
				"typography",
				"indent_first",
				"indentFirst",
				"boolean",
				false,
				"Indent the first paragraph immediately following section headings",
				{ latexEquivalent: "\\usepackage{indentfirst}" },
			),
			field(
				"typography",
				"microtype",
				"microtype",
				"boolean",
				true,
				"Enable optical margin alignment and protrusion",
				{
					latexEquivalent: "\\usepackage{microtype}",
				},
			),
			field(
				"typography",
				"microtype_expansion",
				"microtypeExpansion",
				"boolean",
				true,
				"Enable subtle glyph expansion in microtype for even gray density",
				{
					latexEquivalent: "\\usepackage[expansion=true]{microtype}",
				},
			),
			field(
				"typography",
				"hyphenation",
				"hyphenation",
				"boolean",
				true,
				"Enable automatic word hyphenation",
				{
					latexEquivalent: "\\hyphenpenalty",
				},
			),
			field(
				"typography",
				"french_spacing",
				"frenchSpacing",
				"boolean",
				false,
				"Use single inter-sentence spacing",
				{ latexEquivalent: "\\frenchspacing" },
			),
		]),
	}),
	Object.freeze({
		section: "math",
		propKey: "math",
		description: "Equation numbering, equation alignment, and theorem counters",
		fields: Object.freeze([
			field(
				"math",
				"equation_numbering",
				"equationNumbering",
				"enum",
				"global",
				"Equation numbering scope",
				{
					enumValues: ["global", "section", "chapter", "none"],
					latexEquivalent: "\\numberwithin{equation}{section}",
				},
			),
			field(
				"math",
				"equation_align",
				"equationAlign",
				"enum",
				"center",
				"Display equation alignment",
				{
					enumValues: ["center", "left"],
					latexEquivalent: "fleqn",
				},
			),
			field(
				"math",
				"theorem_numbering",
				"theoremNumbering",
				"enum",
				"global",
				"Theorem environment numbering scope",
				{
					enumValues: ["global", "section", "chapter", "per-type"],
					latexEquivalent: "\\newtheorem{theorem}{Theorem}[section]",
				},
			),
			field(
				"math",
				"theorem_style",
				"theoremStyle",
				"enum",
				"plain",
				"Default amsthm theorem style",
				{
					enumValues: ["plain", "definition", "remark"],
					latexEquivalent: "\\theoremstyle{<style>}",
				},
			),
		]),
	}),
	Object.freeze({
		section: "math.macros",
		propKey: "math",
		subPropKey: "macros",
		description: "Custom zero-argument math macros (e.g. R = '\\mathbb{R}')",
		freeform: true,
		fields: Object.freeze([]),
	}),
	Object.freeze({
		section: "math.operators",
		propKey: "math",
		subPropKey: "operators",
		description: "Custom upright math operators (e.g. argmax = 'arg\\,max')",
		freeform: true,
		fields: Object.freeze([]),
	}),
	Object.freeze({
		section: "structure",
		propKey: "structure",
		description:
			"Section numbering depth, TOC, running headers/footers, title/abstract style, and blind review",
		fields: Object.freeze([
			field(
				"structure",
				"sec_num_depth",
				"secNumDepth",
				"integer",
				3,
				"Deepest numbered section level (0-5)",
				{
					min: 0,
					max: 5,
					latexEquivalent: "\\setcounter{secnumdepth}{<n>}",
				},
			),
			field("structure", "toc", "toc", "boolean", false, "Emit a table of contents automatically", {
				latexEquivalent: "\\tableofcontents",
			}),
			field(
				"structure",
				"toc_depth",
				"tocDepth",
				"integer",
				3,
				"Deepest section level shown in TOC (1-4)",
				{
					min: 1,
					max: 4,
					latexEquivalent: "\\setcounter{tocdepth}{<n>}",
				},
			),
			field(
				"structure",
				"page_style",
				"pageStyle",
				"enum",
				"plain",
				"Running header and footer style",
				{
					enumValues: ["plain", "headings", "fancy", "empty"],
					latexEquivalent: "\\pagestyle{<style>}",
				},
			),
			field(
				"structure",
				"page_numbering",
				"pageNumbering",
				"enum",
				"arabic",
				"Page number format",
				{
					enumValues: ["arabic", "roman", "Roman", "alph", "none"],
					latexEquivalent: "\\pagenumbering{<style>}",
				},
			),
			field(
				"structure",
				"header_left",
				"headerLeft",
				"string",
				"",
				"Left running header template ({title}, {shortTitle}, {section}, {page}, {pages})",
				{ latexEquivalent: "\\fancyhead[L]{...}" },
			),
			field(
				"structure",
				"header_center",
				"headerCenter",
				"string",
				"",
				"Center running header template",
				{
					latexEquivalent: "\\fancyhead[C]{...}",
				},
			),
			field(
				"structure",
				"header_right",
				"headerRight",
				"string",
				"",
				"Right running header template",
				{
					latexEquivalent: "\\fancyhead[R]{...}",
				},
			),
			field(
				"structure",
				"footer_left",
				"footerLeft",
				"string",
				"",
				"Left running footer template",
				{
					latexEquivalent: "\\fancyfoot[L]{...}",
				},
			),
			field(
				"structure",
				"footer_center",
				"footerCenter",
				"string",
				"{page}",
				"Center running footer template",
				{
					latexEquivalent: "\\fancyfoot[C]{...}",
				},
			),
			field(
				"structure",
				"footer_right",
				"footerRight",
				"string",
				"",
				"Right running footer template",
				{
					latexEquivalent: "\\fancyfoot[R]{...}",
				},
			),
			field(
				"structure",
				"header_rule",
				"headerRule",
				"boolean",
				false,
				"Draw horizontal rule beneath running header",
				{
					latexEquivalent: "\\renewcommand{\\headrulewidth}{0.4pt}",
				},
			),
			field(
				"structure",
				"footer_rule",
				"footerRule",
				"boolean",
				false,
				"Draw horizontal rule above running footer",
				{
					latexEquivalent: "\\renewcommand{\\footrulewidth}{0.4pt}",
				},
			),
			field(
				"structure",
				"title_style",
				"titleStyle",
				"enum",
				"centered",
				"Title block visual layout",
				{
					enumValues: ["centered", "left", "rule", "journal", "none"],
				},
			),
			field(
				"structure",
				"abstract_style",
				"abstractStyle",
				"enum",
				"boxed",
				"Abstract block visual style",
				{
					enumValues: ["classic", "boxed", "ruled", "inline"],
				},
			),
			field(
				"structure",
				"line_numbers",
				"lineNumbers",
				"boolean",
				false,
				"Display review line numbers in margin",
				{
					latexEquivalent: "\\usepackage{lineno}\\linenumbers",
				},
			),
			field(
				"structure",
				"anonymous",
				"anonymous",
				"boolean",
				false,
				"Anonymize author, affiliation, acknowledgments, and PDF author metadata",
			),
		]),
	}),
	Object.freeze({
		section: "bibliography",
		propKey: "bibliography",
		description: "Citation formatting, bibliography engine, sorting, files, and link colors",
		fields: Object.freeze([
			field("bibliography", "style", "style", "enum", "ieee", "Citation and bibliography style", {
				enumValues: ["ieee", "apa", "chicago", "acm", "plain"],
				latexEquivalent: "\\bibliographystyle{<style>}",
			}),
			field(
				"bibliography",
				"engine",
				"engine",
				"enum",
				"bibtex",
				"LaTeX bibliography package mode",
				{
					enumValues: ["bibtex", "biblatex", "natbib"],
				},
			),
			field(
				"bibliography",
				"natbib_options",
				"natbibOptions",
				"string[]",
				[],
				"Options passed to \\usepackage[...]{natbib}",
				{ latexEquivalent: "\\usepackage[<opts>]{natbib}" },
			),
			field(
				"bibliography",
				"files",
				"files",
				"string[]",
				[],
				"Project .bib files to load automatically",
				{
					completionHint: "bib-file",
					latexEquivalent: "\\bibliography{<files>}",
				},
			),
			field(
				"bibliography",
				"sort_order",
				"sortOrder",
				"enum",
				"appearance",
				"Reference list sort order",
				{
					enumValues: ["appearance", "author-year", "alphabetical"],
				},
			),
			field(
				"bibliography",
				"heading",
				"heading",
				"string",
				"References",
				"Bibliography section heading text",
				{
					latexEquivalent: "\\renewcommand{\\refname}{<heading>}",
				},
			),
			field(
				"bibliography",
				"link_color",
				"linkColor",
				"color",
				"inherit",
				"Internal cross-reference link color (#hex or inherit)",
				{
					latexEquivalent: "linkcolor=<color>",
				},
			),
			field(
				"bibliography",
				"cite_color",
				"citeColor",
				"color",
				"inherit",
				"Citation link color (#hex or inherit)",
				{
					latexEquivalent: "citecolor=<color>",
				},
			),
			field(
				"bibliography",
				"url_color",
				"urlColor",
				"color",
				"inherit",
				"External URL link color (#hex or inherit)",
				{
					latexEquivalent: "urlcolor=<color>",
				},
			),
			field(
				"bibliography",
				"backref",
				"backref",
				"boolean",
				false,
				"Include page back-references in bibliography",
				{
					latexEquivalent: "backref=page",
				},
			),
		]),
	}),
	Object.freeze({
		section: "floats",
		propKey: "floats",
		description: "Figure placement, image paths, max width, and caption formatting",
		fields: Object.freeze([
			field(
				"floats",
				"placement",
				"placement",
				"string",
				"htbp",
				"Default LaTeX float placement specifier",
				{
					enumValues: ["htbp", "ht", "tbp", "H", "!htbp"],
					latexEquivalent: "\\begin{figure}[<spec>]",
				},
			),
			field(
				"floats",
				"figure_max_width",
				"figureMaxWidth",
				"length",
				"100%",
				"Default maximum width for figures",
				{
					latexEquivalent: "\\includegraphics[width=<w>]{...}",
				},
			),
			field(
				"floats",
				"graphics_paths",
				"graphicsPaths",
				"string[]",
				[],
				"Search directories for \\includegraphics",
				{
					latexEquivalent: "\\graphicspath{{<dir>/}}",
				},
			),
			field(
				"floats",
				"caption_style",
				"captionStyle",
				"enum",
				"bold-label",
				"Caption label typography style",
				{
					enumValues: ["bold-label", "small-caps", "italic", "standard"],
					latexEquivalent: "\\captionsetup{labelfont=bf}",
				},
			),
			field(
				"floats",
				"caption_separator",
				"captionSeparator",
				"enum",
				"colon",
				"Separator after caption label",
				{
					enumValues: ["colon", "period", "quad", "newline"],
					latexEquivalent: "\\captionsetup{labelsep=<sep>}",
				},
			),
			field(
				"floats",
				"caption_align",
				"captionAlign",
				"enum",
				"center",
				"Caption horizontal alignment",
				{
					enumValues: ["center", "left", "justify"],
					latexEquivalent: "\\captionsetup{justification=...}",
				},
			),
			field(
				"floats",
				"table_caption_position",
				"tableCaptionPosition",
				"enum",
				"top",
				"Placement of table captions",
				{
					enumValues: ["top", "bottom"],
				},
			),
			field(
				"floats",
				"figure_caption_position",
				"figureCaptionPosition",
				"enum",
				"bottom",
				"Placement of figure captions",
				{
					enumValues: ["top", "bottom"],
				},
			),
		]),
	}),
	Object.freeze({
		section: "tables",
		propKey: "tables",
		description: "Table rule style, vertical row spacing, and table font size",
		fields: Object.freeze([
			field("tables", "style", "style", "enum", "booktabs", "Table border and rule visual style", {
				enumValues: ["booktabs", "grid", "minimal", "striped"],
				latexEquivalent: "\\usepackage{booktabs}",
			}),
			field(
				"tables",
				"row_stretch",
				"rowStretch",
				"number",
				1.1,
				"Table row height multiplier (0.8 to 2.5)",
				{
					min: 0.8,
					max: 2.5,
					latexEquivalent: "\\renewcommand{\\arraystretch}{<ratio>}",
				},
			),
			field("tables", "font_size", "fontSize", "enum", "normal", "Default table body font size", {
				enumValues: ["normal", "small", "footnotesize"],
			}),
		]),
	}),
	Object.freeze({
		section: "code",
		propKey: "code",
		description: "Code listing theme, line numbers, tab width, wrapping, and font size",
		fields: Object.freeze([
			field("code", "theme", "theme", "enum", "subtle", "Code block visual theme", {
				enumValues: ["subtle", "dark", "paper"],
			}),
			field(
				"code",
				"line_numbers",
				"lineNumbers",
				"boolean",
				false,
				"Show line numbers in code listings",
				{
					latexEquivalent: "\\lstset{numbers=left}",
				},
			),
			field("code", "tab_size", "tabSize", "integer", 4, "Tab stop width in spaces (1-8)", {
				min: 1,
				max: 8,
				latexEquivalent: "\\lstset{tabsize=<n>}",
			}),
			field(
				"code",
				"wrap_lines",
				"wrapLines",
				"boolean",
				true,
				"Wrap long lines in code listings",
				{
					latexEquivalent: "\\lstset{breaklines=true}",
				},
			),
			field("code", "font_size", "fontSize", "length", "0.86em", "Font size for code blocks"),
		]),
	}),
	Object.freeze({
		section: "build",
		propKey: "build",
		description: "Compiler engine, TeX flavor, linting, and local build flags",
		fields: Object.freeze([
			field("build", "engine", "engine", "enum", "opentex-fast", "Compilation engine", {
				enumValues: ["opentex-fast", "remote-tex"],
			}),
			field(
				"build",
				"tex_flavor",
				"texFlavor",
				"enum",
				"pdflatex",
				"Portable LaTeX engine flavor",
				{
					enumValues: ["pdflatex", "xelatex", "lualatex"],
				},
			),
			field(
				"build",
				"remote_endpoint",
				"remoteEndpoint",
				"string",
				"",
				"Remote TeX compile endpoint (ignored from untrusted browser projects)",
			),
			field(
				"build",
				"draft_mode",
				"draftMode",
				"boolean",
				false,
				"Enable fast draft compilation mode",
			),
			field(
				"build",
				"strict_lint",
				"strictLint",
				"boolean",
				false,
				"Promote style warnings in strict lint mode",
			),
			field(
				"build",
				"shell_escape",
				"shellEscape",
				"boolean",
				false,
				"Request --shell-escape in local CLI builds (requires explicit CLI opt-in)",
			),
			field(
				"build",
				"tex_flags",
				"texFlags",
				"string[]",
				[],
				"Allowlisted extra flags for local TeX engine",
				{
					enumValues: ALLOWED_TEX_FLAGS,
					completionHint: "tex-flag",
				},
			),
		]),
	}),
	Object.freeze({
		section: "preflight",
		propKey: "preflight",
		description: "Submission preflight target venue, page budget, and blind-review rules",
		fields: Object.freeze([
			field("preflight", "venue", "venue", "enum", "auto", "Target submission venue profile", {
				enumValues: VENUE_IDS,
				completionHint: "venue",
			}),
			field(
				"preflight",
				"page_limit",
				"pageLimit",
				"integer",
				null,
				"Optional custom page budget override",
				{
					min: 1,
					max: 500,
					nullable: true,
				},
			),
			field(
				"preflight",
				"double_blind",
				"doubleBlind",
				"boolean",
				null,
				"Require double-blind anonymization checks",
				{ nullable: true },
			),
			field(
				"preflight",
				"fail_on_warnings",
				"failOnWarnings",
				"boolean",
				false,
				"Treat preflight warnings as failures",
			),
			field(
				"preflight",
				"ignore_draft_markers",
				"ignoreDraftMarkers",
				"boolean",
				false,
				"Ignore TODO/FIXME draft markers during preflight",
			),
		]),
	}),
	Object.freeze({
		section: "arxiv",
		propKey: "arxiv",
		description: "arXiv submission archive flattening, comment stripping, and exclusion globs",
		fields: Object.freeze([
			field(
				"arxiv",
				"flatten_inputs",
				"flattenInputs",
				"boolean",
				true,
				"Inline \\input and \\include files into root .tex",
			),
			field(
				"arxiv",
				"strip_comments",
				"stripComments",
				"boolean",
				true,
				"Strip LaTeX % comments before bundling",
			),
			field(
				"arxiv",
				"embed_preamble",
				"embedPreamble",
				"boolean",
				true,
				"Embed portable opentex.toml preamble in root .tex",
			),
			field(
				"arxiv",
				"exclude",
				"exclude",
				"string[]",
				["*.md", "notes/*", "drafts/*", "opentex.toml"],
				"Glob patterns excluded from arXiv ZIP",
			),
			field(
				"arxiv",
				"emit_readme",
				"emitReadme",
				"boolean",
				true,
				"Emit 00README.XXX when XeLaTeX/LuaLaTeX or custom root is used",
			),
		]),
	}),
	Object.freeze({
		section: "metadata",
		propKey: "metadata",
		description: "PDF and HTML document metadata fields",
		fields: Object.freeze([
			field("metadata", "title", "title", "string", "", "PDF/HTML title override", {
				latexEquivalent: "pdftitle={...}",
			}),
			field(
				"metadata",
				"short_title",
				"shortTitle",
				"string",
				"",
				"Short running title for {shortTitle} headers",
			),
			field("metadata", "author", "author", "string", "", "PDF/HTML author metadata override", {
				latexEquivalent: "pdfauthor={...}",
			}),
			field(
				"metadata",
				"subject",
				"subject",
				"string",
				"",
				"PDF/HTML subject/description metadata",
				{
					latexEquivalent: "pdfsubject={...}",
				},
			),
			field("metadata", "keywords", "keywords", "string[]", [], "PDF/HTML keyword list", {
				latexEquivalent: "pdfkeywords={...}",
			}),
			field("metadata", "creator", "creator", "string", "OpenTeX", "PDF creator metadata string", {
				latexEquivalent: "pdfcreator={...}",
			}),
		]),
	}),
	Object.freeze({
		section: "latex",
		propKey: "latex",
		description: "Extra LaTeX packages and raw escape-hatch preamble directives",
		fields: Object.freeze([
			field(
				"latex",
				"packages",
				"packages",
				"string[]",
				[],
				"Additional LaTeX packages (e.g. 'algorithm2e' or '[ruled]{algorithm2e}')",
				{
					latexEquivalent: "\\usepackage{<pkg>}",
				},
			),
			field(
				"latex",
				"preamble",
				"preamble",
				"string",
				"",
				"Raw LaTeX preamble lines appended verbatim",
			),
		]),
	}),
]);

// Build lookup indices from OUTPUT_CONFIG_SCHEMA
const SECTION_BY_NAME = new Map();
const SECTION_BY_PROP = new Map();
const FIELD_BY_SECTION_TOML = new Map();
const FIELD_BY_PROP_PATH = new Map();

for (const sec of OUTPUT_CONFIG_SCHEMA) {
	SECTION_BY_NAME.set(sec.section, sec);
	if (!sec.subPropKey) {
		SECTION_BY_PROP.set(sec.propKey, sec);
	}
	const fieldMap = new Map();
	for (const f of sec.fields) {
		fieldMap.set(f.tomlKey, f);
		FIELD_BY_PROP_PATH.set(`${sec.propKey}.${f.propKey}`, { section: sec, field: f });
	}
	FIELD_BY_SECTION_TOML.set(sec.section, fieldMap);
}

const CANONICAL_SECTION_ORDER = [
	"document",
	"layout",
	"typography",
	"math",
	"math.macros",
	"math.operators",
	"structure",
	"bibliography",
	"floats",
	"tables",
	"code",
	"build",
	"preflight",
	"arxiv",
	"metadata",
	"latex",
	"profiles",
];

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneDefaultConfig() {
	return {
		document: {
			...DEFAULT_OUTPUT_CONFIG.document,
			classOptions: [...DEFAULT_OUTPUT_CONFIG.document.classOptions],
		},
		layout: { ...DEFAULT_OUTPUT_CONFIG.layout },
		typography: { ...DEFAULT_OUTPUT_CONFIG.typography },
		math: {
			...DEFAULT_OUTPUT_CONFIG.math,
			macros: { ...DEFAULT_OUTPUT_CONFIG.math.macros },
			operators: { ...DEFAULT_OUTPUT_CONFIG.math.operators },
		},
		structure: { ...DEFAULT_OUTPUT_CONFIG.structure },
		bibliography: {
			...DEFAULT_OUTPUT_CONFIG.bibliography,
			natbibOptions: [...DEFAULT_OUTPUT_CONFIG.bibliography.natbibOptions],
			files: [...DEFAULT_OUTPUT_CONFIG.bibliography.files],
		},
		floats: {
			...DEFAULT_OUTPUT_CONFIG.floats,
			graphicsPaths: [...DEFAULT_OUTPUT_CONFIG.floats.graphicsPaths],
		},
		tables: { ...DEFAULT_OUTPUT_CONFIG.tables },
		code: { ...DEFAULT_OUTPUT_CONFIG.code },
		build: {
			...DEFAULT_OUTPUT_CONFIG.build,
			texFlags: [...DEFAULT_OUTPUT_CONFIG.build.texFlags],
		},
		preflight: { ...DEFAULT_OUTPUT_CONFIG.preflight },
		arxiv: {
			...DEFAULT_OUTPUT_CONFIG.arxiv,
			exclude: [...DEFAULT_OUTPUT_CONFIG.arxiv.exclude],
		},
		metadata: {
			...DEFAULT_OUTPUT_CONFIG.metadata,
			keywords: [...DEFAULT_OUTPUT_CONFIG.metadata.keywords],
		},
		latex: {
			...DEFAULT_OUTPUT_CONFIG.latex,
			packages: [...DEFAULT_OUTPUT_CONFIG.latex.packages],
		},
	};
}

function levenshtein(a, b) {
	const m = a.length;
	const n = b.length;
	if (m === 0) return n;
	if (n === 0) return m;
	let prev = new Array(n + 1);
	let curr = new Array(n + 1);
	for (let j = 0; j <= n; j++) prev[j] = j;
	for (let i = 1; i <= m; i++) {
		curr[0] = i;
		for (let j = 1; j <= n; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
		}
		const tmp = prev;
		prev = curr;
		curr = tmp;
	}
	return prev[n];
}

function findClosestName(target, candidates) {
	let best = null;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const candidate of candidates) {
		const d = levenshtein(target.toLowerCase(), candidate.toLowerCase());
		if (d < bestDist) {
			bestDist = d;
			best = candidate;
		}
	}
	if (best && bestDist <= Math.max(2, Math.floor(target.length / 2))) {
		return best;
	}
	return null;
}

export function isValidCssLength(value) {
	return typeof value === "string" && LENGTH_RE.test(value.trim());
}

export function isValidColorValue(value) {
	return typeof value === "string" && COLOR_RE.test(value.trim());
}

/** Convert a CSS/TeX length string into CSS pixels at 96 DPI (baseFontPx default 14.67). */
export function parseLengthToPx(raw, fallbackPx = 0, baseFontPx = 14.67) {
	if (typeof raw !== "string") return fallbackPx;
	const trimmed = raw.trim();
	if (!LENGTH_RE.test(trimmed)) return fallbackPx;
	const match = trimmed.match(/^([0-9]+(?:\.[0-9]+)?)(pt|bp|mm|cm|in|em|ex|px|%)$/);
	if (!match) return fallbackPx;
	const num = Number(match[1]);
	const unit = match[2];
	if (!Number.isFinite(num)) return fallbackPx;
	switch (unit) {
		case "px":
			return num;
		case "in":
			return num * 96;
		case "cm":
			return (num * 96) / 2.54;
		case "mm":
			return (num * 96) / 25.4;
		case "pt":
			return (num * 96) / 72.27;
		case "bp":
			return (num * 96) / 72;
		case "em":
			return num * baseFontPx;
		case "ex":
			return num * baseFontPx * 0.5;
		default:
			return fallbackPx;
	}
}

function makeDiag(severity, code, message, loc, path, hint) {
	return {
		severity,
		code,
		file: "opentex.toml",
		line: loc?.line ?? 1,
		column: loc?.column ?? 1,
		endColumn: loc?.endColumn ?? (loc?.column ?? 1) + 1,
		message,
		...(path ? { path } : {}),
		...(hint ? { hint } : {}),
	};
}

function validateFieldValue(fieldSchema, rawValue, loc, fullPath, diagnostics) {
	const { type, enumValues, min, max, tomlKey } = fieldSchema;

	if (type === "boolean") {
		if (typeof rawValue !== "boolean") {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_TYPE",
					`'${fullPath}' must be a boolean (true or false).`,
					loc,
					fullPath,
				),
			);
			return { ok: false };
		}
		return { ok: true, value: rawValue };
	}

	if (type === "integer" || type === "number") {
		if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) {
			diagnostics.push(
				makeDiag("error", "E_CONFIG_TYPE", `'${fullPath}' must be a number.`, loc, fullPath),
			);
			return { ok: false };
		}
		if (type === "integer" && !Number.isInteger(rawValue)) {
			diagnostics.push(
				makeDiag("error", "E_CONFIG_TYPE", `'${fullPath}' must be an integer.`, loc, fullPath),
			);
			return { ok: false };
		}
		if (min !== undefined && rawValue < min) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_RANGE",
					`'${fullPath}' must be at least ${min} (got ${rawValue}).`,
					loc,
					fullPath,
				),
			);
			return { ok: false };
		}
		if (max !== undefined && rawValue > max) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_RANGE",
					`'${fullPath}' must be at most ${max} (got ${rawValue}).`,
					loc,
					fullPath,
				),
			);
			return { ok: false };
		}
		return { ok: true, value: rawValue };
	}

	if (type === "enum") {
		if (!enumValues || !enumValues.includes(rawValue)) {
			const expected = (enumValues ?? []).map((v) => JSON.stringify(v)).join(", ");
			const hint =
				typeof rawValue === "string"
					? (() => {
							const close = findClosestName(
								rawValue,
								(enumValues ?? []).filter((v) => typeof v === "string"),
							);
							return close ? `Did you mean '${close}'?` : `Allowed values: ${expected}`;
						})()
					: `Allowed values: ${expected}`;
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_ENUM",
					`Invalid value ${JSON.stringify(rawValue)} for '${fullPath}'.`,
					loc,
					fullPath,
					hint,
				),
			);
			return { ok: false };
		}
		return { ok: true, value: rawValue };
	}

	if (type === "length") {
		if (typeof rawValue !== "string") {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_LENGTH",
					`'${fullPath}' must be a CSS/TeX length string such as "1in" or "25mm".`,
					loc,
					fullPath,
				),
			);
			return { ok: false };
		}
		const trimmed = rawValue.trim();
		if (trimmed === "" && (tomlKey === "paper_width" || tomlKey === "paper_height")) {
			return { ok: true, value: "" };
		}
		if (!LENGTH_RE.test(trimmed)) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_LENGTH",
					`Invalid length ${JSON.stringify(rawValue)} for '${fullPath}'.`,
					loc,
					fullPath,
					'Use a number with unit pt, bp, mm, cm, in, em, ex, px, or % (e.g. "1in", "25mm").',
				),
			);
			return { ok: false };
		}
		return { ok: true, value: trimmed };
	}

	if (type === "color") {
		if (typeof rawValue !== "string" || !COLOR_RE.test(rawValue.trim())) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_COLOR",
					`Invalid color ${JSON.stringify(rawValue)} for '${fullPath}'.`,
					loc,
					fullPath,
					'Use "inherit" or a hex color such as "#1d4ed8".',
				),
			);
			return { ok: false };
		}
		return { ok: true, value: rawValue.trim() };
	}

	if (type === "string") {
		if (typeof rawValue !== "string") {
			diagnostics.push(
				makeDiag("error", "E_CONFIG_TYPE", `'${fullPath}' must be a string.`, loc, fullPath),
			);
			return { ok: false };
		}
		const trimmed = tomlKey === "preamble" ? rawValue : rawValue.trim();
		if (tomlKey === "class" && trimmed && !LATEX_CLASS_RE.test(trimmed)) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_VALUE",
					`Invalid document class name ${JSON.stringify(rawValue)} for '${fullPath}'.`,
					loc,
					fullPath,
					"Class names must start with a letter and contain only letters, digits, '-' or '_'.",
				),
			);
			return { ok: false };
		}
		if (tomlKey === "language" && trimmed && !LANGUAGE_RE.test(trimmed)) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_VALUE",
					`Invalid language code ${JSON.stringify(rawValue)} for '${fullPath}'.`,
					loc,
					fullPath,
					'Use a language tag such as "en", "en-US", "de", or "fr".',
				),
			);
			return { ok: false };
		}
		if (tomlKey === "placement" && !FLOAT_PLACEMENT_RE.test(trimmed)) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_VALUE",
					`Invalid float placement ${JSON.stringify(rawValue)} for '${fullPath}'.`,
					loc,
					fullPath,
					'Use a LaTeX placement specifier built from h, t, b, p, H, ! (e.g. "htbp").',
				),
			);
			return { ok: false };
		}
		return { ok: true, value: trimmed };
	}

	if (type === "string[]") {
		if (!Array.isArray(rawValue) || !rawValue.every((item) => typeof item === "string")) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_TYPE",
					`'${fullPath}' must be an array of strings.`,
					loc,
					fullPath,
				),
			);
			return { ok: false };
		}
		if (tomlKey === "tex_flags") {
			const cleaned = [];
			for (const flag of rawValue) {
				if (!ALLOWED_TEX_FLAG_SET.has(flag)) {
					diagnostics.push(
						makeDiag(
							"warning",
							"W_CONFIG_DISALLOWED_FLAG",
							`Disallowed TeX flag ${JSON.stringify(flag)} in '${fullPath}' was ignored.`,
							loc,
							fullPath,
							`Allowed flags: ${ALLOWED_TEX_FLAGS.join(", ")}`,
						),
					);
					continue;
				}
				cleaned.push(flag);
			}
			return { ok: true, value: cleaned };
		}
		return { ok: true, value: rawValue.map((s) => s.trim()).filter(Boolean) };
	}

	return { ok: true, value: rawValue };
}

function parseFreeformStringMap(rawTable, prefixPath, locations, diagnostics) {
	if (!isPlainObject(rawTable)) {
		diagnostics.push(
			makeDiag(
				"error",
				"E_CONFIG_TYPE",
				`'${prefixPath}' must be a TOML table of key = "value" pairs.`,
				locations[prefixPath],
				prefixPath,
			),
		);
		return {};
	}
	const out = {};
	for (const [key, value] of Object.entries(rawTable)) {
		if (FORBIDDEN_KEYS.has(key)) continue;
		const fullPath = `${prefixPath}.${key}`;
		if (typeof value !== "string") {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_TYPE",
					`'${fullPath}' must be a string.`,
					locations[fullPath],
					fullPath,
				),
			);
			continue;
		}
		out[key] = value;
	}
	return out;
}

function parseSectionTable(sectionName, rawSection, pathPrefix, locations, diagnostics) {
	const sectionSchema = SECTION_BY_NAME.get(sectionName);
	if (!sectionSchema) return undefined;

	if (!isPlainObject(rawSection)) {
		diagnostics.push(
			makeDiag(
				"error",
				"E_CONFIG_TYPE",
				`'[${pathPrefix}]' must be a TOML table.`,
				locations[pathPrefix],
				pathPrefix,
			),
		);
		return undefined;
	}

	const fieldMap = FIELD_BY_SECTION_TOML.get(sectionName);
	const knownKeys = [...fieldMap.keys()];
	if (sectionName === "math") {
		knownKeys.push("macros", "operators");
	}
	const out = {};

	for (const [rawKey, rawVal] of Object.entries(rawSection)) {
		if (FORBIDDEN_KEYS.has(rawKey)) continue;
		const fullPath = `${pathPrefix}.${rawKey}`;
		const loc = locations[fullPath] ?? locations[pathPrefix];

		if (sectionName === "math" && (rawKey === "macros" || rawKey === "operators")) {
			out[rawKey] = parseFreeformStringMap(rawVal, fullPath, locations, diagnostics);
			continue;
		}

		const fieldSchema = fieldMap.get(rawKey);
		if (!fieldSchema) {
			const suggestion = findClosestName(rawKey, knownKeys);
			diagnostics.push(
				makeDiag(
					"warning",
					"W_CONFIG_UNKNOWN_KEY",
					`Unknown key '${rawKey}' in [${pathPrefix}].`,
					loc,
					fullPath,
					suggestion ? `Did you mean '${suggestion}'?` : undefined,
				),
			);
			continue;
		}

		const validated = validateFieldValue(fieldSchema, rawVal, loc, fullPath, diagnostics);
		if (validated.ok) {
			out[fieldSchema.propKey] = validated.value;
		}
	}

	return Object.keys(out).length > 0 ? out : undefined;
}

function parsePartialOutputTables(rawObj, pathPrefix, locations, diagnostics, allowProfileMeta) {
	const result = {};
	const knownTopSections = [
		...SECTION_BY_PROP.keys(),
		...(allowProfileMeta ? ["extends", "description"] : ["profiles"]),
	];

	for (const [key, value] of Object.entries(rawObj)) {
		if (FORBIDDEN_KEYS.has(key)) continue;
		const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
		const loc = locations[fullPath] ?? locations[pathPrefix];

		if (allowProfileMeta && key === "extends") {
			if (typeof value !== "string" || !PROFILE_NAME_RE.test(value.trim())) {
				diagnostics.push(
					makeDiag(
						"error",
						"E_CONFIG_VALUE",
						`'${fullPath}' must be a valid profile name.`,
						loc,
						fullPath,
					),
				);
			} else {
				result.extends = value.trim();
			}
			continue;
		}
		if (allowProfileMeta && key === "description") {
			if (typeof value !== "string") {
				diagnostics.push(
					makeDiag("error", "E_CONFIG_TYPE", `'${fullPath}' must be a string.`, loc, fullPath),
				);
			} else {
				result.description = value.trim();
			}
			continue;
		}
		if (!allowProfileMeta && key === "profiles") {
			continue;
		}

		if (!SECTION_BY_PROP.has(key)) {
			const suggestion = findClosestName(key, knownTopSections);
			diagnostics.push(
				makeDiag(
					"warning",
					"W_CONFIG_UNKNOWN_SECTION",
					`Unknown configuration section '${fullPath}'.`,
					loc,
					fullPath,
					suggestion ? `Did you mean '[${suggestion}]'?` : undefined,
				),
			);
			continue;
		}

		const parsedSection = parseSectionTable(key, value, fullPath, locations, diagnostics);
		if (parsedSection) {
			result[key] = parsedSection;
		}
	}

	return result;
}

function validateProfileInheritance(profiles, locations, diagnostics) {
	const allKnown = new Set([...BUILT_IN_PROFILE_NAMES, ...Object.keys(profiles)]);
	for (const [name, profile] of Object.entries(profiles)) {
		if (!profile.extends) continue;
		const visited = new Set([name]);
		let current = profile.extends;
		let depth = 0;
		while (current) {
			depth++;
			if (depth > 4) {
				diagnostics.push(
					makeDiag(
						"error",
						"E_CONFIG_PROFILE_CYCLE",
						`Profile '${name}' exceeds maximum inheritance depth (4).`,
						locations[`profiles.${name}.extends`] ?? locations[`profiles.${name}`],
						`profiles.${name}.extends`,
					),
				);
				break;
			}
			if (visited.has(current)) {
				diagnostics.push(
					makeDiag(
						"error",
						"E_CONFIG_PROFILE_CYCLE",
						`Circular profile inheritance detected for '${name}' -> '${current}'.`,
						locations[`profiles.${name}.extends`] ?? locations[`profiles.${name}`],
						`profiles.${name}.extends`,
					),
				);
				break;
			}
			if (!allKnown.has(current)) {
				const suggestion = findClosestName(current, [...allKnown]);
				diagnostics.push(
					makeDiag(
						"error",
						"E_CONFIG_UNKNOWN_PROFILE",
						`Profile '${name}' extends unknown profile '${current}'.`,
						locations[`profiles.${name}.extends`] ?? locations[`profiles.${name}`],
						`profiles.${name}.extends`,
						suggestion ? `Did you mean '${suggestion}'?` : undefined,
					),
				);
				break;
			}
			visited.add(current);
			current = profiles[current]?.extends ?? null;
		}
	}
}

/**
 * Parse and validate an opentex.toml string into typed ProjectOutputConfig + diagnostics.
 */
export function parseProjectConfigToml(rawToml) {
	const parsed = parseToml(typeof rawToml === "string" ? rawToml : "");
	const diagnostics = parsed.errors.map((err) => ({
		severity: "error",
		code: err.code,
		file: "opentex.toml",
		line: err.line,
		column: err.column,
		endColumn: err.endColumn,
		message: err.message,
		...(err.hint ? { hint: err.hint } : {}),
	}));
	const hasSyntaxErrors = parsed.errors.length > 0;

	const config = parsePartialOutputTables(parsed.data, "", parsed.locations, diagnostics, false);

	if (parsed.data.profiles !== undefined) {
		if (!isPlainObject(parsed.data.profiles)) {
			diagnostics.push(
				makeDiag(
					"error",
					"E_CONFIG_TYPE",
					"'[profiles]' must be a TOML table of named profiles.",
					parsed.locations.profiles,
					"profiles",
				),
			);
		} else {
			const profiles = {};
			for (const [profileName, rawProfile] of Object.entries(parsed.data.profiles)) {
				if (FORBIDDEN_KEYS.has(profileName)) continue;
				const profilePath = `profiles.${profileName}`;
				if (!PROFILE_NAME_RE.test(profileName)) {
					diagnostics.push(
						makeDiag(
							"error",
							"E_CONFIG_VALUE",
							`Invalid profile name '${profileName}'.`,
							parsed.locations[profilePath],
							profilePath,
							"Profile names must be lowercase letters, digits, '-' or '_'.",
						),
					);
					continue;
				}
				if (!isPlainObject(rawProfile)) {
					diagnostics.push(
						makeDiag(
							"error",
							"E_CONFIG_TYPE",
							`'[${profilePath}]' must be a TOML table.`,
							parsed.locations[profilePath],
							profilePath,
						),
					);
					continue;
				}
				profiles[profileName] = parsePartialOutputTables(
					rawProfile,
					profilePath,
					parsed.locations,
					diagnostics,
					true,
				);
			}
			if (Object.keys(profiles).length > 0) {
				config.profiles = profiles;
				validateProfileInheritance(profiles, parsed.locations, diagnostics);
			}
		}
	}

	return {
		config,
		rawData: parsed.data,
		diagnostics,
		hasSyntaxErrors,
		locations: parsed.locations,
	};
}

function partialConfigToTomlObject(partial, includeProfileMeta = false) {
	const out = {};
	if (includeProfileMeta) {
		if (typeof partial.extends === "string" && partial.extends) out.extends = partial.extends;
		if (typeof partial.description === "string" && partial.description) {
			out.description = partial.description;
		}
	}
	for (const sec of OUTPUT_CONFIG_SCHEMA) {
		if (sec.subPropKey) continue;
		const sectionData = partial[sec.propKey];
		if (!isPlainObject(sectionData)) continue;
		const tomlSection = {};
		for (const f of sec.fields) {
			const val = sectionData[f.propKey];
			if (val === undefined || val === null) continue;
			tomlSection[f.tomlKey] = val;
		}
		if (sec.propKey === "math") {
			if (isPlainObject(sectionData.macros) && Object.keys(sectionData.macros).length > 0) {
				tomlSection.macros = { ...sectionData.macros };
			}
			if (isPlainObject(sectionData.operators) && Object.keys(sectionData.operators).length > 0) {
				tomlSection.operators = { ...sectionData.operators };
			}
		}
		if (Object.keys(tomlSection).length > 0) {
			out[sec.section] = tomlSection;
		}
	}
	if (!includeProfileMeta && isPlainObject(partial.profiles)) {
		const profilesOut = {};
		for (const [name, prof] of Object.entries(partial.profiles)) {
			if (FORBIDDEN_KEYS.has(name) || !isPlainObject(prof)) continue;
			const serializedProf = partialConfigToTomlObject(prof, true);
			if (Object.keys(serializedProf).length > 0) {
				profilesOut[name] = serializedProf;
			}
		}
		if (Object.keys(profilesOut).length > 0) {
			out.profiles = profilesOut;
		}
	}
	return out;
}

/**
 * Serialize a ProjectOutputConfig (camelCase) to canonical opentex.toml text (snake_case).
 */
export function serializeProjectConfigToml(config) {
	if (!isPlainObject(config)) return "";
	const tomlObj = partialConfigToTomlObject(config, false);
	return serializeToml(tomlObj, { sectionOrder: CANONICAL_SECTION_ORDER });
}

/**
 * Comment-preserving patch of opentex.toml from a camelCase partial patch.
 * Setting any leaf property to `undefined` or `null` deletes that key.
 * When `profileName` is provided (and not "default"), patches `[profiles.<profileName>.*]`.
 */
export function patchProjectConfigToml(rawToml, patch, profileName) {
	if (!isPlainObject(patch)) return typeof rawToml === "string" ? rawToml : "";
	const profile =
		typeof profileName === "string"
			? profileName.trim()
			: isPlainObject(profileName) && typeof profileName.profile === "string"
				? profileName.profile.trim()
				: "";
	const isScopedProfile = Boolean(profile && profile !== "default");
	const prefix = isScopedProfile ? ["profiles", profile] : [];
	const ops = [];

	if (isScopedProfile) {
		if ("extends" in patch) {
			ops.push({ section: prefix, key: "extends", value: patch.extends ?? undefined });
		}
		if ("description" in patch) {
			ops.push({ section: prefix, key: "description", value: patch.description ?? undefined });
		}
	}

	for (const sec of OUTPUT_CONFIG_SCHEMA) {
		if (sec.subPropKey) continue;
		const sectionPatch = patch[sec.propKey];
		if (!isPlainObject(sectionPatch)) continue;

		for (const f of sec.fields) {
			if (!(f.propKey in sectionPatch)) continue;
			const val = sectionPatch[f.propKey];
			ops.push({
				section: [...prefix, sec.section],
				key: f.tomlKey,
				value: val === null ? undefined : val,
			});
		}

		if (sec.propKey === "math") {
			if (isPlainObject(sectionPatch.macros)) {
				for (const [macroName, macroBody] of Object.entries(sectionPatch.macros)) {
					if (FORBIDDEN_KEYS.has(macroName)) continue;
					ops.push({
						section: [...prefix, "math", "macros"],
						key: macroName,
						value: macroBody === null ? undefined : macroBody,
					});
				}
			}
			if (isPlainObject(sectionPatch.operators)) {
				for (const [opName, opBody] of Object.entries(sectionPatch.operators)) {
					if (FORBIDDEN_KEYS.has(opName)) continue;
					ops.push({
						section: [...prefix, "math", "operators"],
						key: opName,
						value: opBody === null ? undefined : opBody,
					});
				}
			}
		}
	}

	if (!isScopedProfile && isPlainObject(patch.profiles)) {
		let nextSource = typeof rawToml === "string" ? rawToml : "";
		if (ops.length > 0) {
			nextSource = patchToml(nextSource, ops);
		}
		for (const [profName, profPatch] of Object.entries(patch.profiles)) {
			if (FORBIDDEN_KEYS.has(profName) || !isPlainObject(profPatch)) continue;
			nextSource = patchProjectConfigToml(nextSource, profPatch, profName);
		}
		return nextSource;
	}

	return patchToml(typeof rawToml === "string" ? rawToml : "", ops);
}

/**
 * Strip untrusted host/network build keys from project opentex.toml when running in the browser.
 * Returns { config, strippedFields }.
 */
export function stripUntrustedOutputConfig(partial) {
	if (!isPlainObject(partial)) {
		return { config: {}, strippedFields: [] };
	}
	const strippedFields = [];
	const clone = { ...partial };

	const stripBuildBlock = (buildObj, prefix) => {
		if (!isPlainObject(buildObj)) return buildObj;
		const nextBuild = {};
		for (const [k, v] of Object.entries(buildObj)) {
			if (k === "engine" && v === "remote-tex") {
				strippedFields.push(`${prefix}engine`);
				continue;
			}
			if (k === "remoteEndpoint" && typeof v === "string" && v.trim() !== "") {
				strippedFields.push(`${prefix}remote_endpoint`);
				continue;
			}
			if (k === "shellEscape" && v === true) {
				strippedFields.push(`${prefix}shell_escape`);
				continue;
			}
			if (k === "texFlags" && Array.isArray(v) && v.length > 0) {
				strippedFields.push(`${prefix}tex_flags`);
				continue;
			}
			nextBuild[k] = v;
		}
		return nextBuild;
	};

	if (isPlainObject(clone.build)) {
		clone.build = stripBuildBlock(clone.build, "build.");
	}
	if (isPlainObject(clone.profiles)) {
		const nextProfiles = {};
		for (const [name, prof] of Object.entries(clone.profiles)) {
			if (FORBIDDEN_KEYS.has(name) || !isPlainObject(prof)) continue;
			nextProfiles[name] = {
				...prof,
				...(isPlainObject(prof.build)
					? { build: stripBuildBlock(prof.build, `profiles.${name}.build.`) }
					: {}),
			};
		}
		clone.profiles = nextProfiles;
	}

	return { config: clone, strippedFields };
}

function convertCompileConfigToPartial(compileConfig) {
	if (!isPlainObject(compileConfig)) return {};
	const partial = {};

	if (compileConfig.paperSize === "a4" || compileConfig.paperSize === "letter") {
		partial.layout = { ...(partial.layout ?? {}), paper: compileConfig.paperSize };
	}
	if (typeof compileConfig.documentFont === "string" && compileConfig.documentFont !== "auto") {
		partial.typography = { ...(partial.typography ?? {}), font: compileConfig.documentFont };
	}
	if (
		compileConfig.documentFontSize === 10 ||
		compileConfig.documentFontSize === 11 ||
		compileConfig.documentFontSize === 12
	) {
		partial.typography = {
			...(partial.typography ?? {}),
			fontSize: compileConfig.documentFontSize,
		};
	}
	if (typeof compileConfig.citationStyle === "string" && compileConfig.citationStyle) {
		partial.bibliography = {
			...(partial.bibliography ?? {}),
			style: compileConfig.citationStyle,
		};
	}
	if (
		isPlainObject(compileConfig.customMacros) &&
		Object.keys(compileConfig.customMacros).length > 0
	) {
		partial.math = {
			...(partial.math ?? {}),
			macros: { ...compileConfig.customMacros },
		};
	}
	const build = {};
	if (compileConfig.engineId === "opentex-fast" || compileConfig.engineId === "remote-tex") {
		build.engine = compileConfig.engineId;
	}
	if (
		compileConfig.texFlavor === "pdflatex" ||
		compileConfig.texFlavor === "xelatex" ||
		compileConfig.texFlavor === "lualatex"
	) {
		build.texFlavor = compileConfig.texFlavor;
	}
	if (typeof compileConfig.remoteEndpoint === "string" && compileConfig.remoteEndpoint) {
		build.remoteEndpoint = compileConfig.remoteEndpoint;
	}
	if (typeof compileConfig.draftMode === "boolean") {
		build.draftMode = compileConfig.draftMode;
	}
	if (typeof compileConfig.strictLint === "boolean") {
		build.strictLint = compileConfig.strictLint;
	}
	if (Object.keys(build).length > 0) {
		partial.build = build;
	}

	return partial;
}

function mergeAdditiveStringList(base, next) {
	const set = new Set(Array.isArray(base) ? base : []);
	for (const item of Array.isArray(next) ? next : []) {
		if (typeof item === "string" && item.trim()) set.add(item.trim());
	}
	return [...set];
}

function applyLayer(target, partial, provenance, layer, source, lineMap) {
	if (!isPlainObject(partial)) return;
	for (const sec of OUTPUT_CONFIG_SCHEMA) {
		if (sec.subPropKey) continue;
		const srcSection = partial[sec.propKey];
		if (!isPlainObject(srcSection)) continue;
		const dstSection = target[sec.propKey];

		for (const f of sec.fields) {
			if (!(f.propKey in srcSection)) continue;
			const val = srcSection[f.propKey];
			if (val === undefined) continue;
			const propPath = `${sec.propKey}.${f.propKey}`;
			const tomlPath = `${sec.section}.${f.tomlKey}`;

			// Additive list merge for packages and bibliography.files
			if (propPath === "latex.packages" || propPath === "bibliography.files") {
				if (Array.isArray(val) && val.length > 0) {
					dstSection[f.propKey] = mergeAdditiveStringList(dstSection[f.propKey], val);
					provenance[propPath] = {
						layer,
						source,
						...(lineMap?.[tomlPath] ? { line: lineMap[tomlPath] } : {}),
					};
				}
				continue;
			}

			// Special case: font === "auto" from lower layers shouldn't overwrite an explicit font
			if (
				propPath === "typography.font" &&
				val === "auto" &&
				layer !== "toml" &&
				layer !== "profile"
			) {
				continue;
			}

			dstSection[f.propKey] = Array.isArray(val) ? [...val] : val;
			provenance[propPath] = {
				layer,
				source,
				...(lineMap?.[tomlPath] ? { line: lineMap[tomlPath] } : {}),
			};
		}

		if (sec.propKey === "math") {
			if (isPlainObject(srcSection.macros)) {
				for (const [k, v] of Object.entries(srcSection.macros)) {
					if (FORBIDDEN_KEYS.has(k) || typeof v !== "string") continue;
					dstSection.macros[k] = v;
					provenance[`math.macros.${k}`] = {
						layer,
						source,
						...(lineMap?.[`math.macros.${k}`] ? { line: lineMap[`math.macros.${k}`] } : {}),
					};
				}
			}
			if (isPlainObject(srcSection.operators)) {
				for (const [k, v] of Object.entries(srcSection.operators)) {
					if (FORBIDDEN_KEYS.has(k) || typeof v !== "string") continue;
					dstSection.operators[k] = v;
					provenance[`math.operators.${k}`] = {
						layer,
						source,
						...(lineMap?.[`math.operators.${k}`] ? { line: lineMap[`math.operators.${k}`] } : {}),
					};
				}
			}
		}
	}
}

function collectProfileChain(profileName, customProfiles) {
	if (!profileName || profileName === "default") return [];
	const chain = [];
	const visited = new Set();
	let current = profileName;
	let depth = 0;

	while (current && depth <= 4 && !visited.has(current)) {
		visited.add(current);
		const custom = customProfiles?.[current];
		const builtin = BUILT_IN_PROFILES[current];
		if (!custom && !builtin) break;

		// Push built-in base first if custom overrides a built-in profile name
		if (custom) {
			chain.unshift({ name: current, partial: custom, source: `profile:${current}` });
			if (builtin) {
				chain.unshift({ name: current, partial: builtin, source: `profile:${current}` });
			}
			current = custom.extends ?? null;
		} else {
			chain.unshift({ name: current, partial: builtin, source: `profile:${current}` });
			current = null;
		}
		depth++;
	}

	return chain;
}

/** Compute exact CSS page metrics (96 DPI) for PreviewPane pagination and document.css. */
export function computePageMetrics(layout) {
	const paper = layout?.paper ?? "a4";
	const orientation = layout?.orientation === "landscape" ? "landscape" : "portrait";
	const columns = layout?.columns === 2 ? 2 : 1;

	let baseWidth = 794;
	let baseHeight = 1123;
	let label = PAPER_DIMENSIONS_PX.a4.label;

	if (paper === "custom") {
		baseWidth = Math.max(320, Math.round(parseLengthToPx(layout?.paperWidth, 794)));
		baseHeight = Math.max(320, Math.round(parseLengthToPx(layout?.paperHeight, 1123)));
		label = `Custom (${layout?.paperWidth || "210mm"} × ${layout?.paperHeight || "297mm"})`;
	} else if (PAPER_DIMENSIONS_PX[paper]) {
		baseWidth = PAPER_DIMENSIONS_PX[paper].width;
		baseHeight = PAPER_DIMENSIONS_PX[paper].height;
		label = PAPER_DIMENSIONS_PX[paper].label;
	}

	const widthPx = orientation === "landscape" ? baseHeight : baseWidth;
	const heightPx = orientation === "landscape" ? baseWidth : baseHeight;

	return {
		widthPx,
		heightPx,
		marginTopPx: Math.round(parseLengthToPx(layout?.marginTop, 96)),
		marginRightPx: Math.round(parseLengthToPx(layout?.marginRight, 96)),
		marginBottomPx: Math.round(parseLengthToPx(layout?.marginBottom, 96)),
		marginLeftPx: Math.round(parseLengthToPx(layout?.marginLeft, 96)),
		columnGapPx: Math.round(parseLengthToPx(layout?.columnGap, 24)),
		columns,
		orientation,
		paper,
		label: orientation === "landscape" ? `${label} · Landscape` : label,
	};
}

const FONT_STACK_MAP = Object.freeze({
	"computer-modern": '"Latin Modern Roman", "CMU Serif", "STIX Two Text", Georgia, serif',
	stix: '"STIX Two Text", "Times New Roman", Georgia, serif',
	"source-serif": '"Source Serif 4", Georgia, "Times New Roman", serif',
	"ibm-plex-sans": '"IBM Plex Sans", "Inter", system-ui, -apple-system, sans-serif',
	palatino: '"Palatino Linotype", "URW Palladio L", "Book Antiqua", Palatino, Georgia, serif',
	times: '"Times New Roman", "STIX Two Text", Times, serif',
	libertinus: '"Libertinus Serif", "Linux Libertine", Georgia, serif',
	charter: '"Charter", "Bitstream Charter", Georgia, serif',
});

function sanitizeFontStackName(name) {
	if (typeof name !== "string") return "";
	const cleaned = name.replace(/["';{}<>\\]/g, "").trim();
	return cleaned ? `"${cleaned}"` : "";
}

const FONT_PT_TO_PX = Object.freeze({ 9: 12.4, 10: 13.8, 11: 15, 12: 16.4 });
const HEADING_SCALE_MAP = Object.freeze({ compact: 0.92, standard: 1.0, editorial: 1.12 });
const HEADING_WEIGHT_MAP = Object.freeze({ regular: "400", semibold: "600", bold: "700" });

/**
 * Estimate average body characters per line (measure) from active page geometry and font size.
 * Uses an average serif/sans glyph advance of ~0.47 em (plus any explicit body tracking).
 */
export function computeMeasureEstimate(layout, typography) {
	const metrics = computePageMetrics(layout);
	const usablePx = Math.max(120, metrics.widthPx - metrics.marginLeftPx - metrics.marginRightPx);
	const colWidthPx =
		metrics.columns === 2 ? Math.max(80, (usablePx - metrics.columnGapPx) / 2) : usablePx;
	const ptSize = typography?.fontSize ?? 11;
	const fontPx = FONT_PT_TO_PX[ptSize] ?? Number(((ptSize * 96) / 72).toFixed(2));
	const trackingEm = Number.isFinite(typography?.letterSpacing) ? typography.letterSpacing : 0;
	const baseAdvance = typography?.font === "ibm-plex-sans" ? 0.5 : 0.465;
	const charPx = Math.max(3, fontPx * (baseAdvance + trackingEm));
	const charsPerLine = Math.max(15, Math.round(colWidthPx / charPx));
	const columnWidthPt = Math.round((colWidthPx * 72) / 96);

	let band = "optimal";
	let label = "Comfortable measure";
	if (metrics.columns === 2) {
		if (charsPerLine < 32) {
			band = "narrow";
			label = "Tight column measure";
		} else if (charsPerLine > 54) {
			band = "wide";
			label = "Wide column measure";
		}
	} else if (charsPerLine < 48) {
		band = "narrow";
		label = "Narrow measure";
	} else if (charsPerLine > 78) {
		band = "wide";
		label = "Wide measure";
	}

	return { charsPerLine, columnWidthPt, band, label };
}

/** Build deterministic --tex-* CSS custom properties for <article style="..."> and PreviewPane. */
export function buildOutputCssVars(config) {
	const metrics = computePageMetrics(config.layout);
	const ptSize = config.typography.fontSize ?? 11;
	const fontPx = FONT_PT_TO_PX[ptSize] ?? Number(((ptSize * 96) / 72).toFixed(2));
	const lineSpacing = Number.isFinite(config.layout.lineSpacing) ? config.layout.lineSpacing : 1.0;
	const cssLineHeight = Number((1.62 + (lineSpacing - 1.0) * 1.15).toFixed(2));
	const headingScale = HEADING_SCALE_MAP[config.typography.headingScale] ?? 1.0;
	const headingWeight = HEADING_WEIGHT_MAP[config.typography.headingWeight] ?? "700";
	const letterSpacing = Number.isFinite(config.typography.letterSpacing)
		? Number(config.typography.letterSpacing.toFixed(4))
		: 0;
	const headingTracking = Number.isFinite(config.typography.headingTracking)
		? Number(config.typography.headingTracking.toFixed(4))
		: -0.015;
	const mathScale = Number.isFinite(config.typography.mathScale)
		? Number(config.typography.mathScale.toFixed(2))
		: 1.03;

	const vars = {
		"--tex-page-width": `${metrics.widthPx}px`,
		"--tex-page-height": `${metrics.heightPx}px`,
		"--tex-margin-top": `${metrics.marginTopPx}px`,
		"--tex-margin-right": `${metrics.marginRightPx}px`,
		"--tex-margin-bottom": `${metrics.marginBottomPx}px`,
		"--tex-margin-left": `${metrics.marginLeftPx}px`,
		"--tex-column-gap": isValidCssLength(config.layout.columnGap)
			? config.layout.columnGap
			: "0.25in",
		"--tex-font-size": `${fontPx}px`,
		"--tex-line-height": `${Math.max(1.15, cssLineHeight)}`,
		"--tex-heading-scale": String(headingScale),
		"--tex-heading-weight": headingWeight,
		"--tex-heading-tracking": `${headingTracking}em`,
		"--tex-math-scale": `${mathScale}em`,
		"--tex-par-indent": isValidCssLength(config.layout.parIndent)
			? config.layout.parIndent
			: "1.5em",
		"--tex-par-skip": isValidCssLength(config.layout.parSkip) ? config.layout.parSkip : "0pt",
		"--tex-figure-max-width": isValidCssLength(config.floats.figureMaxWidth)
			? config.floats.figureMaxWidth
			: "100%",
		"--tex-table-row-stretch": String(
			Number.isFinite(config.tables.rowStretch) ? config.tables.rowStretch : 1.1,
		),
		"--tex-code-font-size": isValidCssLength(config.code.fontSize)
			? config.code.fontSize
			: "0.86em",
		"--tex-code-tab-size": String(config.code.tabSize ?? 4),
	};

	if (Math.abs(letterSpacing) > 0.0001) {
		vars["--tex-letter-spacing"] = `${letterSpacing}em`;
	}

	if (config.typography.font === "custom" && config.typography.customSerifFont) {
		const quoted = sanitizeFontStackName(config.typography.customSerifFont);
		if (quoted) vars["--tex-font-body"] = `${quoted}, Georgia, serif`;
	} else if (config.typography.font !== "auto" && FONT_STACK_MAP[config.typography.font]) {
		vars["--tex-font-body"] = FONT_STACK_MAP[config.typography.font];
	}

	if (config.typography.sansFont) {
		const quoted = sanitizeFontStackName(config.typography.sansFont);
		if (quoted) vars["--tex-font-sans"] = `${quoted}, system-ui, sans-serif`;
	}
	if (config.typography.monoFont) {
		const quoted = sanitizeFontStackName(config.typography.monoFont);
		if (quoted) vars["--tex-font-mono"] = `${quoted}, ui-monospace, monospace`;
	}

	if (config.typography.headingFont === "sans") {
		vars["--tex-font-heading"] =
			vars["--tex-font-sans"] ?? '"IBM Plex Sans", "Inter", system-ui, -apple-system, sans-serif';
	} else if (
		config.typography.headingFont &&
		config.typography.headingFont !== "match-body" &&
		FONT_STACK_MAP[config.typography.headingFont]
	) {
		vars["--tex-font-heading"] = FONT_STACK_MAP[config.typography.headingFont];
	}

	if (
		isValidColorValue(config.bibliography.linkColor) &&
		config.bibliography.linkColor !== "inherit"
	) {
		vars["--tex-link-color"] = config.bibliography.linkColor;
	}
	if (
		isValidColorValue(config.bibliography.citeColor) &&
		config.bibliography.citeColor !== "inherit"
	) {
		vars["--tex-cite-color"] = config.bibliography.citeColor;
	}
	if (
		isValidColorValue(config.bibliography.urlColor) &&
		config.bibliography.urlColor !== "inherit"
	) {
		vars["--tex-url-color"] = config.bibliography.urlColor;
	}

	return vars;
}

/** Build CSS class list for <article class="..."> from resolved output config + document class. */
export function buildOutputDocClasses(config, documentClassKind = "article") {
	const classes = [
		"tex-document",
		`tex-class-${documentClassKind}`,
		`tex-paper-${config.layout.paper === "letter" ? "letter" : config.layout.paper === "a4" ? "a4" : config.layout.paper}`,
	];

	if (config.layout.orientation === "landscape") {
		classes.push("tex-orient-landscape");
	}
	if (config.layout.columns === 2) {
		classes.push("tex-twocolumn");
	}
	if (config.layout.textAlign === "left") {
		classes.push("tex-align-left");
	}
	if (config.typography.font && config.typography.font !== "auto") {
		classes.push(`tex-font-${config.typography.font}`);
	}
	if (config.typography.fontSize) {
		classes.push(`tex-pt-${config.typography.fontSize}`);
	}
	if (!config.typography.hyphenation) {
		classes.push("tex-hyphens-off");
	}
	if (config.typography.numeralStyle === "oldstyle") {
		classes.push("tex-numerals-oldstyle");
	} else if (config.typography.numeralStyle === "tabular") {
		classes.push("tex-numerals-tabular");
	}
	if (config.typography.ligatures === "discretionary") {
		classes.push("tex-ligatures-discretionary");
	} else if (config.typography.ligatures === "none") {
		classes.push("tex-ligatures-none");
	}
	if (config.typography.opticalSizing === false) {
		classes.push("tex-optical-off");
	}
	if (config.typography.hangingPunctuation) {
		classes.push("tex-hanging-punct");
	}
	if (config.typography.indentFirst) {
		classes.push("tex-indent-first");
	}
	if (config.math.equationAlign === "left") {
		classes.push("tex-eq-left");
	}
	if (config.structure.lineNumbers) {
		classes.push("tex-review-lineno");
	}
	if (config.structure.anonymous) {
		classes.push("tex-anonymous");
	}
	if (config.structure.titleStyle && config.structure.titleStyle !== "centered") {
		classes.push(`tex-title-${config.structure.titleStyle}`);
	}
	if (config.structure.abstractStyle && config.structure.abstractStyle !== "boxed") {
		classes.push(`tex-abstract-${config.structure.abstractStyle}`);
	}
	if (config.tables.style && config.tables.style !== "booktabs") {
		classes.push(`tex-table-${config.tables.style}`);
	}
	if (config.tables.fontSize === "small") {
		classes.push("tex-table-sm");
	} else if (config.tables.fontSize === "footnotesize") {
		classes.push("tex-table-xs");
	}
	if (config.code.theme && config.code.theme !== "subtle") {
		classes.push(`tex-code-theme-${config.code.theme}`);
	}
	if (config.code.lineNumbers) {
		classes.push("tex-code-lineno");
	}
	if (config.code.wrapLines) {
		classes.push("tex-code-wrap");
	}
	if (config.floats.captionStyle && config.floats.captionStyle !== "bold-label") {
		classes.push(`tex-caption-${config.floats.captionStyle}`);
	}
	if (config.floats.captionAlign && config.floats.captionAlign !== "center") {
		classes.push(`tex-caption-align-${config.floats.captionAlign}`);
	}
	if (config.build.draftMode) {
		classes.push("tex-draft");
	}

	return classes;
}

/** Serialize a cssVars record into a safe inline HTML style attribute string. */
export function formatCssVarsStyleAttr(cssVars) {
	if (!isPlainObject(cssVars)) return "";
	return Object.entries(cssVars)
		.filter(([k, v]) => k.startsWith("--tex-") && typeof v === "string" && !v.includes(";"))
		.map(([k, v]) => `${k}:${v}`)
		.join(";");
}

/** Format a 1-based page number according to [structure].page_numbering. */
export function formatPageNumber(pageNum, style = "arabic") {
	if (style === "none" || !Number.isFinite(pageNum) || pageNum < 1) return "";
	const n = Math.floor(pageNum);
	if (style === "arabic") return String(n);
	if (style === "alph") {
		let num = n;
		let out = "";
		while (num > 0) {
			num--;
			out = String.fromCharCode(97 + (num % 26)) + out;
			num = Math.floor(num / 26);
		}
		return out;
	}
	if (style === "roman" || style === "Roman") {
		const table = [
			[1000, "M"],
			[900, "CM"],
			[500, "D"],
			[400, "CD"],
			[100, "C"],
			[90, "XC"],
			[50, "L"],
			[40, "XL"],
			[10, "X"],
			[9, "IX"],
			[5, "V"],
			[4, "IV"],
			[1, "I"],
		];
		let rem = n;
		let out = "";
		for (const [val, sym] of table) {
			while (rem >= val) {
				out += sym;
				rem -= val;
			}
		}
		return style === "roman" ? out.toLowerCase() : out;
	}
	return String(n);
}

/** Locate opentex.toml inside a Project's file list. */
export function findProjectConfigFile(project) {
	if (!project || !Array.isArray(project.files)) return undefined;
	return project.files.find(
		(f) => f && typeof f.path === "string" && f.path.toLowerCase() === "opentex.toml",
	);
}

function getValueAtPropPath(configObj, propPath) {
	const [sec, key] = propPath.split(".");
	if (!sec || !key) return undefined;
	return configObj?.[sec]?.[key];
}

function valuesEqual(a, b) {
	if (a === b) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((v, i) => v === b[i]);
	}
	return false;
}

/**
 * Resolve effective OutputConfig across all 7 precedence layers:
 * 1. DEFAULT_OUTPUT_CONFIG
 * 2. workspaceDefaults (legacy Partial<CompileConfig>)
 * 3. projectCompileConfig (legacy Partial<CompileConfig>)
 * 4. inlineMeta (inline TeX preamble / Markdown frontmatter)
 * 5. opentex.toml base (swapped with #4 if document.preamble_mode === "respect-inline")
 * 6. activeProfile (built-in or custom [profiles.<name>] with extends chain)
 * 7. runtimeOverrides (CLI flags / explicit overrides)
 */
export function resolveOutputConfig(input = {}) {
	const hasTomlFile = typeof input.tomlText === "string" || Boolean(input.parsedToml);
	const parsed =
		input.parsedToml ??
		(typeof input.tomlText === "string"
			? parseProjectConfigToml(input.tomlText)
			: {
					config: {},
					rawData: {},
					diagnostics: [],
					hasSyntaxErrors: false,
					locations: {},
				});

	const diagnostics = [...parsed.diagnostics];
	let tomlConfig = parsed.config;

	if (!input.trustLocalBuild && hasTomlFile) {
		const stripped = stripUntrustedOutputConfig(tomlConfig);
		tomlConfig = stripped.config;
		for (const strippedPath of stripped.strippedFields) {
			const loc = parsed.locations[strippedPath];
			diagnostics.push(
				makeDiag(
					"warning",
					"W_CONFIG_TRUST_STRIPPED",
					`'${strippedPath}' in opentex.toml is ignored in browser mode for security.`,
					loc,
					strippedPath,
					"Configure remote endpoints in Workspace Settings or run via local opentex CLI.",
				),
			);
		}
	}

	const config = cloneDefaultConfig();
	const provenance = {};

	// Initialize default provenance
	for (const sec of OUTPUT_CONFIG_SCHEMA) {
		if (sec.subPropKey) continue;
		for (const f of sec.fields) {
			provenance[`${sec.propKey}.${f.propKey}`] = {
				layer: "default",
				source: "default",
			};
		}
	}

	const tomlLineMap = {};
	for (const [k, loc] of Object.entries(parsed.locations ?? {})) {
		tomlLineMap[k] = loc.line;
	}

	// Layer 2: Workspace defaults
	if (input.workspaceDefaults) {
		applyLayer(
			config,
			convertCompileConfigToPartial(input.workspaceDefaults),
			provenance,
			"workspace",
			"workspace",
		);
	}

	// Layer 3: Legacy project compileConfig
	if (input.projectCompileConfig) {
		applyLayer(
			config,
			convertCompileConfigToPartial(input.projectCompileConfig),
			provenance,
			"compile-config",
			"project settings",
		);
	}

	const inlinePartial = input.inlineMeta?.partial ?? null;
	const inlineSources = input.inlineMeta?.sources ?? {};
	const inlineLineMap = {};
	for (const [propPath, info] of Object.entries(inlineSources)) {
		const meta = FIELD_BY_PROP_PATH.get(propPath);
		if (meta) {
			inlineLineMap[`${meta.section.section}.${meta.field.tomlKey}`] = info.line;
		}
	}

	const respectInline = tomlConfig.document?.preambleMode === "respect-inline";

	// Layers 4 & 5: inline TeX vs opentex.toml base
	if (respectInline) {
		if (hasTomlFile) {
			applyLayer(config, tomlConfig, provenance, "toml", "opentex.toml", tomlLineMap);
		}
		if (inlinePartial) {
			applyLayer(config, inlinePartial, provenance, "inline", "main.tex", inlineLineMap);
		}
	} else {
		if (inlinePartial) {
			applyLayer(config, inlinePartial, provenance, "inline", "main.tex", inlineLineMap);
		}
		if (hasTomlFile) {
			applyLayer(config, tomlConfig, provenance, "toml", "opentex.toml", tomlLineMap);
		}
	}

	// Layer 6: Active profile
	const customProfiles = tomlConfig.profiles ?? {};
	const customProfileNames = Object.keys(customProfiles);
	const availableProfiles = [
		...BUILT_IN_PROFILE_NAMES,
		...customProfileNames.filter((n) => !BUILT_IN_PROFILE_NAMES.includes(n)),
	];

	const requestedProfile = (
		input.activeProfile ||
		input.projectCompileConfig?.activeProfile ||
		"default"
	).trim();
	const activeProfile = requestedProfile || "default";

	if (activeProfile !== "default") {
		const chain = collectProfileChain(activeProfile, customProfiles);
		if (chain.length === 0) {
			diagnostics.push(
				makeDiag(
					"warning",
					"W_CONFIG_UNKNOWN_PROFILE",
					`Active profile '${activeProfile}' was not found; falling back to base config.`,
					undefined,
					"profiles",
					`Available profiles: ${availableProfiles.join(", ")}`,
				),
			);
		} else {
			for (const entry of chain) {
				applyLayer(config, entry.partial, provenance, "profile", entry.source);
			}
		}
	}

	// Layer 7: Runtime overrides (CLI flags, explicit overrides)
	if (input.runtimeOverrides) {
		applyLayer(config, input.runtimeOverrides, provenance, "override", "runtime");
	}

	// Detect inline vs config conflicts
	const conflicts = [];
	if (inlinePartial && hasTomlFile) {
		for (const [propPath, inlineInfo] of Object.entries(inlineSources)) {
			const meta = FIELD_BY_PROP_PATH.get(propPath);
			if (!meta) continue;
			const inlineVal = getValueAtPropPath(inlinePartial, propPath);
			if (inlineVal === undefined) continue;
			const effectiveVal = getValueAtPropPath(config, propPath);
			const effProv = provenance[propPath];
			if (!valuesEqual(inlineVal, effectiveVal)) {
				conflicts.push({
					field: propPath,
					tomlPath: `${meta.section.section}.${meta.field.tomlKey}`,
					inlineDirective: inlineInfo.directive,
					inlineValue: inlineVal,
					inlineFile: inlineInfo.file,
					inlineLine: inlineInfo.line,
					effectiveValue: effectiveVal,
					effectiveLayer: effProv?.layer ?? "toml",
					overriddenByConfig:
						effProv?.layer === "toml" ||
						effProv?.layer === "profile" ||
						effProv?.layer === "override",
				});
			}
		}
	}

	const documentClassKind = input.documentClassKind ?? mapRawClassToKind(config.document.class);
	const pageMetrics = computePageMetrics(config.layout);
	const cssVars = buildOutputCssVars(config);
	const docClasses = buildOutputDocClasses(config, documentClassKind);

	return {
		config,
		activeProfile,
		availableProfiles,
		customProfiles: customProfileNames,
		hasTomlFile,
		hasSyntaxErrors: parsed.hasSyntaxErrors,
		provenance,
		conflicts,
		diagnostics,
		cssVars,
		docClasses,
		pageMetrics,
	};
}

export function mapRawClassToKind(rawClass) {
	const c = String(rawClass || "article").toLowerCase();
	if (c.includes("beamer")) return "beamer";
	if (c.includes("book") || c.includes("memoir")) return "book";
	if (c.includes("report") || c.includes("thesis") || c.includes("scrreprt")) return "report";
	if (c.includes("letter")) return "letter";
	if (c.includes("cv") || c.includes("moderncv") || c.includes("resume")) return "cv";
	return "article";
}
