import {
	DEFAULT_OUTPUT_CONFIG,
	isValidColorValue,
	isValidCssLength,
	patchProjectConfigToml,
	serializeProjectConfigToml,
} from "./project-config-core.mjs";

export const PREAMBLE_SENTINEL_BEGIN_PREFIX = "% --- BEGIN opentex.toml";
export const PREAMBLE_SENTINEL_END = "% --- END opentex.toml ---";

const MAX_MACRO_BODY_CHARS = 256;

const DANGEROUS_TEX_PRIMITIVE_RE =
	/\\(?:write18|immediate|openout|openin|newwrite|newread|input|include|catcode|csname|endcsname|expandafter|directlua|luaexec|shellescape|pdfliteral|special|def|edef|gdef|xdef|let)\b/i;

function stripControlChars(str) {
	let out = "";
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i);
		if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
			out += str[i];
		}
	}
	return out;
}

/**
 * Validate a zero-argument LaTeX macro or operator definition for safe emission.
 * Accepts names with or without leading backslash (e.g. "R" or "\\R").
 */
export function isSafeLatexMacroDef(name, body) {
	if (typeof name !== "string" || typeof body !== "string") return false;
	const cleanName = name.startsWith("\\") ? name : `\\${name}`;
	if (!/^\\[A-Za-z]{1,32}$/.test(cleanName)) return false;
	if (!body || body.length > MAX_MACRO_BODY_CHARS) return false;
	if (stripControlChars(body) !== body) return false;
	if (DANGEROUS_TEX_PRIMITIVE_RE.test(body)) return false;
	let depth = 0;
	for (let i = 0; i < body.length; i++) {
		const ch = body[i];
		if (ch === "\\" && i + 1 < body.length) {
			i++;
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth < 0) return false;
		}
	}
	return depth === 0;
}

function escapePdfMeta(str) {
	return stripControlChars(String(str ?? ""))
		.replace(/[\r\n]+/g, " ")
		.replace(/[{}%#\\]/g, (m) => `\\${m}`)
		.trim();
}

function sanitizeTexText(str) {
	return stripControlChars(String(str ?? ""))
		.replace(/[\r\n]+/g, " ")
		.trim();
}

function stripLatexLineComment(line) {
	let out = "";
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === "\\" && i + 1 < line.length) {
			out += ch + line[i + 1];
			i++;
			continue;
		}
		if (ch === "%") break;
		out += ch;
	}
	return out;
}

function readBalancedBraces(text, startIdx) {
	if (text[startIdx] !== "{") return null;
	let depth = 0;
	for (let i = startIdx; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) {
				return { value: text.slice(startIdx + 1, i), end: i + 1 };
			}
		}
	}
	return null;
}

function normalizeInputLines(input, fallbackFile = "main.tex") {
	if (typeof input === "string") {
		return input
			.replace(/\r\n?/g, "\n")
			.split("\n")
			.map((text, idx) => ({
				file: fallbackFile,
				line: idx + 1,
				text,
			}));
	}
	if (Array.isArray(input)) {
		return input.map((item, idx) =>
			typeof item === "string"
				? { file: fallbackFile, line: idx + 1, text: item }
				: {
						file: item.file || fallbackFile,
						line: item.line || idx + 1,
						text: item.text ?? "",
					},
		);
	}
	return [];
}

const FONT_PACKAGE_MAP = Object.freeze({
	lmodern: "computer-modern",
	"cm-super": "computer-modern",
	stix: "stix",
	stix2: "stix",
	sourceserifpro: "source-serif",
	"plex-sans": "ibm-plex-sans",
	"plex-serif": "source-serif",
	ibmplex: "ibm-plex-sans",
	mathpazo: "palatino",
	newpxtext: "palatino",
	palatino: "palatino",
	times: "times",
	mathptmx: "times",
	newtxtext: "times",
	libertinus: "libertinus",
	libertine: "libertinus",
	charter: "charter",
	xcharter: "charter",
});

const BABEL_TO_LANG = Object.freeze({
	english: "en",
	american: "en-US",
	british: "en-GB",
	ukenglish: "en-GB",
	usenglish: "en-US",
	ngerman: "de",
	german: "de",
	french: "fr",
	spanish: "es",
	italian: "it",
	portuguese: "pt",
});

const LANG_TO_BABEL = Object.freeze({
	en: "english",
	"en-US": "american",
	"en-GB": "british",
	de: "ngerman",
	fr: "french",
	es: "spanish",
	it: "italian",
	pt: "portuguese",
});

const BIBSTYLE_MAP = Object.freeze({
	ieee: "ieee",
	ieeetran: "ieee",
	ieeetr: "ieee",
	apa: "apa",
	apalike: "apa",
	apacite: "apa",
	chicago: "chicago",
	chicagoa: "chicago",
	acm: "acm",
	"acm-reference-format": "acm",
	plain: "plain",
	plainnat: "plain",
	abbrv: "plain",
	abbrvnat: "plain",
	unsrt: "plain",
	unsrtnat: "plain",
});

function parseKeyValList(raw) {
	const entries = [];
	let current = "";
	let depth = 0;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === "{") depth++;
		else if (ch === "}") depth = Math.max(0, depth - 1);
		if (ch === "," && depth === 0) {
			if (current.trim()) entries.push(current.trim());
			current = "";
		} else {
			current += ch;
		}
	}
	if (current.trim()) entries.push(current.trim());

	return entries.map((entry) => {
		const eq = entry.indexOf("=");
		if (eq === -1) return { key: entry.trim(), value: "" };
		let val = entry.slice(eq + 1).trim();
		if (val.startsWith("{") && val.endsWith("}")) {
			val = val.slice(1, -1).trim();
		}
		return { key: entry.slice(0, eq).trim(), value: val };
	});
}

function setInlineField(partial, sources, section, prop, value, lineInfo, directive, rawValue) {
	if (!partial[section]) partial[section] = {};
	partial[section][prop] = value;
	sources[`${section}.${prop}`] = {
		file: lineInfo.file,
		line: lineInfo.line,
		directive,
		rawValue: String(rawValue),
	};
}

function parseGeometryOptions(rawOpts, partial, sources, lineInfo, directive) {
	const pairs = parseKeyValList(rawOpts);
	for (const { key, value } of pairs) {
		const k = key.toLowerCase();
		if (k === "a4paper")
			setInlineField(partial, sources, "layout", "paper", "a4", lineInfo, directive, k);
		else if (k === "letterpaper")
			setInlineField(partial, sources, "layout", "paper", "letter", lineInfo, directive, k);
		else if (k === "b5paper")
			setInlineField(partial, sources, "layout", "paper", "b5", lineInfo, directive, k);
		else if (k === "legalpaper")
			setInlineField(partial, sources, "layout", "paper", "legal", lineInfo, directive, k);
		else if (k === "executivepaper")
			setInlineField(partial, sources, "layout", "paper", "executive", lineInfo, directive, k);
		else if (k === "a5paper")
			setInlineField(partial, sources, "layout", "paper", "a5", lineInfo, directive, k);
		else if (k === "landscape")
			setInlineField(
				partial,
				sources,
				"layout",
				"orientation",
				"landscape",
				lineInfo,
				directive,
				k,
			);
		else if (k === "portrait")
			setInlineField(partial, sources, "layout", "orientation", "portrait", lineInfo, directive, k);
		else if (k === "paperwidth" && isValidCssLength(value)) {
			setInlineField(
				partial,
				sources,
				"layout",
				"paper",
				"custom",
				lineInfo,
				directive,
				`paperwidth=${value}`,
			);
			setInlineField(partial, sources, "layout", "paperWidth", value, lineInfo, directive, value);
		} else if (k === "paperheight" && isValidCssLength(value)) {
			setInlineField(
				partial,
				sources,
				"layout",
				"paper",
				"custom",
				lineInfo,
				directive,
				`paperheight=${value}`,
			);
			setInlineField(partial, sources, "layout", "paperHeight", value, lineInfo, directive, value);
		} else if (k === "margin" && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginTop", value, lineInfo, directive, value);
			setInlineField(partial, sources, "layout", "marginRight", value, lineInfo, directive, value);
			setInlineField(partial, sources, "layout", "marginBottom", value, lineInfo, directive, value);
			setInlineField(partial, sources, "layout", "marginLeft", value, lineInfo, directive, value);
		} else if (k === "hmargin" && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginLeft", value, lineInfo, directive, value);
			setInlineField(partial, sources, "layout", "marginRight", value, lineInfo, directive, value);
		} else if (k === "vmargin" && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginTop", value, lineInfo, directive, value);
			setInlineField(partial, sources, "layout", "marginBottom", value, lineInfo, directive, value);
		} else if ((k === "top" || k === "tmargin") && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginTop", value, lineInfo, directive, value);
		} else if ((k === "right" || k === "rmargin") && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginRight", value, lineInfo, directive, value);
		} else if ((k === "bottom" || k === "bmargin") && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginBottom", value, lineInfo, directive, value);
		} else if ((k === "left" || k === "lmargin") && isValidCssLength(value)) {
			setInlineField(partial, sources, "layout", "marginLeft", value, lineInfo, directive, value);
		}
	}
}

