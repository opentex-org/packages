import {
	type BibEntry,
	formatBibliographyItem,
	formatInlineCitation,
	parseBibTeX,
} from "@opentex/bibtex";
import {
	type OutputConfig,
	type ResolvedOutputConfig,
	emitLatexPreamble,
	findProjectConfigFile,
	formatCssVarsStyleAttr,
	mapRawClassToKind,
	parseProjectConfigToml,
	resolveOutputConfig,
} from "@opentex/config";
import { renderTikzPictureSvg } from "@opentex/tikz";
import katex from "katex";
import {
	bibtexCache,
	hashDataFiles,
	hashMacros,
	hashString,
	katexCache,
	lintCache,
	outputConfigCache,
	tikzCache,
} from "./cache.js";
import {
	mergeCompileConfig,
	sanitizeImageDataUrl,
	stripUntrustedRemoteConfig,
} from "./compile-config.js";
import { runExtensionLintRules } from "./extension-lint.js";
import { lintTexFile } from "./linter.js";
import { compileMarkdownProject } from "./markdown.js";
import {
	type SourceLine,
	preprocessProject,
	resolveProjectFile,
	stripLineComment,
} from "./preprocess.js";
import {
	type CompileConfig,
	type CompileResult,
	type Diagnostic,
	type DocumentFontFamily,
	type DocumentMetadata,
	type LabelEntry,
	type LabelKind,
	type OutlineItem,
	type Project,
	type ProjectFile,
	normalizePath,
} from "./types.js";

const MAX_RENDER_DEPTH = 32;
const MAX_COMPILED_HTML_CHARS = 4 * 1024 * 1024;
const MAX_MACRO_BODY_CHARS = 4_096;
const MAX_BODY_MACROS = 256;
const TEX_CMD_STICKY_RE = /[A-Za-z]+\*?/y;

interface CompileContext {
	project: Project;
	config: CompileConfig;
	outputConfig: OutputConfig;
	resolvedOutput: ResolvedOutputConfig;
	metadata: DocumentMetadata;
	assetMap?: Map<string, string>;
	macroHash: string;
	dataHash: string;
	cacheHits: number;
	cacheMisses: number;
	macroDepth: number;
	macroExpansions: number;
	macroOutputChars: number;
	macroLimitWarned: boolean;
	blockDepth: number;
	inlineDepth: number;
	depthLimitWarned: boolean;
	hasTocSlot: boolean;
	hasBibSlot: boolean;
	outputLimitWarned: boolean;
	subequation: { parent: number; sub: number } | null;
	diagnostics: Diagnostic[];
	outline: OutlineItem[];
	labels: Map<string, LabelEntry>;
	bibByKey: Map<string, BibEntry>;
	citedOrder: string[];
	citeSlots: Array<{ cmd: string; keys: string[]; note: string }>;
	refSlots: Array<{ kind: "ref" | "eqref" | "autoref"; key: string }>;
	footnotes: Array<{ num: number; html: string }>;
	counters: {
		chapter: number;
		section: number;
		subsection: number;
		subsubsection: number;
		equation: number;
		equationTotal: number;
		figure: number;
		table: number;
		theorem: number;
		theoremByEnv: Record<string, number>;
		frame: number;
		diag: number;
		extEnvs: Record<string, number>;
	};
	inAppendix: boolean;
	lastAnchor: { kind: LabelKind; number: string; title?: string };
	refUsages: Array<{ key: string; kind: "ref" | "eqref" | "autoref"; file: string; line: number }>;
	citeUsages: Array<{ key: string; file: string; line: number }>;
	currentFile: string;
	currentLine: number;
	logs: string[];
}

function escapeHtml(input: string): string {
	return input
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function sanitizeUrl(raw: string): string {
	const trimmed = raw.trim();
	if (/^(https?:\/\/|mailto:|#)/i.test(trimmed)) {
		return escapeHtml(trimmed);
	}
	return "#";
}

function sourceAttrs(file: string, line: number): string {
	return `data-source-file="${escapeHtml(file)}" data-source-line="${line}"`;
}

function roundMs(value: number): number {
	return Math.max(0, Math.round(value * 100) / 100);
}

function renderKatex(tex: string, displayMode: boolean, ctx: CompileContext): string {
	const cleaned = tex.trim();
	if (!cleaned) return "";
	const cacheKey = `${displayMode ? 1 : 0}:${ctx.macroHash}:${cleaned}`;
	const cached = katexCache.get(cacheKey);
	if (cached !== undefined) {
		ctx.cacheHits++;
		return cached;
	}
	ctx.cacheMisses++;
	try {
		const rendered = katex.renderToString(cleaned, {
			displayMode,
			throwOnError: false,
			strict: false,
			trust: false,
			macros: { ...ctx.metadata.macros },
		});
		katexCache.set(cacheKey, rendered);
		return rendered;
	} catch (err) {
		const msg = err instanceof Error ? err.message : "Math rendering error";
		pushDiag(
			ctx,
			"warning",
			"W_MATH_RENDER",
			ctx.currentFile,
			ctx.currentLine,
			msg,
			"Check for a missing closing brace '}', misspelled math command, or unmatched delimiter inside this equation.",
		);
		return `<span class="tex-math-error">${escapeHtml(cleaned)}</span>`;
	}
}

function pushDiag(
	ctx: CompileContext,
	severity: Diagnostic["severity"],
	code: string,
	file: string,
	line: number,
	message: string,
	hint?: string,
) {
	ctx.diagnostics.push({
		id: `cmp-${++ctx.counters.diag}`,
		severity,
		code,
		file,
		line,
		column: 1,
		message,
		hint,
	});
}

function registerLabel(
	ctx: CompileContext,
	key: string,
	kind?: LabelKind,
	number?: string,
	title?: string,
) {
	const k = key.trim();
	if (!k) return;
	if (ctx.labels.has(k)) {
		const prev = ctx.labels.get(k)!;
		pushDiag(
			ctx,
			"warning",
			"W_DUPLICATE_LABEL",
			ctx.currentFile,
			ctx.currentLine,
			`Duplicate label "${k}" (already defined in ${prev.file}:${prev.line}).`,
			"Rename one of the labels so cross-references remain unambiguous.",
		);
		return;
	}
	ctx.labels.set(k, {
		key: k,
		kind: kind ?? ctx.lastAnchor.kind,
		number: number ?? ctx.lastAnchor.number,
		title: title ?? ctx.lastAnchor.title,
		file: ctx.currentFile,
		line: ctx.currentLine,
	});
}

function formatSectionLetter(num: number): string {
	return String.fromCharCode(64 + Math.max(1, Math.min(26, num)));
}

interface DelimCacheEntry {
	text: string;
	openCh: string;
	matches: Int32Array;
}

const delimMatchCache: DelimCacheEntry[] = [];

function buildDelimMatchTable(text: string, openCh: string, closeCh: string): Int32Array {
	const matches = new Int32Array(text.length);
	matches.fill(-1);
	const stack: number[] = [];
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === openCh) {
			stack.push(i);
		} else if (ch === closeCh && stack.length > 0) {
			const openIdx = stack.pop()!;
			matches[openIdx] = i;
		}
	}
	return matches;
}

/**
 * Finds the matching closing delimiter (`}` or `]`) starting from the index of
 * the opening delimiter, respecting backslash escapes and nested pairs.
 * Caches a linear match table on the first unmatched miss to guarantee O(n) worst-case time.
 */
function findMatchingDelim(text: string, openIdx: number, openCh: string, closeCh: string): number {
	for (let c = 0; c < delimMatchCache.length; c++) {
		const entry = delimMatchCache[c]!;
		if (entry.text === text && entry.openCh === openCh) {
			return entry.matches[openIdx] ?? -1;
		}
	}

	let depth = 0;
	for (let i = openIdx; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === openCh) depth++;
		else if (ch === closeCh) {
			depth--;
			if (depth === 0) return i;
		}
	}

	if (text.length >= 128) {
		const matches = buildDelimMatchTable(text, openCh, closeCh);
		if (delimMatchCache.length >= 4) delimMatchCache.shift();
		delimMatchCache.push({ text, openCh, matches });
	}
	return -1;
}

function readBracedArg(text: string, pos: number): [string, number] | null {
	let i = pos;
	while (i < text.length && /\s/.test(text[i]!)) i++;
	if (text[i] !== "{") return null;
	const end = findMatchingDelim(text, i, "{", "}");
	if (end === -1) return null;
	return [text.slice(i + 1, end), end + 1];
}

function readOptionalArg(text: string, pos: number): [string, number] | null {
	let i = pos;
	while (i < text.length && /\s/.test(text[i]!)) i++;
	if (text[i] !== "[") return null;
	const end = findMatchingDelim(text, i, "[", "]");
	if (end === -1) return null;
	return [text.slice(i + 1, end), end + 1];
}

function formatToday(): string {
	return new Date().toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});
}