/**
 * Parse inline LaTeX preamble directives into a PartialOutputConfig + exact source locations.
 * Accepts either a raw LaTeX string or an array of { file, line, text } expanded lines.
 */
export function parseInlinePreambleConfig(input, fallbackFile = "main.tex") {
	const lines = normalizeInputLines(input, fallbackFile);
	const partial = {};
	const sources = {};
	let inSentinel = false;
	let inDocumentBody = false;

	for (const lineInfo of lines) {
		const rawTrimmed = lineInfo.text.trim();
		if (rawTrimmed.startsWith(PREAMBLE_SENTINEL_BEGIN_PREFIX)) {
			inSentinel = true;
			continue;
		}
		if (rawTrimmed === PREAMBLE_SENTINEL_END) {
			inSentinel = false;
			continue;
		}
		if (inSentinel) continue;

		const clean = stripLatexLineComment(lineInfo.text).trim();
		if (!clean) continue;

		if (/\\begin\s*\{\s*document\s*\}/.test(clean)) {
			inDocumentBody = true;
			continue;
		}

		// Commands valid anywhere (including body): \bibliographystyle, \bibliography, \pagestyle, \pagenumbering
		const bibStyleMatch = clean.match(/\\bibliographystyle\s*\{([^}]+)\}/);
		if (bibStyleMatch) {
			const mapped = BIBSTYLE_MAP[bibStyleMatch[1].trim().toLowerCase()];
			if (mapped) {
				setInlineField(
					partial,
					sources,
					"bibliography",
					"style",
					mapped,
					lineInfo,
					bibStyleMatch[0],
					bibStyleMatch[1].trim(),
				);
			}
		}

		const bibFilesMatch = clean.match(/\\(?:bibliography|addbibresource)\s*\{([^}]+)\}/);
		if (bibFilesMatch) {
			const files = bibFilesMatch[1]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
				.map((f) => (f.endsWith(".bib") ? f : `${f}.bib`));
			if (files.length > 0) {
				const existing = partial.bibliography?.files ?? [];
				const merged = [...new Set([...existing, ...files])];
				setInlineField(
					partial,
					sources,
					"bibliography",
					"files",
					merged,
					lineInfo,
					bibFilesMatch[0],
					files.join(","),
				);
			}
		}

		const pageStyleMatch = clean.match(/\\pagestyle\s*\{(plain|headings|fancy|empty)\}/);
		if (pageStyleMatch) {
			setInlineField(
				partial,
				sources,
				"structure",
				"pageStyle",
				pageStyleMatch[1],
				lineInfo,
				pageStyleMatch[0],
				pageStyleMatch[1],
			);
		}

		const pageNumMatch = clean.match(/\\pagenumbering\s*\{(arabic|roman|Roman|alph)\}/);
		if (pageNumMatch) {
			setInlineField(
				partial,
				sources,
				"structure",
				"pageNumbering",
				pageNumMatch[1],
				lineInfo,
				pageNumMatch[0],
				pageNumMatch[1],
			);
		}

		if (inDocumentBody) continue;

		// Preamble-only directives
		const docClassMatch = clean.match(/\\documentclass(?:\s*\[([^\]]*)\])?\s*\{([^}]+)\}/);
		if (docClassMatch) {
			const optsStr = docClassMatch[1] ?? "";
			const clsName = docClassMatch[2].trim();
			setInlineField(
				partial,
				sources,
				"document",
				"class",
				clsName,
				lineInfo,
				docClassMatch[0],
				clsName,
			);
			const extraOpts = [];
			for (const rawOpt of optsStr
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)) {
				const opt = rawOpt.toLowerCase();
				if (opt === "a4paper")
					setInlineField(
						partial,
						sources,
						"layout",
						"paper",
						"a4",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "letterpaper")
					setInlineField(
						partial,
						sources,
						"layout",
						"paper",
						"letter",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "b5paper")
					setInlineField(
						partial,
						sources,
						"layout",
						"paper",
						"b5",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "legalpaper")
					setInlineField(
						partial,
						sources,
						"layout",
						"paper",
						"legal",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "executivepaper")
					setInlineField(
						partial,
						sources,
						"layout",
						"paper",
						"executive",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "a5paper")
					setInlineField(
						partial,
						sources,
						"layout",
						"paper",
						"a5",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "landscape")
					setInlineField(
						partial,
						sources,
						"layout",
						"orientation",
						"landscape",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "twocolumn")
					setInlineField(
						partial,
						sources,
						"layout",
						"columns",
						2,
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "onecolumn")
					setInlineField(
						partial,
						sources,
						"layout",
						"columns",
						1,
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				else if (opt === "9pt" || opt === "10pt" || opt === "11pt" || opt === "12pt") {
					setInlineField(
						partial,
						sources,
						"typography",
						"fontSize",
						Number(opt.slice(0, -2)),
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				} else if (opt === "fleqn") {
					setInlineField(
						partial,
						sources,
						"math",
						"equationAlign",
						"left",
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				} else if (opt === "draft") {
					setInlineField(
						partial,
						sources,
						"build",
						"draftMode",
						true,
						lineInfo,
						docClassMatch[0],
						rawOpt,
					);
				} else {
					extraOpts.push(rawOpt);
				}
			}
			if (extraOpts.length > 0) {
				setInlineField(
					partial,
					sources,
					"document",
					"classOptions",
					extraOpts,
					lineInfo,
					docClassMatch[0],
					extraOpts.join(","),
				);
			}
		}

		// \usepackage[opts]{pkg1,pkg2}
		const pkgRe = /\\usepackage(?:\s*\[([^\]]*)\])?\s*\{([^}]+)\}/g;
		let pkgMatch = pkgRe.exec(clean);
		while (pkgMatch) {
			const optsStr = pkgMatch[1] ?? "";
			const pkgs = pkgMatch[2]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			for (const pkg of pkgs) {
				const lower = pkg.toLowerCase();
				if (lower === "geometry" && optsStr) {
					parseGeometryOptions(optsStr, partial, sources, lineInfo, pkgMatch[0]);
				} else if (FONT_PACKAGE_MAP[lower]) {
					setInlineField(
						partial,
						sources,
						"typography",
						"font",
						FONT_PACKAGE_MAP[lower],
						lineInfo,
						pkgMatch[0],
						pkg,
					);
				} else if (lower === "microtype") {
					setInlineField(
						partial,
						sources,
						"typography",
						"microtype",
						true,
						lineInfo,
						pkgMatch[0],
						pkg,
					);
					if (/expansion\s*=\s*false/i.test(optsStr)) {
						setInlineField(
							partial,
							sources,
							"typography",
							"microtypeExpansion",
							false,
							lineInfo,
							pkgMatch[0],
							optsStr,
						);
					}
				} else if (lower === "indentfirst") {
					setInlineField(
						partial,
						sources,
						"typography",
						"indentFirst",
						true,
						lineInfo,
						pkgMatch[0],
						pkg,
					);
				} else if (lower === "hyphenat" && optsStr.toLowerCase().includes("none")) {
					setInlineField(
						partial,
						sources,
						"typography",
						"hyphenation",
						false,
						lineInfo,
						pkgMatch[0],
						pkgMatch[0],
					);
				} else if (lower === "babel" && optsStr) {
					const langs = optsStr
						.split(",")
						.map((s) => s.trim().toLowerCase())
						.filter(Boolean);
					const primary = langs[langs.length - 1];
					if (primary && BABEL_TO_LANG[primary]) {
						setInlineField(
							partial,
							sources,
							"document",
							"language",
							BABEL_TO_LANG[primary],
							lineInfo,
							pkgMatch[0],
							primary,
						);
					}
				} else if (lower === "lineno") {
					setInlineField(
						partial,
						sources,
						"structure",
						"lineNumbers",
						true,
						lineInfo,
						pkgMatch[0],
						pkg,
					);
				} else if (lower === "natbib") {
					setInlineField(
						partial,
						sources,
						"bibliography",
						"engine",
						"natbib",
						lineInfo,
						pkgMatch[0],
						pkg,
					);
					const nOpts = optsStr
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean);
					if (nOpts.length > 0) {
						setInlineField(
							partial,
							sources,
							"bibliography",
							"natbibOptions",
							nOpts,
							lineInfo,
							pkgMatch[0],
							optsStr,
						);
					}
				} else if (lower === "biblatex") {
					setInlineField(
						partial,
						sources,
						"bibliography",
						"engine",
						"biblatex",
						lineInfo,
						pkgMatch[0],
						pkg,
					);
					for (const { key, value } of parseKeyValList(optsStr)) {
						if (key === "style") {
							const mapped = BIBSTYLE_MAP[value.toLowerCase()];
							if (mapped) {
								setInlineField(
									partial,
									sources,
									"bibliography",
									"style",
									mapped,
									lineInfo,
									pkgMatch[0],
									value,
								);
							}
						} else if (key === "sorting") {
							if (value === "none")
								setInlineField(
									partial,
									sources,
									"bibliography",
									"sortOrder",
									"appearance",
									lineInfo,
									pkgMatch[0],
									value,
								);
							else if (value === "nyt" || value === "nty")
								setInlineField(
									partial,
									sources,
									"bibliography",
									"sortOrder",
									"alphabetical",
									lineInfo,
									pkgMatch[0],
									value,
								);
						}
					}
				}
			}
			pkgMatch = pkgRe.exec(clean);
		}

		// \geometry{...}
		const geomMatch = clean.match(/\\geometry\s*\{([^}]+)\}/);
		if (geomMatch) {
			parseGeometryOptions(geomMatch[1], partial, sources, lineInfo, geomMatch[0]);
		}

		// fontspec commands
		const mainFontMatch = clean.match(/\\setmainfont(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/);
		if (mainFontMatch) {
			const name = mainFontMatch[1].trim();
			setInlineField(
				partial,
				sources,
				"typography",
				"font",
				"custom",
				lineInfo,
				mainFontMatch[0],
				name,
			);
			setInlineField(
				partial,
				sources,
				"typography",
				"customSerifFont",
				name,
				lineInfo,
				mainFontMatch[0],
				name,
			);
		}
		const sansFontMatch = clean.match(/\\setsansfont(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/);
		if (sansFontMatch) {
			setInlineField(
				partial,
				sources,
				"typography",
				"sansFont",
				sansFontMatch[1].trim(),
				lineInfo,
				sansFontMatch[0],
				sansFontMatch[1].trim(),
			);
		}
		const monoFontMatch = clean.match(/\\setmonofont(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/);
		if (monoFontMatch) {
			setInlineField(
				partial,
				sources,
				"typography",
				"monoFont",
				monoFontMatch[1].trim(),
				lineInfo,
				monoFontMatch[0],
				monoFontMatch[1].trim(),
			);
		}

		if (/\\frenchspacing\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"typography",
				"frenchSpacing",
				true,
				lineInfo,
				"\\frenchspacing",
				"true",
			);
		}
		if (/\\raggedright\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"layout",
				"textAlign",
				"left",
				lineInfo,
				"\\raggedright",
				"left",
			);
		}
		if (/\\linenumbers\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"structure",
				"lineNumbers",
				true,
				lineInfo,
				"\\linenumbers",
				"true",
			);
		}

		if (/\\frenchspacing\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"typography",
				"frenchSpacing",
				true,
				lineInfo,
				"\\frenchspacing",
				true,
			);
		}
		if (/\\DisableLigatures\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"typography",
				"ligatures",
				"none",
				lineInfo,
				"\\DisableLigatures",
				"none",
			);
		}

		// Line spacing
		const stretchMatch = clean.match(/\\(?:linespread|setstretch)\s*\{([0-9.]+)\}/);
		if (stretchMatch) {
			const num = Number(stretchMatch[1]);
			if (Number.isFinite(num) && num >= 0.8 && num <= 2.5) {
				setInlineField(
					partial,
					sources,
					"layout",
					"lineSpacing",
					num,
					lineInfo,
					stretchMatch[0],
					num,
				);
			}
		} else if (/\\onehalfspacing\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"layout",
				"lineSpacing",
				1.5,
				lineInfo,
				"\\onehalfspacing",
				1.5,
			);
		} else if (/\\doublespacing\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"layout",
				"lineSpacing",
				2.0,
				lineInfo,
				"\\doublespacing",
				2.0,
			);
		} else if (/\\singlespacing\b/.test(clean)) {
			setInlineField(
				partial,
				sources,
				"layout",
				"lineSpacing",
				1.0,
				lineInfo,
				"\\singlespacing",
				1.0,
			);
		}

		// \setlength{\parindent|\parskip|\columnsep}{len}
		const lenMatch = clean.match(/\\setlength\s*\{\\(parindent|parskip|columnsep)\}\s*\{([^}]+)\}/);
		if (lenMatch && isValidCssLength(lenMatch[2].trim())) {
			const targetProp =
				lenMatch[1] === "parindent"
					? "parIndent"
					: lenMatch[1] === "parskip"
						? "parSkip"
						: "columnGap";
			setInlineField(
				partial,
				sources,
				"layout",
				targetProp,
				lenMatch[2].trim(),
				lineInfo,
				lenMatch[0],
				lenMatch[2].trim(),
			);
		}

		// \setcounter{secnumdepth|tocdepth}{n}
		const counterMatch = clean.match(/\\setcounter\s*\{(secnumdepth|tocdepth)\}\s*\{(\d+)\}/);
		if (counterMatch) {
			const val = Number(counterMatch[2]);
			if (counterMatch[1] === "secnumdepth" && val >= 0 && val <= 5) {
				setInlineField(
					partial,
					sources,
					"structure",
					"secNumDepth",
					val,
					lineInfo,
					counterMatch[0],
					val,
				);
			} else if (counterMatch[1] === "tocdepth" && val >= 1 && val <= 4) {
				setInlineField(
					partial,
					sources,
					"structure",
					"tocDepth",
					val,
					lineInfo,
					counterMatch[0],
					val,
				);
			}
		}

		// \numberwithin{equation}{section|chapter}
		const numWithinMatch = clean.match(/\\numberwithin\s*\{equation\}\s*\{(section|chapter)\}/);
		if (numWithinMatch) {
			setInlineField(
				partial,
				sources,
				"math",
				"equationNumbering",
				numWithinMatch[1],
				lineInfo,
				numWithinMatch[0],
				numWithinMatch[1],
			);
		}

		const thmStyleMatch = clean.match(/\\theoremstyle\s*\{(plain|definition|remark)\}/);
		if (thmStyleMatch) {
			setInlineField(
				partial,
				sources,
				"math",
				"theoremStyle",
				thmStyleMatch[1],
				lineInfo,
				thmStyleMatch[0],
				thmStyleMatch[1],
			);
		}

		// \fancyhead / \fancyfoot
		const fancyMatch = clean.match(/\\fancy(head|foot)\s*\[([LCRlcr])\]\s*\{([^}]*)\}/);
		if (fancyMatch) {
			const band = fancyMatch[1] === "head" ? "header" : "footer";
			const pos = fancyMatch[2].toUpperCase();
			const prop = pos === "L" ? `${band}Left` : pos === "C" ? `${band}Center` : `${band}Right`;
			setInlineField(
				partial,
				sources,
				"structure",
				prop,
				fancyMatch[3].trim(),
				lineInfo,
				fancyMatch[0],
				fancyMatch[3].trim(),
			);
		}

		// \renewcommand{\arraystretch}{x}
		const arrayStretchMatch = clean.match(/\\renewcommand\s*\{\\arraystretch\}\s*\{([0-9.]+)\}/);
		if (arrayStretchMatch) {
			const val = Number(arrayStretchMatch[1]);
			if (Number.isFinite(val) && val >= 0.8 && val <= 2.5) {
				setInlineField(
					partial,
					sources,
					"tables",
					"rowStretch",
					val,
					lineInfo,
					arrayStretchMatch[0],
					val,
				);
			}
		}

		// \graphicspath{{figs/}{img/}}
		const gfxMatch = clean.match(/\\graphicspath\s*\{((?:\{[^}]+\}\s*)+)\}/);
		if (gfxMatch) {
			const paths = [...gfxMatch[1].matchAll(/\{([^}]+)\}/g)]
				.map((m) => m[1].trim())
				.filter(Boolean);
			if (paths.length > 0) {
				setInlineField(
					partial,
					sources,
					"floats",
					"graphicsPaths",
					paths,
					lineInfo,
					gfxMatch[0],
					paths.join(","),
				);
			}
		}

		// \captionsetup{...}
		const capMatch = clean.match(/\\captionsetup\s*\{([^}]+)\}/);
		if (capMatch) {
			for (const { key, value } of parseKeyValList(capMatch[1])) {
				const k = key.toLowerCase();
				const v = value.toLowerCase();
				if (k === "labelfont") {
					if (v === "bf")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionStyle",
							"bold-label",
							lineInfo,
							capMatch[0],
							v,
						);
					else if (v === "sc")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionStyle",
							"small-caps",
							lineInfo,
							capMatch[0],
							v,
						);
					else if (v === "it")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionStyle",
							"italic",
							lineInfo,
							capMatch[0],
							v,
						);
					else if (v === "rm" || v === "md")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionStyle",
							"standard",
							lineInfo,
							capMatch[0],
							v,
						);
				} else if (k === "labelsep") {
					if (["colon", "period", "quad", "newline"].includes(v)) {
						setInlineField(
							partial,
							sources,
							"floats",
							"captionSeparator",
							v,
							lineInfo,
							capMatch[0],
							v,
						);
					}
				} else if (k === "justification") {
					if (v === "centering")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionAlign",
							"center",
							lineInfo,
							capMatch[0],
							v,
						);
					else if (v === "raggedright")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionAlign",
							"left",
							lineInfo,
							capMatch[0],
							v,
						);
					else if (v === "justified")
						setInlineField(
							partial,
							sources,
							"floats",
							"captionAlign",
							"justify",
							lineInfo,
							capMatch[0],
							v,
						);
				}
			}
		}

		// \hypersetup{...}
		const hyperMatch = clean.match(/\\hypersetup\s*\{([^}]+)\}/);
		if (hyperMatch) {
			for (const { key, value } of parseKeyValList(hyperMatch[1])) {
				const k = key.toLowerCase();
				if (k === "linkcolor" && isValidColorValue(value)) {
					setInlineField(
						partial,
						sources,
						"bibliography",
						"linkColor",
						value,
						lineInfo,
						hyperMatch[0],
						value,
					);
				} else if (k === "citecolor" && isValidColorValue(value)) {
					setInlineField(
						partial,
						sources,
						"bibliography",
						"citeColor",
						value,
						lineInfo,
						hyperMatch[0],
						value,
					);
				} else if (k === "urlcolor" && isValidColorValue(value)) {
					setInlineField(
						partial,
						sources,
						"bibliography",
						"urlColor",
						value,
						lineInfo,
						hyperMatch[0],
						value,
					);
				} else if (k === "pdftitle" && value) {
					setInlineField(
						partial,
						sources,
						"metadata",
						"title",
						value,
						lineInfo,
						hyperMatch[0],
						value,
					);
				} else if (k === "pdfauthor" && value) {
					setInlineField(
						partial,
						sources,
						"metadata",
						"author",
						value,
						lineInfo,
						hyperMatch[0],
						value,
					);
				} else if (k === "pdfsubject" && value) {
					setInlineField(
						partial,
						sources,
						"metadata",
						"subject",
						value,
						lineInfo,
						hyperMatch[0],
						value,
					);
				} else if (k === "pdfkeywords" && value) {
					const kws = value
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean);
					setInlineField(
						partial,
						sources,
						"metadata",
						"keywords",
						kws,
						lineInfo,
						hyperMatch[0],
						value,
					);
				}
			}
		}

		// \lstset{...}
		const lstMatch = clean.match(/\\lstset\s*\{([^}]+)\}/);
		if (lstMatch) {
			for (const { key, value } of parseKeyValList(lstMatch[1])) {
				const k = key.toLowerCase();
				if (k === "numbers") {
					setInlineField(
						partial,
						sources,
						"code",
						"lineNumbers",
						value.toLowerCase() !== "none",
						lineInfo,
						lstMatch[0],
						value,
					);
				} else if (k === "tabsize") {
					const n = Number(value);
					if (Number.isInteger(n) && n >= 1 && n <= 8) {
						setInlineField(partial, sources, "code", "tabSize", n, lineInfo, lstMatch[0], n);
					}
				} else if (k === "breaklines") {
					setInlineField(
						partial,
						sources,
						"code",
						"wrapLines",
						value.toLowerCase() === "true",
						lineInfo,
						lstMatch[0],
						value,
					);
				}
			}
		}
	}

	return { partial, sources };
}

function unwrapConfig(resolvedOrConfig) {
	if (
		resolvedOrConfig &&
		typeof resolvedOrConfig === "object" &&
		"config" in resolvedOrConfig &&
		resolvedOrConfig.config
	) {
		return {
			config: resolvedOrConfig.config,
			activeProfile: resolvedOrConfig.activeProfile || "default",
		};
	}
	return {
		config: resolvedOrConfig ?? DEFAULT_OUTPUT_CONFIG,
		activeProfile: "default",
	};
}

function formatHeaderFooterLatex(template, config, docTitle) {
	if (!template) return "";
	const shortTitle = config.metadata.shortTitle || config.metadata.title || docTitle || "";
	const fullTitle = config.metadata.title || docTitle || "";
	return sanitizeTexText(template)
		.replace(/\{shortTitle\}/g, escapePdfMeta(shortTitle))
		.replace(/\{title\}/g, escapePdfMeta(fullTitle))
		.replace(/\{section\}/g, "\\leftmark")
		.replace(/\{page\}/g, "\\thepage")
		.replace(/\{pages\}/g, "\\pageref{LastPage}");
}

function hexToLatexUpper(hex) {
	const clean = hex.replace(/^#/, "");
	if (clean.length === 3) {
		return (clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]).toUpperCase();
	}
	return clean.toUpperCase();
}