const ACCENTS: Record<string, Record<string, string>> = {
	"'": { a: "á", e: "é", i: "í", o: "ó", u: "ú", y: "ý", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú" },
	"`": { a: "à", e: "è", i: "ì", o: "ò", u: "ù", A: "À", E: "È", I: "Ì", O: "Ò", U: "Ù" },
	'"': { a: "ä", e: "ë", i: "ï", o: "ö", u: "ü", y: "ÿ", A: "Ä", E: "Ë", I: "Ï", O: "Ö", U: "Ü" },
	"^": { a: "â", e: "ê", i: "î", o: "ô", u: "û", A: "Â", E: "Ê", I: "Î", O: "Ô", U: "Û" },
	"~": { a: "ã", n: "ñ", o: "õ", A: "Ã", N: "Ñ", O: "Õ" },
	c: { c: "ç", C: "Ç", s: "ş", S: "Ş" },
	v: { c: "č", s: "š", z: "ž", C: "Č", S: "Š", Z: "Ž" },
	"=": { a: "ā", e: "ē", i: "ī", o: "ō", u: "ū" },
};

const COLOR_MAP: Record<string, string> = {
	red: "#b91c1c",
	blue: "#1d4ed8",
	green: "#15803d",
	teal: "#0f766e",
	cyan: "#0e7490",
	purple: "#7e22ce",
	violet: "#6d28d9",
	magenta: "#a21caf",
	orange: "#c2410c",
	gray: "#4b5563",
	grey: "#4b5563",
	darkgray: "#374151",
	black: "#111827",
	white: "#ffffff",
	navy: "#1e3a8a",
	accent: "#1d4ed8",
	muted: "#64748b",
};

function resolveColor(name: string): string {
	const cleaned = name.trim().toLowerCase();
	if (Object.hasOwn(COLOR_MAP, cleaned)) return COLOR_MAP[cleaned]!;
	if (/^#[0-9a-f]{3,6}$/i.test(cleaned)) return cleaned;
	return "#1d4ed8";
}

function warnRecursionLimit(ctx: CompileContext): void {
	if (ctx.depthLimitWarned) return;
	ctx.depthLimitWarned = true;
	pushDiag(
		ctx,
		"warning",
		"W_RECURSION_LIMIT",
		ctx.currentFile,
		ctx.currentLine,
		`Maximum nesting depth (${MAX_RENDER_DEPTH}) exceeded; deeper content rendered as plain text.`,
		"Reduce deeply nested environments or braced groups.",
	);
}

function renderInline(input: string, ctx: CompileContext): string {
	if (ctx.inlineDepth >= MAX_RENDER_DEPTH) {
		warnRecursionLimit(ctx);
		return escapeHtml(input);
	}

	ctx.inlineDepth++;
	try {
		let out = "";
		let i = 0;
		const len = input.length;
		let noMoreDoubleDollar = false;
		let noMoreSingleDollar = false;
		let noMoreDisplayBracket = false;
		let noMoreInlineParen = false;

		while (i < len) {
			const ch = input[i]!;

			// Display math $$ ... $$
			if (!noMoreDoubleDollar && ch === "$" && input[i + 1] === "$") {
				const end = input.indexOf("$$", i + 2);
				if (end !== -1) {
					const math = input.slice(i + 2, end);
					ctx.counters.equationTotal++;
					out += `<div class="tex-display-math">${renderKatex(math, true, ctx)}</div>`;
					i = end + 2;
					continue;
				}
				noMoreDoubleDollar = true;
			}

			// Inline math $ ... $
			if (!noMoreSingleDollar && ch === "$") {
				let j = i + 1;
				while (j < len) {
					if (input[j] === "\\") {
						j += 2;
						continue;
					}
					if (input[j] === "$") break;
					j++;
				}
				if (j < len && input[j] === "$") {
					const math = input.slice(i + 1, j);
					out += renderKatex(math, false, ctx);
					i = j + 1;
					continue;
				}
				noMoreSingleDollar = true;
			}

			// Backslash commands
			if (ch === "\\") {
				const next = input[i + 1];
				if (next === undefined) {
					i++;
					continue;
				}

				// \[ ... \] display math
				if (!noMoreDisplayBracket && next === "[") {
					const end = input.indexOf("\\]", i + 2);
					if (end !== -1) {
						const math = input.slice(i + 2, end);
						ctx.counters.equationTotal++;
						out += `<div class="tex-display-math">${renderKatex(math, true, ctx)}</div>`;
						i = end + 2;
						continue;
					}
					noMoreDisplayBracket = true;
				}

				// \( ... \) inline math
				if (!noMoreInlineParen && next === "(") {
					const end = input.indexOf("\\)", i + 2);
					if (end !== -1) {
						const math = input.slice(i + 2, end);
						out += renderKatex(math, false, ctx);
						i = end + 2;
						continue;
					}
					noMoreInlineParen = true;
				}

				// Line break \\ with optional [spacing]
				if (next === "\\") {
					i += 2;
					const opt = readOptionalArg(input, i);
					if (opt) i = opt[1];
					out += "<br />";
					continue;
				}

				// Escaped punctuation & thin spaces
				if ("%&$#_{}".includes(next)) {
					out += escapeHtml(next);
					i += 2;
					continue;
				}
				if (next === "," || next === ";" || next === ":" || next === " ") {
					out += next === "," ? "&#8201;" : "&nbsp;";
					i += 2;
					continue;
				}
				if (next === "!") {
					i += 2;
					continue;
				}
				if (next === "-") {
					// Optional hyphenation hint \-
					i += 2;
					continue;
				}

				// Diacritic accents: \'e, \"o, \c{c}, etc.
				if ("'`\"^~".includes(next)) {
					const table = Object.hasOwn(ACCENTS, next) ? ACCENTS[next] : undefined;
					const braceArg = readBracedArg(input, i + 2);
					if (braceArg && table) {
						const target = braceArg[0].trim();
						const mapped = Object.hasOwn(table, target) ? table[target]! : target;
						out += escapeHtml(mapped);
						i = braceArg[1];
						continue;
					}
					const charAfter = input[i + 2];
					if (charAfter && table && Object.hasOwn(table, charAfter)) {
						out += table[charAfter]!;
						i += 3;
						continue;
					}
				}

				// Control word \command (sticky regex avoids O(n) slicing per backslash)
				TEX_CMD_STICKY_RE.lastIndex = i + 1;
				const cmdMatch = TEX_CMD_STICKY_RE.exec(input);
				if (cmdMatch) {
					const cmd = cmdMatch[0]!;
					i += 1 + cmd.length;

					// \verb|...|
					if (cmd === "verb" || cmd === "verb*") {
						const delim = input[i];
						if (delim) {
							const end = input.indexOf(delim, i + 1);
							if (end !== -1) {
								out += `<code class="tex-inline-code">${escapeHtml(input.slice(i + 1, end))}</code>`;
								i = end + 1;
								continue;
							}
						}
						continue;
					}

					const handled = renderInlineCommand(cmd, input, i, ctx);
					if (handled !== null) {
						out += handled[0];
						i = handled[1];
						continue;
					}

					// Unknown command: if followed by {arg}, render inner text cleanly rather than dropping content
					const fallbackArg = readBracedArg(input, i);
					if (fallbackArg) {
						out += renderInline(fallbackArg[0], ctx);
						i = fallbackArg[1];
					}
					continue;
				}

				i += 2;
				continue;
			}

			// Braced groups { ... } (supports legacy font switches like {\bf text}, {\color{blue} text})
			if (ch === "{") {
				const end = findMatchingDelim(input, i, "{", "}");
				if (end !== -1) {
					const inner = input.slice(i + 1, end);
					out += renderScopedGroup(inner, ctx);
					i = end + 1;
					continue;
				}
			}

			// Non-breaking space ~
			if (ch === "~") {
				out += "&nbsp;";
				i++;
				continue;
			}

			// TeX ligatures and smart quotes
			if (input.startsWith("---", i)) {
				out += "&mdash;";
				i += 3;
				continue;
			}
			if (input.startsWith("--", i)) {
				out += "&ndash;";
				i += 2;
				continue;
			}
			if (input.startsWith("``", i)) {
				out += "&ldquo;";
				i += 2;
				continue;
			}
			if (input.startsWith("''", i)) {
				out += "&rdquo;";
				i += 2;
				continue;
			}

			out += escapeHtml(ch);
			i++;
		}

		return out;
	} finally {
		ctx.inlineDepth--;
	}
}

function renderScopedGroup(inner: string, ctx: CompileContext): string {
	const trimmed = inner.trimStart();
	const switchMatch = trimmed.match(
		/^\\(bf|bfseries|it|itshape|em|tt|ttfamily|sc|scshape|sf|sffamily|rm|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b\s*/,
	);
	if (switchMatch) {
		const sw = switchMatch[1]!;
		const rest = trimmed.slice(switchMatch[0].length);
		const content = renderInline(rest, ctx);
		switch (sw) {
			case "bf":
			case "bfseries":
				return `<strong>${content}</strong>`;
			case "it":
			case "itshape":
			case "em":
				return `<em>${content}</em>`;
			case "tt":
			case "ttfamily":
				return `<code class="tex-inline-code">${content}</code>`;
			case "sc":
			case "scshape":
				return `<span class="tex-sc">${content}</span>`;
			case "sf":
			case "sffamily":
				return `<span class="tex-sf">${content}</span>`;
			default:
				return `<span class="tex-size-${sw.toLowerCase()}">${content}</span>`;
		}
	}

	const colorMatch = trimmed.match(/^\\color\{([^}]+)\}\s*/);
	if (colorMatch) {
		const color = resolveColor(colorMatch[1]!);
		const rest = trimmed.slice(colorMatch[0].length);
		return `<span style="color:${color}">${renderInline(rest, ctx)}</span>`;
	}

	return renderInline(inner, ctx);
}

function renderInlineCommand(
	cmd: string,
	input: string,
	pos: number,
	ctx: CompileContext,
): [string, number] | null {
	switch (cmd) {
		case "textbf":
		case "mathbf": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<strong>${renderInline(arg[0], ctx)}</strong>`, arg[1]] : ["", pos];
		}
		case "textit":
		case "emph":
		case "textsl": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<em>${renderInline(arg[0], ctx)}</em>`, arg[1]] : ["", pos];
		}
		case "underline": {
			const arg = readBracedArg(input, pos);
			return arg
				? [`<span class="tex-underline">${renderInline(arg[0], ctx)}</span>`, arg[1]]
				: ["", pos];
		}
		case "sout": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<del>${renderInline(arg[0], ctx)}</del>`, arg[1]] : ["", pos];
		}
		case "texttt": {
			const arg = readBracedArg(input, pos);
			return arg
				? [`<code class="tex-inline-code">${renderInline(arg[0], ctx)}</code>`, arg[1]]
				: ["", pos];
		}
		case "textsc": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<span class="tex-sc">${renderInline(arg[0], ctx)}</span>`, arg[1]] : ["", pos];
		}
		case "textsf": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<span class="tex-sf">${renderInline(arg[0], ctx)}</span>`, arg[1]] : ["", pos];
		}
		case "textrm":
		case "text":
		case "mbox":
		case "hbox": {
			const arg = readBracedArg(input, pos);
			return arg ? [renderInline(arg[0], ctx), arg[1]] : ["", pos];
		}
		case "textsuperscript": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<sup>${renderInline(arg[0], ctx)}</sup>`, arg[1]] : ["", pos];
		}
		case "textsubscript": {
			const arg = readBracedArg(input, pos);
			return arg ? [`<sub>${renderInline(arg[0], ctx)}</sub>`, arg[1]] : ["", pos];
		}
		case "alert": {
			const arg = readBracedArg(input, pos);
			return arg
				? [`<span class="tex-alert">${renderInline(arg[0], ctx)}</span>`, arg[1]]
				: ["", pos];
		}
		case "structure": {
			const arg = readBracedArg(input, pos);
			return arg
				? [`<span class="tex-structure">${renderInline(arg[0], ctx)}</span>`, arg[1]]
				: ["", pos];
		}
		case "textcolor": {
			const colorArg = readBracedArg(input, pos);
			if (!colorArg) return ["", pos];
			const textArg = readBracedArg(input, colorArg[1]);
			if (!textArg) return ["", colorArg[1]];
			return [
				`<span style="color:${resolveColor(colorArg[0])}">${renderInline(textArg[0], ctx)}</span>`,
				textArg[1],
			];
		}
		case "colorbox": {
			const colorArg = readBracedArg(input, pos);
			if (!colorArg) return ["", pos];
			const textArg = readBracedArg(input, colorArg[1]);
			if (!textArg) return ["", colorArg[1]];
			return [
				`<span class="tex-colorbox" style="background:${resolveColor(colorArg[0])}20;color:${resolveColor(colorArg[0])}">${renderInline(textArg[0], ctx)}</span>`,
				textArg[1],
			];
		}
		case "href": {
			const urlArg = readBracedArg(input, pos);
			if (!urlArg) return ["", pos];
			const labelArg = readBracedArg(input, urlArg[1]);
			if (!labelArg) return ["", urlArg[1]];
			return [
				`<a class="tex-link" href="${sanitizeUrl(urlArg[0])}" target="_blank" rel="noopener noreferrer">${renderInline(labelArg[0], ctx)}</a>`,
				labelArg[1],
			];
		}
		case "url": {
			const urlArg = readBracedArg(input, pos);
			if (!urlArg) return ["", pos];
			const raw = urlArg[0].trim();
			return [
				`<a class="tex-link tex-url" href="${sanitizeUrl(raw)}" target="_blank" rel="noopener noreferrer">${escapeHtml(raw)}</a>`,
				urlArg[1],
			];
		}
		case "label": {
			const arg = readBracedArg(input, pos);
			if (arg) {
				registerLabel(ctx, arg[0]);
				return [`<span id="label-${escapeHtml(arg[0].trim())}"></span>`, arg[1]];
			}
			return ["", pos];
		}
		case "ref":
		case "eqref":
		case "autoref": {
			const arg = readBracedArg(input, pos);
			if (!arg) return ["", pos];
			const key = arg[0].trim();
			ctx.refUsages.push({ key, kind: cmd, file: ctx.currentFile, line: ctx.currentLine });
			const slotIdx = ctx.refSlots.length;
			ctx.refSlots.push({ kind: cmd, key });
			return [`<!--OTX_REF_SLOT:${slotIdx}-->`, arg[1]];
		}
		case "cite":
		case "citep":
		case "citet":
		case "parencite":
		case "textcite": {
			let nextPos = pos;
			const opt = readOptionalArg(input, nextPos);
			const note = opt ? opt[0].trim() : "";
			if (opt) nextPos = opt[1];
			const arg = readBracedArg(input, nextPos);
			if (!arg) return ["", nextPos];
			const keys = arg[0]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			for (const k of keys) {
				ctx.citeUsages.push({ key: k, file: ctx.currentFile, line: ctx.currentLine });
				if (!ctx.citedOrder.includes(k)) ctx.citedOrder.push(k);
			}
			const slotIdx = ctx.citeSlots.length;
			ctx.citeSlots.push({ cmd, keys, note });
			return [`<!--OTX_CITE_SLOT:${slotIdx}-->`, arg[1]];
		}
		case "footnote": {
			const arg = readBracedArg(input, pos);
			if (!arg) return ["", pos];
			const num = ctx.footnotes.length + 1;
			ctx.footnotes.push({ num, html: renderInline(arg[0], ctx) });
			return [
				`<sup class="tex-footnote-ref"><a href="#fn-${num}" id="fnref-${num}">${num}</a></sup>`,
				arg[1],
			];
		}
		case "thanks": {
			const arg = readBracedArg(input, pos);
			if (!arg) return ["", pos];
			if (ctx.outputConfig.structure.anonymous) return ["", arg[1]];
			const num = ctx.footnotes.length + 1;
			ctx.footnotes.push({ num, html: renderInline(arg[0], ctx) });
			return [
				`<sup class="tex-footnote-ref"><a href="#fn-${num}" id="fnref-${num}">${num}</a></sup>`,
				arg[1],
			];
		}
		case "LaTeX":
			return [
				'<span class="tex-logo">L<span class="tex-logo-a">A</span>T<span class="tex-logo-e">E</span>X</span>',
				pos,
			];
		case "TeX":
			return ['<span class="tex-logo">T<span class="tex-logo-e">E</span>X</span>', pos];
		case "today":
			return [escapeHtml(formatToday()), pos];
		case "dots":
		case "ldots":
		case "textellipsis":
			return ["&hellip;", pos];
		case "cdots":
			return ["&middot;&middot;&middot;", pos];
		case "quad":
			return ['<span class="tex-quad"></span>', pos];
		case "qquad":
			return ['<span class="tex-qquad"></span>', pos];
		case "hfill":
			return ['<span class="tex-hfill"></span>', pos];
		case "hspace":
		case "hspace*": {
			const arg = readBracedArg(input, pos);
			return arg ? ['<span class="tex-quad"></span>', arg[1]] : ["", pos];
		}
		case "newline":
			return ["<br />", pos];
		case "noindent":
		case "centering":
		case "raggedright":
		case "raggedleft":
		case "pause":
		case "protect":
		case "medskip":
		case "smallskip":
		case "bigskip":
			return ["", pos];
		case "copyright":
			return ["&copy;", pos];
		case "textregistered":
			return ["&reg;", pos];
		case "texttrademark":
			return ["&trade;", pos];
		case "S":
			return ["&sect;", pos];
		case "P":
			return ["&para;", pos];
		case "textbullet":
		case "bullet":
			return ["&bull;", pos];
		case "textbar":
			return ["|", pos];
		case "textbackslash":
			return ["\\", pos];
		case "c":
		case "v": {
			const arg = readBracedArg(input, pos);
			if (arg) {
				const table = Object.hasOwn(ACCENTS, cmd) ? ACCENTS[cmd] : undefined;
				const target = arg[0].trim();
				const mapped = table && Object.hasOwn(table, target) ? table[target]! : target;
				return [escapeHtml(mapped), arg[1]];
			}
			return ["", pos];
		}
		case "cvskill": {
			const a = readBracedArg(input, pos);
			if (!a) return ["", pos];
			const b = readBracedArg(input, a[1]);
			if (!b) return [renderInline(a[0], ctx), a[1]];
			return [
				`<div class="tex-cv-skill"><strong>${renderInline(a[0], ctx)}:</strong> <span>${renderInline(b[0], ctx)}</span></div>`,
				b[1],
			];
		}
		default: {
			// Expand \newcommand / \renewcommand text macros (0-arg, parameterized #1..#9, and [default])
			const macroKey = `\\${cmd}`;
			const macroBody = Object.hasOwn(ctx.metadata.macros, macroKey)
				? ctx.metadata.macros[macroKey]
				: undefined;
			if (macroBody !== undefined) {
				const MAX_MACRO_DEPTH = 12;
				const MAX_MACRO_EXPANSIONS = 2000;
				const MAX_MACRO_OUTPUT_CHARS = 200_000;

				const spec =
					ctx.metadata.macroSpecs && Object.hasOwn(ctx.metadata.macroSpecs, macroKey)
						? ctx.metadata.macroSpecs[macroKey]
						: undefined;

				let inferredMaxArg = 0;
				for (const m of macroBody.matchAll(/#([1-9])/g)) {
					const n = Number.parseInt(m[1]!, 10);
					if (n > inferredMaxArg) inferredMaxArg = n;
				}
				const argCount = spec ? spec.argCount : inferredMaxArg;
				const hasDefault = spec?.defaultArg !== undefined && argCount >= 1;

				let nextPos = pos;
				const argValues: string[] = [];
				let allRead = true;
				if (argCount > 0) {
					let remainingArgs = argCount;
					if (hasDefault) {
						const opt = readOptionalArg(input, nextPos);
						if (opt) {
							argValues.push(opt[0]);
							nextPos = opt[1];
						} else {
							argValues.push(spec.defaultArg!);
						}
						remainingArgs--;
					}
					for (let k = 0; k < remainingArgs; k++) {
						const arg = readBracedArg(input, nextPos);
						if (!arg) {
							allRead = false;
							break;
						}
						argValues.push(arg[0]);
						nextPos = arg[1];
					}
				}

				if (allRead) {
					// Pre-compute projected length BEFORE allocating expanded string (SEC-28)
					let projectedLength = macroBody.length;
					if (argCount > 0) {
						const placeholderRe = /#([1-9])/g;
						let phMatch = placeholderRe.exec(macroBody);
						while (phMatch !== null) {
							const idx = Number.parseInt(phMatch[1]!, 10) - 1;
							if (idx >= 0 && idx < argValues.length) {
								projectedLength += argValues[idx]!.length - 2;
								if (ctx.macroOutputChars + projectedLength > MAX_MACRO_OUTPUT_CHARS) {
									break;
								}
							}
							phMatch = placeholderRe.exec(macroBody);
						}
					}

					if (
						ctx.macroDepth >= MAX_MACRO_DEPTH ||
						ctx.macroExpansions >= MAX_MACRO_EXPANSIONS ||
						ctx.macroOutputChars + projectedLength > MAX_MACRO_OUTPUT_CHARS
					) {
						if (!ctx.macroLimitWarned) {
							ctx.macroLimitWarned = true;
							pushDiag(
								ctx,
								"warning",
								"W_MACRO_LIMIT",
								ctx.currentFile,
								ctx.currentLine,
								`Macro expansion budget exceeded while expanding "${macroKey}"; further expansion stopped.`,
								"Check for recursive or exponentially expanding \\newcommand definitions.",
							);
						}
						return ["", nextPos];
					}

					const expanded =
						argCount === 0
							? macroBody
							: macroBody.replace(/#([1-9])/g, (whole, idxStr: string) => {
									const idx = Number.parseInt(idxStr, 10) - 1;
									return idx >= 0 && idx < argValues.length ? argValues[idx]! : whole;
								});

					ctx.macroExpansions++;
					ctx.macroOutputChars += expanded.length;
					ctx.macroDepth++;
					try {
						return [renderInline(expanded, ctx), nextPos];
					} finally {
						ctx.macroDepth--;
					}
				}
			}
			return null;
		}
	}
}

interface EnvBlock {
	env: string;
	args: string;
	bodyLines: SourceLine[];
	startFile: string;
	startLine: number;
	nextIndex: number;
	trailingLine?: SourceLine;
}

function collectEnvironment(
	lines: SourceLine[],
	startIdx: number,
	envName: string,
	firstLineRemainder: string,
): EnvBlock {
	const start = lines[startIdx]!;
	const bodyLines: SourceLine[] = [];

	// Check if \end{envName} appears on the same line
	const endRegex = new RegExp(`\\\\end\\{${escapeRegex(envName)}\\}`);
	const beginRegex = new RegExp(`\\\\begin\\{${escapeRegex(envName)}\\}`);

	let depth = 1;
	const sameLineEnd = endRegex.exec(firstLineRemainder);
	if (sameLineEnd) {
		const inner = firstLineRemainder.slice(0, sameLineEnd.index);
		if (inner.trim()) {
			bodyLines.push({ file: start.file, line: start.line, text: inner });
		}
		const afterEnd = firstLineRemainder.slice(sameLineEnd.index + sameLineEnd[0].length);
		const trailingLine = afterEnd.trim()
			? { file: start.file, line: start.line, text: afterEnd }
			: undefined;
		return {
			env: envName,
			args: "",
			bodyLines,
			startFile: start.file,
			startLine: start.line,
			nextIndex: startIdx + 1,
			trailingLine,
		};
	}

	const args = firstLineRemainder.trim();
	let i = startIdx + 1;
	while (i < lines.length) {
		const line = lines[i]!;
		const stripped = stripLineComment(line.text);

		if (envName !== "verbatim" && envName !== "lstlisting") {
			for (const _ of stripped.matchAll(new RegExp(beginRegex.source, "g"))) {
				depth++;
			}
		}

		const endMatches = Array.from(stripped.matchAll(new RegExp(endRegex.source, "g")));
		if (endMatches.length > 0) {
			depth -= endMatches.length;
			if (depth <= 0) {
				const lastEnd = endMatches[endMatches.length - 1]!;
				const lastEndIdx = lastEnd.index ?? 0;
				const beforeEnd = stripped.slice(0, lastEndIdx);
				if (beforeEnd.trim()) {
					bodyLines.push({ file: line.file, line: line.line, text: beforeEnd });
				}
				const afterEnd = stripped.slice(lastEndIdx + lastEnd[0].length);
				const trailingLine = afterEnd.trim()
					? { file: line.file, line: line.line, text: afterEnd }
					: undefined;
				return {
					env: envName,
					args,
					bodyLines,
					startFile: start.file,
					startLine: start.line,
					nextIndex: i + 1,
					trailingLine,
				};
			}
		}

		bodyLines.push(line);
		i++;
	}

	return {
		env: envName,
		args,
		bodyLines,
		startFile: start.file,
		startLine: start.line,
		nextIndex: i,
	};
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderBlocks(lines: SourceLine[], ctx: CompileContext): string {
	if (ctx.blockDepth >= MAX_RENDER_DEPTH) {
		warnRecursionLimit(ctx);
		const plain = lines
			.map((l) => stripLineComment(l.text).trim())
			.filter(Boolean)
			.join(" ");
		return plain ? `<p class="tex-p">${escapeHtml(plain)}</p>` : "";
	}

	ctx.blockDepth++;
	try {
		return renderBlocksInner(lines, ctx);
	} finally {
		ctx.blockDepth--;
	}
}

function renderBlocksInner(lines: SourceLine[], ctx: CompileContext): string {
	const chunks: string[] = [];
	let paraLines: SourceLine[] = [];

	const flushParagraph = () => {
		if (paraLines.length === 0) return;
		const first = paraLines[0]!;
		ctx.currentFile = first.file;
		ctx.currentLine = first.line;
		const joined = paraLines
			.map((l) => stripLineComment(l.text).trim())
			.filter(Boolean)
			.join(" ");
		paraLines = [];
		if (!joined) return;

		const rendered = renderInline(joined, ctx);
		if (!rendered.trim()) return;

		// If the paragraph uses \hfill on a single line, render as flex split row (ideal for CVs/headers)
		const hasHfill = rendered.includes('class="tex-hfill"');
		const cls = hasHfill ? "tex-p tex-flex-row" : "tex-p";
		chunks.push(`<p class="${cls}" ${sourceAttrs(first.file, first.line)}>${rendered}</p>`);
	};

	let workLines = lines;
	let copiedLines = false;
	let i = 0;
	while (i < workLines.length) {
		const src = workLines[i]!;
		ctx.currentFile = src.file;
		ctx.currentLine = src.line;
		const stripped = stripLineComment(src.text);
		const trimmed = stripped.trim();

		// Blank line splits paragraphs
		if (!trimmed) {
			flushParagraph();
			i++;
			continue;
		}

		// Standalone display math block \[ ... \] or $$ ... $$
		if (trimmed.startsWith("\\[") || trimmed.startsWith("$$")) {
			flushParagraph();
			const isBracket = trimmed.startsWith("\\[");
			const openTok = isBracket ? "\\[" : "$$";
			const closeTok = isBracket ? "\\]" : "$$";
			const startLine = src.line;
			const startFile = src.file;
			let acc = trimmed.slice(openTok.length);
			if (acc.includes(closeTok)) {
				const mathBody = acc.slice(0, acc.indexOf(closeTok));
				ctx.counters.equationTotal++;
				chunks.push(
					`<div class="tex-display-math" ${sourceAttrs(startFile, startLine)}>${renderKatex(mathBody, true, ctx)}</div>`,
				);
				i++;
				continue;
			}
			i++;
			while (i < workLines.length) {
				const nextText = stripLineComment(workLines[i]!.text);
				const closeIdx = nextText.indexOf(closeTok);
				if (closeIdx !== -1) {
					acc += `\n${nextText.slice(0, closeIdx)}`;
					i++;
					break;
				}
				acc += `\n${nextText}`;
				i++;
			}
			ctx.counters.equationTotal++;
			chunks.push(
				`<div class="tex-display-math" ${sourceAttrs(startFile, startLine)}>${renderKatex(acc, true, ctx)}</div>`,
			);
			continue;
		}

		// Environment start \begin{env}
		const beginMatch = trimmed.match(/^\\begin\{([^}]+)\}(.*)$/);
		if (beginMatch) {
			flushParagraph();
			const envName = beginMatch[1]!.trim();
			const remainder = beginMatch[2] ?? "";
			const block = collectEnvironment(workLines, i, envName, remainder);
			chunks.push(renderEnvironment(block, ctx));
			if (block.trailingLine) {
				if (!copiedLines) {
					workLines = [...workLines];
					copiedLines = true;
				}
				workLines.splice(block.nextIndex, 0, block.trailingLine);
			}
			i = block.nextIndex;
			continue;
		}

		// \maketitle or \titlepage
		if (/^\\(maketitle|titlepage)\b/.test(trimmed)) {
			flushParagraph();
			chunks.push(renderTitleBlock(ctx, src.file, src.line));
			i++;
			continue;
		}

		// \tableofcontents (emit at most one slot per document)
		if (/^\\tableofcontents\b/.test(trimmed)) {
			flushParagraph();
			if (!ctx.hasTocSlot) {
				ctx.hasTocSlot = true;
				chunks.push(
					`<div class="tex-toc" ${sourceAttrs(src.file, src.line)}><!--OTX_TOC_SLOT--></div>`,
				);
			}
			i++;
			continue;
		}

		// \appendix
		if (/^\\appendix\b/.test(trimmed)) {
			flushParagraph();
			ctx.inAppendix = true;
			ctx.counters.section = 0;
			ctx.counters.chapter = 0;
			i++;
			continue;
		}

		// \newpage / \clearpage
		if (/^\\(newpage|clearpage|pagebreak)\b/.test(trimmed)) {
			flushParagraph();
			chunks.push(`<div class="tex-page-break" aria-hidden="true"><span>Page Break</span></div>`);
			i++;
			continue;
		}

		// \hrule / \hrulefill / \rule{...}{...}
		if (/^\\(hrule|hrulefill|rule\{[^}]+\}\{[^}]+\})\s*$/.test(trimmed)) {
			flushParagraph();
			chunks.push(`<hr class="tex-rule" ${sourceAttrs(src.file, src.line)} />`);
			i++;
			continue;
		}

		// \vspace{...}
		if (/^\\vspace\*?\{[^}]+\}\s*$/.test(trimmed)) {
			flushParagraph();
			chunks.push(`<div class="tex-vspace"></div>`);
			i++;
			continue;
		}

		// Sectioning commands: \chapter, \section, \subsection, \subsubsection, \paragraph, \cvsection
		const secMatch = trimmed.match(
			/^\\(part|chapter|section|subsection|subsubsection|paragraph|cvsection)(\*?)(?:\[[^\]]*\])?\{/,
		);
		if (secMatch) {
			flushParagraph();
			const cmd = secMatch[1]!;
			const starred = secMatch[2] === "*";
			const braceStart = trimmed.indexOf("{", secMatch[0].length - 1);
			const arg = readBracedArg(trimmed, braceStart);
			if (arg) {
				chunks.push(renderHeading(cmd, starred, arg[0], src.file, src.line, ctx));
				// Check for inline \label{...} on the same line after heading
				const afterHeading = trimmed.slice(arg[1]);
				const inlineLabel = afterHeading.match(/\\label\{([^}]+)\}/);
				if (inlineLabel) {
					registerLabel(ctx, inlineLabel[1]!);
				}
				i++;
				continue;
			}
		}

		// CV custom block helpers: \cventry{dates}{role}{org}{location}{details}
		if (trimmed.startsWith("\\cventry")) {
			flushParagraph();
			chunks.push(renderCvEntry(trimmed, src.file, src.line, ctx));
			i++;
			continue;
		}

		// \cvitem{label}{value}
		if (trimmed.startsWith("\\cvitem")) {
			flushParagraph();
			chunks.push(renderCvItem(trimmed, src.file, src.line, ctx));
			i++;
			continue;
		}

		// Standalone \bibliography{...} or \printbibliography (emit at most one slot per document)
		if (/^\\(?:bibliography\{[^}]*\}|printbibliography\b)/.test(trimmed)) {
			flushParagraph();
			if (!ctx.hasBibSlot) {
				ctx.hasBibSlot = true;
				chunks.push(
					`<section class="tex-bibliography" ${sourceAttrs(src.file, src.line)}><!--OTX_BIB_SLOT--></section>`,
				);
			}
			i++;
			continue;
		}

		// Standalone \hfill between side-by-side blocks (e.g. minipages)
		if (/^\\hfill\s*$/.test(trimmed)) {
			flushParagraph();
			i++;
			continue;
		}

		// Body-level \newcommand / \renewcommand updates macro table and KaTeX cache key
		if (/^\\(?:re)?newcommand\*?\b/.test(trimmed)) {
			flushParagraph();
			registerBodyMacro(trimmed, ctx);
			i++;
			continue;
		}

		// Standalone \bibliographystyle{...} or \thispagestyle{...} or \pagestyle{...} or \setcounter{...}
		if (
			/^\\(bibliographystyle|thispagestyle|pagestyle|setcounter|setlength|hypersetup|geometry|usetheme|usecolortheme|setbeamertemplate)\b/.test(
				trimmed,
			)
		) {
			flushParagraph();
			i++;
			continue;
		}

		// Standalone \label{...} line
		const onlyLabel = trimmed.match(/^\\label\{([^}]+)\}\s*$/);
		if (onlyLabel) {
			registerLabel(ctx, onlyLabel[1]!);
			i++;
			continue;
		}

		// Standalone \includegraphics[...]{path}
		if (/^\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/.test(trimmed)) {
			flushParagraph();
			chunks.push(renderIncludeGraphics(trimmed, src.file, src.line, ctx));
			i++;
			continue;
		}

		// Letter commands: \opening{...}, \closing{...}, \signature{...}, \address{...}, \ps, \cc{...}
		const letterMatch = trimmed.match(/^\\(opening|closing|signature|address|cc)\{/);
		if (letterMatch) {
			flushParagraph();
			const cmd = letterMatch[1]!;
			const arg = readBracedArg(trimmed, letterMatch[0].length - 1);
			if (arg) {
				chunks.push(
					`<div class="tex-letter-${cmd}" ${sourceAttrs(src.file, src.line)}>${renderInline(arg[0], ctx)}</div>`,
				);
			}
			i++;
			continue;
		}

		paraLines.push(src);
		i++;
	}

	flushParagraph();
	return chunks.join("\n");
}