function parsePackageSpec(spec) {
	const trimmed = String(spec || "").trim();
	if (!trimmed) return null;
	const optMatch = trimmed.match(/^\[([^\]]*)\]\{?([A-Za-z0-9_-]+)\}?$/);
	if (optMatch) {
		return { name: optMatch[2], options: optMatch[1].trim() };
	}
	const plainMatch = trimmed.match(/^\{?([A-Za-z0-9_-]+)\}?$/);
	if (plainMatch) {
		return { name: plainMatch[1], options: "" };
	}
	return null;
}

const FONT_TO_PDFLATEX = Object.freeze({
	"computer-modern": ["\\usepackage{lmodern}"],
	stix: ["\\usepackage{stix2}"],
	"source-serif": ["\\usepackage{sourceserifpro}"],
	"ibm-plex-sans": ["\\usepackage[sfdefault]{plex-sans}"],
	palatino: ["\\usepackage{mathpazo}"],
	times: ["\\usepackage{newtxtext,newtxmath}"],
	libertinus: ["\\usepackage{libertinus}"],
	charter: ["\\usepackage{XCharter}"],
});

const FONT_TO_FONTSPEC = Object.freeze({
	"computer-modern": "Latin Modern Roman",
	stix: "STIX Two Text",
	"source-serif": "Source Serif 4",
	"ibm-plex-sans": "IBM Plex Sans",
	palatino: "TeX Gyre Pagella",
	times: "TeX Gyre Termes",
	libertinus: "Libertinus Serif",
	charter: "XCharter",
});