function registerBodyMacro(line: string, ctx: CompileContext): void {
	const match = line.match(/^\\(?:re)?newcommand\*?\s*/);
	if (!match) return;
	let pos = match[0].length;
	let macroName = "";
	const braceName = readBracedArg(line, pos);
	if (braceName) {
		macroName = braceName[0].trim();
		pos = braceName[1];
	} else {
		const bare = line.slice(pos).match(/^(\\[A-Za-z]+)/);
		if (bare) {
			macroName = bare[1]!;
			pos += bare[0].length;
		}
	}
	if (!macroName.startsWith("\\")) return;

	let parsedArgCount: number | undefined;
	let defaultArg: string | undefined;
	const opt1 = readOptionalArg(line, pos);
	if (opt1) {
		const parsed = Number.parseInt(opt1[0].trim(), 10);
		if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 9) {
			parsedArgCount = parsed;
		}
		pos = opt1[1];
		const opt2 = readOptionalArg(line, pos);
		if (opt2) {
			if (parsedArgCount !== undefined && parsedArgCount >= 1) {
				defaultArg = opt2[0];
			}
			pos = opt2[1];
		}
	}

	const body = readBracedArg(line, pos);
	if (body) {
		if (
			body[0].length > MAX_MACRO_BODY_CHARS ||
			(!Object.hasOwn(ctx.metadata.macros, macroName) &&
				Object.keys(ctx.metadata.macros).length >= MAX_BODY_MACROS)
		) {
			if (!ctx.macroLimitWarned) {
				ctx.macroLimitWarned = true;
				pushDiag(
					ctx,
					"warning",
					"W_MACRO_LIMIT",
					ctx.currentFile,
					ctx.currentLine,
					`Macro "${macroName}" exceeded maximum body length (${MAX_MACRO_BODY_CHARS} chars) or macro count (${MAX_BODY_MACROS}); definition ignored.`,
					"Keep custom \\newcommand definitions concise.",
				);
			}
			return;
		}
		ctx.metadata.macros[macroName] = body[0];
		let inferredMaxArg = 0;
		for (const m of body[0].matchAll(/#([1-9])/g)) {
			const n = Number.parseInt(m[1]!, 10);
			if (n > inferredMaxArg) inferredMaxArg = n;
		}
		const argCount = parsedArgCount ?? inferredMaxArg;
		if (!ctx.metadata.macroSpecs) ctx.metadata.macroSpecs = {};
		ctx.metadata.macroSpecs[macroName] = {
			body: body[0],
			argCount,
			...(defaultArg !== undefined ? { defaultArg } : {}),
		};
		ctx.macroHash = hashMacros(ctx.metadata.macros);
	}
}

function parseTexWidth(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;

	if (/^\\(?:textwidth|linewidth|columnwidth|hsize)$/.test(trimmed)) {
		return "100%";
	}
	const fracMatch = trimmed.match(
		/^([0-9]*\.?[0-9]+)\s*\\(?:textwidth|linewidth|columnwidth|hsize)$/,
	);
	if (fracMatch) {
		const val = Number.parseFloat(fracMatch[1]!);
		if (Number.isFinite(val)) {
			const pct = Math.min(100, Math.max(5, val * 100));
			return `${Number(pct.toFixed(2))}%`;
		}
	}
	const pctMatch = trimmed.match(/^([0-9]*\.?[0-9]+)\s*%$/);
	if (pctMatch) {
		const val = Number.parseFloat(pctMatch[1]!);
		if (Number.isFinite(val)) {
			const pct = Math.min(100, Math.max(5, val));
			return `${Number(pct.toFixed(2))}%`;
		}
	}
	const unitMatch = trimmed.match(/^([0-9]*\.?[0-9]+)\s*(cm|mm|in|pt|em|px)$/);
	if (unitMatch) {
		const val = Number.parseFloat(unitMatch[1]!);
		if (Number.isFinite(val) && val > 0) {
			return `${val}${unitMatch[2]!}`;
		}
	}
	return undefined;
}

function nextEquationNumber(ctx: CompileContext): string {
	const mode = ctx.outputConfig.math.equationNumbering;
	if (mode === "none") return "";
	if (ctx.subequation) {
		ctx.subequation.sub++;
		const letter = String.fromCharCode(96 + ((ctx.subequation.sub - 1) % 26) + 1);
		if (mode === "section" && ctx.counters.section > 0) {
			return `${ctx.counters.section}.${ctx.subequation.parent}${letter}`;
		}
		if (mode === "chapter" && ctx.counters.chapter > 0) {
			return `${ctx.counters.chapter}.${ctx.subequation.parent}${letter}`;
		}
		return `${ctx.subequation.parent}${letter}`;
	}
	ctx.counters.equation++;
	if (mode === "section") {
		const secPrefix =
			ctx.counters.chapter > 0
				? `${ctx.counters.chapter}.${ctx.counters.section}`
				: ctx.inAppendix && ctx.counters.section > 0
					? formatSectionLetter(ctx.counters.section)
					: `${ctx.counters.section}`;
		return `${secPrefix}.${ctx.counters.equation}`;
	}
	if (mode === "chapter") {
		const chPrefix =
			ctx.inAppendix && ctx.counters.chapter > 0
				? formatSectionLetter(ctx.counters.chapter)
				: `${ctx.counters.chapter}`;
		return `${chPrefix}.${ctx.counters.equation}`;
	}
	return `${ctx.counters.equation}`;
}

function splitMathRows(raw: string): string[] {
	const rows: string[] = [];
	let current = "";
	let braceDepth = 0;
	let nestedEnvDepth = 0;

	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch === "\\" && i + 1 < raw.length) {
			const next = raw[i + 1]!;
			// Track nested \begin{...} / \end{...} (e.g. cases, pmatrix, aligned)
			if (raw.startsWith("\\begin{", i)) {
				const close = raw.indexOf("}", i + 7);
				if (close !== -1) {
					nestedEnvDepth++;
					current += raw.slice(i, close + 1);
					i = close;
					continue;
				}
			}
			if (raw.startsWith("\\end{", i)) {
				const close = raw.indexOf("}", i + 5);
				if (close !== -1) {
					nestedEnvDepth = Math.max(0, nestedEnvDepth - 1);
					current += raw.slice(i, close + 1);
					i = close;
					continue;
				}
			}
			// Row break \\ at top-level depth
			if (next === "\\" && braceDepth === 0 && nestedEnvDepth === 0) {
				i += 2;
				// Consume optional spacing like \\[4pt]
				let lookahead = i;
				while (lookahead < raw.length && /[ \t]/.test(raw[lookahead]!)) lookahead++;
				if (raw[lookahead] === "[") {
					const endBracket = findMatchingDelim(raw, lookahead, "[", "]");
					if (endBracket !== -1) {
						i = endBracket + 1;
					}
				}
				rows.push(current);
				current = "";
				i--; // compensate for loop increment
				continue;
			}
			current += ch + next;
			i++;
			continue;
		}
		if (ch === "{") braceDepth++;
		else if (ch === "}" && braceDepth > 0) braceDepth--;
		current += ch;
	}

	rows.push(current);
	return rows;
}

function renderTitleBlock(ctx: CompileContext, file: string, line: number): string {
	if (ctx.outputConfig.structure.titleStyle === "none") {
		return "";
	}
	const { title, subtitle, author, institute, date, documentClass } = ctx.metadata;
	const anonymous = ctx.outputConfig.structure.anonymous;
	const resolvedDate = date === "" ? formatToday() : date;
	const cls = documentClass === "beamer" ? "tex-title-block tex-beamer-title" : "tex-title-block";
	const authorHtml = anonymous
		? author || institute
			? '<span class="tex-anon-mask">Anonymous Author(s)</span>'
			: ""
		: author
			? author
					.split(/\\and\b/)
					.map((part) => renderInline(part.trim(), ctx))
					.filter(Boolean)
					.join(" &middot; ")
			: "";
	const instituteHtml = anonymous ? "" : institute ? renderInline(institute, ctx) : "";

	return `<header class="${cls}" ${sourceAttrs(file, line)}>
		${title ? `<h1 class="tex-doc-title">${renderInline(title, ctx)}</h1>` : ""}
		${subtitle ? `<p class="tex-doc-subtitle">${renderInline(subtitle, ctx)}</p>` : ""}
		${authorHtml ? `<div class="tex-doc-author">${authorHtml}</div>` : ""}
		${instituteHtml ? `<div class="tex-doc-institute">${instituteHtml}</div>` : ""}
		${resolvedDate ? `<div class="tex-doc-date">${renderInline(resolvedDate, ctx)}</div>` : ""}
	</header>`;
}

function renderHeading(
	cmd: string,
	starred: boolean,
	rawTitle: string,
	file: string,
	line: number,
	ctx: CompileContext,
): string {
	let number = "";
	let level = 1;
	let tag = "h2";
	const secNumDepth = ctx.outputConfig.structure.secNumDepth;
	const eqMode = ctx.outputConfig.math.equationNumbering;
	const thmMode = ctx.outputConfig.math.theoremNumbering;

	if (cmd === "cvsection") {
		const id = `sec-${ctx.outline.length + 1}`;
		ctx.outline.push({ id, title: stripLatexPlain(rawTitle), level: 1, number: "", file, line });
		return `<h2 id="${id}" class="tex-cv-section" ${sourceAttrs(file, line)}>${renderInline(rawTitle, ctx)}</h2>`;
	}

	switch (cmd) {
		case "part":
			level = 0;
			tag = "h1";
			if (!starred && level <= secNumDepth) {
				ctx.counters.chapter++;
				number = `Part ${ctx.counters.chapter}`;
			}
			break;
		case "chapter":
			level = 1;
			tag = "h1";
			if (!starred) {
				ctx.counters.chapter++;
				ctx.counters.section = 0;
				ctx.counters.subsection = 0;
				if (eqMode === "chapter" || eqMode === "section") ctx.counters.equation = 0;
				if (thmMode === "chapter" || thmMode === "section") {
					ctx.counters.theorem = 0;
					ctx.counters.theoremByEnv = Object.create(null) as Record<string, number>;
				}
				if (level <= secNumDepth) {
					number = ctx.inAppendix
						? formatSectionLetter(ctx.counters.chapter)
						: `${ctx.counters.chapter}`;
				}
			}
			break;
		case "section":
			level = 1;
			tag = "h2";
			if (!starred) {
				ctx.counters.section++;
				ctx.counters.subsection = 0;
				ctx.counters.subsubsection = 0;
				if (eqMode === "section") ctx.counters.equation = 0;
				if (thmMode === "section") {
					ctx.counters.theorem = 0;
					ctx.counters.theoremByEnv = Object.create(null) as Record<string, number>;
				}
				if (level <= secNumDepth) {
					const secStr = ctx.inAppendix
						? formatSectionLetter(ctx.counters.section)
						: `${ctx.counters.section}`;
					number = ctx.counters.chapter > 0 ? `${ctx.counters.chapter}.${secStr}` : secStr;
				}
			}
			break;
		case "subsection":
			level = 2;
			tag = "h3";
			if (!starred) {
				ctx.counters.subsection++;
				ctx.counters.subsubsection = 0;
				if (level <= secNumDepth) {
					const base =
						ctx.counters.chapter > 0
							? `${ctx.counters.chapter}.${ctx.counters.section}`
							: ctx.inAppendix
								? formatSectionLetter(ctx.counters.section)
								: `${ctx.counters.section}`;
					number = `${base}.${ctx.counters.subsection}`;
				}
			}
			break;
		case "subsubsection":
			level = 3;
			tag = "h4";
			if (!starred) {
				ctx.counters.subsubsection++;
				if (level <= secNumDepth) {
					number = `${ctx.counters.section}.${ctx.counters.subsection}.${ctx.counters.subsubsection}`;
				}
			}
			break;
		case "paragraph":
			level = 4;
			tag = "h5";
			break;
	}

	const id = `sec-${ctx.outline.length + 1}`;
	const plainTitle = stripLatexPlain(rawTitle);
	const maxOutlineLevel = Math.max(3, ctx.outputConfig.structure.tocDepth);
	if (level <= maxOutlineLevel) {
		ctx.outline.push({ id, title: plainTitle, level, number, file, line });
	}
	if (number) {
		ctx.lastAnchor = { kind: "section", number, title: plainTitle };
	}

	const numSpan = number ? `<span class="tex-sec-num">${escapeHtml(number)}</span>` : "";
	const chapterPrefix =
		cmd === "chapter" && number
			? `<div class="tex-chapter-label">${ctx.inAppendix ? "Appendix" : "Chapter"} ${escapeHtml(number)}</div>`
			: "";
	const anonAckNotice =
		ctx.outputConfig.structure.anonymous && /^acknowledg?ements?$/i.test(plainTitle)
			? '<p class="tex-p tex-anon-notice"><em>[Acknowledgments redacted for double-blind review]</em></p>'
			: "";

	return `${chapterPrefix}<${tag} id="${id}" class="tex-heading tex-${cmd}" ${sourceAttrs(file, line)}>${cmd === "chapter" ? "" : numSpan}${renderInline(rawTitle, ctx)}</${tag}>${anonAckNotice}`;
}

function renderCvEntry(line: string, file: string, lineNum: number, ctx: CompileContext): string {
	let pos = line.indexOf("\\cventry") + "\\cventry".length;
	const args: string[] = [];
	for (let k = 0; k < 5; k++) {
		const a = readBracedArg(line, pos);
		if (!a) break;
		args.push(a[0]);
		pos = a[1];
	}
	const [dates = "", role = "", org = "", loc = "", desc = ""] = args;
	return `<div class="tex-cv-entry" ${sourceAttrs(file, lineNum)}>
		<div class="tex-cv-entry-head">
			<div><strong class="tex-cv-role">${renderInline(role, ctx)}</strong>${org ? ` <span class="tex-cv-org">&mdash; ${renderInline(org, ctx)}</span>` : ""}</div>
			<div class="tex-cv-meta">${renderInline(dates, ctx)}${loc ? ` &middot; ${renderInline(loc, ctx)}` : ""}</div>
		</div>
		${desc ? `<div class="tex-cv-desc">${renderInline(desc, ctx)}</div>` : ""}
	</div>`;
}

function renderCvItem(line: string, file: string, lineNum: number, ctx: CompileContext): string {
	let pos = line.indexOf("\\cvitem") + "\\cvitem".length;
	const a1 = readBracedArg(line, pos);
	if (!a1) return "";
	pos = a1[1];
	const a2 = readBracedArg(line, pos);
	return `<div class="tex-cv-item" ${sourceAttrs(file, lineNum)}>
		<div class="tex-cv-item-key">${renderInline(a1[0], ctx)}</div>
		<div class="tex-cv-item-val">${a2 ? renderInline(a2[0], ctx) : ""}</div>
	</div>`;
}

function renderEnvironment(block: EnvBlock, ctx: CompileContext): string {
	const { env, bodyLines, startFile, startLine, args } = block;
	ctx.currentFile = startFile;
	ctx.currentLine = startLine;

	// Abstract
	if (env === "abstract") {
		return `<section class="tex-abstract" ${sourceAttrs(startFile, startLine)}>
			<div class="tex-abstract-title">Abstract</div>
			<div class="tex-abstract-body">${renderBlocks(bodyLines, ctx)}</div>
		</section>`;
	}

	// Subequations wrapper (\begin{subequations} ... \end{subequations})
	if (env === "subequations") {
		ctx.counters.equation++;
		const parentNum = ctx.counters.equation;
		ctx.lastAnchor = { kind: "equation", number: `${parentNum}` };
		let anchors = "";
		for (const lm of args.matchAll(/\\label\{([^}]+)\}/g)) {
			const key = lm[1]!.trim();
			registerLabel(ctx, key, "equation", `${parentNum}`);
			anchors += `<span id="label-${escapeHtml(key)}"></span>`;
		}
		const prevSub = ctx.subequation;
		ctx.subequation = { parent: parentNum, sub: 0 };
		let innerHtml = "";
		try {
			innerHtml = renderBlocks(bodyLines, ctx);
		} finally {
			ctx.subequation = prevSub;
		}
		return `<div class="tex-subequations" ${sourceAttrs(startFile, startLine)}>${anchors}${innerHtml}</div>`;
	}

	// Math display environments
	const mathEnvs = new Set([
		"equation",
		"equation*",
		"align",
		"align*",
		"gather",
		"gather*",
		"multline",
		"multline*",
		"flalign",
		"flalign*",
	]);
	if (mathEnvs.has(env)) {
		return renderMathEnvironment(block, ctx);
	}

	// Lists
	if (env === "itemize" || env === "enumerate" || env === "description") {
		return renderListEnvironment(block, ctx);
	}

	const theoremDef = Object.hasOwn(ctx.metadata.theorems, env)
		? ctx.metadata.theorems[env]
		: undefined;
	const extEnvDef = ctx.config.extensionEnvironments?.find((e) => e.env === env);

	// Extension-contributed custom environment renderers (e.g. algorithm, remark, tcolorbox, callout)
	// Take precedence over built-in defaults (such as default remark / tcolorbox),
	// unless the document explicitly declared \newtheorem{env}{...}.
	if (extEnvDef && !theoremDef?.userDeclared) {
		const optTitle = readOptionalArg(args, 0);
		let parsedTitle = "";
		if (optTitle) {
			const rawOpt = optTitle[0].trim();
			const kvTitle = rawOpt.match(/(?:^|,)\s*title\s*=\s*([^,\]]+)/i);
			if (kvTitle) {
				parsedTitle = kvTitle[1]!.trim();
			} else if (!rawOpt.includes("=")) {
				parsedTitle = rawOpt;
			}
		}
		let numStr = "";
		if (extEnvDef.numbered) {
			const prevNum = Object.hasOwn(ctx.counters.extEnvs, env) ? ctx.counters.extEnvs[env]! : 0;
			const nextNum = prevNum + 1;
			ctx.counters.extEnvs[env] = nextNum;
			numStr = String(nextNum);
		}
		const heading = `${escapeHtml(extEnvDef.title)}${numStr ? ` ${numStr}` : ""}${
			parsedTitle ? `: ${renderInline(parsedTitle, ctx)}` : ""
		}`;
		const accent = extEnvDef.accent ?? "neutral";
		const bodyContent = extEnvDef.monospace
			? `<pre class="tex-ext-env-code">${escapeHtml(bodyLines.map((l) => l.text).join("\n"))}</pre>`
			: renderBlocks(bodyLines, ctx);
		return `<div class="tex-ext-env tex-ext-env--${escapeHtml(accent)}${extEnvDef.monospace ? " tex-ext-env--mono" : ""}" ${sourceAttrs(startFile, startLine)}>
			<div class="tex-ext-env-head">${heading}</div>
			<div class="tex-ext-env-body">${bodyContent}</div>
		</div>`;
	}

	// Theorem-like environments
	if (theoremDef) {
		const optTitle = readOptionalArg(args, 0);
		let numStr = "";
		if (theoremDef.numbered) {
			const thmMode = ctx.outputConfig.math.theoremNumbering;
			if (thmMode === "per-type") {
				const prev = Object.hasOwn(ctx.counters.theoremByEnv, env)
					? ctx.counters.theoremByEnv[env]!
					: 0;
				const next = prev + 1;
				ctx.counters.theoremByEnv[env] = next;
				numStr = `${next}`;
			} else {
				ctx.counters.theorem++;
				if (thmMode === "section") {
					numStr = `${ctx.counters.section}.${ctx.counters.theorem}`;
				} else if (thmMode === "chapter") {
					numStr = `${ctx.counters.chapter}.${ctx.counters.theorem}`;
				} else {
					numStr = `${ctx.counters.theorem}`;
				}
			}
			ctx.lastAnchor = {
				kind: "theorem",
				number: numStr,
				title: theoremDef.title,
			};
		}
		let thmAnchors = "";
		for (const lm of args.matchAll(/\\label\{([^}]+)\}/g)) {
			const key = lm[1]!.trim();
			registerLabel(ctx, key, "theorem", numStr || "1", theoremDef.title);
			thmAnchors += `<span id="label-${escapeHtml(key)}"></span>`;
		}
		const heading = `${escapeHtml(theoremDef.title)}${numStr ? ` ${numStr}` : ""}${
			optTitle ? ` <span class="tex-thm-note">(${renderInline(optTitle[0], ctx)})</span>` : ""
		}.`;
		return `<div class="tex-theorem tex-theorem-${escapeHtml(env)}" ${sourceAttrs(startFile, startLine)}>
			${thmAnchors}
			<span class="tex-theorem-head">${heading}</span>
			<div class="tex-theorem-body">${renderBlocks(bodyLines, ctx)}</div>
		</div>`;
	}

	// Proof
	if (env === "proof") {
		const optTitle = readOptionalArg(args, 0);
		const head = optTitle ? `${renderInline(optTitle[0], ctx)}.` : "Proof.";
		return `<div class="tex-proof" ${sourceAttrs(startFile, startLine)}>
			<span class="tex-proof-head">${head}</span>
			<div class="tex-proof-body">${renderBlocks(bodyLines, ctx)}</div>
			<span class="tex-qed" aria-label="Q.E.D.">&#9633;</span>
		</div>`;
	}

	// Table float
	if (env === "table" || env === "table*") {
		return renderFloatEnvironment(block, "table", ctx);
	}

	// Tabular
	if (env === "tabular" || env === "tabular*" || env === "tabularx") {
		return renderTabular(block, ctx);
	}

	// Figure float
	if (env === "figure" || env === "figure*") {
		return renderFloatEnvironment(block, "figure", ctx);
	}

	// TikZ / pgfplots data visualization (cached by draftMode + dataHash + rawBody)
	if (env === "tikzpicture") {
		const rawBody = bodyLines.map((l) => l.text).join("\n");
		const cacheKey = `${ctx.config.draftMode ? 1 : 0}:${ctx.dataHash}:${rawBody}`;
		let svg = tikzCache.get(cacheKey);
		if (svg !== undefined) {
			ctx.cacheHits++;
		} else {
			ctx.cacheMisses++;
			svg = renderTikzPictureSvg(rawBody, ctx.project.files, {
				draftMode: ctx.config.draftMode,
			});
			tikzCache.set(cacheKey, svg);
		}
		return `<div class="tex-tikz-figure" ${sourceAttrs(startFile, startLine)}>${svg}</div>`;
	}

	// Verbatim & Code listings
	if (env === "verbatim" || env === "lstlisting") {
		const code = bodyLines.map((l) => l.text).join("\n");
		const langMatch = args.match(/language\s*=\s*([A-Za-z0-9+#-]+)/i);
		const captionMatch = args.match(/caption\s*=\s*\{([^}]+)\}/i);
		const langBadge = langMatch
			? `<span class="tex-code-lang">${escapeHtml(langMatch[1]!)}</span>`
			: "";
		const cap = captionMatch
			? `<div class="tex-code-caption">${escapeHtml(captionMatch[1]!)}</div>`
			: "";
		const showLineNumbers = ctx.outputConfig.code.lineNumbers || /numbers\s*=\s*left/i.test(args);
		const codeInner = showLineNumbers
			? `<code class="tex-code-numbered">${code
					.split("\n")
					.map((line) => `<span class="tex-code-line">${escapeHtml(line)}</span>`)
					.join("\n")}</code>`
			: `<code>${escapeHtml(code)}</code>`;
		return `<figure class="tex-code-block" ${sourceAttrs(startFile, startLine)}>
			${cap || langBadge ? `<div class="tex-code-header">${cap}${langBadge}</div>` : ""}
			<pre>${codeInner}</pre>
		</figure>`;
	}

	// Beamer frame (slide)
	if (env === "frame") {
		return renderBeamerFrame(block, ctx);
	}

	// Beamer blocks & tcolorbox
	if (env === "block" || env === "alertblock" || env === "exampleblock" || env === "tcolorbox") {
		const titleArg = readBracedArg(args, 0);
		const optTitleMatch = args.match(/title\s*=\s*([^,\]]+)/);
		const boxTitle = titleArg ? titleArg[0] : (optTitleMatch?.[1]?.trim() ?? "");
		return `<div class="tex-callout tex-callout-${escapeHtml(env)}" ${sourceAttrs(startFile, startLine)}>
			${boxTitle ? `<div class="tex-callout-title">${renderInline(boxTitle, ctx)}</div>` : ""}
			<div class="tex-callout-body">${renderBlocks(bodyLines, ctx)}</div>
		</div>`;
	}

	// Beamer columns
	if (env === "columns") {
		return `<div class="tex-columns" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
	}
	if (env === "column") {
		return `<div class="tex-column" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
	}

	// Quotes & alignment
	if (env === "quote" || env === "quotation") {
		return `<blockquote class="tex-quote" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</blockquote>`;
	}
	if (env === "center") {
		return `<div class="tex-center" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
	}
	if (env === "flushleft") {
		return `<div class="tex-left" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
	}
	if (env === "flushright") {
		return `<div class="tex-right" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
	}

	// Letter environment
	if (env === "letter") {
		const recipient = readBracedArg(args, 0);
		return `<div class="tex-letter" ${sourceAttrs(startFile, startLine)}>
			${recipient ? `<div class="tex-letter-to">${renderInline(recipient[0], ctx)}</div>` : ""}
			${renderBlocks(bodyLines, ctx)}
		</div>`;
	}

	// Manual thebibliography environment
	if (env === "thebibliography") {
		return renderManualBibliography(block, ctx);
	}

	// Minipage with [pos] and {width} parsing (e.g. \begin{minipage}[t]{0.48\textwidth})
	if (env === "minipage") {
		let pos = 0;
		let align: "top" | "center" | "bottom" = "center";
		const optPos = readOptionalArg(args, pos);
		if (optPos) {
			const p = optPos[0].trim().toLowerCase();
			if (p === "t") align = "top";
			else if (p === "b") align = "bottom";
			else align = "center";
			pos = optPos[1];
			// Consume optional [height] and [inner-pos] if present
			const optHeight = readOptionalArg(args, pos);
			if (optHeight) {
				pos = optHeight[1];
				const optInner = readOptionalArg(args, pos);
				if (optInner) pos = optInner[1];
			}
		}
		const widthArg = readBracedArg(args, pos);
		const widthCss = parseTexWidth(widthArg?.[0]) ?? "100%";
		return `<div class="tex-minipage tex-minipage--${align}" style="--tex-minipage-width:${widthCss}" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
	}

	// Generic container
	return `<div class="tex-env tex-env-${escapeHtml(env)}" ${sourceAttrs(startFile, startLine)}>${renderBlocks(bodyLines, ctx)}</div>`;
}

function renderMathEnvironment(block: EnvBlock, ctx: CompileContext): string {
	const { env, args, bodyLines, startFile, startLine } = block;
	const numbered = !env.endsWith("*");
	const baseEnv = env.replace(/\*$/, "");
	const raw = bodyLines.map((l) => stripLineComment(l.text)).join("\n");

	// Multi-row environments (align, gather, flalign) support per-row \label and \nonumber/\notag
	if (baseEnv === "align" || baseEnv === "gather" || baseEnv === "flalign") {
		const rawRows = splitMathRows(raw);
		while (rawRows.length > 1 && rawRows[rawRows.length - 1]!.trim() === "") {
			rawRows.pop();
		}

		const leadingLabels = Array.from(args.matchAll(/\\label\{([^}]+)\}/g)).map((m) => m[1]!.trim());
		let anchorHtml = "";
		const processedRows: string[] = [];

		for (let idx = 0; idx < rawRows.length; idx++) {
			const row = rawRows[idx]!;
			const rowLabels = [
				...(idx === 0 ? leadingLabels : []),
				...Array.from(row.matchAll(/\\label\{([^}]+)\}/g)).map((m) => m[1]!.trim()),
			];
			const rowHasNoNumber = /\\(?:nonumber|notag)\b/.test(row);
			const manualTagMatch = row.match(/\\tag\*?\{([^}]+)\}/);
			const manualTag = manualTagMatch ? manualTagMatch[1]!.trim() : undefined;

			let cleanedRow = row
				.replace(/\\label\{[^}]+\}/g, "")
				.replace(/\\(?:nonumber|notag)\b/g, "")
				.trim();

			ctx.counters.equationTotal++;

			if (numbered && !rowHasNoNumber) {
				const eqNum = manualTag ?? nextEquationNumber(ctx);
				if (eqNum) {
					ctx.lastAnchor = { kind: "equation", number: eqNum };
					for (const key of rowLabels) {
						registerLabel(ctx, key, "equation", eqNum);
						anchorHtml += `<span id="label-${escapeHtml(key)}"></span>`;
					}
					if (!manualTagMatch && cleanedRow) {
						cleanedRow = `${cleanedRow} \\tag{${eqNum}}`;
					}
				} else {
					for (const key of rowLabels) {
						registerLabel(ctx, key, "equation", ctx.lastAnchor.number || "1");
						anchorHtml += `<span id="label-${escapeHtml(key)}"></span>`;
					}
					if (cleanedRow && !manualTagMatch) {
						cleanedRow = `${cleanedRow} \\notag`;
					}
				}
			} else {
				for (const key of rowLabels) {
					registerLabel(ctx, key, "equation", ctx.lastAnchor.number || "1");
					anchorHtml += `<span id="label-${escapeHtml(key)}"></span>`;
				}
				if (numbered && cleanedRow && !manualTagMatch) {
					cleanedRow = `${cleanedRow} \\notag`;
				}
			}

			processedRows.push(cleanedRow);
		}

		const katexEnv =
			baseEnv === "gather" ? (numbered ? "gather" : "gather*") : numbered ? "align" : "align*";
		const katexTex = `\\begin{${katexEnv}}\n${processedRows.join(" \\\\\n")}\n\\end{${katexEnv}}`;

		return `<div class="tex-equation-row tex-equation-multiline" ${sourceAttrs(startFile, startLine)}>
		${anchorHtml}
		<div class="tex-equation-body">${renderKatex(katexTex, true, ctx)}</div>
	</div>`;
	}

	// Single-equation environments (equation, equation*, multline, multline*)
	const labelMatches = [
		...Array.from(args.matchAll(/\\label\{([^}]+)\}/g)),
		...Array.from(raw.matchAll(/\\label\{([^}]+)\}/g)),
	];
	const manualTagMatch = raw.match(/\\tag\*?\{([^}]+)\}/);
	const manualTag = manualTagMatch ? manualTagMatch[1]!.trim() : undefined;
	const hasNoNumber = /\\(?:nonumber|notag)\b/.test(raw);
	const cleanedMath = raw
		.replace(/\\label\{[^}]+\}/g, "")
		.replace(/\\(?:nonumber|notag)\b/g, "")
		.replace(/\\tag\*?\{[^}]+\}/g, "")
		.trim();

	ctx.counters.equationTotal++;
	let eqNum = "";
	if (numbered && !hasNoNumber) {
		eqNum = manualTag ?? nextEquationNumber(ctx);
		ctx.lastAnchor = { kind: "equation", number: eqNum };
	}

	let anchorHtml = "";
	for (const lm of labelMatches) {
		const key = lm[1]!.trim();
		registerLabel(ctx, key, "equation", eqNum || ctx.lastAnchor.number || "1");
		anchorHtml += `<span id="label-${escapeHtml(key)}"></span>`;
	}

	const katexTex =
		baseEnv === "equation" ? cleanedMath : `\\begin{gathered}${cleanedMath}\\end{gathered}`;

	return `<div class="tex-equation-row" ${sourceAttrs(startFile, startLine)}>
		${anchorHtml}
		<div class="tex-equation-body">${renderKatex(katexTex, true, ctx)}</div>
		${eqNum ? `<div class="tex-equation-num">(${escapeHtml(eqNum)})</div>` : ""}
	</div>`;
}