/**
 * Emit a minimal, portable, idiomatic LaTeX preamble from a ResolvedOutputConfig or OutputConfig.
 */
export function emitLatexPreamble(resolvedOrConfig, options = {}) {
	const { config, activeProfile } = unwrapConfig(resolvedOrConfig);
	const includeDocumentClass = options.includeDocumentClass !== false;
	const includeSentinel = options.includeSentinel === true;
	const flavor = options.texFlavor || config.build.texFlavor || "pdflatex";
	const isUnicodeEngine = flavor === "xelatex" || flavor === "lualatex";
	const emittedPackages = new Set(
		(options.existingPackages ?? []).map((p) => String(p).toLowerCase()),
	);
	const lines = [];

	const addPkg = (name, pkgOpts = "") => {
		const lower = name.toLowerCase();
		if (emittedPackages.has(lower)) return;
		emittedPackages.add(lower);
		lines.push(pkgOpts ? `\\usepackage[${pkgOpts}]{${name}}` : `\\usepackage{${name}}`);
	};

	// 1. \documentclass
	if (includeDocumentClass) {
		const clsOpts = [];
		const pushOpt = (opt) => {
			if (opt && !clsOpts.includes(opt)) clsOpts.push(opt);
		};
		if (config.typography.fontSize) pushOpt(`${config.typography.fontSize}pt`);
		if (config.layout.columns === 2) pushOpt("twocolumn");
		if (config.layout.orientation === "landscape") pushOpt("landscape");
		if (config.math.equationAlign === "left") pushOpt("fleqn");
		if (config.build.draftMode) pushOpt("draft");
		for (const extra of config.document.classOptions ?? []) {
			pushOpt(sanitizeTexText(extra));
		}
		const optStr = clsOpts.length > 0 ? `[${clsOpts.join(",")}]` : "";
		lines.push(`\\documentclass${optStr}{${config.document.class || "article"}}`);
	}

	if (includeSentinel) {
		lines.push(`${PREAMBLE_SENTINEL_BEGIN_PREFIX} (profile: ${activeProfile}) ---`);
	}

	// 2. Encoding & Typography
	const letterSpacing = Number.isFinite(config.typography.letterSpacing)
		? config.typography.letterSpacing
		: 0;
	const hasCustomTracking = Math.abs(letterSpacing) > 0.0001;
	const numeralStyle = config.typography.numeralStyle ?? "lining";
	const ligatures = config.typography.ligatures ?? "standard";

	if (isUnicodeEngine) {
		addPkg("fontspec");
		const fontspecOpts = [];
		if (numeralStyle === "oldstyle") fontspecOpts.push("Numbers=OldStyle");
		else if (numeralStyle === "tabular") fontspecOpts.push("Numbers=Monospaced");
		if (ligatures === "discretionary") fontspecOpts.push("Ligatures={TeX,Rare}");
		else if (ligatures === "none") fontspecOpts.push("Ligatures=NoCommon");
		if (hasCustomTracking) {
			fontspecOpts.push(`LetterSpace=${Number((letterSpacing * 100).toFixed(2))}`);
		}
		const fsOptStr = fontspecOpts.length > 0 ? `[${fontspecOpts.join(",")}]` : "";
		if (config.typography.font === "custom" && config.typography.customSerifFont) {
			lines.push(`\\setmainfont${fsOptStr}{${escapePdfMeta(config.typography.customSerifFont)}}`);
		} else if (config.typography.font !== "auto" && FONT_TO_FONTSPEC[config.typography.font]) {
			lines.push(`\\setmainfont${fsOptStr}{${FONT_TO_FONTSPEC[config.typography.font]}}`);
		}
		if (config.typography.sansFont) {
			lines.push(`\\setsansfont{${escapePdfMeta(config.typography.sansFont)}}`);
		}
		if (config.typography.monoFont) {
			lines.push(`\\setmonofont{${escapePdfMeta(config.typography.monoFont)}}`);
		}
	} else {
		addPkg("inputenc", "utf8");
		addPkg("fontenc", "T1");
		if (config.typography.font !== "auto" && FONT_TO_PDFLATEX[config.typography.font]) {
			for (const fontLine of FONT_TO_PDFLATEX[config.typography.font]) {
				lines.push(fontLine);
			}
		}
	}

	if (config.document.language && config.document.language !== "en") {
		const babelLang = LANG_TO_BABEL[config.document.language] ?? config.document.language;
		addPkg("babel", babelLang);
	}
	const expansionEnabled = config.typography.microtypeExpansion !== false;
	if (
		config.typography.microtype ||
		(!isUnicodeEngine && (hasCustomTracking || ligatures === "none"))
	) {
		const microOpts = [];
		if (!config.typography.microtype) {
			microOpts.push("protrusion=false", "expansion=false");
		} else if (!expansionEnabled) {
			microOpts.push("protrusion=true", "expansion=false");
		}
		if (!isUnicodeEngine && hasCustomTracking) {
			microOpts.push("tracking=true");
		}
		addPkg("microtype", microOpts.join(","));
		if (!isUnicodeEngine && hasCustomTracking) {
			const trackingUnits = Math.round(letterSpacing * 1000);
			lines.push(`\\SetTracking{encoding=*}{${trackingUnits}}`);
		}
		if (!isUnicodeEngine && ligatures === "none") {
			lines.push("\\DisableLigatures{encoding = *, family = *}");
		}
	}
	if (!config.typography.hyphenation) {
		addPkg("hyphenat", "none");
	}
	if (config.typography.frenchSpacing) {
		lines.push("\\frenchspacing");
	}
	if (config.typography.indentFirst) {
		addPkg("indentfirst");
	}
	const headingCommands = [];
	if (config.typography.headingFont === "sans") {
		headingCommands.push("\\sffamily");
	}
	if (config.typography.headingWeight === "regular") {
		headingCommands.push("\\mdseries");
	}
	if (headingCommands.length > 0) {
		addPkg("sectsty");
		lines.push(`\\allsectionsfont{${headingCommands.join("")}}`);
	}

	// 3. Geometry & Layout
	const geomOpts = [];
	if (config.layout.paper === "custom") {
		if (isValidCssLength(config.layout.paperWidth)) {
			geomOpts.push(`paperwidth=${config.layout.paperWidth}`);
		}
		if (isValidCssLength(config.layout.paperHeight)) {
			geomOpts.push(`paperheight=${config.layout.paperHeight}`);
		}
	} else {
		geomOpts.push(`${config.layout.paper}paper`);
	}
	if (config.layout.orientation === "landscape") geomOpts.push("landscape");
	if (isValidCssLength(config.layout.marginTop)) geomOpts.push(`top=${config.layout.marginTop}`);
	if (isValidCssLength(config.layout.marginRight))
		geomOpts.push(`right=${config.layout.marginRight}`);
	if (isValidCssLength(config.layout.marginBottom))
		geomOpts.push(`bottom=${config.layout.marginBottom}`);
	if (isValidCssLength(config.layout.marginLeft)) geomOpts.push(`left=${config.layout.marginLeft}`);
	addPkg("geometry", geomOpts.join(","));

	if (config.layout.lineSpacing && Math.abs(config.layout.lineSpacing - 1.0) > 0.001) {
		addPkg("setspace");
		if (Math.abs(config.layout.lineSpacing - 1.5) < 0.001) {
			lines.push("\\onehalfspacing");
		} else if (Math.abs(config.layout.lineSpacing - 2.0) < 0.001) {
			lines.push("\\doublespacing");
		} else {
			lines.push(`\\setstretch{${config.layout.lineSpacing}}`);
		}
	}
	if (
		config.layout.parIndent &&
		config.layout.parIndent !== DEFAULT_OUTPUT_CONFIG.layout.parIndent
	) {
		lines.push(`\\setlength{\\parindent}{${config.layout.parIndent}}`);
	}
	if (config.layout.parSkip && config.layout.parSkip !== "0pt" && config.layout.parSkip !== "0px") {
		lines.push(`\\setlength{\\parskip}{${config.layout.parSkip}}`);
	}
	if (config.layout.columns === 2 && isValidCssLength(config.layout.columnGap)) {
		lines.push(`\\setlength{\\columnsep}{${config.layout.columnGap}}`);
	}
	if (config.layout.textAlign === "left") {
		lines.push("\\raggedright");
	}

	// 4. Math & Macros
	addPkg("amsmath");
	addPkg("amssymb");
	addPkg("amsthm");
	if (config.math.equationNumbering === "section" || config.math.equationNumbering === "chapter") {
		lines.push(`\\numberwithin{equation}{${config.math.equationNumbering}}`);
	}
	if (config.math.theoremStyle && config.math.theoremStyle !== "plain") {
		lines.push(`\\theoremstyle{${config.math.theoremStyle}}`);
	}
	for (const [macroName, macroBody] of Object.entries(config.math.macros ?? {})) {
		if (!isSafeLatexMacroDef(macroName, macroBody)) continue;
		const cmd = macroName.startsWith("\\") ? macroName : `\\${macroName}`;
		lines.push(`\\newcommand{${cmd}}{${macroBody}}`);
	}
	for (const [opName, opBody] of Object.entries(config.math.operators ?? {})) {
		if (!isSafeLatexMacroDef(opName, opBody)) continue;
		const cmd = opName.startsWith("\\") ? opName : `\\${opName}`;
		lines.push(`\\DeclareMathOperator{${cmd}}{${opBody}}`);
	}

	// 5. Structure, Headers/Footers & Review Line Numbers
	if (config.structure.secNumDepth !== DEFAULT_OUTPUT_CONFIG.structure.secNumDepth) {
		lines.push(`\\setcounter{secnumdepth}{${config.structure.secNumDepth}}`);
	}
	if (config.structure.tocDepth !== DEFAULT_OUTPUT_CONFIG.structure.tocDepth) {
		lines.push(`\\setcounter{tocdepth}{${config.structure.tocDepth}}`);
	}
	if (
		config.structure.pageNumbering &&
		config.structure.pageNumbering !== "arabic" &&
		config.structure.pageNumbering !== "none"
	) {
		lines.push(`\\pagenumbering{${config.structure.pageNumbering}}`);
	}
	if (config.structure.pageStyle === "fancy") {
		addPkg("fancyhdr");
		const usesLastPage = [
			config.structure.headerLeft,
			config.structure.headerCenter,
			config.structure.headerRight,
			config.structure.footerLeft,
			config.structure.footerCenter,
			config.structure.footerRight,
		].some((t) => typeof t === "string" && t.includes("{pages}"));
		if (usesLastPage) addPkg("lastpage");
		lines.push("\\pagestyle{fancy}");
		lines.push("\\fancyhf{}");
		const docTitle = options.documentTitle || "";
		const hl = formatHeaderFooterLatex(config.structure.headerLeft, config, docTitle);
		const hc = formatHeaderFooterLatex(config.structure.headerCenter, config, docTitle);
		const hr = formatHeaderFooterLatex(config.structure.headerRight, config, docTitle);
		const fl = formatHeaderFooterLatex(config.structure.footerLeft, config, docTitle);
		const fc = formatHeaderFooterLatex(config.structure.footerCenter, config, docTitle);
		const fr = formatHeaderFooterLatex(config.structure.footerRight, config, docTitle);
		if (hl) lines.push(`\\fancyhead[L]{${hl}}`);
		if (hc) lines.push(`\\fancyhead[C]{${hc}}`);
		if (hr) lines.push(`\\fancyhead[R]{${hr}}`);
		if (fl) lines.push(`\\fancyfoot[L]{${fl}}`);
		if (fc) lines.push(`\\fancyfoot[C]{${fc}}`);
		if (fr) lines.push(`\\fancyfoot[R]{${fr}}`);
		lines.push(`\\renewcommand{\\headrulewidth}{${config.structure.headerRule ? "0.4pt" : "0pt"}}`);
		lines.push(`\\renewcommand{\\footrulewidth}{${config.structure.footerRule ? "0.4pt" : "0pt"}}`);
	} else if (config.structure.pageStyle && config.structure.pageStyle !== "plain") {
		lines.push(`\\pagestyle{${config.structure.pageStyle}}`);
	} else if (config.structure.pageNumbering === "none") {
		lines.push("\\pagestyle{empty}");
	}
	if (config.structure.lineNumbers) {
		addPkg("lineno");
		lines.push("\\linenumbers");
	}

	// 6. Graphics, Tables, Floats & Code
	addPkg("graphicx");
	if (config.floats.graphicsPaths.length > 0) {
		const normalizedPaths = config.floats.graphicsPaths
			.map((p) => sanitizeTexText(p).replace(/^\/+/, "").replace(/\/?$/, "/"))
			.filter(Boolean);
		if (normalizedPaths.length > 0) {
			lines.push(`\\graphicspath{${normalizedPaths.map((p) => `{${p}}`).join("")}}`);
		}
	}
	if (config.tables.style === "booktabs") {
		addPkg("booktabs");
	}
	if (
		Number.isFinite(config.tables.rowStretch) &&
		Math.abs(config.tables.rowStretch - 1.0) > 0.001
	) {
		lines.push(`\\renewcommand{\\arraystretch}{${config.tables.rowStretch}}`);
	}
	if (config.floats.placement.includes("H")) {
		addPkg("float");
	}
	const captionOpts = [];
	if (config.floats.captionStyle === "bold-label") captionOpts.push("labelfont=bf");
	else if (config.floats.captionStyle === "small-caps") captionOpts.push("labelfont=sc");
	else if (config.floats.captionStyle === "italic") captionOpts.push("labelfont=it");
	if (config.floats.captionSeparator !== "colon") {
		captionOpts.push(`labelsep=${config.floats.captionSeparator}`);
	}
	if (config.floats.captionAlign === "left")
		captionOpts.push("justification=raggedright,singlelinecheck=false");
	else if (config.floats.captionAlign === "justify") captionOpts.push("justification=justified");
	if (captionOpts.length > 0) {
		addPkg("caption");
		lines.push(`\\captionsetup{${captionOpts.join(",")}}`);
	}

	if (config.code.lineNumbers || config.code.tabSize !== 4 || !config.code.wrapLines) {
		addPkg("listings");
		const lstOpts = [
			`tabsize=${config.code.tabSize}`,
			`breaklines=${config.code.wrapLines ? "true" : "false"}`,
		];
		if (config.code.lineNumbers) lstOpts.push("numbers=left");
		lines.push(`\\lstset{${lstOpts.join(", ")}}`);
	}

	// 7. Bibliography
	if (config.bibliography.engine === "natbib") {
		addPkg("natbib", (config.bibliography.natbibOptions ?? []).join(","));
	} else if (config.bibliography.engine === "biblatex") {
		const blOpts = [
			`style=${config.bibliography.style === "ieee" ? "ieee" : config.bibliography.style === "apa" ? "apa" : config.bibliography.style === "chicago" ? "authoryear" : "numeric"}`,
		];
		if (config.bibliography.sortOrder === "appearance") blOpts.push("sorting=none");
		else if (config.bibliography.sortOrder === "alphabetical") blOpts.push("sorting=nyt");
		if (config.bibliography.backref) blOpts.push("backref=true");
		addPkg("biblatex", blOpts.join(","));
		for (const bibFile of config.bibliography.files ?? []) {
			const safeBib = sanitizeTexText(bibFile);
			if (safeBib) lines.push(`\\addbibresource{${safeBib}}`);
		}
	}
	if (config.bibliography.heading && config.bibliography.heading !== "References") {
		lines.push(`\\renewcommand{\\refname}{${escapePdfMeta(config.bibliography.heading)}}`);
	}

	// 8. Extra user packages from [latex].packages
	for (const rawPkg of config.latex.packages ?? []) {
		const spec = parsePackageSpec(rawPkg);
		if (!spec) continue;
		if (spec.name.toLowerCase() === "hyperref") continue; // hyperref always emitted last
		addPkg(spec.name, spec.options);
	}

	// 9. xcolor + hyperref (always loaded last)
	const linkHex =
		config.bibliography.linkColor !== "inherit" && isValidColorValue(config.bibliography.linkColor)
			? config.bibliography.linkColor
			: "";
	const citeHex =
		config.bibliography.citeColor !== "inherit" && isValidColorValue(config.bibliography.citeColor)
			? config.bibliography.citeColor
			: "";
	const urlHex =
		config.bibliography.urlColor !== "inherit" && isValidColorValue(config.bibliography.urlColor)
			? config.bibliography.urlColor
			: "";

	if (linkHex || citeHex || urlHex) {
		addPkg("xcolor");
		if (linkHex) lines.push(`\\definecolor{otLinkColor}{HTML}{${hexToLatexUpper(linkHex)}}`);
		if (citeHex) lines.push(`\\definecolor{otCiteColor}{HTML}{${hexToLatexUpper(citeHex)}}`);
		if (urlHex) lines.push(`\\definecolor{otUrlColor}{HTML}{${hexToLatexUpper(urlHex)}}`);
	}

	const hyperOpts = [];
	if (linkHex || citeHex || urlHex) {
		hyperOpts.push("colorlinks=true");
		if (linkHex) hyperOpts.push("linkcolor=otLinkColor");
		if (citeHex) hyperOpts.push("citecolor=otCiteColor");
		if (urlHex) hyperOpts.push("urlcolor=otUrlColor");
	} else {
		hyperOpts.push("hidelinks");
	}
	if (config.bibliography.backref && config.bibliography.engine !== "biblatex") {
		hyperOpts.push("backref=page");
	}
	const metaTitle = config.metadata.title || options.documentTitle || "";
	const metaAuthor = config.structure.anonymous
		? "Anonymous"
		: config.metadata.author || options.documentAuthor || "";
	if (metaTitle) hyperOpts.push(`pdftitle={${escapePdfMeta(metaTitle)}}`);
	if (metaAuthor) hyperOpts.push(`pdfauthor={${escapePdfMeta(metaAuthor)}}`);
	if (config.metadata.subject)
		hyperOpts.push(`pdfsubject={${escapePdfMeta(config.metadata.subject)}}`);
	if (config.metadata.keywords.length > 0) {
		hyperOpts.push(`pdfkeywords={${config.metadata.keywords.map(escapePdfMeta).join(", ")}}`);
	}
	if (config.metadata.creator)
		hyperOpts.push(`pdfcreator={${escapePdfMeta(config.metadata.creator)}}`);

	addPkg("hyperref");
	lines.push(`\\hypersetup{${hyperOpts.join(", ")}}`);

	// 10. Raw [latex].preamble escape hatch
	if (typeof config.latex.preamble === "string" && config.latex.preamble.trim()) {
		lines.push(config.latex.preamble.trimEnd());
	}

	if (includeSentinel) {
		lines.push(PREAMBLE_SENTINEL_END);
	}

	return lines.join("\n");
}