function renderListEnvironment(block: EnvBlock, ctx: CompileContext): string {
	const { env, bodyLines, startFile, startLine } = block;
	const items: Array<{ label?: string; lines: SourceLine[]; line: number; file: string }> = [];
	let current: { label?: string; lines: SourceLine[]; line: number; file: string } | null = null;
	let nestedDepth = 0;

	for (const src of bodyLines) {
		const stripped = stripLineComment(src.text);
		const trimmed = stripped.trim();

		if (/^\\begin\{(itemize|enumerate|description)\}/.test(trimmed)) {
			nestedDepth++;
			if (current) current.lines.push(src);
			continue;
		}
		if (/^\\end\{(itemize|enumerate|description)\}/.test(trimmed)) {
			nestedDepth = Math.max(0, nestedDepth - 1);
			if (current) current.lines.push(src);
			continue;
		}

		if (nestedDepth === 0 && /^\\item\b/.test(trimmed)) {
			if (current) items.push(current);
			let rest = trimmed.slice("\\item".length);
			let label: string | undefined;
			const opt = readOptionalArg(rest, 0);
			if (opt) {
				label = opt[0];
				rest = rest.slice(opt[1]);
			}
			current = {
				label,
				lines: rest.trim() ? [{ file: src.file, line: src.line, text: rest.trim() }] : [],
				line: src.line,
				file: src.file,
			};
			continue;
		}

		if (current) {
			current.lines.push(src);
		}
	}
	if (current) items.push(current);

	if (env === "description") {
		const inner = items
			.map(
				(item) =>
					`<div class="tex-desc-item" ${sourceAttrs(item.file, item.line)}><dt>${item.label ? renderInline(item.label, ctx) : ""}</dt><dd>${renderBlocks(item.lines, ctx)}</dd></div>`,
			)
			.join("\n");
		return `<dl class="tex-description" ${sourceAttrs(startFile, startLine)}>${inner}</dl>`;
	}

	const tag = env === "enumerate" ? "ol" : "ul";
	const inner = items
		.map((item) => {
			const body = renderBlocks(item.lines, ctx);
			if (item.label) {
				return `<li class="tex-custom-item" ${sourceAttrs(item.file, item.line)}><span class="tex-item-label">${renderInline(item.label, ctx)}</span><div>${body}</div></li>`;
			}
			return `<li ${sourceAttrs(item.file, item.line)}>${body}</li>`;
		})
		.join("\n");

	return `<${tag} class="tex-list tex-${env}" ${sourceAttrs(startFile, startLine)}>${inner}</${tag}>`;
}

function renderFloatEnvironment(
	block: EnvBlock,
	kind: "figure" | "table",
	ctx: CompileContext,
): string {
	const { bodyLines, startFile, startLine } = block;
	if (kind === "figure") ctx.counters.figure++;
	else ctx.counters.table++;

	const num = kind === "figure" ? `${ctx.counters.figure}` : `${ctx.counters.table}`;
	let captionHtml = "";
	const filteredLines: SourceLine[] = [];
	const floatLabels: string[] = [];

	for (const line of bodyLines) {
		const stripped = stripLineComment(line.text).trim();
		if (stripped.startsWith("\\caption")) {
			let pos = "\\caption".length;
			const opt = readOptionalArg(stripped, pos);
			if (opt) pos = opt[1];
			const arg = readBracedArg(stripped, pos);
			if (arg) {
				captionHtml = renderInline(arg[0], ctx);
				const trailingLabel = stripped.slice(arg[1]).match(/\\label\{([^}]+)\}/);
				if (trailingLabel) floatLabels.push(trailingLabel[1]!);
				continue;
			}
		}
		const onlyLabel = stripped.match(/^\\label\{([^}]+)\}\s*$/);
		if (onlyLabel) {
			floatLabels.push(onlyLabel[1]!);
			continue;
		}
		filteredLines.push(line);
	}

	ctx.lastAnchor = {
		kind,
		number: num,
		title: kind === "figure" ? "Figure" : "Table",
	};

	let anchors = "";
	for (const k of floatLabels) {
		registerLabel(ctx, k, kind, num);
		anchors += `<span id="label-${escapeHtml(k)}"></span>`;
	}

	const labelTitle = kind === "figure" ? "Figure" : "Table";
	const innerHtml = renderBlocks(filteredLines, ctx);
	const sep = ctx.outputConfig.floats.captionSeparator;
	let captionBlock = "";
	if (captionHtml) {
		if (sep === "period") {
			captionBlock = `<figcaption class="tex-caption"><strong class="tex-caption-label">${labelTitle} ${num}.</strong> ${captionHtml}</figcaption>`;
		} else if (sep === "quad") {
			captionBlock = `<figcaption class="tex-caption"><strong class="tex-caption-label">${labelTitle} ${num}</strong>&emsp;${captionHtml}</figcaption>`;
		} else if (sep === "newline") {
			captionBlock = `<figcaption class="tex-caption"><strong class="tex-caption-label">${labelTitle} ${num}</strong><br />${captionHtml}</figcaption>`;
		} else {
			captionBlock = `<figcaption class="tex-caption"><strong class="tex-caption-label">${labelTitle} ${num}:</strong> ${captionHtml}</figcaption>`;
		}
	}
	const captionPos =
		kind === "table"
			? ctx.outputConfig.floats.tableCaptionPosition
			: ctx.outputConfig.floats.figureCaptionPosition;

	return `<figure class="tex-float tex-float-${kind}" ${sourceAttrs(startFile, startLine)}>
		${anchors}
		${captionPos === "top" ? captionBlock : ""}
		<div class="tex-float-content">${innerHtml}</div>
		${captionPos === "bottom" ? captionBlock : ""}
	</figure>`;
}

function renderTabular(block: EnvBlock, ctx: CompileContext): string {
	const { args, bodyLines, startFile, startLine } = block;
	// Parse column spec {lccr}
	const specArg = readBracedArg(args, 0) ?? readBracedArg(args, args.indexOf("{"));
	const rawSpec = specArg ? specArg[0] : "lll";
	const alignments: Array<"left" | "center" | "right"> = [];
	for (let i = 0; i < rawSpec.length; i++) {
		const ch = rawSpec[i]!;
		if (ch === "l" || ch === "X") alignments.push("left");
		else if (ch === "c") alignments.push("center");
		else if (ch === "r") alignments.push("right");
		else if (ch === "p" || ch === "m" || ch === "b") {
			alignments.push("left");
			const widthArg = readBracedArg(rawSpec, i + 1);
			if (widthArg) i = widthArg[1] - 1;
		}
	}

	const joined = bodyLines.map((l) => stripLineComment(l.text)).join("\n");
	// Split rows on \\ outside braces
	const rawRows = joined.split(/\\\\(?:\[[^\]]*\])?/);
	const rowsHtml: string[] = [];
	let isHeaderRow = true;

	for (const rawRow of rawRows) {
		let row = rawRow.trim();
		if (!row) continue;

		const hasTopRule = /\\(toprule|hline)\b/.test(row);
		const hasMidRule = /\\midrule\b/.test(row);
		const hasBottomRule = /\\bottomrule\b/.test(row);

		row = row
			.replace(/\\(toprule|midrule|bottomrule|hline)\b/g, "")
			.replace(/\\cline\{[^}]+\}/g, "")
			.replace(/\\cmidrule(?:\([^)]*\))?\{[^}]+\}/g, "")
			.trim();

		if (!row) continue;

		const cells = splitTableCells(row);
		const cellTag = isHeaderRow && (hasTopRule || rowsHtml.length === 0) ? "th" : "td";
		const rowClasses = [
			hasTopRule ? "tex-tr-top" : "",
			hasMidRule ? "tex-tr-mid" : "",
			hasBottomRule ? "tex-tr-bottom" : "",
		]
			.filter(Boolean)
			.join(" ");

		let colIdx = 0;
		const cellsHtml = cells
			.map((rawCell) => {
				const cell = rawCell.trim();
				const mcMatch = cell.match(/^\\multicolumn\{(\d+)\}\{([^}]*)\}\{/);
				if (mcMatch) {
					const span = Number.parseInt(mcMatch[1]!, 10) || 1;
					const alignSpec = mcMatch[2]!;
					const contentArg = readBracedArg(cell, mcMatch[0].length - 1);
					const align = alignSpec.includes("c")
						? "center"
						: alignSpec.includes("r")
							? "right"
							: "left";
					colIdx += span;
					return `<${cellTag} colspan="${span}" style="text-align:${align}">${contentArg ? renderInline(contentArg[0], ctx) : ""}</${cellTag}>`;
				}
				const align = alignments[colIdx] ?? "left";
				colIdx++;
				return `<${cellTag} style="text-align:${align}">${renderInline(cell, ctx)}</${cellTag}>`;
			})
			.join("");

		rowsHtml.push(`<tr class="${rowClasses}">${cellsHtml}</tr>`);
		if (isHeaderRow) isHeaderRow = false;
	}

	return `<div class="tex-table-wrap" ${sourceAttrs(startFile, startLine)}>
		<table class="tex-table"><tbody>${rowsHtml.join("\n")}</tbody></table>
	</div>`;
}

function splitTableCells(row: string): string[] {
	const cells: string[] = [];
	let current = "";
	let depth = 0;
	for (let i = 0; i < row.length; i++) {
		const ch = row[i]!;
		if (ch === "\\" && i + 1 < row.length) {
			current += ch + row[i + 1]!;
			i++;
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}" && depth > 0) depth--;
		else if (ch === "&" && depth === 0) {
			cells.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	cells.push(current);
	return cells;
}

function resolveAssetDataUrl(
	asset: ProjectFile | undefined,
	requestedPath: string,
	assetMap?: Map<string, string>,
): string | undefined {
	if (asset?.binaryDataUrl) return sanitizeImageDataUrl(asset.binaryDataUrl);
	if (!assetMap) return undefined;
	if (asset) {
		const byAssetPath = assetMap.get(normalizePath(asset.path)) ?? assetMap.get(asset.path);
		if (byAssetPath) return sanitizeImageDataUrl(byAssetPath);
	}
	const fallback = assetMap.get(normalizePath(requestedPath)) ?? assetMap.get(requestedPath);
	return sanitizeImageDataUrl(fallback);
}

function renderIncludeGraphics(
	line: string,
	file: string,
	lineNum: number,
	ctx: CompileContext,
): string {
	const match = line.match(/\\includegraphics(?:\[([^\]]*)\])?\{([^}]+)\}/);
	if (!match) return "";
	const opts = match[1] ?? "";
	const imgPath = match[2]!.trim();

	let widthStyle = "";
	const widthMatch = opts.match(/width\s*=\s*([0-9.]+)\\(textwidth|linewidth|columnwidth)/);
	if (widthMatch) {
		const rawFactor = Number.parseFloat(widthMatch[1]!);
		if (Number.isFinite(rawFactor)) {
			const pct = Math.min(100, Math.max(15, rawFactor * 100));
			widthStyle = `style="width:${pct}%"`;
		}
	}

	const asset = resolveProjectFile(ctx.project, imgPath, "", ctx.outputConfig.floats.graphicsPaths);
	if (ctx.config.draftMode) {
		return `<div class="tex-figure-placeholder tex-draft-box" ${sourceAttrs(file, lineNum)}>
		<div class="tex-figure-placeholder-icon">&#9635;</div>
		<div class="tex-figure-placeholder-path">[Draft] ${escapeHtml(imgPath)}</div>
		<div class="tex-figure-placeholder-hint">Draft mode active &mdash; image rendering skipped.</div>
	</div>`;
	}
	const binaryUrl = resolveAssetDataUrl(asset, imgPath, ctx.assetMap);
	if (binaryUrl) {
		return `<div class="tex-figure-img" ${sourceAttrs(file, lineNum)}><img src="${escapeHtml(binaryUrl)}" alt="${escapeHtml(imgPath)}" referrerpolicy="no-referrer" ${widthStyle} /></div>`;
	}
	if (asset?.path.endsWith(".svg") && asset.content.trim().startsWith("<svg")) {
		const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(asset.content)}`;
		return `<div class="tex-figure-img" ${sourceAttrs(file, lineNum)}><img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(imgPath)}" referrerpolicy="no-referrer" ${widthStyle} /></div>`;
	}

	return `<div class="tex-figure-placeholder" ${sourceAttrs(file, lineNum)}>
		<div class="tex-figure-placeholder-icon">&#9635;</div>
		<div class="tex-figure-placeholder-path">${escapeHtml(imgPath)}</div>
		<div class="tex-figure-placeholder-hint">Upload "${escapeHtml(imgPath)}" in the Files panel to render the image.</div>
	</div>`;
}

function renderBeamerFrame(block: EnvBlock, ctx: CompileContext): string {
	const { args, bodyLines, startFile, startLine } = block;
	ctx.counters.frame++;
	const slideNum = ctx.counters.frame;

	let title = "";
	let subtitle = "";

	let pos = 0;
	const opt = readOptionalArg(args, pos);
	if (opt) pos = opt[1];
	const t1 = readBracedArg(args, pos);
	if (t1) {
		title = t1[0];
		const t2 = readBracedArg(args, t1[1]);
		if (t2) subtitle = t2[0];
	}

	const contentLines: SourceLine[] = [];
	for (const line of bodyLines) {
		const trimmed = stripLineComment(line.text).trim();
		if (trimmed.startsWith("\\frametitle")) {
			const arg = readBracedArg(trimmed, "\\frametitle".length);
			if (arg) {
				title = arg[0];
				continue;
			}
		}
		if (trimmed.startsWith("\\framesubtitle")) {
			const arg = readBracedArg(trimmed, "\\framesubtitle".length);
			if (arg) {
				subtitle = arg[0];
				continue;
			}
		}
		contentLines.push(line);
	}

	if (title) {
		ctx.outline.push({
			id: `slide-${slideNum}`,
			title: stripLatexPlain(title),
			level: 1,
			number: `${slideNum}`,
			file: startFile,
			line: startLine,
		});
	}

	return `<section id="slide-${slideNum}" class="tex-slide" ${sourceAttrs(startFile, startLine)}>
		${
			title
				? `<header class="tex-slide-header">
				<h2 class="tex-slide-title">${renderInline(title, ctx)}</h2>
				${subtitle ? `<p class="tex-slide-subtitle">${renderInline(subtitle, ctx)}</p>` : ""}
			</header>`
				: ""
		}
		<div class="tex-slide-body">${renderBlocks(contentLines, ctx)}</div>
		<footer class="tex-slide-footer">
			<span>${escapeHtml(stripLatexPlain(ctx.metadata.title || ctx.project.name))}</span>
			<span>${slideNum}</span>
		</footer>
	</section>`;
}

function renderManualBibliography(block: EnvBlock, ctx: CompileContext): string {
	const { bodyLines, startFile, startLine } = block;
	const items: Array<{ key: string; text: string }> = [];
	let current: { key: string; lines: string[] } | null = null;

	for (const line of bodyLines) {
		const trimmed = stripLineComment(line.text).trim();
		const m = trimmed.match(/^\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}(.*)$/);
		if (m) {
			if (current) items.push({ key: current.key, text: current.lines.join(" ") });
			current = { key: m[1]!.trim(), lines: m[2]?.trim() ? [m[2].trim()] : [] };
		} else if (current && trimmed) {
			current.lines.push(trimmed);
		}
	}
	if (current) items.push({ key: current.key, text: current.lines.join(" ") });

	// Register manual bibitems so \cite resolves them cleanly
	for (const item of items) {
		if (!ctx.bibByKey.has(item.key)) {
			ctx.bibByKey.set(item.key, {
				key: item.key,
				type: "misc",
				fields: { title: item.text },
				file: startFile,
				line: startLine,
			});
		}
		if (!ctx.citedOrder.includes(item.key)) ctx.citedOrder.push(item.key);
	}

	const rows = items
		.map(
			(item, idx) =>
				`<li id="bib-${escapeHtml(item.key)}" value="${idx + 1}"><span class="tex-bib-num">[${idx + 1}]</span> <span>${renderInline(item.text, ctx)}</span></li>`,
		)
		.join("\n");

	return `<section class="tex-bibliography" ${sourceAttrs(startFile, startLine)}>
		<h2 class="tex-heading tex-section">References</h2>
		<ol class="tex-bib-list">${rows}</ol>
	</section>`;
}

function renderBibliographySection(ctx: CompileContext): string {
	const keys = ctx.citedOrder.length > 0 ? ctx.citedOrder : Array.from(ctx.bibByKey.keys());
	const validEntries = keys
		.map((k) => ({ key: k, entry: ctx.bibByKey.get(k) }))
		.filter((x): x is { key: string; entry: BibEntry } => Boolean(x.entry));

	if (validEntries.length === 0) return "";

	const style = ctx.config.citationStyle;
	const sortOrder = ctx.outputConfig.bibliography.sortOrder;
	const explicitSort = ctx.resolvedOutput.provenance["bibliography.sortOrder"]?.layer !== "default";
	const shouldSortAlpha = explicitSort
		? sortOrder === "alphabetical" || sortOrder === "author-year"
		: style === "apa" || style === "chicago";
	const orderedEntries = shouldSortAlpha
		? [...validEntries].sort((a, b) => {
				const aKey = (a.entry.fields.author || a.entry.fields.editor || a.key).toLowerCase();
				const bKey = (b.entry.fields.author || b.entry.fields.editor || b.key).toLowerCase();
				const cmp = aKey.localeCompare(bKey);
				if (cmp !== 0) return cmp;
				return (a.entry.fields.year || "").localeCompare(b.entry.fields.year || "");
			})
		: validEntries;

	const items = orderedEntries
		.map(
			({ key, entry }, idx) =>
				`<li id="bib-${escapeHtml(key)}" class="tex-bib-item tex-bib-${style}">${formatBibliographyItem(entry, idx + 1, style)}</li>`,
		)
		.join("\n");
	const heading = escapeHtml(ctx.outputConfig.bibliography.heading || "References");

	return `<h2 class="tex-heading tex-section">${heading}</h2><ol class="tex-bib-list tex-bib-style-${style}">${items}</ol>`;
}