/** Alias matching UX/inspector terminology. */
export const generateEffectivePreamble = emitLatexPreamble;

const SUPERSEDED_PREAMBLE_LINE_RE =
	/^\\(?:(?:usepackage(?:\s*\[[^\]]*\])?\s*\{(?:geometry|inputenc|fontenc|fontspec|lmodern|cm-super|stix2?|sourceserifpro|plex-sans|plex-serif|ibmplex|mathpazo|newpxtext|palatino|times|mathptmx|newtxtext|newtxmath|libertinus|libertine|charter|XCharter|microtype|babel|setspace|lineno|fancyhdr|lastpage|amsmath|amssymb|amsthm|graphicx|booktabs|caption|float|listings|natbib|biblatex|xcolor|hyperref|hyphenat)\}|numberwithin\s*\{equation\}|setcounter\s*\{(?:secnumdepth|tocdepth)\}|setlength\s*\{\\(?:parindent|parskip|columnsep)\}|renewcommand\s*\{\\(?:arraystretch|headrulewidth|footrulewidth|refname)\}|definecolor\s*\{ot(?:Link|Cite|Url)Color\})|(?:geometry|setmainfont|setsansfont|setmonofont|linespread|setstretch|onehalfspacing|doublespacing|singlespacing|frenchspacing|raggedright|linenumbers|pagestyle|pagenumbering|fancyhf|fancyhead|fancyfoot|hypersetup|captionsetup|graphicspath|lstset|theoremstyle)\b)/;

function stripExistingSentinelBlock(source) {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const out = [];
	let skipping = false;
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith(PREAMBLE_SENTINEL_BEGIN_PREFIX)) {
			skipping = true;
			continue;
		}
		if (skipping) {
			if (trimmed === PREAMBLE_SENTINEL_END) skipping = false;
			continue;
		}
		out.push(line);
	}
	return out.join("\n");
}

function anonymizeTexBody(source) {
	let out = source;
	out = out.replace(/\\author\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, "\\author{Anonymous Author(s)}");
	out = out.replace(
		/\\institute\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g,
		"\\institute{Anonymous Institution}",
	);
	out = out.replace(/\\thanks\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, "");
	return out;
}

/**
 * Eject a resolved opentex.toml config into a standalone portable main.tex with idempotent sentinel markers.
 */
export function ejectConfigToInlineLatex(mainTex, resolvedOrConfig, options = {}) {
	const { config } = unwrapConfig(resolvedOrConfig);
	const cleaned = stripExistingSentinelBlock(String(mainTex ?? ""));
	const beginDocMatch = cleaned.match(/\\begin\s*\{\s*document\s*\}/);

	// Preamble-less main.tex -> wrap cleanly
	if (!beginDocMatch) {
		const fullPreamble = emitLatexPreamble(resolvedOrConfig, {
			...options,
			includeDocumentClass: true,
			includeSentinel: true,
		});
		const body = config.structure.anonymous ? anonymizeTexBody(cleaned.trim()) : cleaned.trim();
		const tocLine = config.structure.toc ? "\\tableofcontents\n\n" : "";
		return `${fullPreamble}\n\n\\begin{document}\n${tocLine}${body}\n\\end{document}\n`;
	}

	const beginIdx = beginDocMatch.index;
	const rawPreamble = cleaned.slice(0, beginIdx);
	let rawBody = cleaned.slice(beginIdx);

	const preambleLines = rawPreamble.split("\n");
	const overrideInline = config.document.preambleMode !== "respect-inline";
	const keptLines = [];
	let hadDocClass = false;

	for (const line of preambleLines) {
		const noComment = stripLatexLineComment(line).trim();
		if (/^\\documentclass\b/.test(noComment)) {
			hadDocClass = true;
			if (!overrideInline) {
				keptLines.push(line);
			}
			continue;
		}
		if (overrideInline && noComment && SUPERSEDED_PREAMBLE_LINE_RE.test(noComment)) {
			continue;
		}
		keptLines.push(line);
	}

	const emitted = emitLatexPreamble(resolvedOrConfig, {
		...options,
		includeDocumentClass: overrideInline || !hadDocClass,
		includeSentinel: true,
	});

	const trimmedKept = keptLines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	if (config.structure.anonymous) {
		rawBody = anonymizeTexBody(rawBody);
	}

	const finalKept = config.structure.anonymous ? anonymizeTexBody(trimmedKept) : trimmedKept;
	const combinedPreamble = finalKept ? `${emitted}\n\n${finalKept}` : emitted;

	return `${combinedPreamble}\n\n${rawBody.trimStart()}`;
}

/**
 * Generate arXiv 00README.XXX content when XeLaTeX/LuaLaTeX or custom root file is configured.
 * Returns null if standard pdflatex + default root requires no 00README.XXX.
 */