function stripLatexPlain(raw: string): string {
	return raw
		.replace(/\\[a-zA-Z]+\*?\{([^}]*)\}/g, "$1")
		.replace(/\\[a-zA-Z]+\*?/g, "")
		.replace(/[{}]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function countWords(lines: SourceLine[]): number {
	const text = lines
		.map((l) => stripLineComment(l.text))
		.join(" ")
		.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, " ")
		.replace(/[{}$&^_~\\]/g, " ");
	const matches = text.match(/\b[A-Za-z0-9'-]+\b/g);
	return matches ? matches.length : 0;
}

/**
 * Compiles an entire multi-file LaTeX project into source-mapped HTML,
 * outline metadata, cross-reference tables, bibliography indices, and diagnostics.
 * Pure TypeScript with zero DOM dependency — safe to run inside a Web Worker or Node tests.
 */
export function compileProject(
	project: Project,
	config?: Partial<CompileConfig>,
	workspaceSharedBib?: string,
	assetMap?: Map<string, string>,
): CompileResult {
	const resolvedRoot =
		resolveProjectFile(project, project.rootFile, "") ??
		resolveProjectFile(project, project.rootFile, ".tex") ??
		resolveProjectFile(project, project.rootFile, ".md") ??
		project.files.find((f) => f.kind === "tex" || f.kind === "md");

	if (
		resolvedRoot?.kind === "md" ||
		/\.(?:md|markdown|qmd)$/i.test(resolvedRoot?.path ?? project.rootFile)
	) {
		const mdResult = compileMarkdownProject(project, config, workspaceSharedBib, assetMap);
		const mdCfg = mergeCompileConfig(stripUntrustedRemoteConfig(project.compileConfig), config);
		if (mdCfg.extensionLintRules && mdCfg.extensionLintRules.length > 0) {
			const extDiags: Diagnostic[] = [];
			for (const file of project.files) {
				if (file.kind === "md") {
					extDiags.push(...runExtensionLintRules(file, mdCfg.extensionLintRules));
				}
			}
			if (extDiags.length > 0) {
				const mergedDiags = [...mdResult.diagnostics, ...extDiags];
				return {
					...mdResult,
					ok: !mergedDiags.some((d) => d.severity === "error"),
					diagnostics: mergedDiags,
				};
			}
		}
		return mdResult;
	}

	const startedAt = performance.now();
	const cfg = mergeCompileConfig(stripUntrustedRemoteConfig(project.compileConfig), config);
	const logs: string[] = [];
	let cacheHits = 0;
	let cacheMisses = 0;

	logs.push(
		`OpenTeX Compiler v1.2 — engine=${cfg.engineId}, flavor=${cfg.texFlavor}, style=${cfg.citationStyle}, paper=${cfg.paperSize}${cfg.draftMode ? ", draft=on" : ""}${cfg.strictLint ? ", strict=on" : ""} — root: ${project.rootFile}`,
	);

	// 1. Preprocess, resolve opentex.toml, merge macros, and parse BibTeX files (cached)
	const preprocessStart = performance.now();
	const pre = preprocessProject(project);

	const configFile = findProjectConfigFile(project);
	let parsedToml = undefined;
	if (configFile) {
		const cfgHash = hashString(configFile.content);
		const cachedCfg = outputConfigCache.get(cfgHash);
		if (cachedCfg !== undefined) {
			cacheHits++;
			parsedToml = cachedCfg;
		} else {
			cacheMisses++;
			parsedToml = parseProjectConfigToml(configFile.content);
			outputConfigCache.set(cfgHash, parsedToml);
		}
	}

	const resolvedOutput = resolveOutputConfig({
		tomlText: configFile?.content,
		parsedToml,
		activeProfile: cfg.activeProfile ?? project.activeProfile,
		projectCompileConfig: cfg as unknown as Record<string, unknown>,
		inlineMeta: pre.metadata.inlineConfig,
		documentClassKind: pre.metadata.documentClass,
		trustLocalBuild: false,
	});
	const outCfg = resolvedOutput.config;

	// Sync resolved output config into effective CompileConfig
	cfg.citationStyle = outCfg.bibliography.style;
	cfg.paperSize = outCfg.layout.paper === "letter" ? "letter" : "a4";
	cfg.draftMode = outCfg.build.draftMode;
	cfg.strictLint = outCfg.build.strictLint;
	cfg.texFlavor = outCfg.build.texFlavor;
	cfg.activeProfile = resolvedOutput.activeProfile;

	const classProvLayer = resolvedOutput.provenance["document.class"]?.layer;
	const effectiveRawClass =
		classProvLayer === "toml" || classProvLayer === "profile" || classProvLayer === "override"
			? outCfg.document.class
			: pre.metadata.rawClass;
	const effectiveDocClass =
		classProvLayer === "toml" || classProvLayer === "profile" || classProvLayer === "override"
			? mapRawClassToKind(outCfg.document.class)
			: pre.metadata.documentClass;

	logs.push(
		`Loaded ${pre.includedFiles.length} TeX file(s); class=${effectiveRawClass} (${effectiveDocClass})${resolvedOutput.hasTomlFile ? `; opentex.toml profile=${resolvedOutput.activeProfile}` : ""}`,
	);

	// Merge custom workspace/project macros and opentex.toml [math.macros] / [math.operators]
	const normalizedCustomMacros: Record<string, string> = {};
	for (const [rawKey, body] of Object.entries(cfg.customMacros)) {
		const trimmed = rawKey.trim();
		if (!trimmed) continue;
		const key = trimmed.startsWith("\\") ? trimmed : `\\${trimmed}`;
		normalizedCustomMacros[key] = body;
	}
	const configMacros: Record<string, string> = {};
	for (const [rawKey, body] of Object.entries(outCfg.math.macros)) {
		const trimmed = rawKey.trim();
		if (!trimmed) continue;
		const key = trimmed.startsWith("\\") ? trimmed : `\\${trimmed}`;
		configMacros[key] = body;
	}
	for (const [rawKey, body] of Object.entries(outCfg.math.operators)) {
		const trimmed = rawKey.trim();
		if (!trimmed) continue;
		const key = trimmed.startsWith("\\") ? trimmed : `\\${trimmed}`;
		configMacros[key] = `\\operatorname{${body}}`;
	}
	const mergedMetadata: DocumentMetadata = {
		...pre.metadata,
		rawClass: effectiveRawClass,
		documentClass: effectiveDocClass,
		macros: {
			...pre.metadata.macros,
			...normalizedCustomMacros,
			...configMacros,
		},
	};

	const configDiagnostics: Diagnostic[] = [];
	let cfgDiagSeq = 0;
	for (const diag of resolvedOutput.diagnostics) {
		configDiagnostics.push({
			id: `cfg-${++cfgDiagSeq}`,
			severity: diag.severity,
			code: diag.code,
			file: diag.file,
			line: diag.line,
			column: diag.column,
			endColumn: diag.endColumn,
			message: diag.message,
			...(diag.hint ? { hint: diag.hint } : {}),
		});
	}
	for (const conflict of resolvedOutput.conflicts) {
		if (!conflict.overriddenByConfig) continue;
		configDiagnostics.push({
			id: `cfg-${++cfgDiagSeq}`,
			severity: "info",
			code: "I_CONFIG_OVERRIDE",
			file: conflict.inlineFile,
			line: conflict.inlineLine,
			column: 1,
			message: `'${conflict.inlineDirective}' is overridden by opentex.toml (${conflict.tomlPath} = ${JSON.stringify(conflict.effectiveValue)}).`,
			hint: 'Set [document] preamble_mode = "respect-inline" in opentex.toml to let inline directives win.',
		});
	}

	const bibByKey = new Map<string, BibEntry>();
	const bibEntries: BibEntry[] = [];
	for (const file of project.files) {
		if (file.kind === "bib") {
			const bibKey = `${file.path}:${hashString(file.content)}`;
			let parsed = bibtexCache.get(bibKey);
			if (parsed !== undefined) {
				cacheHits++;
			} else {
				cacheMisses++;
				parsed = parseBibTeX(file.content, file.path);
				bibtexCache.set(bibKey, parsed);
			}
			logs.push(`Parsed ${parsed.length} BibTeX entry(ies) from ${file.path}`);
			for (const entry of parsed) {
				bibByKey.set(entry.key, entry);
				bibEntries.push(entry);
			}
		}
	}

	if (workspaceSharedBib?.trim()) {
		const sharedKey = `workspace-shared.bib:${hashString(workspaceSharedBib)}`;
		let sharedParsed = bibtexCache.get(sharedKey);
		if (sharedParsed !== undefined) {
			cacheHits++;
		} else {
			cacheMisses++;
			sharedParsed = parseBibTeX(workspaceSharedBib, "workspace-shared.bib");
			bibtexCache.set(sharedKey, sharedParsed);
		}
		let inheritedCount = 0;
		for (const entry of sharedParsed) {
			if (!bibByKey.has(entry.key)) {
				bibByKey.set(entry.key, entry);
				bibEntries.push(entry);
				inheritedCount++;
			}
		}
		logs.push(
			`Inherited ${inheritedCount} BibTeX entry(ies) from workspace-shared.bib (${sharedParsed.length} parsed)`,
		);
	}
	const preprocessMs = roundMs(performance.now() - preprocessStart);

	// 2. Lint all project .tex files (cached per file path + content hash)
	const lintStart = performance.now();
	const lintDiagnostics: Diagnostic[] = [];
	for (const file of project.files) {
		if (file.kind === "tex") {
			const lintKey = `${file.path}:${hashString(file.content)}`;
			let fileDiags = lintCache.get(lintKey);
			if (fileDiags !== undefined) {
				cacheHits++;
			} else {
				cacheMisses++;
				fileDiags = lintTexFile(file);
				lintCache.set(lintKey, fileDiags);
			}
			lintDiagnostics.push(...fileDiags);
			if (cfg.extensionLintRules && cfg.extensionLintRules.length > 0) {
				lintDiagnostics.push(...runExtensionLintRules(file, cfg.extensionLintRules));
			}
		}
	}
	const lintMs = roundMs(performance.now() - lintStart);

	// 3. Render document body and resolve cross-references / citations
	const renderStart = performance.now();
	const ctx: CompileContext = {
		project,
		config: cfg,
		outputConfig: outCfg,
		resolvedOutput,
		metadata: mergedMetadata,
		assetMap,
		macroHash: hashMacros(mergedMetadata.macros),
		dataHash: hashDataFiles(project.files),
		cacheHits,
		cacheMisses,
		macroDepth: 0,
		macroExpansions: 0,
		macroOutputChars: 0,
		macroLimitWarned: false,
		blockDepth: 0,
		inlineDepth: 0,
		depthLimitWarned: false,
		hasTocSlot: false,
		hasBibSlot: false,
		outputLimitWarned: false,
		subequation: null,
		diagnostics: [...pre.diagnostics, ...configDiagnostics, ...lintDiagnostics],
		outline: [],
		labels: new Map(),
		bibByKey,
		citedOrder: [],
		citeSlots: [],
		refSlots: [],
		footnotes: [],
		counters: {
			chapter: 0,
			section: 0,
			subsection: 0,
			subsubsection: 0,
			equation: 0,
			equationTotal: 0,
			figure: 0,
			table: 0,
			theorem: 0,
			theoremByEnv: Object.create(null) as Record<string, number>,
			frame: 0,
			diag: 0,
			extEnvs: Object.create(null) as Record<string, number>,
		},
		inAppendix: false,
		lastAnchor: { kind: "section", number: "1" },
		refUsages: [],
		citeUsages: [],
		currentFile: project.rootFile,
		currentLine: 1,
		logs,
	};

	// Pass 1: Render AST body & collect labels, outline, citations, footnotes
	let bodyHtml = renderBlocks(pre.bodyLines, ctx);

	// Pass 2: Resolve TOC (first slot only), REF, CITE_SLOT, BIBLIOGRAPHY (first slot only), and footnotes
	const enforceHtmlBudget = (current: string): string => {
		if (current.length <= MAX_COMPILED_HTML_CHARS) return current;
		if (!ctx.outputLimitWarned) {
			ctx.outputLimitWarned = true;
			pushDiag(
				ctx,
				"warning",
				"W_OUTPUT_LIMIT",
				project.rootFile,
				1,
				`Compiled HTML output exceeded ${MAX_COMPILED_HTML_CHARS} characters and was truncated.`,
				"Reduce repeated generated blocks or split the document into smaller sections.",
			);
		}
		return `${current.slice(0, MAX_COMPILED_HTML_CHARS)}\n<p class="tex-p"><em>[Output truncated: exceeded maximum compiled HTML size limit]</em></p>`;
	};

	bodyHtml = enforceHtmlBudget(bodyHtml);

	// Auto-insert TOC when [structure].toc = true and no \tableofcontents command was written
	if (outCfg.structure.toc && !bodyHtml.includes("<!--OTX_TOC_SLOT-->")) {
		const headerClose = bodyHtml.indexOf("</header>");
		const tocSlot = '<nav class="tex-toc"><!--OTX_TOC_SLOT--></nav>';
		bodyHtml =
			headerClose !== -1
				? `${bodyHtml.slice(0, headerClose + "</header>".length)}\n${tocSlot}\n${bodyHtml.slice(headerClose + "</header>".length)}`
				: `${tocSlot}\n${bodyHtml}`;
	}

	if (bodyHtml.includes("<!--OTX_TOC_SLOT-->")) {
		const tocItems = ctx.outline
			.filter((item) => item.level <= outCfg.structure.tocDepth)
			.map(
				(item) =>
					`<li class="tex-toc-lvl-${item.level}"><a href="#${escapeHtml(item.id)}">${
						item.number ? `<span class="tex-toc-num">${escapeHtml(item.number)}</span>` : ""
					}<span>${escapeHtml(item.title)}</span></a></li>`,
			)
			.join("\n");
		const tocHtml = `<div class="tex-toc-title">Contents</div><ul class="tex-toc-list">${tocItems}</ul>`;
		let tocReplaced = false;
		bodyHtml = bodyHtml.replace(/<!--OTX_TOC_SLOT-->/g, () => {
			if (tocReplaced) return "";
			tocReplaced = true;
			if (bodyHtml.length + tocHtml.length > MAX_COMPILED_HTML_CHARS) {
				return tocHtml.slice(0, Math.max(0, MAX_COMPILED_HTML_CHARS - bodyHtml.length));
			}
			return tocHtml;
		});
		bodyHtml = enforceHtmlBudget(bodyHtml);
	}

	// Build citation number map
	const citeNumMap = new Map<string, number>();
	ctx.citedOrder.forEach((k, idx) => citeNumMap.set(k, idx + 1));

	// Resolve <!--OTX_REF_SLOT:idx-->
	const reportedMissingRefs = new Set<string>();
	bodyHtml = bodyHtml.replace(/<!--OTX_REF_SLOT:(\d+)-->/g, (_, rawIdx: string) => {
		const slot = ctx.refSlots[Number.parseInt(rawIdx, 10)];
		if (!slot) return "";
		const { kind, key } = slot;
		const label = ctx.labels.get(key);
		if (!label) {
			if (!reportedMissingRefs.has(key)) {
				reportedMissingRefs.add(key);
				const usage = ctx.refUsages.find((u) => u.key === key);
				pushDiag(
					ctx,
					"warning",
					"W_UNDEFINED_REF",
					usage?.file ?? project.rootFile,
					usage?.line ?? 1,
					`Undefined reference "\\${kind}{${key}}".`,
					`Add \\label{${key}} to the target section, equation, figure, or table.`,
				);
			}
			return `<span class="tex-ref-missing" title="Undefined reference: ${escapeHtml(key)}">[??]</span>`;
		}
		const num = escapeHtml(label.number || "?");
		let text = num;
		if (kind === "eqref") text = `(${num})`;
		else if (kind === "autoref") {
			const prefix = label.kind.charAt(0).toUpperCase() + label.kind.slice(1);
			text = `${prefix} ${num}`;
		}
		return `<a class="tex-ref" href="#label-${escapeHtml(key)}">${text}</a>`;
	});

	// Resolve <!--OTX_CITE_SLOT:idx-->
	const reportedMissingCites = new Set<string>();
	bodyHtml = bodyHtml.replace(/<!--OTX_CITE_SLOT:(\d+)-->/g, (_, rawIdx: string) => {
		const slot = ctx.citeSlots[Number.parseInt(rawIdx, 10)];
		if (!slot) return "";
		const entries = slot.keys.map((key) => {
			const entry = ctx.bibByKey.get(key);
			if (!entry && !reportedMissingCites.has(key)) {
				reportedMissingCites.add(key);
				const usage = ctx.citeUsages.find((u) => u.key === key);
				pushDiag(
					ctx,
					"warning",
					"W_UNDEFINED_CITE",
					usage?.file ?? project.rootFile,
					usage?.line ?? 1,
					`Undefined citation key "${key}".`,
					`Add an entry with key "${key}" to your .bib file.`,
				);
			}
			return {
				key,
				num: citeNumMap.get(key) ?? 1,
				entry,
			};
		});
		return formatInlineCitation(entries, cfg.citationStyle, slot.cmd, slot.note);
	});

	// Auto-append bibliography when [bibliography].files is declared and citations exist without \bibliography{}
	if (
		!bodyHtml.includes("<!--OTX_BIB_SLOT-->") &&
		outCfg.bibliography.files.length > 0 &&
		ctx.citedOrder.length > 0
	) {
		bodyHtml = `${bodyHtml}\n<section class="tex-bibliography"><!--OTX_BIB_SLOT--></section>`;
	}

	// Resolve <!--OTX_BIB_SLOT--> (first slot only; strip any subsequent duplicates)
	if (bodyHtml.includes("<!--OTX_BIB_SLOT-->")) {
		const bibHtml = renderBibliographySection(ctx);
		let bibReplaced = false;
		bodyHtml = bodyHtml.replace(/<!--OTX_BIB_SLOT-->/g, () => {
			if (bibReplaced) return "";
			bibReplaced = true;
			if (bodyHtml.length + bibHtml.length > MAX_COMPILED_HTML_CHARS) {
				return bibHtml.slice(0, Math.max(0, MAX_COMPILED_HTML_CHARS - bodyHtml.length));
			}
			return bibHtml;
		});
		bodyHtml = enforceHtmlBudget(bodyHtml);
	}

	// Append footnotes block if any footnotes exist
	if (ctx.footnotes.length > 0 && bodyHtml.length < MAX_COMPILED_HTML_CHARS) {
		const fnItems = ctx.footnotes
			.map(
				(fn) =>
					`<li id="fn-${fn.num}"><span class="tex-fn-num">${fn.num}.</span> ${fn.html} <a href="#fnref-${fn.num}" class="tex-fn-back" aria-label="Back to reference">&crarr;</a></li>`,
			)
			.join("\n");
		bodyHtml = enforceHtmlBudget(
			`${bodyHtml}\n<aside class="tex-footnotes"><hr class="tex-fn-rule" /><ol>${fnItems}</ol></aside>`,
		);
	}

	// Strict lint mode promotes all warnings to errors
	if (cfg.strictLint) {
		for (let i = 0; i < ctx.diagnostics.length; i++) {
			const diag = ctx.diagnostics[i]!;
			if (diag.severity === "warning") {
				ctx.diagnostics[i] = { ...diag, severity: "error" };
			}
		}
	}

	const defaultFont: DocumentFontFamily =
		mergedMetadata.documentClass === "beamer" || mergedMetadata.documentClass === "cv"
			? "ibm-plex-sans"
			: "computer-modern";
	const effectiveFont =
		outCfg.typography.font !== "auto"
			? outCfg.typography.font
			: (mergedMetadata.detectedFont ?? defaultFont);
	const effectiveFontSize =
		resolvedOutput.provenance["typography.fontSize"]?.layer !== "default"
			? outCfg.typography.fontSize
			: (mergedMetadata.detectedFontSize ?? outCfg.typography.fontSize);

	const classSet = new Set(resolvedOutput.docClasses);
	classSet.add(`tex-class-${mergedMetadata.documentClass}`);
	classSet.add(`tex-font-${effectiveFont}`);
	classSet.add(`tex-pt-${effectiveFontSize}`);
	if (
		outCfg.layout.columns === 2 ||
		mergedMetadata.classOptions.some((o) => o.toLowerCase() === "twocolumn")
	) {
		classSet.add("tex-twocolumn");
	}
	const docClasses = Array.from(classSet).join(" ");

	// Apply full CSS custom properties when opentex.toml or a non-default profile is active;
	// otherwise apply only vars whose backing field was explicitly configured (preserving legacy CSS defaults).
	const emitFullCssVars = resolvedOutput.hasTomlFile || resolvedOutput.activeProfile !== "default";
	const effectiveCssVars = emitFullCssVars
		? resolvedOutput.cssVars
		: Object.fromEntries(
				Object.entries(resolvedOutput.cssVars).filter(([varName]) => {
					const provMap: Record<string, string> = {
						"--tex-page-width": "layout.paper",
						"--tex-page-height": "layout.paper",
						"--tex-margin-top": "layout.marginTop",
						"--tex-margin-right": "layout.marginRight",
						"--tex-margin-bottom": "layout.marginBottom",
						"--tex-margin-left": "layout.marginLeft",
						"--tex-column-gap": "layout.columnGap",
						"--tex-font-size": "typography.fontSize",
						"--tex-line-height": "layout.lineSpacing",
						"--tex-par-indent": "layout.parIndent",
						"--tex-par-skip": "layout.parSkip",
						"--tex-font-body": "typography.font",
						"--tex-font-sans": "typography.sansFont",
						"--tex-font-mono": "typography.monoFont",
						"--tex-link-color": "bibliography.linkColor",
						"--tex-cite-color": "bibliography.citeColor",
						"--tex-url-color": "bibliography.urlColor",
						"--tex-figure-max-width": "floats.figureMaxWidth",
						"--tex-table-row-stretch": "tables.rowStretch",
						"--tex-code-font-size": "code.fontSize",
						"--tex-code-tab-size": "code.tabSize",
					};
					const fieldKey = provMap[varName];
					if (!fieldKey) return false;
					const layer = resolvedOutput.provenance[fieldKey]?.layer;
					return Boolean(layer && layer !== "default");
				}),
			);
	const styleAttr = formatCssVarsStyleAttr(effectiveCssVars);
	const html = styleAttr
		? `<article class="${docClasses}" style="${escapeHtml(styleAttr)}">${bodyHtml}</article>`
		: `<article class="${docClasses}">${bodyHtml}</article>`;
	const effectivePreamble = emitLatexPreamble(resolvedOutput, {
		includeDocumentClass: true,
		documentTitle: mergedMetadata.title,
		documentAuthor: mergedMetadata.author,
	});
	const renderMs = roundMs(performance.now() - renderStart);
	const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
	const wordCount = countWords(pre.bodyLines);
	const pageEstimate =
		mergedMetadata.documentClass === "beamer"
			? Math.max(1, ctx.counters.frame)
			: Math.max(1, Math.ceil(wordCount / 420));

	const totalCacheLookups = ctx.cacheHits + ctx.cacheMisses;
	const hitRatePct =
		totalCacheLookups > 0 ? Math.round((ctx.cacheHits / totalCacheLookups) * 100) : 0;
	const hasErrors = ctx.diagnostics.some((d) => d.severity === "error");
	logs.push(
		`Cache: ${ctx.cacheHits} hit(s), ${ctx.cacheMisses} miss(es) (${hitRatePct}% hit rate); stages: preprocess=${preprocessMs}ms, lint=${lintMs}ms, render=${renderMs}ms.`,
	);
	logs.push(
		`Finished in ${durationMs}ms — ${wordCount} words, ${ctx.diagnostics.length} diagnostic(s), ${ctx.labels.size} label(s).`,
	);

	return {
		ok: !hasErrors,
		html,
		metadata: mergedMetadata,
		diagnostics: ctx.diagnostics,
		outline: ctx.outline,
		labels: Array.from(ctx.labels.values()),
		citations: bibEntries,
		outputConfig: resolvedOutput,
		effectivePreamble,
		stats: {
			durationMs,
			wordCount,
			pageEstimate,
			equationCount: ctx.counters.equationTotal,
			citationCount: ctx.citedOrder.length,
			fileCount: project.files.length,
			cacheHits: ctx.cacheHits,
			cacheMisses: ctx.cacheMisses,
			stageTimings: {
				preprocessMs,
				lintMs,
				renderMs,
			},
		},
		logs,
	};
}