export function buildArxivReadme(resolvedOrConfig, rootFile = "main.tex") {
	const { config } = unwrapConfig(resolvedOrConfig);
	if (!config.arxiv.emitReadme) return null;
	const lines = [];
	const normalizedRoot = String(rootFile || "main.tex").replace(/^\/+/, "");
	const flavor = config.build.texFlavor || "pdflatex";

	if (flavor === "xelatex" || flavor === "lualatex") {
		lines.push(`${normalizedRoot} ${flavor}`);
	} else if (normalizedRoot !== "main.tex") {
		lines.push(`${normalizedRoot} toplevelfile`);
	}

	return lines.length > 0 ? `${lines.join("\n")}\n` : null;
}

/**
 * Compose a portable cloned Project ready for Remote TeX, local TeX Live CLI, or arXiv packaging.
 */
export function composePortableLatexProject(project, resolvedOrConfig, options = {}) {
	const { config } = unwrapConfig(resolvedOrConfig);
	const rootFile = options.rootFile || project.rootFile || "main.tex";
	const effectivePreamble = emitLatexPreamble(resolvedOrConfig, {
		...options,
		includeDocumentClass: true,
		includeSentinel: false,
	});

	let rootTex = "";
	const clonedFiles = (project.files ?? []).map((file) => {
		if (file.path !== rootFile) {
			return { ...file };
		}
		rootTex = ejectConfigToInlineLatex(file.content, resolvedOrConfig, options);
		return { ...file, content: rootTex };
	});

	const readmeContent = options.includeReadme ? buildArxivReadme(resolvedOrConfig, rootFile) : null;
	if (readmeContent && !clonedFiles.some((f) => f.path.toLowerCase() === "00readme.xxx")) {
		clonedFiles.push({
			path: "00README.XXX",
			kind: "text",
			content: readmeContent,
			updatedAt: Date.now(),
		});
	}

	return {
		project: {
			...project,
			files: clonedFiles,
		},
		rootTex,
		effectivePreamble,
		readmeContent,
	};
}

/**
 * Losslessly extract inline LaTeX preamble directives from main.tex into opentex.toml + cleaned main.tex.
 * Preserves \title, \subtitle, \author, \institute, \date, and document body untouched.
 * Unknown packages move into [latex].packages; unknown preamble TeX moves into [latex].preamble.
 */
export function extractInlinePreambleToConfig(mainTex, existingToml = "") {
	const source = stripExistingSentinelBlock(String(mainTex ?? ""));
	const beginMatch = source.match(/\\begin\s*\{\s*document\s*\}/);
	const parsed = parseInlinePreambleConfig(source, "main.tex");
	const config = JSON.parse(JSON.stringify(parsed.partial));

	const preservedPackages = [];
	const preservedRawLines = [];
	const keptMainLines = [];

	if (!beginMatch) {
		const toml = existingToml.trim()
			? patchProjectConfigToml(existingToml, config)
			: serializeProjectConfigToml(config);
		return {
			toml,
			cleanedTex: source,
			config,
			extractedKeys: Object.keys(parsed.sources),
			preservedPackages,
			preservedRawLines,
		};
	}

	const preamblePart = source.slice(0, beginMatch.index);
	const bodyPart = source.slice(beginMatch.index);
	const preambleLines = preamblePart.split("\n");

	const KNOWN_MANAGED_PKGS = new Set([
		"geometry",
		"inputenc",
		"fontenc",
		"fontspec",
		"lmodern",
		"cm-super",
		"stix",
		"stix2",
		"sourceserifpro",
		"plex-sans",
		"plex-serif",
		"ibmplex",
		"mathpazo",
		"newpxtext",
		"palatino",
		"times",
		"mathptmx",
		"newtxtext",
		"newtxmath",
		"libertinus",
		"libertine",
		"charter",
		"xcharter",
		"microtype",
		"babel",
		"setspace",
		"lineno",
		"fancyhdr",
		"lastpage",
		"amsmath",
		"amssymb",
		"amsthm",
		"graphicx",
		"booktabs",
		"caption",
		"float",
		"listings",
		"natbib",
		"biblatex",
		"xcolor",
		"hyperref",
		"hyphenat",
	]);

	for (const line of preambleLines) {
		const clean = stripLatexLineComment(line).trim();
		if (!clean) continue;

		// Keep document identity metadata in main.tex
		if (/^\\(?:title|subtitle|author|institute|date|affil|email|thanks)\b/.test(clean)) {
			keptMainLines.push(line);
			continue;
		}

		// \documentclass already extracted
		if (/^\\documentclass\b/.test(clean)) {
			continue;
		}

		// Zero-argument \newcommand{\R}{\mathbb{R}} -> [math.macros]
		const cmdMatch = clean.match(/^\\(?:newcommand|providecommand)\*?\s*\{\\([A-Za-z]{1,32})\}\s*/);
		if (cmdMatch && !clean.slice(cmdMatch[0].length).startsWith("[")) {
			const brace = readBalancedBraces(clean, cmdMatch[0].length);
			if (brace && isSafeLatexMacroDef(cmdMatch[1], brace.value)) {
				if (!config.math) config.math = {};
				if (!config.math.macros) config.math.macros = {};
				config.math.macros[cmdMatch[1]] = brace.value;
				continue;
			}
		}

		// \DeclareMathOperator{\argmax}{arg\,max} -> [math.operators]
		const opMatch = clean.match(/^\\DeclareMathOperator\*?\s*\{\\([A-Za-z]{1,32})\}\s*/);
		if (opMatch) {
			const brace = readBalancedBraces(clean, opMatch[0].length);
			if (brace && isSafeLatexMacroDef(opMatch[1], brace.value)) {
				if (!config.math) config.math = {};
				if (!config.math.operators) config.math.operators = {};
				config.math.operators[opMatch[1]] = brace.value;
				continue;
			}
		}

		// \usepackage[opts]{pkgs}
		const pkgMatch = clean.match(/^\\usepackage(?:\s*\[([^\]]*)\])?\s*\{([^}]+)\}$/);
		if (pkgMatch) {
			const opts = (pkgMatch[1] ?? "").trim();
			const pkgs = pkgMatch[2]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			for (const pkg of pkgs) {
				if (!KNOWN_MANAGED_PKGS.has(pkg.toLowerCase())) {
					const entry = opts ? `[${opts}]${pkg}` : pkg;
					if (!preservedPackages.includes(entry)) preservedPackages.push(entry);
				}
			}
			continue;
		}

		// Already extracted standard directive
		if (SUPERSEDED_PREAMBLE_LINE_RE.test(clean)) {
			continue;
		}

		// Unknown raw TeX preamble line -> preserve losslessly in [latex].preamble
		preservedRawLines.push(line);
	}

	if (preservedPackages.length > 0) {
		if (!config.latex) config.latex = {};
		config.latex.packages = preservedPackages;
	}
	if (preservedRawLines.length > 0) {
		if (!config.latex) config.latex = {};
		config.latex.preamble = preservedRawLines.join("\n");
	}

	const toml = existingToml.trim()
		? patchProjectConfigToml(existingToml, config)
		: serializeProjectConfigToml(config);

	const headerNote = "% Output layout & packages configured in opentex.toml";
	const keptSection = keptMainLines.length > 0 ? `\n${keptMainLines.join("\n")}\n` : "\n";
	const cleanedTex = `${headerNote}${keptSection}\n${bodyPart.trimStart()}`;

	const extractedKeys = [
		...Object.keys(parsed.sources),
		...(config.math?.macros ? Object.keys(config.math.macros).map((k) => `math.macros.${k}`) : []),
		...(config.math?.operators
			? Object.keys(config.math.operators).map((k) => `math.operators.${k}`)
			: []),
		...(preservedPackages.length > 0 ? ["latex.packages"] : []),
		...(preservedRawLines.length > 0 ? ["latex.preamble"] : []),
	];

	return {
		toml,
		cleanedTex,
		config,
		extractedKeys,
		preservedPackages,
		preservedRawLines,
	};
}
