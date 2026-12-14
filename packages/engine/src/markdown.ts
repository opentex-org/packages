import {
	type BibEntry,
	type CitationStyle,
	formatBibliographyItem,
	formatInlineCitation,
	parseBibTeX,
} from "@opentex/bibtex";
import {
	type InlinePreambleConfig,
	type OutputConfig,
	type ResolvedOutputConfig,
	emitLatexPreamble,
	findProjectConfigFile,
	formatCssVarsStyleAttr,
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
	outputConfigCache,
	tikzCache,
} from "./cache.js";
import {
	mergeCompileConfig,
	sanitizeImageDataUrl,
	stripUntrustedRemoteConfig,
} from "./compile-config.js";
import { type SourceLine, resolveProjectFile } from "./preprocess.js";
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
	type TheoremDef,
	normalizePath,
} from "./types.js";

interface FrontmatterData {
	title: string;
	subtitle: string;
	authors: string[];
	institute: string;
	date: string;
	abstract: string;
	abstractLine: number;
	bibliography: string[];
	citationStyle?: CitationStyle;
	fontFamily?: DocumentFontFamily;
	fontSize?: 10 | 11 | 12;
	numberSections: boolean;
	toc: boolean;
	macros: Record<string, string>;
	bodyStartLine: number;
}

interface ParsedFrontmatter {
	data: FrontmatterData;
	bodyLines: SourceLine[];
}

interface FootnoteDef {
	id: string;
	text: string;
	file: string;
	line: number;
}

const MAX_MD_RENDER_DEPTH = 32;
const MAX_LATEX_FOOTNOTE_EXPANSIONS = 200;
const MAX_LATEX_FOOTNOTE_DEPTH = 8;
const MAX_LATEX_OUTPUT_CHARS = 2 * 1024 * 1024;
const MAX_MD_MACRO_BODY_CHARS = 256;

const MD_CITE_STICKY_RE = /\\(cite|citep|citet|parencite|textcite)(?:\[([^\]]*)\])?\{([^}]+)\}/y;
const MD_REF_STICKY_RE = /\\(ref|eqref|autoref)\{([^}]+)\}/y;
const MD_LOGO_STICKY_RE = /\\(LaTeX|TeX)(?:\{\}|\b)/y;
const MD_FN_REF_STICKY_RE = /\[\^([A-Za-z0-9_-]+)\](?!:)/y;
const MD_AT_TOKEN_STICKY_RE = /[A-Za-z][A-Za-z0-9_:-]*/y;
const MD_LATEX_PASSTHROUGH_STICKY_RE =
	/\\(?:cite|citep|citet|parencite|textcite)(?:\[[A-Za-z0-9_:,.\s;-]*\])?\{[A-Za-z0-9_:,.\s-]+\}|\\(?:ref|eqref|autoref)\{[A-Za-z0-9_:-]+\}|\\(?:LaTeX|TeX)(?:\{\})?/y;
const MD_LATEX_AT_REF_STICKY_RE = /(?:sec|eq|fig|tab|thm):[A-Za-z0-9_:-]+/iy;

function isClosingFence(trimmedLine: string, fenceChar: string, fenceLen: number): boolean {
	if (trimmedLine.length < fenceLen) return false;
	for (let i = 0; i < trimmedLine.length; i++) {
		if (trimmedLine[i] !== fenceChar) return false;
	}
	return true;
}

function extractExternalImageHost(rawUrl: string): string {
	try {
		return new URL(rawUrl).hostname;
	} catch {
		return "";
	}
}

interface MarkdownContext {
	project: Project;
	config: CompileConfig;
	outputConfig: OutputConfig;
	resolvedOutput: ResolvedOutputConfig;
	citationStyle: CitationStyle;
	numberSections: boolean;
	minHeadingLevel: number;
	metadata: DocumentMetadata;
	assetMap?: Map<string, string>;
	macroHash: string;
	dataHash: string;
	cacheHits: number;
	cacheMisses: number;
	blockDepth: number;
	inlineDepth: number;
	depthLimitWarned: boolean;
	diagnostics: Diagnostic[];
	outline: OutlineItem[];
	labels: Map<string, LabelEntry>;
	bibByKey: Map<string, BibEntry>;
	citedOrder: string[];
	citeSlots: Array<{ cmd: string; keys: string[]; note: string }>;
	refSlots: Array<{ kind: "ref" | "eqref" | "autoref" | "mdref"; key: string }>;
	footnoteDefs: Map<string, FootnoteDef>;
	footnoteOrder: string[];
	footnoteRendered: Map<string, { num: number; html: string }>;
	counters: {
		section: number;
		subsection: number;
		subsubsection: number;
		equation: number;
		figure: number;
		table: number;
		theorem: number;
		diag: number;
	};
	refUsages: Array<{
		key: string;
		kind: "ref" | "eqref" | "autoref" | "mdref";
		file: string;
		line: number;
	}>;
	citeUsages: Array<{ key: string; file: string; line: number }>;
	hasManualReferencesHeading: boolean;
	currentFile: string;
	currentLine: number;
	logs: string[];
}

const VALID_CITATION_STYLES = new Set<CitationStyle>(["ieee", "apa", "chicago", "acm", "plain"]);

const DEFAULT_THEOREMS: Record<string, TheoremDef> = {
	theorem: { env: "theorem", title: "Theorem", numbered: true },
	lemma: { env: "lemma", title: "Lemma", numbered: true },
	proposition: { env: "proposition", title: "Proposition", numbered: true },
	corollary: { env: "corollary", title: "Corollary", numbered: true },
	definition: { env: "definition", title: "Definition", numbered: true },
	example: { env: "example", title: "Example", numbered: true },
	remark: { env: "remark", title: "Remark", numbered: false },
	conjecture: { env: "conjecture", title: "Conjecture", numbered: true },
};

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

function formatToday(): string {
	return new Date().toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});
}

function pushDiag(
	ctx: MarkdownContext,
	severity: Diagnostic["severity"],
	code: string,
	file: string,
	line: number,
	message: string,
	hint?: string,
) {
	ctx.diagnostics.push({
		id: `md-${++ctx.counters.diag}`,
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
	ctx: MarkdownContext,
	key: string,
	kind: LabelKind,
	number: string,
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
		kind,
		number,
		title,
		file: ctx.currentFile,
		line: ctx.currentLine,
	});
}

function unquoteYamlScalar(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
		return trimmed.slice(1, -1).replace(/''/g, "'");
	}
	if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
		return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\n/g, "\n");
	}
	return trimmed;
}

function parseYamlInlineList(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
		const single = unquoteYamlScalar(trimmed);
		return single ? [single] : [];
	}
	const inner = trimmed.slice(1, -1);
	const items: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i]!;
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
				current += ch + inner[i + 1]!;
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === ",") {
			const val = unquoteYamlScalar(current);
			if (val) items.push(val);
			current = "";
			continue;
		}
		current += ch;
	}
	const tail = unquoteYamlScalar(current);
	if (tail) items.push(tail);
	return items;
}

function parseYamlBool(raw: string, fallback: boolean): boolean {
	const lower = unquoteYamlScalar(raw).toLowerCase();
	if (lower === "true" || lower === "yes" || lower === "on") return true;
	if (lower === "false" || lower === "no" || lower === "off") return false;
	return fallback;
}

function normalizeCitationStyle(raw: string): CitationStyle | undefined {
	const cleaned = unquoteYamlScalar(raw)
		.toLowerCase()
		.replace(/\.csl$/i, "")
		.trim() as CitationStyle;
	return VALID_CITATION_STYLES.has(cleaned) ? cleaned : undefined;
}

const FRONTMATTER_FONT_MAP: Record<string, DocumentFontFamily> = {
	"computer-modern": "computer-modern",
	"computer modern": "computer-modern",
	"latin-modern": "computer-modern",
	"latin modern": "computer-modern",
	lmodern: "computer-modern",
	cmbright: "computer-modern",
	cm: "computer-modern",
	stix: "stix",
	stix2: "stix",
	"stix-two": "stix",
	"stix two": "stix",
	newtxtext: "stix",
	mathptmx: "stix",
	times: "stix",
	"source-serif": "source-serif",
	"source serif": "source-serif",
	"source-serif-4": "source-serif",
	"source serif 4": "source-serif",
	sourceserifpro: "source-serif",
	palatino: "source-serif",
	mathpazo: "source-serif",
	libertine: "source-serif",
	ebgaramond: "source-serif",
	charter: "source-serif",
	bookman: "source-serif",
	"ibm-plex-sans": "ibm-plex-sans",
	"ibm plex sans": "ibm-plex-sans",
	"ibm-plex": "ibm-plex-sans",
	plex: "ibm-plex-sans",
	helvet: "ibm-plex-sans",
	inter: "ibm-plex-sans",
	sfdefault: "ibm-plex-sans",
	fira: "ibm-plex-sans",
	sans: "ibm-plex-sans",
};

function normalizeDocumentFont(raw: string): DocumentFontFamily | undefined {
	const cleaned = unquoteYamlScalar(raw).toLowerCase().trim();
	return Object.hasOwn(FRONTMATTER_FONT_MAP, cleaned) ? FRONTMATTER_FONT_MAP[cleaned] : undefined;
}

function normalizeDocumentFontSize(raw: string): 10 | 11 | 12 | undefined {
	const cleaned = unquoteYamlScalar(raw).toLowerCase().replace(/pt$/i, "").trim();
	if (cleaned === "10") return 10;
	if (cleaned === "11") return 11;
	if (cleaned === "12") return 12;
	return undefined;
}

function normalizeMacroKey(rawKey: string): string {
	const cleaned = unquoteYamlScalar(rawKey).trim();
	if (!cleaned) return "";
	return cleaned.startsWith("\\") ? cleaned : `\\${cleaned}`;
}

function parseFrontmatter(source: string, file: string): ParsedFrontmatter {
	const cleanedSource = source.replace(/^\uFEFF/, "");
	const rawLines = cleanedSource.split(/\r?\n/);

	const data: FrontmatterData = {
		title: "",
		subtitle: "",
		authors: [],
		institute: "",
		date: "",
		abstract: "",
		abstractLine: 1,
		bibliography: [],
		numberSections: true,
		toc: false,
		macros: {},
		bodyStartLine: 1,
	};

	const toSourceLines = (startIdx: number): SourceLine[] =>
		rawLines.slice(startIdx).map((text, idx) => ({
			file,
			line: startIdx + idx + 1,
			text,
		}));

	if ((rawLines[0] ?? "").trim() !== "---") {
		return { data, bodyLines: toSourceLines(0) };
	}

	let endIdx = -1;
	for (let i = 1; i < rawLines.length; i++) {
		const t = (rawLines[i] ?? "").trim();
		if (t === "---" || t === "...") {
			endIdx = i;
			break;
		}
	}

	if (endIdx === -1) {
		return { data, bodyLines: toSourceLines(0) };
	}

	let i = 1;
	while (i < endIdx) {
		const rawLine = rawLines[i] ?? "";
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith("#")) {
			i++;
			continue;
		}

		const kvMatch = rawLine.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
		if (!kvMatch) {
			i++;
			continue;
		}

		const key = kvMatch[1]!.toLowerCase();
		const rest = (kvMatch[2] ?? "").trim();
		const keyLineNum = i + 1;

		// Multiline block scalar (| or >)
		if (rest === "|" || rest === "|-" || rest === ">" || rest === ">-") {
			const isFolded = rest.startsWith(">");
			const blockLines: string[] = [];
			i++;
			while (i < endIdx) {
				const sub = rawLines[i] ?? "";
				if (sub.trim() === "") {
					blockLines.push("");
					i++;
					continue;
				}
				if (/^\s+/.test(sub)) {
					blockLines.push(sub);
					i++;
					continue;
				}
				break;
			}
			const nonEmptyIndents = blockLines
				.filter((l) => l.trim().length > 0)
				.map((l) => l.match(/^(\s*)/)?.[1]?.length ?? 0);
			const minIndent = nonEmptyIndents.length > 0 ? Math.min(...nonEmptyIndents) : 0;
			const dedented = blockLines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l));
			const joined = isFolded
				? dedented
						.join("\n")
						.replace(/([^\n])\n([^\n])/g, "$1 $2")
						.trim()
				: dedented.join("\n").trim();

			if (key === "abstract") {
				data.abstract = joined;
				data.abstractLine = keyLineNum;
			} else if (key === "title") {
				data.title = joined;
			} else if (key === "subtitle") {
				data.subtitle = joined;
			}
			continue;
		}

		// Nested YAML block (list or map) when rest is empty
		if (rest === "") {
			const nestedLines: string[] = [];
			i++;
			while (i < endIdx) {
				const sub = rawLines[i] ?? "";
				if (sub.trim() === "" || sub.trim().startsWith("#")) {
					i++;
					continue;
				}
				if (/^\s+/.test(sub)) {
					nestedLines.push(sub);
					i++;
					continue;
				}
				break;
			}

			if (key === "author" || key === "authors") {
				for (const nl of nestedLines) {
					const itemMatch = nl.trim().match(/^-\s+(.*)$/);
					if (!itemMatch) continue;
					const itemVal = itemMatch[1]!.trim();
					const nameObj = itemVal.match(/^name\s*:\s*(.*)$/i);
					const resolved = unquoteYamlScalar(nameObj ? nameObj[1]! : itemVal);
					if (resolved) data.authors.push(resolved);
				}
			} else if (key === "bibliography") {
				for (const nl of nestedLines) {
					const itemMatch = nl.trim().match(/^-\s+(.*)$/);
					if (!itemMatch) continue;
					const val = unquoteYamlScalar(itemMatch[1]!);
					if (val) data.bibliography.push(val);
				}
			} else if (key === "institute" || key === "affiliation") {
				const vals: string[] = [];
				for (const nl of nestedLines) {
					const itemMatch = nl.trim().match(/^-\s+(.*)$/);
					const val = unquoteYamlScalar(itemMatch ? itemMatch[1]! : nl.trim());
					if (val) vals.push(val);
				}
				if (vals.length > 0) data.institute = vals.join("; ");
			} else if (key === "macros") {
				for (const nl of nestedLines) {
					const trimmedSub = nl.trim();
					const colonIdx = trimmedSub.indexOf(":");
					if (colonIdx === -1) continue;
					const rawMacroKey = trimmedSub.slice(0, colonIdx).trim();
					const rawMacroVal = trimmedSub.slice(colonIdx + 1).trim();
					const normKey = normalizeMacroKey(rawMacroKey);
					const normVal = unquoteYamlScalar(rawMacroVal);
					if (normKey && normVal) {
						data.macros[normKey] = normVal;
					}
				}
			}
			continue;
		}

		// Inline key: value
		switch (key) {
			case "title":
				data.title = unquoteYamlScalar(rest);
				break;
			case "subtitle":
				data.subtitle = unquoteYamlScalar(rest);
				break;
			case "author":
			case "authors":
				data.authors.push(...parseYamlInlineList(rest));
				break;
			case "institute":
			case "affiliation":
				data.institute = parseYamlInlineList(rest).join("; ");
				break;
			case "date":
				data.date = unquoteYamlScalar(rest);
				break;
			case "abstract":
				data.abstract = unquoteYamlScalar(rest);
				data.abstractLine = keyLineNum;
				break;
			case "bibliography":
				data.bibliography.push(...parseYamlInlineList(rest));
				break;
			case "citation-style":
			case "csl":
				data.citationStyle = normalizeCitationStyle(rest);
				break;
			case "fontfamily":
			case "font-family":
			case "font_family":
				data.fontFamily = normalizeDocumentFont(rest);
				break;
			case "fontsize":
			case "font-size":
			case "font_size":
				data.fontSize = normalizeDocumentFontSize(rest);
				break;
			case "number-sections":
			case "number_sections":
			case "numbersections":
				data.numberSections = parseYamlBool(rest, true);
				break;
			case "toc":
			case "table-of-contents":
				data.toc = parseYamlBool(rest, false);
				break;
		}
		i++;
	}

	data.bodyStartLine = endIdx + 2;
	return { data, bodyLines: toSourceLines(endIdx + 1) };
}

interface ParsedAttrs {
	id?: string;
	unnumbered: boolean;
	width?: string;
	caption?: string;
}

function parseAttrBlock(raw: string): ParsedAttrs {
	const attrs: ParsedAttrs = { unnumbered: false };
	const idMatch = raw.match(/#([A-Za-z0-9_:-]+)/);
	if (idMatch) {
		attrs.id = idMatch[1]!;
	}
	if (/(?:^|\s)(?:\.unnumbered|-)(?:\s|$)/.test(raw)) {
		attrs.unnumbered = true;
	}
	const widthMatch = raw.match(/width\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s}]+))/i);
	if (widthMatch) {
		attrs.width = (widthMatch[1] ?? widthMatch[2] ?? widthMatch[3] ?? "").trim();
	}
	const captionMatch = raw.match(/caption\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
	if (captionMatch) {
		attrs.caption = (captionMatch[1] ?? captionMatch[2] ?? "").trim();
	}
	return attrs;
}

function extractTrailingAttrs(raw: string): { text: string; attrs: ParsedAttrs } {
	const trimmed = raw.trim();
	if (!trimmed.endsWith("}")) {
		return { text: trimmed, attrs: { unnumbered: false } };
	}
	const openIdx = trimmed.lastIndexOf("{");
	if (openIdx === -1) {
		return { text: trimmed, attrs: { unnumbered: false } };
	}
	const attrBody = trimmed.slice(openIdx + 1, trimmed.length - 1);
	if (!attrBody || attrBody.includes("}")) {
		return { text: trimmed, attrs: { unnumbered: false } };
	}
	// Only treat as attribute block if it contains #id, .class, key=val, or lone -
	if (
		/#[A-Za-z0-9_:-]+/.test(attrBody) ||
		/\.unnumbered/.test(attrBody) ||
		/^\s*-\s*$/.test(attrBody) ||
		/[A-Za-z]+\s*=/.test(attrBody)
	) {
		return { text: trimmed.slice(0, openIdx).trim(), attrs: parseAttrBlock(attrBody) };
	}
	return { text: trimmed, attrs: { unnumbered: false } };
}

function roundMs(value: number): number {
	return Math.max(0, Math.round(value * 100) / 100);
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

function renderKatexMath(tex: string, displayMode: boolean, ctx: MarkdownContext): string {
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
		pushDiag(ctx, "warning", "W_MATH_RENDER", ctx.currentFile, ctx.currentLine, msg);
		return `<span class="tex-math-error">${escapeHtml(cleaned)}</span>`;
	}
}

function prepareDisplayMathTex(raw: string): string {
	const trimmed = raw.trim();
	if (!/\\begin\{/.test(trimmed) && trimmed.includes("&") && trimmed.includes("\\\\")) {
		return `\\begin{aligned}\n${trimmed}\n\\end{aligned}`;
	}
	return trimmed;
}

function stripMarkdownPlain(raw: string): string {
	return raw
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/\*([^*]+)\*/g, "$1")
		.replace(/_([^_]+)_/g, "$1")
		.replace(/~~([^~]+)~~/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/\$([^$]+)\$/g, "$1")
		.replace(/\\label\{[^}]+\}/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function parseWidthPercentage(rawWidth: string | undefined): number | undefined {
	if (!rawWidth) return undefined;
	const pctMatch = rawWidth.match(/^([0-9.]+)\s*%$/);
	if (pctMatch) {
		const val = Number.parseFloat(pctMatch[1]!);
		if (Number.isFinite(val)) return Math.min(100, Math.max(10, val));
	}
	const fracMatch = rawWidth.match(/^([0-9.]+)(?:\\(?:textwidth|linewidth|columnwidth))?$/);
	if (fracMatch) {
		const val = Number.parseFloat(fracMatch[1]!);
		if (Number.isFinite(val)) {
			const pct = val <= 1 ? val * 100 : val;
			return Math.min(100, Math.max(10, pct));
		}
	}
	return undefined;
}

function extractFootnoteDefinitions(lines: SourceLine[]): {
	bodyLines: SourceLine[];
	defs: Map<string, FootnoteDef>;
} {
	const defs = new Map<string, FootnoteDef>();
	const bodyLines: SourceLine[] = [];
	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;
	let inDisplayMath = false;

	let i = 0;
	while (i < lines.length) {
		const src = lines[i]!;
		const trimmed = src.text.trim();

		if (!inDisplayMath) {
			const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
			if (fenceMatch) {
				const marker = fenceMatch[1]!;
				if (!inFence) {
					inFence = true;
					fenceChar = marker[0]!;
					fenceLen = marker.length;
				} else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
					inFence = false;
				}
				bodyLines.push(src);
				i++;
				continue;
			}
		}

		if (inFence) {
			bodyLines.push(src);
			i++;
			continue;
		}

		if (trimmed.startsWith("$$")) {
			const afterOpen = trimmed.slice(2);
			if (!afterOpen.includes("$$")) {
				inDisplayMath = !inDisplayMath;
			}
			bodyLines.push(src);
			i++;
			continue;
		}

		if (inDisplayMath) {
			bodyLines.push(src);
			i++;
			continue;
		}

		const fnMatch = src.text.match(/^\[\^([A-Za-z0-9_-]+)\]:\s*(.*)$/);
		if (fnMatch) {
			const id = fnMatch[1]!;
			const parts: string[] = [fnMatch[2]!.trim()];
			const startLine = src.line;
			const startFile = src.file;
			i++;
			while (i < lines.length) {
				const next = lines[i]!;
				if (/^(?:\s{2,}|\t)\S/.test(next.text)) {
					parts.push(next.text.trim());
					i++;
					continue;
				}
				break;
			}
			defs.set(id, {
				id,
				text: parts.filter(Boolean).join(" "),
				file: startFile,
				line: startLine,
			});
			continue;
		}

		bodyLines.push(src);
		i++;
	}

	return { bodyLines, defs };
}

function detectMinHeadingLevel(lines: SourceLine[]): number {
	let minLevel = 6;
	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;

	for (const src of lines) {
		const trimmed = src.text.trim();
		const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
		if (fenceMatch) {
			const marker = fenceMatch[1]!;
			if (!inFence) {
				inFence = true;
				fenceChar = marker[0]!;
				fenceLen = marker.length;
			} else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
				inFence = false;
			}
			continue;
		}
		if (inFence) continue;

		const hMatch = trimmed.match(/^(#{1,6})\s+/);
		if (hMatch) {
			const lvl = hMatch[1]!.length;
			if (lvl < minLevel) minLevel = lvl;
		}
	}

	return minLevel <= 6 ? minLevel : 1;
}

interface MdDelimCacheEntry {
	text: string;
	kind: "bracket" | "paren";
	matches: Int32Array;
}

const mdDelimCache: MdDelimCacheEntry[] = [];

function buildBracketMatchTable(text: string): Int32Array {
	const matches = new Int32Array(text.length);
	matches.fill(-1);
	const stack: number[] = [];
	let minFailedTickLen = Number.POSITIVE_INFINITY;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === "`") {
			let tickLen = 1;
			while (text[i + tickLen] === "`") tickLen++;
			if (tickLen < minFailedTickLen) {
				const closeTick = text.indexOf("`".repeat(tickLen), i + tickLen);
				if (closeTick !== -1) {
					i = closeTick + tickLen - 1;
					continue;
				}
				minFailedTickLen = tickLen;
			}
			i += tickLen - 1;
			continue;
		}
		if (ch === "[") {
			stack.push(i);
		} else if (ch === "]" && stack.length > 0) {
			const openIdx = stack.pop()!;
			matches[openIdx] = i;
		}
	}
	return matches;
}

function buildParenMatchTable(text: string): Int32Array {
	const matches = new Int32Array(text.length);
	matches.fill(-1);
	const stack: number[] = [];
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === "(") {
			stack.push(i);
		} else if (ch === ")" && stack.length > 0) {
			const openIdx = stack.pop()!;
			matches[openIdx] = i;
		}
	}
	return matches;
}

function findMatchingBracket(text: string, openIdx: number): number {
	for (let c = 0; c < mdDelimCache.length; c++) {
		const entry = mdDelimCache[c]!;
		if (entry.text === text && entry.kind === "bracket") {
			return entry.matches[openIdx] ?? -1;
		}
	}

	let depth = 0;
	let minFailedTickLen = Number.POSITIVE_INFINITY;
	for (let i = openIdx; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === "`") {
			let tickLen = 1;
			while (text[i + tickLen] === "`") tickLen++;
			if (tickLen < minFailedTickLen) {
				const closeTick = text.indexOf("`".repeat(tickLen), i + tickLen);
				if (closeTick !== -1) {
					i = closeTick + tickLen - 1;
					continue;
				}
				minFailedTickLen = tickLen;
			}
			i += tickLen - 1;
			continue;
		}
		if (ch === "[") depth++;
		else if (ch === "]") {
			depth--;
			if (depth === 0) return i;
		}
	}

	if (text.length >= 128) {
		const matches = buildBracketMatchTable(text);
		if (mdDelimCache.length >= 4) mdDelimCache.shift();
		mdDelimCache.push({ text, kind: "bracket", matches });
	}
	return -1;
}

function findMatchingParen(text: string, openIdx: number): number {
	for (let c = 0; c < mdDelimCache.length; c++) {
		const entry = mdDelimCache[c]!;
		if (entry.text === text && entry.kind === "paren") {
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
		if (ch === "(") depth++;
		else if (ch === ")") {
			depth--;
			if (depth === 0) return i;
		}
	}

	if (text.length >= 128) {
		const matches = buildParenMatchTable(text);
		if (mdDelimCache.length >= 4) mdDelimCache.shift();
		mdDelimCache.push({ text, kind: "paren", matches });
	}
	return -1;
}

function parsePandocCitationGroup(inner: string): { keys: string[]; note: string } | null {
	const parts = inner
		.split(";")
		.map((p) => p.trim())
		.filter(Boolean);
	if (parts.length === 0) return null;

	const keys: string[] = [];
	const notes: string[] = [];

	for (const part of parts) {
		const m = part.match(/^(?:[^@]*?\s)?-?@([A-Za-z][A-Za-z0-9_:-]*)(.*)$/);
		if (!m) return null;
		const key = m[1]!.replace(/[.:-]+$/, "");
		if (!key) return null;
		// Do not confuse cross-reference prefixes with citations inside brackets
		if (/^(?:sec|eq|fig|tab|thm):/i.test(key)) return null;
		keys.push(key);

		const tail = (m[2] ?? "").trim().replace(/^,\s*/, "").trim();
		if (tail) notes.push(tail);
	}

	if (keys.length === 0) return null;
	return { keys, note: notes.join("; ") };
}

function registerFootnoteUsage(id: string, ctx: MarkdownContext): number {
	const existing = ctx.footnoteRendered.get(id);
	if (existing) return existing.num;

	const num = ctx.footnoteOrder.length + 1;
	ctx.footnoteOrder.push(id);
	const def = ctx.footnoteDefs.get(id);
	// Reserve entry before rendering body to avoid infinite recursion on self-referencing footnotes
	ctx.footnoteRendered.set(id, { num, html: "" });
	const html = def ? renderMdInline(def.text, ctx) : escapeHtml(id);
	ctx.footnoteRendered.set(id, { num, html });
	return num;
}

function findClosingDelimiter(input: string, startIdx: number, delim: string): number {
	const dLen = delim.length;
	let minFailedTickLen = Number.POSITIVE_INFINITY;
	let noMoreSingleDollar = false;
	for (let i = startIdx; i <= input.length - dLen; i++) {
		const ch = input[i]!;
		if (ch === "\\" && i + 1 < input.length) {
			i++;
			continue;
		}
		if (ch === "`") {
			let tickLen = 1;
			while (input[i + tickLen] === "`") tickLen++;
			if (tickLen < minFailedTickLen) {
				const closeTick = input.indexOf("`".repeat(tickLen), i + tickLen);
				if (closeTick !== -1) {
					i = closeTick + tickLen - 1;
					continue;
				}
				minFailedTickLen = tickLen;
			}
			i += tickLen - 1;
			continue;
		}
		if (ch === "$" && delim !== "$" && !noMoreSingleDollar) {
			let j = i + 1;
			while (j < input.length) {
				if (input[j] === "\\") {
					j += 2;
					continue;
				}
				if (input[j] === "$") break;
				j++;
			}
			if (j < input.length && input[j] === "$") {
				i = j;
				continue;
			}
			noMoreSingleDollar = true;
		}
		if (input.startsWith(delim, i)) {
			// Avoid matching single * inside **
			if (dLen === 1 && (delim === "*" || delim === "_")) {
				if (input[i + 1] === delim) {
					i++;
					continue;
				}
				if (delim === "_" && i + 1 < input.length && /[A-Za-z0-9]/.test(input[i + 1]!)) {
					continue;
				}
			}
			return i;
		}
	}
	return -1;
}

function warnMdRecursionLimit(ctx: MarkdownContext): void {
	if (ctx.depthLimitWarned) return;
	ctx.depthLimitWarned = true;
	pushDiag(
		ctx,
		"warning",
		"W_RECURSION_LIMIT",
		ctx.currentFile,
		ctx.currentLine,
		`Maximum nesting depth (${MAX_MD_RENDER_DEPTH}) exceeded; deeper content rendered as plain text.`,
		"Reduce deeply nested blockquotes, lists, or inline formatting.",
	);
}

function renderMdInline(input: string, ctx: MarkdownContext): string {
	if (ctx.inlineDepth >= MAX_MD_RENDER_DEPTH) {
		warnMdRecursionLimit(ctx);
		return escapeHtml(input);
	}

	ctx.inlineDepth++;
	try {
		let out = "";
		let i = 0;
		const len = input.length;
		let minFailedTickLen = Number.POSITIVE_INFINITY;
		let noMoreDoubleDollar = false;
		let noMoreInlineMathClose = false;
		const failedDelims = new Set<string>();

		while (i < len) {
			const ch = input[i]!;

			// Backslash: LaTeX commands (\cite, \ref, \eqref, \autoref, \LaTeX, \TeX) or Markdown escapes
			if (ch === "\\" && i + 1 < len) {
				MD_CITE_STICKY_RE.lastIndex = i;
				const citeMatch = MD_CITE_STICKY_RE.exec(input);
				if (citeMatch) {
					const cmd = citeMatch[1]!;
					const note = (citeMatch[2] ?? "").trim();
					const keys = citeMatch[3]!
						.split(",")
						.map((k) => k.trim())
						.filter(Boolean);
					for (const k of keys) {
						ctx.citeUsages.push({ key: k, file: ctx.currentFile, line: ctx.currentLine });
						if (!ctx.citedOrder.includes(k)) ctx.citedOrder.push(k);
					}
					const slotIdx = ctx.citeSlots.length;
					ctx.citeSlots.push({ cmd, keys, note });
					out += `<!--OTX_CITE_SLOT:${slotIdx}-->`;
					i += citeMatch[0].length;
					continue;
				}

				MD_REF_STICKY_RE.lastIndex = i;
				const refMatch = MD_REF_STICKY_RE.exec(input);
				if (refMatch) {
					const kind = refMatch[1] as "ref" | "eqref" | "autoref";
					const key = refMatch[2]!.trim();
					ctx.refUsages.push({ key, kind, file: ctx.currentFile, line: ctx.currentLine });
					const slotIdx = ctx.refSlots.length;
					ctx.refSlots.push({ kind, key });
					out += `<!--OTX_REF_SLOT:${slotIdx}-->`;
					i += refMatch[0].length;
					continue;
				}

				MD_LOGO_STICKY_RE.lastIndex = i;
				const logoMatch = MD_LOGO_STICKY_RE.exec(input);
				if (logoMatch) {
					out +=
						logoMatch[1] === "LaTeX"
							? '<span class="tex-logo">L<span class="tex-logo-a">A</span>T<span class="tex-logo-e">E</span>X</span>'
							: '<span class="tex-logo">T<span class="tex-logo-e">E</span>X</span>';
					i += logoMatch[0].length;
					continue;
				}

				const next = input[i + 1]!;
				if ("\\`*_{}[]()#+-.!$|@~<>".includes(next)) {
					out += escapeHtml(next);
					i += 2;
					continue;
				}
			}

			// Inline code spans: `code` or ``code``
			if (ch === "`") {
				let tickLen = 1;
				while (input[i + tickLen] === "`") tickLen++;
				if (tickLen < minFailedTickLen) {
					const delim = "`".repeat(tickLen);
					const closeIdx = input.indexOf(delim, i + tickLen);
					if (closeIdx !== -1) {
						const codeContent = input.slice(i + tickLen, closeIdx);
						const trimmedCode =
							codeContent.length >= 2 &&
							codeContent.startsWith(" ") &&
							codeContent.endsWith(" ") &&
							codeContent.trim().length > 0
								? codeContent.slice(1, -1)
								: codeContent;
						out += `<code class="tex-inline-code">${escapeHtml(trimmedCode)}</code>`;
						i = closeIdx + tickLen;
						continue;
					}
					minFailedTickLen = tickLen;
				}
				out += "`".repeat(tickLen);
				i += tickLen;
				continue;
			}

			// Display math inline $$...$$
			if (!noMoreDoubleDollar && ch === "$" && input[i + 1] === "$") {
				const end = input.indexOf("$$", i + 2);
				if (end !== -1) {
					const math = input.slice(i + 2, end);
					ctx.counters.equation++;
					out += `<div class="tex-display-math">${renderKatexMath(prepareDisplayMathTex(math), true, ctx)}</div>`;
					i = end + 2;
					continue;
				}
				noMoreDoubleDollar = true;
			}

			// Inline math $...$
			if (!noMoreInlineMathClose && ch === "$" && i + 1 < len && !/\s/.test(input[i + 1]!)) {
				let j = i + 1;
				let found = -1;
				while (j < len) {
					if (input[j] === "\\") {
						j += 2;
						continue;
					}
					if (input[j] === "$") {
						const prevChar = input[j - 1] ?? "";
						const nextChar = input[j + 1] ?? "";
						if (!/\s/.test(prevChar) && !/[0-9]/.test(nextChar)) {
							found = j;
							break;
						}
					}
					j++;
				}
				if (found !== -1) {
					const math = input.slice(i + 1, found);
					out += renderKatexMath(math, false, ctx);
					i = found + 1;
					continue;
				}
				noMoreInlineMathClose = true;
			}

			// Inline image ![alt](url)
			if (ch === "!" && input[i + 1] === "[") {
				const closeBracket = findMatchingBracket(input, i + 1);
				if (closeBracket !== -1 && input[closeBracket + 1] === "(") {
					const closeParen = findMatchingParen(input, closeBracket + 1);
					if (closeParen !== -1) {
						const alt = input.slice(i + 2, closeBracket);
						const rawTarget = input.slice(closeBracket + 2, closeParen).trim();
						const urlPart = rawTarget.split(/\s+/)[0] ?? "";
						const asset = resolveProjectFile(ctx.project, urlPart, "");
						const binaryUrl =
							resolveAssetDataUrl(asset, urlPart, ctx.assetMap) ?? sanitizeImageDataUrl(urlPart);
						if (binaryUrl) {
							out += `<img src="${escapeHtml(binaryUrl)}" alt="${escapeHtml(alt)}" referrerpolicy="no-referrer" />`;
						} else if (
							asset?.path.toLowerCase().endsWith(".svg") &&
							asset.content.trim().startsWith("<svg")
						) {
							const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(asset.content)}`;
							out += `<img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(alt)}" referrerpolicy="no-referrer" />`;
						} else if (/^https?:\/\//i.test(urlPart)) {
							const externalHost = extractExternalImageHost(urlPart);
							const label = alt || externalHost || "External image";
							const hostSuffix = externalHost && alt ? ` (${externalHost})` : "";
							out += `<span class="tex-external-img-blocked" title="External image blocked for privacy">[External image: ${escapeHtml(label)}${escapeHtml(hostSuffix)}]</span>`;
						} else {
							out += `<span class="tex-inline-code">${escapeHtml(alt || urlPart)}</span>`;
						}
						i = closeParen + 1;
						continue;
					}
				}
			}

			// Footnote ref [^id], Link [text](url), or Pandoc citation [@key; @key2]
			if (ch === "[") {
				MD_FN_REF_STICKY_RE.lastIndex = i;
				const fnMatch = MD_FN_REF_STICKY_RE.exec(input);
				if (fnMatch) {
					const num = registerFootnoteUsage(fnMatch[1]!, ctx);
					out += `<sup class="tex-footnote-ref"><a href="#fn-${num}" id="fnref-${num}">${num}</a></sup>`;
					i += fnMatch[0].length;
					continue;
				}

				const closeBracket = findMatchingBracket(input, i);
				if (closeBracket !== -1) {
					const inner = input.slice(i + 1, closeBracket);

					// Link [text](url)
					if (input[closeBracket + 1] === "(") {
						const closeParen = findMatchingParen(input, closeBracket + 1);
						if (closeParen !== -1) {
							const rawTarget = input.slice(closeBracket + 2, closeParen).trim();
							const urlToken = rawTarget.replace(/\s+"[^"]*"$/, "").trim();
							const safeUrl = sanitizeUrl(urlToken);
							const targetAttrs = safeUrl.startsWith("#")
								? ""
								: ' target="_blank" rel="noopener noreferrer"';
							out += `<a class="tex-link" href="${safeUrl}"${targetAttrs}>${renderMdInline(inner, ctx)}</a>`;
							i = closeParen + 1;
							continue;
						}
					}

					// Pandoc citation group [@k1; @k2] or [@key, p. 42]
					if (inner.includes("@")) {
						const parsedCite = parsePandocCitationGroup(inner);
						if (parsedCite) {
							for (const k of parsedCite.keys) {
								ctx.citeUsages.push({ key: k, file: ctx.currentFile, line: ctx.currentLine });
								if (!ctx.citedOrder.includes(k)) ctx.citedOrder.push(k);
							}
							const slotIdx = ctx.citeSlots.length;
							ctx.citeSlots.push({ cmd: "cite", keys: parsedCite.keys, note: parsedCite.note });
							out += `<!--OTX_CITE_SLOT:${slotIdx}-->`;
							i = closeBracket + 1;
							continue;
						}
					}
				}
			}

			// Cross-references (@sec:key, @eq:key, @fig:key, @tab:key, @thm:key) & narrative citations (@key)
			if (ch === "@") {
				const prevChar = i > 0 ? input[i - 1]! : "";
				// Never match inside emails or identifiers (e.g. a@b.com)
				if (!prevChar || !/[A-Za-z0-9._%+-]/.test(prevChar)) {
					MD_AT_TOKEN_STICKY_RE.lastIndex = i + 1;
					const atMatch = MD_AT_TOKEN_STICKY_RE.exec(input);
					if (atMatch) {
						const rawToken = atMatch[0]!.replace(/[.:-]+$/, "");
						if (rawToken) {
							if (/^(?:sec|eq|fig|tab|thm):/i.test(rawToken)) {
								ctx.refUsages.push({
									key: rawToken,
									kind: "mdref",
									file: ctx.currentFile,
									line: ctx.currentLine,
								});
								const slotIdx = ctx.refSlots.length;
								ctx.refSlots.push({ kind: "mdref", key: rawToken });
								out += `<!--OTX_REF_SLOT:${slotIdx}-->`;
								i += 1 + rawToken.length;
								continue;
							}
							// Narrative citation ONLY when key exists in project .bib or workspaceSharedBib
							if (ctx.bibByKey.has(rawToken)) {
								ctx.citeUsages.push({
									key: rawToken,
									file: ctx.currentFile,
									line: ctx.currentLine,
								});
								if (!ctx.citedOrder.includes(rawToken)) ctx.citedOrder.push(rawToken);
								const slotIdx = ctx.citeSlots.length;
								ctx.citeSlots.push({ cmd: "citet", keys: [rawToken], note: "" });
								out += `<!--OTX_CITE_SLOT:${slotIdx}-->`;
								i += 1 + rawToken.length;
								continue;
							}
						}
					}
				}
			}

			// Strikethrough ~~text~~
			if (ch === "~" && input[i + 1] === "~" && !failedDelims.has("~~")) {
				const end = findClosingDelimiter(input, i + 2, "~~");
				if (end !== -1 && end > i + 2) {
					out += `<del class="tex-md-strike">${renderMdInline(input.slice(i + 2, end), ctx)}</del>`;
					i = end + 2;
					continue;
				}
				if (end === -1) failedDelims.add("~~");
			}

			// Bold+Italic ***text*** or ___text___
			if (
				(ch === "*" && input[i + 1] === "*" && input[i + 2] === "*") ||
				(ch === "_" &&
					input[i + 1] === "_" &&
					input[i + 2] === "_" &&
					(i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]!)))
			) {
				const delim = ch.repeat(3);
				if (!failedDelims.has(delim)) {
					const end = findClosingDelimiter(input, i + 3, delim);
					if (end !== -1 && end > i + 3) {
						out += `<strong><em>${renderMdInline(input.slice(i + 3, end), ctx)}</em></strong>`;
						i = end + 3;
						continue;
					}
					if (end === -1) failedDelims.add(delim);
				}
			}

			// Bold **text** or __text__
			if (
				(ch === "*" && input[i + 1] === "*") ||
				(ch === "_" && input[i + 1] === "_" && (i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]!)))
			) {
				const delim = ch.repeat(2);
				if (!failedDelims.has(delim)) {
					const end = findClosingDelimiter(input, i + 2, delim);
					if (end !== -1 && end > i + 2) {
						out += `<strong>${renderMdInline(input.slice(i + 2, end), ctx)}</strong>`;
						i = end + 2;
						continue;
					}
					if (end === -1) failedDelims.add(delim);
				}
			}

			// Italic *text* or _text_
			if (
				!failedDelims.has(ch) &&
				((ch === "*" && i + 1 < len && !/\s/.test(input[i + 1]!)) ||
					(ch === "_" &&
						(i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]!)) &&
						i + 1 < len &&
						!/\s/.test(input[i + 1]!)))
			) {
				const end = findClosingDelimiter(input, i + 1, ch);
				if (end !== -1 && end > i + 1 && !/\s/.test(input[end - 1]!)) {
					out += `<em>${renderMdInline(input.slice(i + 1, end), ctx)}</em>`;
					i = end + 1;
					continue;
				}
				if (end === -1) failedDelims.add(ch);
			}

			// Smart dashes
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

			out += escapeHtml(ch);
			i++;
		}

		return out;
	} finally {
		ctx.inlineDepth--;
	}
}

function isGfmDelimiterRow(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
	const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
	const cells = stripped.split("|");
	if (cells.length === 0) return false;
	return cells.every((c) => /^\s*:?-{1,}:?\s*$/.test(c));
}

function parseTableAlignments(delimiterLine: string): Array<"left" | "center" | "right"> {
	const stripped = delimiterLine.trim().replace(/^\|/, "").replace(/\|$/, "");
	return stripped.split("|").map((raw) => {
		const c = raw.trim();
		const left = c.startsWith(":");
		const right = c.endsWith(":");
		if (left && right) return "center";
		if (right) return "right";
		return "left";
	});
}

function splitGfmRow(line: string): string[] {
	let s = line.trim();
	if (s.startsWith("|")) s = s.slice(1);
	if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);

	const cells: string[] = [];
	let current = "";
	let inCode = false;
	let inMath = false;

	for (let i = 0; i < s.length; i++) {
		const ch = s[i]!;
		if (ch === "\\" && i + 1 < s.length) {
			if (s[i + 1] === "|") {
				current += "|";
				i++;
				continue;
			}
			current += ch + s[i + 1]!;
			i++;
			continue;
		}
		if (ch === "`") {
			inCode = !inCode;
			current += ch;
			continue;
		}
		if (ch === "$" && !inCode) {
			inMath = !inMath;
			current += ch;
			continue;
		}
		if (ch === "|" && !inCode && !inMath) {
			cells.push(current.trim());
			current = "";
			continue;
		}
		current += ch;
	}
	cells.push(current.trim());
	return cells;
}

function parseCaptionLine(line: string): { caption: string; attrs: ParsedAttrs } | null {
	const trimmed = line.trim();
	const m = trimmed.match(/^(?:Table\s*)?:\s+(.+)$/i);
	if (!m) return null;
	const { text, attrs } = extractTrailingAttrs(m[1]!);
	return { caption: text, attrs };
}

function isHorizontalRule(trimmed: string): boolean {
	return /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(trimmed);
}

interface ParsedListItem {
	indent: number;
	ordered: boolean;
	task?: boolean;
	text: string;
	file: string;
	line: number;
}

function matchListLine(line: string): ParsedListItem | null {
	const ulMatch = line.match(/^(\s*)([-*+])\s+(.*)$/);
	if (ulMatch) {
		const indent = ulMatch[1]!.replace(/\t/g, "  ").length;
		const rest = ulMatch[3]!;
		const taskMatch = rest.match(/^\[([ xX])\]\s+(.*)$/);
		if (taskMatch) {
			return {
				indent,
				ordered: false,
				task: taskMatch[1]!.toLowerCase() === "x",
				text: taskMatch[2]!,
				file: "",
				line: 0,
			};
		}
		return {
			indent,
			ordered: false,
			text: rest,
			file: "",
			line: 0,
		};
	}

	const olMatch = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
	if (olMatch) {
		const indent = olMatch[1]!.replace(/\t/g, "  ").length;
		return {
			indent,
			ordered: true,
			text: olMatch[3]!,
			file: "",
			line: 0,
		};
	}

	return null;
}

function renderListTree(
	items: ParsedListItem[],
	startIdx: number,
	baseIndent: number,
	ctx: MarkdownContext,
	depth = 0,
): { html: string; nextIdx: number } {
	if (depth >= MAX_MD_RENDER_DEPTH) {
		warnMdRecursionLimit(ctx);
		const plainParts: string[] = [];
		let k = startIdx;
		while (k < items.length && items[k]!.indent >= baseIndent) {
			plainParts.push(`<li>${escapeHtml(items[k]!.text)}</li>`);
			k++;
		}
		return { html: `<ul class="tex-list tex-itemize">${plainParts.join("\n")}</ul>`, nextIdx: k };
	}

	const first = items[startIdx]!;
	const isOrdered = first.ordered;
	let hasTasks = false;
	const liHtmlParts: string[] = [];
	let i = startIdx;

	while (i < items.length) {
		const item = items[i]!;
		if (item.indent < baseIndent) break;
		if (item.indent === baseIndent && item.ordered !== isOrdered) break;

		if (item.indent > baseIndent) {
			// Indented sublist belongs to previous list item if any
			const nested = renderListTree(items, i, item.indent, ctx, depth + 1);
			if (liHtmlParts.length > 0) {
				const last = liHtmlParts[liHtmlParts.length - 1]!;
				liHtmlParts[liHtmlParts.length - 1] = last.replace(/<\/li>$/, `${nested.html}</li>`);
			} else {
				liHtmlParts.push(nested.html);
			}
			i = nested.nextIdx;
			continue;
		}

		ctx.currentFile = item.file;
		ctx.currentLine = item.line;
		const rendered = renderMdInline(item.text, ctx);

		let nestedHtml = "";
		let nextI = i + 1;
		while (nextI < items.length && items[nextI]!.indent > baseIndent) {
			const nested = renderListTree(items, nextI, items[nextI]!.indent, ctx, depth + 1);
			nestedHtml += nested.html;
			nextI = nested.nextIdx;
		}

		if (item.task !== undefined) {
			hasTasks = true;
			const boxCls = item.task ? "tex-task-box tex-task-box-checked" : "tex-task-box";
			const mark = item.task ? "&#10003;" : "";
			liHtmlParts.push(
				`<li class="tex-task-item" ${sourceAttrs(item.file, item.line)}><span class="${boxCls}" aria-hidden="true">${mark}</span><span class="tex-task-label">${rendered}</span>${nestedHtml}</li>`,
			);
		} else {
			liHtmlParts.push(`<li ${sourceAttrs(item.file, item.line)}>${rendered}${nestedHtml}</li>`);
		}

		i = nextI;
	}

	const tag = isOrdered ? "ol" : "ul";
	const cls = hasTasks
		? "tex-list tex-itemize tex-task-list"
		: isOrdered
			? "tex-list tex-enumerate"
			: "tex-list tex-itemize";

	return {
		html: `<${tag} class="${cls}" ${sourceAttrs(first.file, first.line)}>${liHtmlParts.join("\n")}</${tag}>`,
		nextIdx: i,
	};
}

function isStandaloneImageLine(trimmed: string): boolean {
	return /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*(?:\{([^}]*)\})?\s*$/.test(trimmed);
}

function isBlockStarter(lines: SourceLine[], idx: number): boolean {
	const line = lines[idx]!;
	const trimmed = line.text.trim();
	if (!trimmed) return true;
	if (/^(`{3,}|~{3,})/.test(trimmed)) return true;
	if (trimmed.startsWith("$$")) return true;
	if (/^#{1,6}\s+/.test(trimmed)) return true;
	if (isHorizontalRule(trimmed)) return true;
	if (trimmed.startsWith(">")) return true;
	if (matchListLine(line.text)) return true;
	if (isStandaloneImageLine(trimmed)) return true;
	// GFM table start
	if (trimmed.includes("|") && idx + 1 < lines.length && isGfmDelimiterRow(lines[idx + 1]!.text)) {
		return true;
	}
	// Caption immediately followed by GFM table (allowing optional blank line)
	if (parseCaptionLine(trimmed)) {
		let nextIdx = idx + 1;
		if (nextIdx < lines.length && lines[nextIdx]!.text.trim() === "") nextIdx++;
		if (
			nextIdx + 1 < lines.length &&
			lines[nextIdx]!.text.includes("|") &&
			isGfmDelimiterRow(lines[nextIdx + 1]!.text)
		) {
			return true;
		}
	}
	return false;
}

function renderMdBlocks(lines: SourceLine[], ctx: MarkdownContext): string {
	if (ctx.blockDepth >= MAX_MD_RENDER_DEPTH) {
		warnMdRecursionLimit(ctx);
		const plain = lines
			.map((l) => l.text.trim())
			.filter(Boolean)
			.join(" ");
		return plain ? `<p class="tex-p">${escapeHtml(plain)}</p>` : "";
	}

	ctx.blockDepth++;
	try {
		return renderMdBlocksInner(lines, ctx);
	} finally {
		ctx.blockDepth--;
	}
}

function renderMdBlocksInner(lines: SourceLine[], ctx: MarkdownContext): string {
	const chunks: string[] = [];
	let paraLines: SourceLine[] = [];

	const flushParagraph = () => {
		if (paraLines.length === 0) return;
		const first = paraLines[0]!;
		ctx.currentFile = first.file;
		ctx.currentLine = first.line;
		const joined = paraLines
			.map((l) => l.text.trim())
			.filter(Boolean)
			.join(" ");
		paraLines = [];
		if (!joined) return;
		const rendered = renderMdInline(joined, ctx);
		if (!rendered.trim()) return;
		chunks.push(`<p class="tex-p" ${sourceAttrs(first.file, first.line)}>${rendered}</p>`);
	};

	let i = 0;
	while (i < lines.length) {
		const src = lines[i]!;
		ctx.currentFile = src.file;
		ctx.currentLine = src.line;
		const trimmed = src.text.trim();

		// Blank line
		if (!trimmed) {
			flushParagraph();
			i++;
			continue;
		}

		// Fenced code blocks & fenced pgfplots/tikz blocks
		const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
		if (fenceMatch) {
			flushParagraph();
			const fenceMarker = fenceMatch[1]!;
			const fenceChar = fenceMarker[0]!;
			const fenceLen = fenceMarker.length;
			const infoRaw = (fenceMatch[2] ?? "").trim();
			const startFile = src.file;
			const startLine = src.line;

			const codeLines: string[] = [];
			i++;
			while (i < lines.length) {
				const nextTrimmed = lines[i]!.text.trim();
				if (isClosingFence(nextTrimmed, fenceChar, fenceLen)) {
					i++;
					break;
				}
				codeLines.push(lines[i]!.text);
				i++;
			}

			// Extract language token and optional attributes from fence info string
			const { text: langPart, attrs: fenceAttrs } = extractTrailingAttrs(infoRaw);
			const lang = langPart.split(/\s+/)[0]?.toLowerCase() ?? "";
			const rawCode = codeLines.join("\n");

			if (lang === "pgfplots" || lang === "tikz") {
				let caption = fenceAttrs.caption ?? "";
				let labelId = fenceAttrs.id ?? "";

				// Inspect comments or \caption/\label inside the block
				const cleanedLines: string[] = [];
				for (const cl of codeLines) {
					const capComment = cl.trim().match(/^%\s*caption\s*:\s*(.+)$/i);
					if (capComment) {
						if (!caption) caption = capComment[1]!.trim();
						continue;
					}
					const lblComment = cl.trim().match(/^%\s*label\s*:\s*([A-Za-z0-9_:-]+)$/i);
					if (lblComment) {
						if (!labelId) labelId = lblComment[1]!.trim();
						continue;
					}
					const texCap = cl.trim().match(/^\\caption\{(.+)\}$/);
					if (texCap) {
						if (!caption) caption = texCap[1]!.trim();
						continue;
					}
					const texLbl = cl.trim().match(/^\\label\{([^}]+)\}$/);
					if (texLbl) {
						if (!labelId) labelId = texLbl[1]!.trim();
						continue;
					}
					cleanedLines.push(cl);
				}

				// Optional `: Caption {#fig:key}` line immediately after fence
				if (i < lines.length) {
					const afterCap = parseCaptionLine(lines[i]!.text);
					if (afterCap) {
						if (!caption) caption = afterCap.caption;
						if (!labelId && afterCap.attrs.id) labelId = afterCap.attrs.id;
						i++;
					}
				}

				const rawBody = cleanedLines.join("\n");
				const tikzKey = `${ctx.config.draftMode ? 1 : 0}:${ctx.dataHash}:${rawBody}`;
				let svg = tikzCache.get(tikzKey);
				if (svg !== undefined) {
					ctx.cacheHits++;
				} else {
					ctx.cacheMisses++;
					svg = renderTikzPictureSvg(rawBody, ctx.project.files, {
						draftMode: ctx.config.draftMode,
					});
					tikzCache.set(tikzKey, svg);
				}

				if (caption || labelId) {
					ctx.counters.figure++;
					const figNum = `${ctx.counters.figure}`;
					let anchorHtml = "";
					if (labelId) {
						registerLabel(ctx, labelId, "figure", figNum, "Figure");
						anchorHtml = `<span id="label-${escapeHtml(labelId)}"></span>`;
					}
					const capHtml = caption
						? `<figcaption class="tex-caption"><strong>Figure ${figNum}:</strong> ${renderMdInline(caption, ctx)}</figcaption>`
						: "";
					chunks.push(
						`<figure class="tex-float tex-float-figure" ${sourceAttrs(startFile, startLine)}>${anchorHtml}<div class="tex-float-content"><div class="tex-tikz-figure">${svg}</div></div>${capHtml}</figure>`,
					);
				} else {
					chunks.push(
						`<div class="tex-tikz-figure" ${sourceAttrs(startFile, startLine)}>${svg}</div>`,
					);
				}
				continue;
			}

			const langBadge = langPart
				? `<span class="tex-code-lang">${escapeHtml(langPart.split(/\s+/)[0]!)}</span>`
				: "";
			const capHtml = fenceAttrs.caption
				? `<div class="tex-code-caption">${escapeHtml(fenceAttrs.caption)}</div>`
				: "";
			chunks.push(
				`<figure class="tex-code-block" ${sourceAttrs(startFile, startLine)}>${capHtml || langBadge ? `<div class="tex-code-header">${capHtml}${langBadge}</div>` : ""}<pre><code>${escapeHtml(rawCode)}</code></pre></figure>`,
			);
			continue;
		}

		// Standalone display math $$ ... $$ with optional {#eq:key}
		if (trimmed.startsWith("$$")) {
			flushParagraph();
			const startFile = src.file;
			const startLine = src.line;
			const afterOpen = trimmed.slice(2);
			let mathRaw = "";
			let trailing = "";

			const sameLineClose = afterOpen.indexOf("$$");
			if (sameLineClose !== -1) {
				mathRaw = afterOpen.slice(0, sameLineClose);
				trailing = afterOpen.slice(sameLineClose + 2).trim();
				i++;
			} else {
				const acc: string[] = afterOpen.trim() ? [afterOpen] : [];
				i++;
				while (i < lines.length) {
					const nextLine = lines[i]!.text;
					const closeIdx = nextLine.indexOf("$$");
					if (closeIdx !== -1) {
						const beforeClose = nextLine.slice(0, closeIdx);
						if (beforeClose.trim()) acc.push(beforeClose);
						trailing = nextLine.slice(closeIdx + 2).trim();
						i++;
						break;
					}
					acc.push(nextLine);
					i++;
				}
				mathRaw = acc.join("\n");
			}

			const { attrs } = extractTrailingAttrs(trailing ? `x ${trailing}` : "");
			const inlineLabels = Array.from(mathRaw.matchAll(/\\label\{([^}]+)\}/g)).map((m) =>
				m[1]!.trim(),
			);
			const allLabels = [
				...(attrs.id ? [attrs.id] : []),
				...inlineLabels.filter((k) => k !== attrs.id),
			];
			const hasNoTag = attrs.unnumbered || /\\(nonumber|notag)\b/.test(mathRaw);
			const cleanedMath = mathRaw
				.replace(/\\label\{[^}]+\}/g, "")
				.replace(/\\(nonumber|notag)\b/g, "")
				.trim();

			ctx.counters.equation++;
			const eqNum = hasNoTag ? "" : `${ctx.counters.equation}`;

			let anchorHtml = "";
			for (const lbl of allLabels) {
				registerLabel(ctx, lbl, "equation", eqNum || `${ctx.counters.equation}`);
				anchorHtml += `<span id="label-${escapeHtml(lbl)}"></span>`;
			}

			const renderedMath = renderKatexMath(prepareDisplayMathTex(cleanedMath), true, ctx);
			if (eqNum || anchorHtml) {
				chunks.push(
					`<div class="tex-equation-row" ${sourceAttrs(startFile, startLine)}>${anchorHtml}<div class="tex-equation-body">${renderedMath}</div>${eqNum ? `<div class="tex-equation-num">(${eqNum})</div>` : ""}</div>`,
				);
			} else {
				chunks.push(
					`<div class="tex-display-math" ${sourceAttrs(startFile, startLine)}>${renderedMath}</div>`,
				);
			}
			continue;
		}

		// ATX Headings # .. ######
		const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
		if (headingMatch) {
			flushParagraph();
			const rawLevel = headingMatch[1]!.length;
			let rawContent = headingMatch[2]!.replace(/\s+#+\s*$/, "").trim();

			// Extract optional \label{...}
			const texLabelMatch = rawContent.match(/\\label\{([^}]+)\}/);
			if (texLabelMatch) {
				rawContent = rawContent.replace(/\\label\{[^}]+\}/g, "").trim();
			}
			const { text: headingText, attrs } = extractTrailingAttrs(rawContent);
			const labelId = attrs.id ?? texLabelMatch?.[1]?.trim();

			const plainTitle = stripMarkdownPlain(headingText);
			if (/^(references|bibliography)$/i.test(plainTitle)) {
				ctx.hasManualReferencesHeading = true;
			}

			const normLevel = Math.max(1, rawLevel - ctx.minHeadingLevel + 1);
			const shouldNumber =
				ctx.numberSections &&
				!attrs.unnumbered &&
				normLevel <= 3 &&
				!/^(references|bibliography)$/i.test(plainTitle);

			let number = "";
			let tag = "h2";
			let cls = "tex-section";

			if (normLevel === 1) {
				tag = "h2";
				cls = "tex-section";
				if (shouldNumber) {
					ctx.counters.section++;
					ctx.counters.subsection = 0;
					ctx.counters.subsubsection = 0;
					number = `${ctx.counters.section}`;
				}
			} else if (normLevel === 2) {
				tag = "h3";
				cls = "tex-subsection";
				if (shouldNumber) {
					if (ctx.counters.section === 0) ctx.counters.section = 1;
					ctx.counters.subsection++;
					ctx.counters.subsubsection = 0;
					number = `${ctx.counters.section}.${ctx.counters.subsection}`;
				}
			} else if (normLevel === 3) {
				tag = "h4";
				cls = "tex-subsubsection";
				if (shouldNumber) {
					if (ctx.counters.section === 0) ctx.counters.section = 1;
					if (ctx.counters.subsection === 0) ctx.counters.subsection = 1;
					ctx.counters.subsubsection++;
					number = `${ctx.counters.section}.${ctx.counters.subsection}.${ctx.counters.subsubsection}`;
				}
			} else {
				tag = "h5";
				cls = "tex-paragraph";
			}

			const outlineId = `sec-${ctx.outline.length + 1}`;
			if (normLevel <= 3) {
				ctx.outline.push({
					id: outlineId,
					title: plainTitle,
					level: normLevel,
					number,
					file: src.file,
					line: src.line,
				});
			}

			let anchorHtml = "";
			if (labelId) {
				registerLabel(ctx, labelId, "section", number || plainTitle, plainTitle);
				anchorHtml = `<span id="label-${escapeHtml(labelId)}"></span>`;
			}

			const numSpan = number ? `<span class="tex-sec-num">${escapeHtml(number)}</span>` : "";
			chunks.push(
				`<${tag} id="${outlineId}" class="tex-heading ${cls}" ${sourceAttrs(src.file, src.line)}>${anchorHtml}${numSpan}${renderMdInline(headingText, ctx)}</${tag}>`,
			);
			i++;
			continue;
		}

		// Horizontal rule --- / *** / ___
		if (isHorizontalRule(trimmed)) {
			flushParagraph();
			chunks.push(`<hr class="tex-rule" ${sourceAttrs(src.file, src.line)} />`);
			i++;
			continue;
		}

		// Blockquote & Quarto/Obsidian Callouts (> [!NOTE], > [!THEOREM], > [!PROOF], etc.)
		if (trimmed.startsWith(">")) {
			flushParagraph();
			const startFile = src.file;
			const startLine = src.line;
			const quoteLines: SourceLine[] = [];

			while (i < lines.length && lines[i]!.text.trim().startsWith(">")) {
				const rawQ = lines[i]!.text;
				const strippedQ = rawQ.replace(/^\s*>\s?/, "");
				quoteLines.push({ file: lines[i]!.file, line: lines[i]!.line, text: strippedQ });
				i++;
			}

			const firstLineText = quoteLines[0]?.text.trim() ?? "";
			const calloutMatch = firstLineText.match(
				/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|THEOREM|LEMMA|PROPOSITION|COROLLARY|DEFINITION|PROOF)\](.*)$/i,
			);

			if (calloutMatch) {
				const rawType = calloutMatch[1]!.toUpperCase();
				const headerRemainder = (calloutMatch[2] ?? "").trim();
				const { text: customTitle, attrs } = extractTrailingAttrs(headerRemainder);
				const innerLines = quoteLines.slice(1);
				const labelId = attrs.id;

				if (
					rawType === "THEOREM" ||
					rawType === "LEMMA" ||
					rawType === "PROPOSITION" ||
					rawType === "COROLLARY" ||
					rawType === "DEFINITION"
				) {
					ctx.counters.theorem++;
					const thmNum = `${ctx.counters.theorem}`;
					const displayType = rawType.charAt(0) + rawType.slice(1).toLowerCase();
					let anchorHtml = "";
					if (labelId) {
						registerLabel(ctx, labelId, "theorem", thmNum, displayType);
						anchorHtml = `<span id="label-${escapeHtml(labelId)}"></span>`;
					}
					const titleNote = customTitle
						? ` <span class="tex-thm-note">(${renderMdInline(customTitle, ctx)})</span>`
						: "";
					const bodyHtml = renderMdBlocks(innerLines, ctx);
					chunks.push(
						`<div class="tex-theorem tex-theorem-${rawType.toLowerCase()}" ${sourceAttrs(startFile, startLine)}>${anchorHtml}<span class="tex-theorem-head">${escapeHtml(displayType)} ${thmNum}${titleNote}.</span><div class="tex-theorem-body">${bodyHtml}</div></div>`,
					);
					continue;
				}

				if (rawType === "PROOF") {
					const headHtml = customTitle ? `${renderMdInline(customTitle, ctx)}.` : "Proof.";
					const bodyHtml = renderMdBlocks(innerLines, ctx);
					chunks.push(
						`<div class="tex-proof" ${sourceAttrs(startFile, startLine)}><span class="tex-proof-head">${headHtml}</span><div class="tex-proof-body">${bodyHtml}</div><span class="tex-qed" aria-label="Q.E.D.">&#9633;</span></div>`,
					);
					continue;
				}

				// Standard callouts: note, tip, important, warning
				const variant = rawType === "CAUTION" ? "warning" : rawType.toLowerCase();
				const defaultTitle = variant.charAt(0).toUpperCase() + variant.slice(1);
				const titleHtml = customTitle ? renderMdInline(customTitle, ctx) : defaultTitle;
				let anchorHtml = "";
				if (labelId) {
					registerLabel(ctx, labelId, "item", defaultTitle, customTitle || defaultTitle);
					anchorHtml = `<span id="label-${escapeHtml(labelId)}"></span>`;
				}
				const bodyHtml = renderMdBlocks(innerLines, ctx);
				chunks.push(
					`<aside class="tex-md-callout tex-md-callout-${variant}" ${sourceAttrs(startFile, startLine)}>${anchorHtml}<div class="tex-md-callout-title">${titleHtml}</div><div class="tex-md-callout-body">${bodyHtml}</div></aside>`,
				);
				continue;
			}

			const innerHtml = renderMdBlocks(quoteLines, ctx);
			chunks.push(
				`<blockquote class="tex-quote" ${sourceAttrs(startFile, startLine)}>${innerHtml}</blockquote>`,
			);
			continue;
		}

		// Optional caption line immediately before GFM table (allowing optional blank line)
		let preTableCaption: { caption: string; attrs: ParsedAttrs } | null = null;
		let tableStartIdx = i;
		const maybePreCap = parseCaptionLine(trimmed);
		if (maybePreCap) {
			let nextIdx = i + 1;
			if (nextIdx < lines.length && lines[nextIdx]!.text.trim() === "") nextIdx++;
			if (
				nextIdx + 1 < lines.length &&
				lines[nextIdx]!.text.includes("|") &&
				isGfmDelimiterRow(lines[nextIdx + 1]!.text)
			) {
				preTableCaption = maybePreCap;
				tableStartIdx = nextIdx;
			}
		}

		// GFM Table
		if (
			lines[tableStartIdx]!.text.includes("|") &&
			tableStartIdx + 1 < lines.length &&
			isGfmDelimiterRow(lines[tableStartIdx + 1]!.text)
		) {
			flushParagraph();
			const startFile = src.file;
			const startLine = src.line;
			const headerCells = splitGfmRow(lines[tableStartIdx]!.text);
			const alignments = parseTableAlignments(lines[tableStartIdx + 1]!.text);

			const bodyRows: Array<{ cells: string[]; file: string; line: number }> = [];
			let cursor = tableStartIdx + 2;
			while (cursor < lines.length) {
				const rowLine = lines[cursor]!;
				const rowTrimmed = rowLine.text.trim();
				if (!rowTrimmed || !rowTrimmed.includes("|") || parseCaptionLine(rowTrimmed)) {
					break;
				}
				bodyRows.push({
					cells: splitGfmRow(rowLine.text),
					file: rowLine.file,
					line: rowLine.line,
				});
				cursor++;
			}

			// Optional caption line immediately after table (allowing 0 or 1 blank line)
			let postTableCaption: { caption: string; attrs: ParsedAttrs } | null = null;
			if (!preTableCaption) {
				let capIdx = cursor;
				if (capIdx < lines.length && lines[capIdx]!.text.trim() === "") {
					capIdx++;
				}
				if (capIdx < lines.length) {
					const parsedPost = parseCaptionLine(lines[capIdx]!.text);
					if (parsedPost) {
						postTableCaption = parsedPost;
						cursor = capIdx + 1;
					}
				}
			}

			const captionInfo = preTableCaption ?? postTableCaption;

			ctx.currentFile = lines[tableStartIdx]!.file;
			ctx.currentLine = lines[tableStartIdx]!.line;
			const thHtml = headerCells
				.map((cell, colIdx) => {
					const align = alignments[colIdx] ?? "left";
					return `<th style="text-align:${align}">${renderMdInline(cell, ctx)}</th>`;
				})
				.join("");

			const trHtml = bodyRows
				.map((row) => {
					ctx.currentFile = row.file;
					ctx.currentLine = row.line;
					const tdHtml = headerCells
						.map((_, colIdx) => {
							const align = alignments[colIdx] ?? "left";
							const val = row.cells[colIdx] ?? "";
							return `<td style="text-align:${align}">${renderMdInline(val, ctx)}</td>`;
						})
						.join("");
					return `<tr>${tdHtml}</tr>`;
				})
				.join("\n");

			const tableInner = `<div class="tex-table-wrap"><table class="tex-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`;

			if (captionInfo) {
				ctx.counters.table++;
				const tabNum = `${ctx.counters.table}`;
				let anchorHtml = "";
				if (captionInfo.attrs.id) {
					registerLabel(ctx, captionInfo.attrs.id, "table", tabNum, "Table");
					anchorHtml = `<span id="label-${escapeHtml(captionInfo.attrs.id)}"></span>`;
				}
				ctx.currentFile = startFile;
				ctx.currentLine = startLine;
				const capHtml = captionInfo.caption
					? `<figcaption class="tex-caption"><strong>Table ${tabNum}:</strong> ${renderMdInline(captionInfo.caption, ctx)}</figcaption>`
					: "";
				chunks.push(
					`<figure class="tex-float tex-float-table" ${sourceAttrs(startFile, startLine)}>${anchorHtml}${capHtml}<div class="tex-float-content">${tableInner}</div></figure>`,
				);
			} else {
				chunks.push(
					`<div class="tex-float tex-float-table" ${sourceAttrs(startFile, startLine)}>${tableInner}</div>`,
				);
			}

			i = cursor;
			continue;
		}

		// Standalone Figure: ![Caption text](path){#fig:key width=85%}
		const figMatch = trimmed.match(
			/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*(?:\{([^}]*)\})?\s*$/,
		);
		if (figMatch) {
			flushParagraph();
			const alt = figMatch[1]!.trim();
			const imgPath = figMatch[2]!.trim();
			const attrs = figMatch[4] ? parseAttrBlock(figMatch[4]) : { unnumbered: false };
			const pct = parseWidthPercentage(attrs.width);
			const widthStyle = pct !== undefined ? `style="width:${pct}%"` : "";

			ctx.counters.figure++;
			const figNum = `${ctx.counters.figure}`;
			let anchorHtml = "";
			if (attrs.id) {
				registerLabel(ctx, attrs.id, "figure", figNum, "Figure");
				anchorHtml = `<span id="label-${escapeHtml(attrs.id)}"></span>`;
			}

			const asset = resolveProjectFile(ctx.project, imgPath, "");
			const binaryUrl =
				resolveAssetDataUrl(asset, imgPath, ctx.assetMap) ?? sanitizeImageDataUrl(imgPath);
			let mediaHtml: string;
			if (ctx.config.draftMode) {
				mediaHtml = `<div class="tex-figure-placeholder tex-draft-box">
					<div class="tex-figure-placeholder-icon">&#9635;</div>
					<div class="tex-figure-placeholder-path">[Draft] ${escapeHtml(imgPath)}</div>
					<div class="tex-figure-placeholder-hint">Draft mode active &mdash; image rendering skipped.</div>
				</div>`;
			} else if (binaryUrl) {
				mediaHtml = `<div class="tex-figure-img"><img src="${escapeHtml(binaryUrl)}" alt="${escapeHtml(alt || imgPath)}" referrerpolicy="no-referrer" ${widthStyle} /></div>`;
			} else if (
				asset?.path.toLowerCase().endsWith(".svg") &&
				asset.content.trim().startsWith("<svg")
			) {
				const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(asset.content)}`;
				mediaHtml = `<div class="tex-figure-img"><img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(alt || imgPath)}" referrerpolicy="no-referrer" ${widthStyle} /></div>`;
			} else if (/^https?:\/\//i.test(imgPath)) {
				const externalHost = extractExternalImageHost(imgPath);
				const displayLabel = alt || externalHost || imgPath;
				mediaHtml = `<div class="tex-figure-placeholder tex-external-img-blocked">
					<div class="tex-figure-placeholder-icon">&#9635;</div>
					<div class="tex-figure-placeholder-path">${escapeHtml(displayLabel)}</div>
					<div class="tex-figure-placeholder-hint">External image${externalHost ? ` (${escapeHtml(externalHost)})` : ""} blocked by default for privacy. Upload it as a project asset to embed locally.</div>
				</div>`;
			} else {
				mediaHtml = `<div class="tex-figure-placeholder">
					<div class="tex-figure-placeholder-icon">&#9635;</div>
					<div class="tex-figure-placeholder-path">${escapeHtml(imgPath)}</div>
					<div class="tex-figure-placeholder-hint">Upload "${escapeHtml(imgPath)}" in the Files panel to render the image.</div>
				</div>`;
			}

			const capText = attrs.caption || alt;
			const capHtml = capText
				? `<figcaption class="tex-caption"><strong>Figure ${figNum}:</strong> ${renderMdInline(capText, ctx)}</figcaption>`
				: "";

			chunks.push(
				`<figure class="tex-float tex-float-figure" ${sourceAttrs(src.file, src.line)}>${anchorHtml}<div class="tex-float-content">${mediaHtml}</div>${capHtml}</figure>`,
			);
			i++;
			continue;
		}

		// Lists (unordered, ordered, task lists, nested)
		const firstList = matchListLine(src.text);
		if (firstList) {
			flushParagraph();
			const listItems: ParsedListItem[] = [];
			while (i < lines.length) {
				const cur = lines[i]!;
				const matched = matchListLine(cur.text);
				if (matched) {
					matched.file = cur.file;
					matched.line = cur.line;
					listItems.push(matched);
					i++;
					continue;
				}
				// Indented continuation line for previous list item
				if (cur.text.trim() && /^(?:\s{2,}|\t)/.test(cur.text) && listItems.length > 0) {
					listItems[listItems.length - 1]!.text += ` ${cur.text.trim()}`;
					i++;
					continue;
				}
				break;
			}

			let cursor = 0;
			while (cursor < listItems.length) {
				const tree = renderListTree(listItems, cursor, listItems[cursor]!.indent, ctx);
				chunks.push(tree.html);
				cursor = tree.nextIdx;
			}
			continue;
		}

		// Normal paragraph line
		paraLines.push(src);
		i++;
		while (i < lines.length && !isBlockStarter(lines, i)) {
			paraLines.push(lines[i]!);
			i++;
		}
	}

	flushParagraph();
	return chunks.join("\n");
}

function renderMdTitleBlock(fm: FrontmatterData, file: string, ctx: MarkdownContext): string {
	if (ctx.outputConfig.structure.titleStyle === "none") return "";
	if (!fm.title && !fm.subtitle && fm.authors.length === 0 && !fm.institute && !fm.date) {
		return "";
	}
	ctx.currentFile = file;
	ctx.currentLine = 1;

	const anonymous = ctx.outputConfig.structure.anonymous;
	const resolvedDate =
		fm.date === "\\today" || fm.date.toLowerCase() === "today" ? formatToday() : fm.date;
	const authorHtml = anonymous
		? fm.authors.length > 0 || fm.institute
			? '<span class="tex-anon-mask">Anonymous Author(s)</span>'
			: ""
		: fm.authors
				.map((a) => renderMdInline(a, ctx))
				.filter(Boolean)
				.join(" &middot; ");
	const instituteHtml = anonymous ? "" : fm.institute ? renderMdInline(fm.institute, ctx) : "";

	return `<header class="tex-title-block" ${sourceAttrs(file, 1)}>
		${fm.title ? `<h1 class="tex-doc-title">${renderMdInline(fm.title, ctx)}</h1>` : ""}
		${fm.subtitle ? `<p class="tex-doc-subtitle">${renderMdInline(fm.subtitle, ctx)}</p>` : ""}
		${authorHtml ? `<div class="tex-doc-author">${authorHtml}</div>` : ""}
		${instituteHtml ? `<div class="tex-doc-institute">${instituteHtml}</div>` : ""}
		${resolvedDate ? `<div class="tex-doc-date">${renderMdInline(resolvedDate, ctx)}</div>` : ""}
	</header>`;
}

function renderMdAbstract(fm: FrontmatterData, file: string, ctx: MarkdownContext): string {
	if (!fm.abstract.trim()) return "";
	ctx.currentFile = file;
	ctx.currentLine = fm.abstractLine;
	const paragraphs = fm.abstract
		.split(/\n\s*\n/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => `<p class="tex-p">${renderMdInline(p, ctx)}</p>`)
		.join("\n");

	return `<section class="tex-abstract" ${sourceAttrs(file, fm.abstractLine)}>
		<div class="tex-abstract-title">Abstract</div>
		<div class="tex-abstract-body">${paragraphs}</div>
	</section>`;
}

function renderMdBibliography(ctx: MarkdownContext): string {
	const keys = ctx.citedOrder;
	const validEntries = keys
		.map((k) => ({ key: k, entry: ctx.bibByKey.get(k) }))
		.filter((x): x is { key: string; entry: BibEntry } => Boolean(x.entry));

	if (validEntries.length === 0) return "";

	const style = ctx.citationStyle;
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

	return `<section class="tex-bibliography"><h2 class="tex-heading tex-section">${heading}</h2><ol class="tex-bib-list tex-bib-style-${style}">${items}</ol></section>`;
}

function formatCrossRefLabel(key: string, label: LabelEntry, omitPrefix = false): string {
	const num = escapeHtml(label.number || "?");
	const lower = key.toLowerCase();
	if (lower.startsWith("eq:") || label.kind === "equation") {
		return omitPrefix ? `(${num})` : `Equation (${num})`;
	}
	if (lower.startsWith("fig:") || label.kind === "figure") {
		return omitPrefix ? num : `Figure ${num}`;
	}
	if (lower.startsWith("tab:") || label.kind === "table") {
		return omitPrefix ? num : `Table ${num}`;
	}
	if (lower.startsWith("thm:") || label.kind === "theorem") {
		const prefix = label.title || "Theorem";
		return omitPrefix ? num : `${escapeHtml(prefix)} ${num}`;
	}
	return omitPrefix ? num : `Section ${num}`;
}

function hasPrecedingCrossRefWord(htmlBefore: string, key: string, label: LabelEntry): boolean {
	const lower = key.toLowerCase();
	let pattern: RegExp;
	if (lower.startsWith("eq:") || label.kind === "equation") {
		pattern = /\b(?:equations?|eqs?\.?)\s*$/i;
	} else if (lower.startsWith("fig:") || label.kind === "figure") {
		pattern = /\b(?:figures?|figs?\.?)\s*$/i;
	} else if (lower.startsWith("tab:") || label.kind === "table") {
		pattern = /\b(?:tables?|tabs?\.?)\s*$/i;
	} else if (lower.startsWith("thm:") || label.kind === "theorem") {
		pattern =
			/\b(?:theorems?|lemmas?|propositions?|corollaries?|definitions?|remarks?|examples?)\s*$/i;
	} else {
		pattern = /\b(?:sections?|secs?\.?|chapters?|ch\.?)\s*$/i;
	}
	return pattern.test(htmlBefore.slice(-32));
}

function countMarkdownWords(lines: SourceLine[], fm: FrontmatterData): number {
	const parts: string[] = [];
	if (fm.title) parts.push(fm.title);
	if (fm.subtitle) parts.push(fm.subtitle);
	if (fm.abstract) parts.push(fm.abstract);
	for (const l of lines) {
		parts.push(l.text);
	}
	const text = parts
		.join(" ")
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/[#*_~`[\]()>{}|\\]/g, " ");
	const matches = text.match(/\b[A-Za-z0-9'-]+\b/g);
	return matches ? matches.length : 0;
}

/**
 * Compiles a Quarto/Pandoc-style Academic Markdown project into source-mapped HTML,
 * outline metadata, cross-reference tables, bibliography indices, and diagnostics.
 * Pure TypeScript with zero DOM dependency — safe inside Web Workers and Node tests.
 */
export function compileMarkdownProject(
	project: Project,
	config?: Partial<CompileConfig>,
	workspaceSharedBib?: string,
	assetMap?: Map<string, string>,
): CompileResult {
	const startedAt = performance.now();
	const cfg = mergeCompileConfig(stripUntrustedRemoteConfig(project.compileConfig), config);
	const logs: string[] = [];
	let cacheHits = 0;
	let cacheMisses = 0;

	logs.push(
		`OpenTeX Markdown Compiler — style=${cfg.citationStyle}, paper=${cfg.paperSize}${cfg.draftMode ? ", draft=on" : ""}${cfg.strictLint ? ", strict=on" : ""} — root: ${project.rootFile}`,
	);

	const rootFile =
		resolveProjectFile(project, project.rootFile, "") ??
		resolveProjectFile(project, project.rootFile, ".md") ??
		project.files.find((f) => f.kind === "md");

	const emptyMetadata: DocumentMetadata = {
		documentClass: "article",
		rawClass: "markdown",
		classOptions: [],
		title: "",
		subtitle: "",
		author: "",
		institute: "",
		date: "",
		packages: ["markdown", "katex"],
		macros: {},
		theorems: { ...DEFAULT_THEOREMS },
		bibliographyFiles: [],
	};

	if (!rootFile) {
		const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
		return {
			ok: false,
			html: '<article class="tex-document tex-class-article"></article>',
			metadata: emptyMetadata,
			diagnostics: [
				{
					id: "md-1",
					severity: "error",
					code: "E_NO_ROOT",
					file: project.rootFile,
					line: 1,
					column: 1,
					message: `Root Markdown file "${project.rootFile}" not found in project.`,
					hint: "Create a .md file or update the project root file.",
				},
			],
			outline: [],
			labels: [],
			citations: [],
			stats: {
				durationMs,
				wordCount: 0,
				pageEstimate: 1,
				equationCount: 0,
				citationCount: 0,
				fileCount: project.files.length,
				cacheHits: 0,
				cacheMisses: 0,
				stageTimings: {
					preprocessMs: roundMs(performance.now() - startedAt),
					lintMs: 0,
					renderMs: 0,
				},
			},
			logs,
		};
	}

	// 1. Preprocess: parse YAML frontmatter, resolve opentex.toml, merge macros, parse BibTeX (cached)
	const preprocessStart = performance.now();
	const parsedFm = parseFrontmatter(rootFile.content, rootFile.path);
	const fm = parsedFm.data;

	const fmInlineMeta: InlinePreambleConfig = { partial: {}, sources: {} };
	if (fm.citationStyle) {
		fmInlineMeta.partial.bibliography = {
			...(fmInlineMeta.partial.bibliography ?? {}),
			style: fm.citationStyle,
		};
		fmInlineMeta.sources["bibliography.style"] = {
			file: rootFile.path,
			line: 1,
			directive: `citation-style: ${fm.citationStyle}`,
			rawValue: fm.citationStyle,
		};
	}
	if (fm.fontFamily) {
		fmInlineMeta.partial.typography = {
			...(fmInlineMeta.partial.typography ?? {}),
			font: fm.fontFamily,
		};
		fmInlineMeta.sources["typography.font"] = {
			file: rootFile.path,
			line: 1,
			directive: `font: ${fm.fontFamily}`,
			rawValue: fm.fontFamily,
		};
	}
	if (fm.fontSize) {
		fmInlineMeta.partial.typography = {
			...(fmInlineMeta.partial.typography ?? {}),
			fontSize: fm.fontSize,
		};
		fmInlineMeta.sources["typography.fontSize"] = {
			file: rootFile.path,
			line: 1,
			directive: `fontsize: ${fm.fontSize}pt`,
			rawValue: `${fm.fontSize}pt`,
		};
	}
	if (fm.toc) {
		fmInlineMeta.partial.structure = { ...(fmInlineMeta.partial.structure ?? {}), toc: true };
		fmInlineMeta.sources["structure.toc"] = {
			file: rootFile.path,
			line: 1,
			directive: "toc: true",
			rawValue: "true",
		};
	}
	if (fm.bibliography.length > 0) {
		fmInlineMeta.partial.bibliography = {
			...(fmInlineMeta.partial.bibliography ?? {}),
			files: [...fm.bibliography],
		};
	}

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
		inlineMeta: fmInlineMeta,
		documentClassKind: "article",
		trustLocalBuild: false,
	});
	const outCfg = resolvedOutput.config;

	// Effective citation style: opentex.toml/profile when configured, else explicit call config > frontmatter > default
	const hasConfigBibStyle =
		resolvedOutput.provenance["bibliography.style"]?.layer === "toml" ||
		resolvedOutput.provenance["bibliography.style"]?.layer === "profile" ||
		resolvedOutput.provenance["bibliography.style"]?.layer === "override";
	const effectiveCitationStyle: CitationStyle = hasConfigBibStyle
		? outCfg.bibliography.style
		: (config?.citationStyle ?? fm.citationStyle ?? cfg.citationStyle);
	cfg.citationStyle = effectiveCitationStyle;
	cfg.paperSize = outCfg.layout.paper === "letter" ? "letter" : "a4";
	cfg.draftMode = outCfg.build.draftMode;
	cfg.strictLint = outCfg.build.strictLint;
	cfg.texFlavor = outCfg.build.texFlavor;
	cfg.activeProfile = resolvedOutput.activeProfile;

	// Merge custom config macros + frontmatter macros + opentex.toml macros/operators
	const mergedMacros: Record<string, string> = {};
	for (const [rawKey, body] of Object.entries(cfg.customMacros)) {
		const normKey = normalizeMacroKey(rawKey);
		if (normKey) mergedMacros[normKey] = body;
	}
	for (const [key, body] of Object.entries(fm.macros)) {
		mergedMacros[key] = body;
	}
	for (const [rawKey, body] of Object.entries(outCfg.math.macros)) {
		const normKey = normalizeMacroKey(rawKey);
		if (normKey) mergedMacros[normKey] = body;
	}
	for (const [rawKey, body] of Object.entries(outCfg.math.operators)) {
		const normKey = normalizeMacroKey(rawKey);
		if (normKey) mergedMacros[normKey] = `\\operatorname{${body}}`;
	}

	const configDiagnostics: Diagnostic[] = resolvedOutput.diagnostics.map((d, idx) => ({
		id: `md-cfg-${idx + 1}`,
		severity: d.severity,
		code: d.code,
		file: d.file,
		line: d.line,
		column: d.column,
		endColumn: d.endColumn,
		message: d.message,
		...(d.hint ? { hint: d.hint } : {}),
	}));

	const metadata: DocumentMetadata = {
		documentClass: "article",
		rawClass: "markdown",
		classOptions: [],
		title: fm.title,
		subtitle: fm.subtitle,
		author: fm.authors.join(", "),
		institute: fm.institute,
		date: fm.date,
		packages: ["markdown", "katex"],
		macros: mergedMacros,
		theorems: { ...DEFAULT_THEOREMS },
		bibliographyFiles: [...fm.bibliography],
		detectedFont: fm.fontFamily,
		detectedFontSize: fm.fontSize,
	};

	// 2. Parse project .bib files + referenced bibliography files + workspaceSharedBib (cached)
	const bibByKey = new Map<string, BibEntry>();
	const bibEntries: BibEntry[] = [];
	const parsedBibPaths = new Set<string>();

	const loadBibFile = (content: string, path: string) => {
		if (parsedBibPaths.has(path)) return;
		parsedBibPaths.add(path);
		const bibKey = `${path}:${hashString(content)}`;
		let parsed = bibtexCache.get(bibKey);
		if (parsed !== undefined) {
			cacheHits++;
		} else {
			cacheMisses++;
			parsed = parseBibTeX(content, path);
			bibtexCache.set(bibKey, parsed);
		}
		logs.push(`Parsed ${parsed.length} BibTeX entry(ies) from ${path}`);
		for (const entry of parsed) {
			bibByKey.set(entry.key, entry);
			bibEntries.push(entry);
		}
	};

	for (const file of project.files) {
		if (file.kind === "bib") {
			loadBibFile(file.content, file.path);
		}
	}
	for (const bibRef of fm.bibliography) {
		const resolved =
			resolveProjectFile(project, bibRef, "") ?? resolveProjectFile(project, bibRef, ".bib");
		if (resolved) {
			loadBibFile(resolved.content, resolved.path);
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

	// 3. Extract footnote definitions and determine heading base level
	const { bodyLines, defs: footnoteDefs } = extractFootnoteDefinitions(parsedFm.bodyLines);
	const minHeadingLevel = detectMinHeadingLevel(bodyLines);
	const preprocessMs = roundMs(performance.now() - preprocessStart);
	const lintMs = 0;

	const renderStart = performance.now();
	const effectiveNumberSections =
		resolvedOutput.provenance["structure.secNumDepth"]?.layer !== "default"
			? outCfg.structure.secNumDepth > 0
			: fm.numberSections;
	const ctx: MarkdownContext = {
		project,
		config: cfg,
		outputConfig: outCfg,
		resolvedOutput,
		citationStyle: effectiveCitationStyle,
		numberSections: effectiveNumberSections,
		minHeadingLevel,
		metadata,
		assetMap,
		macroHash: hashMacros(mergedMacros),
		dataHash: hashDataFiles(project.files),
		cacheHits,
		cacheMisses,
		blockDepth: 0,
		inlineDepth: 0,
		depthLimitWarned: false,
		diagnostics: [...configDiagnostics],
		outline: [],
		labels: new Map(),
		bibByKey,
		citedOrder: [],
		citeSlots: [],
		refSlots: [],
		footnoteDefs,
		footnoteOrder: [],
		footnoteRendered: new Map(),
		counters: {
			section: 0,
			subsection: 0,
			subsubsection: 0,
			equation: 0,
			figure: 0,
			table: 0,
			theorem: 0,
			diag: 0,
		},
		refUsages: [],
		citeUsages: [],
		hasManualReferencesHeading: false,
		currentFile: rootFile.path,
		currentLine: fm.bodyStartLine,
		logs,
	};

	// Pass 1: Render header, abstract, optional TOC, and body blocks
	const headerChunks: string[] = [];
	const titleHtml = renderMdTitleBlock(fm, rootFile.path, ctx);
	if (titleHtml) headerChunks.push(titleHtml);
	const abstractHtml = renderMdAbstract(fm, rootFile.path, ctx);
	if (abstractHtml) headerChunks.push(abstractHtml);
	if (fm.toc || outCfg.structure.toc) {
		headerChunks.push(
			`<div class="tex-toc" ${sourceAttrs(rootFile.path, 1)}><!--OTX_TOC_SLOT--></div>`,
		);
	}

	const renderedBody = renderMdBlocks(bodyLines, ctx);
	let bodyHtml = [...headerChunks, renderedBody].filter(Boolean).join("\n");

	// Pass 2: Resolve TOC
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
		bodyHtml = bodyHtml.replace(/<!--OTX_TOC_SLOT-->/g, () => tocHtml);
	}

	// Build citation number map
	const citeNumMap = new Map<string, number>();
	ctx.citedOrder.forEach((k, idx) => citeNumMap.set(k, idx + 1));

	// Pass 2: Resolve <!--OTX_REF_SLOT:idx-->
	const reportedMissingRefs = new Set<string>();
	bodyHtml = bodyHtml.replace(
		/<!--OTX_REF_SLOT:(\d+)-->/g,
		(_, rawIdx: string, offset: number, full: string) => {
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
						usage?.file ?? rootFile.path,
						usage?.line ?? 1,
						kind === "mdref"
							? `Undefined reference "@${key}".`
							: `Undefined reference "\\${kind}{${key}}".`,
						`Add {#${key}} to the target heading, equation, figure, table, or theorem.`,
					);
				}
				return `<span class="tex-ref-missing" title="Undefined reference: ${escapeHtml(key)}">[??]</span>`;
			}
			if (kind === "mdref") {
				const omitPrefix = hasPrecedingCrossRefWord(
					full.slice(Math.max(0, offset - 32), offset),
					key,
					label,
				);
				const text = formatCrossRefLabel(key, label, omitPrefix);
				return `<a class="tex-ref" href="#label-${escapeHtml(key)}">${text}</a>`;
			}
			const num = escapeHtml(label.number || "?");
			let text = num;
			if (kind === "eqref") text = `(${num})`;
			else if (kind === "autoref") {
				const prefix = label.kind.charAt(0).toUpperCase() + label.kind.slice(1);
				text = `${prefix} ${num}`;
			}
			return `<a class="tex-ref" href="#label-${escapeHtml(key)}">${text}</a>`;
		},
	);

	// Pass 2: Resolve <!--OTX_CITE_SLOT:idx-->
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
					usage?.file ?? rootFile.path,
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
		return formatInlineCitation(entries, effectiveCitationStyle, slot.cmd, slot.note);
	});

	// Auto-append References section when citations are used and no manual References heading exists
	if (ctx.citedOrder.length > 0 && !ctx.hasManualReferencesHeading) {
		const bibHtml = renderMdBibliography(ctx);
		if (bibHtml) {
			bodyHtml += `\n${bibHtml}`;
		}
	}

	// Append footnotes block if any footnotes were referenced
	if (ctx.footnoteOrder.length > 0) {
		const fnItems = ctx.footnoteOrder
			.map((id) => ctx.footnoteRendered.get(id)!)
			.map(
				(fn) =>
					`<li id="fn-${fn.num}"><span class="tex-fn-num">${fn.num}.</span> ${fn.html} <a href="#fnref-${fn.num}" class="tex-fn-back" aria-label="Back to reference">&crarr;</a></li>`,
			)
			.join("\n");
		bodyHtml += `\n<aside class="tex-footnotes"><hr class="tex-fn-rule" /><ol>${fnItems}</ol></aside>`;
	}

	// Strict lint mode promotes warnings to errors
	if (cfg.strictLint) {
		for (let idx = 0; idx < ctx.diagnostics.length; idx++) {
			const diag = ctx.diagnostics[idx]!;
			if (diag.severity === "warning") {
				ctx.diagnostics[idx] = { ...diag, severity: "error" };
			}
		}
	}

	const effectiveFont =
		outCfg.typography.font !== "auto"
			? outCfg.typography.font
			: (fm.fontFamily ?? "computer-modern");
	const effectiveFontSize =
		resolvedOutput.provenance["typography.fontSize"]?.layer !== "default"
			? outCfg.typography.fontSize
			: (fm.fontSize ?? outCfg.typography.fontSize);

	const classSet = new Set(resolvedOutput.docClasses);
	classSet.add("tex-format-markdown");
	classSet.add(`tex-font-${effectiveFont}`);
	classSet.add(`tex-pt-${effectiveFontSize}`);
	const docClasses = Array.from(classSet).join(" ");

	const emitFullCssVars = resolvedOutput.hasTomlFile || resolvedOutput.activeProfile !== "default";
	const styleAttr = emitFullCssVars ? formatCssVarsStyleAttr(resolvedOutput.cssVars) : "";
	const html = styleAttr
		? `<article class="${docClasses}" style="${escapeHtml(styleAttr)}">${bodyHtml}</article>`
		: `<article class="${docClasses}">${bodyHtml}</article>`;
	const effectivePreamble = emitLatexPreamble(resolvedOutput, {
		includeDocumentClass: true,
		documentTitle: fm.title,
		documentAuthor: fm.authors.join(", "),
	});
	const renderMs = roundMs(performance.now() - renderStart);
	const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
	const wordCount = countMarkdownWords(bodyLines, fm);
	const pageEstimate = Math.max(1, Math.ceil(wordCount / 420));
	const hasErrors = ctx.diagnostics.some((d) => d.severity === "error");

	const totalCacheLookups = ctx.cacheHits + ctx.cacheMisses;
	const hitRatePct =
		totalCacheLookups > 0 ? Math.round((ctx.cacheHits / totalCacheLookups) * 100) : 0;
	logs.push(
		`Cache: ${ctx.cacheHits} hit(s), ${ctx.cacheMisses} miss(es) (${hitRatePct}% hit rate); stages: preprocess=${preprocessMs}ms, lint=${lintMs}ms, render=${renderMs}ms.`,
	);
	logs.push(
		`Finished in ${durationMs}ms — ${wordCount} words, ${ctx.diagnostics.length} diagnostic(s), ${ctx.labels.size} label(s).`,
	);

	return {
		ok: !hasErrors,
		html,
		metadata,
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
			equationCount: ctx.counters.equation,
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

// ---------------------------------------------------------------------------
// Markdown -> Standalone Idiomatic LaTeX Converter
// ---------------------------------------------------------------------------

interface LatexConvertState {
	footnoteDefs: Map<string, FootnoteDef>;
	visitedFootnotes: Set<string>;
	footnoteExpansions: number;
	footnoteDepth: number;
	outputChars: number;
	outputLimitReached: boolean;
	blockDepth: number;
	inlineDepth: number;
	usedCitations: boolean;
	usedPgfplots: boolean;
	usedListings: boolean;
	usedTcolorbox: boolean;
	usedTheorem: boolean;
	usedUlem: boolean;
	usedTables: boolean;
	usedGraphics: boolean;
	minHeadingLevel: number;
	numberSections: boolean;
	floatPlacement?: string;
	figureDefaultWidth?: string;
}

const LATEX_TEXT_ESCAPE_MAP: Record<string, string> = {
	"\\": "\\textbackslash{}",
	"{": "\\{",
	"}": "\\}",
	"%": "\\%",
	"#": "\\#",
	"&": "\\&",
	_: "\\_",
	"^": "\\textasciicircum{}",
	"~": "\\textasciitilde{}",
	$: "\\$",
};

function escapeLatexText(raw: string): string {
	return raw.replace(/[\\{}%#&_~^$]/g, (ch) => LATEX_TEXT_ESCAPE_MAP[ch] ?? ch);
}

const LATEX_URL_ESCAPE_MAP: Record<string, string> = {
	"\\": "\\%5C",
	"{": "\\%7B",
	"}": "\\%7D",
	"%": "\\%",
	"#": "\\#",
	"&": "\\&",
	_: "\\_",
	"^": "\\%5E",
	"~": "\\%7E",
	$: "\\$",
};

function stripLatexControlChars(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) continue;
		out += raw[i]!;
	}
	return out;
}

function escapeLatexUrl(raw: string): string {
	const cleaned = stripLatexControlChars(raw).trim();
	return cleaned.replace(/[\\{}%#&_~^$]/g, (ch) => LATEX_URL_ESCAPE_MAP[ch] ?? ch);
}

function escapeLatexOptBracket(raw: string): string {
	return raw.replace(/\[/g, "{[}").replace(/\]/g, "{]}");
}

function sanitizeLatexPath(raw: string): string {
	const cleaned = normalizePath(stripLatexControlChars(raw).trim());
	if (!cleaned) return "missing-image";
	const safe = cleaned.replace(/[^A-Za-z0-9._/@+-]/g, "");
	return safe || "missing-image";
}

function sanitizeLatexBibName(raw: string): string {
	const cleaned = normalizePath(
		stripLatexControlChars(raw)
			.trim()
			.replace(/\.bib$/i, ""),
	);
	return cleaned.replace(/[^A-Za-z0-9._/-]/g, "");
}

function sanitizeLatexCodeLang(raw: string): string {
	const trimmed = stripLatexControlChars(raw).trim();
	return /^[A-Za-z0-9+#-]{1,32}$/.test(trimmed) ? trimmed : "";
}

function neutralizeEndLstlisting(code: string): string {
	return code.replace(/\\end\s*\{\s*lstlisting\s*\}/gi, "end{lstlisting}");
}

const DANGEROUS_TEX_PRIMITIVE_RE =
	/\\(?:write18|immediate|openout|openin|newwrite|newread|input|include|catcode|csname|endcsname|expandafter|directlua|luaexec|shellescape|pdfliteral|special|def|edef|gdef|xdef|let)\b/i;

function isSafeLatexMacroDef(name: string, body: string): boolean {
	if (!/^\\[A-Za-z]{1,32}$/.test(name)) return false;
	if (!body || body.length > MAX_MD_MACRO_BODY_CHARS) return false;
	if (stripLatexControlChars(body) !== body) return false;
	if (DANGEROUS_TEX_PRIMITIVE_RE.test(body)) return false;
	let depth = 0;
	for (let i = 0; i < body.length; i++) {
		const ch = body[i]!;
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

function appendLatexBudget(state: LatexConvertState, chunk: string): string {
	if (state.outputLimitReached || !chunk) return "";
	const remaining = MAX_LATEX_OUTPUT_CHARS - state.outputChars;
	if (remaining <= 0) {
		state.outputLimitReached = true;
		return "";
	}
	if (chunk.length > remaining) {
		state.outputChars = MAX_LATEX_OUTPUT_CHARS;
		state.outputLimitReached = true;
		return chunk.slice(0, remaining);
	}
	state.outputChars += chunk.length;
	return chunk;
}

function convertInlineMdToLatex(input: string, state: LatexConvertState): string {
	if (state.outputLimitReached) return "";
	if (state.inlineDepth >= MAX_MD_RENDER_DEPTH) {
		return appendLatexBudget(state, escapeLatexText(input));
	}

	state.inlineDepth++;
	try {
		let out = "";
		let i = 0;
		const len = input.length;
		let minFailedTickLen = Number.POSITIVE_INFINITY;
		let noMoreInlineMathClose = false;
		const failedDelims = new Set<string>();

		const emit = (chunk: string): boolean => {
			if (!chunk) return !state.outputLimitReached;
			const added = appendLatexBudget(state, chunk);
			out += added;
			return !state.outputLimitReached;
		};

		while (i < len && !state.outputLimitReached) {
			const ch = input[i]!;

			// Preserve safe explicit LaTeX commands (\cite, \ref, \eqref, \autoref, \LaTeX, \TeX)
			if (ch === "\\" && i + 1 < len) {
				MD_LATEX_PASSTHROUGH_STICKY_RE.lastIndex = i;
				const passthrough = MD_LATEX_PASSTHROUGH_STICKY_RE.exec(input);
				if (passthrough) {
					if (/^\\(?:cite|citep|citet|parencite|textcite)/.test(passthrough[0])) {
						state.usedCitations = true;
					}
					emit(passthrough[0]);
					i += passthrough[0].length;
					continue;
				}
				const next = input[i + 1]!;
				if ("\\`*_{}[]()#+-.!$|@~<>".includes(next)) {
					emit(escapeLatexText(next));
					i += 2;
					continue;
				}
			}

			// Inline code
			if (ch === "`") {
				let tickLen = 1;
				while (input[i + tickLen] === "`") tickLen++;
				if (tickLen < minFailedTickLen) {
					const delim = "`".repeat(tickLen);
					const closeIdx = input.indexOf(delim, i + tickLen);
					if (closeIdx !== -1) {
						const codeContent = input.slice(i + tickLen, closeIdx);
						emit(`\\texttt{${escapeLatexText(codeContent)}}`);
						i = closeIdx + tickLen;
						continue;
					}
					minFailedTickLen = tickLen;
				}
				emit("`".repeat(tickLen));
				i += tickLen;
				continue;
			}

			// Inline math $...$ (preserved verbatim unless containing dangerous TeX primitives)
			if (
				!noMoreInlineMathClose &&
				ch === "$" &&
				i + 1 < len &&
				input[i + 1] !== "$" &&
				!/\s/.test(input[i + 1]!)
			) {
				let j = i + 1;
				let found = -1;
				while (j < len) {
					if (input[j] === "\\") {
						j += 2;
						continue;
					}
					if (input[j] === "$") {
						const prevChar = input[j - 1] ?? "";
						const nextChar = input[j + 1] ?? "";
						if (!/\s/.test(prevChar) && !/[0-9]/.test(nextChar)) {
							found = j;
							break;
						}
					}
					j++;
				}
				if (found !== -1) {
					const mathSpan = input.slice(i, found + 1);
					emit(DANGEROUS_TEX_PRIMITIVE_RE.test(mathSpan) ? escapeLatexText(mathSpan) : mathSpan);
					i = found + 1;
					continue;
				}
				noMoreInlineMathClose = true;
			}

			// Footnotes [^id], Links [text](url), Pandoc citations [@key]
			if (ch === "[") {
				MD_FN_REF_STICKY_RE.lastIndex = i;
				const fnMatch = MD_FN_REF_STICKY_RE.exec(input);
				if (fnMatch) {
					const fnId = fnMatch[1]!;
					const def = state.footnoteDefs.get(fnId);
					let fnTex: string;
					if (
						def &&
						!state.visitedFootnotes.has(fnId) &&
						state.footnoteExpansions < MAX_LATEX_FOOTNOTE_EXPANSIONS &&
						state.footnoteDepth < MAX_LATEX_FOOTNOTE_DEPTH &&
						!state.outputLimitReached
					) {
						state.footnoteExpansions++;
						state.footnoteDepth++;
						state.visitedFootnotes.add(fnId);
						try {
							fnTex = convertInlineMdToLatex(def.text, state);
						} finally {
							state.visitedFootnotes.delete(fnId);
							state.footnoteDepth--;
						}
					} else {
						fnTex = appendLatexBudget(state, escapeLatexText(fnId));
					}
					if (!state.outputLimitReached) {
						const prefix = appendLatexBudget(state, "\\footnote{");
						const suffix = appendLatexBudget(state, "}");
						if (prefix && suffix) {
							out += `${prefix}${fnTex}${suffix}`;
						}
					}
					i += fnMatch[0].length;
					continue;
				}

				const closeBracket = findMatchingBracket(input, i);
				if (closeBracket !== -1) {
					const inner = input.slice(i + 1, closeBracket);

					if (input[closeBracket + 1] === "(") {
						const closeParen = findMatchingParen(input, closeBracket + 1);
						if (closeParen !== -1) {
							const rawTarget = input.slice(closeBracket + 2, closeParen).trim();
							const urlToken = rawTarget.replace(/\s+"[^"]*"$/, "").trim();
							const safeHref = escapeLatexUrl(urlToken);
							const innerTex = convertInlineMdToLatex(inner, state);
							if (!state.outputLimitReached) {
								const head = appendLatexBudget(state, `\\href{${safeHref}}{`);
								const tail = appendLatexBudget(state, "}");
								if (head && tail) {
									out += `${head}${innerTex}${tail}`;
								}
							}
							i = closeParen + 1;
							continue;
						}
					}

					if (inner.includes("@")) {
						const parsedCite = parsePandocCitationGroup(inner);
						if (parsedCite) {
							state.usedCitations = true;
							const notePart = parsedCite.note
								? `[${escapeLatexOptBracket(escapeLatexText(parsedCite.note))}]`
								: "";
							emit(`\\cite${notePart}{${parsedCite.keys.join(",")}}`);
							i = closeBracket + 1;
							continue;
						}
					}
				}
			}

			// Cross-references @sec:id, @eq:id, @fig:id, @tab:id, @thm:id
			if (ch === "@") {
				const prevChar = i > 0 ? input[i - 1]! : "";
				if (!prevChar || !/[A-Za-z0-9._%+-]/.test(prevChar)) {
					MD_LATEX_AT_REF_STICKY_RE.lastIndex = i + 1;
					const atMatch = MD_LATEX_AT_REF_STICKY_RE.exec(input);
					if (atMatch) {
						const key = atMatch[0]!.replace(/[.:-]+$/, "");
						const lower = key.toLowerCase();
						if (lower.startsWith("eq:")) {
							emit(`Equation~\\eqref{${key}}`);
						} else if (lower.startsWith("fig:")) {
							emit(`Figure~\\ref{${key}}`);
						} else if (lower.startsWith("tab:")) {
							emit(`Table~\\ref{${key}}`);
						} else if (lower.startsWith("thm:")) {
							emit(`Theorem~\\ref{${key}}`);
						} else {
							emit(`Section~\\ref{${key}}`);
						}
						i += 1 + key.length;
						continue;
					}
				}
			}

			// Strikethrough ~~text~~
			if (ch === "~" && input[i + 1] === "~" && !failedDelims.has("~~")) {
				const end = findClosingDelimiter(input, i + 2, "~~");
				if (end !== -1 && end > i + 2) {
					state.usedUlem = true;
					const innerTex = convertInlineMdToLatex(input.slice(i + 2, end), state);
					if (!state.outputLimitReached) {
						const h = appendLatexBudget(state, "\\sout{");
						const t = appendLatexBudget(state, "}");
						if (h && t) out += `${h}${innerTex}${t}`;
					}
					i = end + 2;
					continue;
				}
				if (end === -1) failedDelims.add("~~");
			}

			// Bold+Italic ***text***
			if (
				(ch === "*" && input[i + 1] === "*" && input[i + 2] === "*") ||
				(ch === "_" &&
					input[i + 1] === "_" &&
					input[i + 2] === "_" &&
					(i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]!)))
			) {
				const delim = ch.repeat(3);
				if (!failedDelims.has(delim)) {
					const end = findClosingDelimiter(input, i + 3, delim);
					if (end !== -1 && end > i + 3) {
						const innerTex = convertInlineMdToLatex(input.slice(i + 3, end), state);
						if (!state.outputLimitReached) {
							const h = appendLatexBudget(state, "\\textbf{\\textit{");
							const t = appendLatexBudget(state, "}}");
							if (h && t) out += `${h}${innerTex}${t}`;
						}
						i = end + 3;
						continue;
					}
					if (end === -1) failedDelims.add(delim);
				}
			}

			// Bold **text**
			if (
				(ch === "*" && input[i + 1] === "*") ||
				(ch === "_" && input[i + 1] === "_" && (i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]!)))
			) {
				const delim = ch.repeat(2);
				if (!failedDelims.has(delim)) {
					const end = findClosingDelimiter(input, i + 2, delim);
					if (end !== -1 && end > i + 2) {
						const innerTex = convertInlineMdToLatex(input.slice(i + 2, end), state);
						if (!state.outputLimitReached) {
							const h = appendLatexBudget(state, "\\textbf{");
							const t = appendLatexBudget(state, "}");
							if (h && t) out += `${h}${innerTex}${t}`;
						}
						i = end + 2;
						continue;
					}
					if (end === -1) failedDelims.add(delim);
				}
			}

			// Italic *text* or _text_
			if (
				!failedDelims.has(ch) &&
				((ch === "*" && i + 1 < len && !/\s/.test(input[i + 1]!)) ||
					(ch === "_" &&
						(i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]!)) &&
						i + 1 < len &&
						!/\s/.test(input[i + 1]!)))
			) {
				const end = findClosingDelimiter(input, i + 1, ch);
				if (end !== -1 && end > i + 1 && !/\s/.test(input[end - 1]!)) {
					const innerTex = convertInlineMdToLatex(input.slice(i + 1, end), state);
					if (!state.outputLimitReached) {
						const h = appendLatexBudget(state, "\\textit{");
						const t = appendLatexBudget(state, "}");
						if (h && t) out += `${h}${innerTex}${t}`;
					}
					i = end + 1;
					continue;
				}
				if (end === -1) failedDelims.add(ch);
			}

			// Preserve LaTeX dashes --- and --
			if (input.startsWith("---", i)) {
				emit("---");
				i += 3;
				continue;
			}
			if (input.startsWith("--", i)) {
				emit("--");
				i += 2;
				continue;
			}

			emit(escapeLatexText(ch));
			i++;
		}

		return out;
	} finally {
		state.inlineDepth--;
	}
}

function convertListTreeToLatex(
	items: ParsedListItem[],
	startIdx: number,
	baseIndent: number,
	state: LatexConvertState,
	depth = 0,
): { tex: string; nextIdx: number } {
	if (state.outputLimitReached || depth >= MAX_MD_RENDER_DEPTH) {
		const lines: string[] = [];
		let k = startIdx;
		while (k < items.length && items[k]!.indent >= baseIndent) {
			if (!state.outputLimitReached) {
				lines.push(appendLatexBudget(state, escapeLatexText(items[k]!.text)));
			}
			k++;
		}
		return { tex: lines.join("\n"), nextIdx: k };
	}
	const first = items[startIdx]!;
	const isOrdered = first.ordered;
	const env = isOrdered ? "enumerate" : "itemize";
	const lines: string[] = [`\\begin{${env}}`];
	let i = startIdx;

	while (i < items.length) {
		const item = items[i]!;
		if (item.indent < baseIndent) break;
		if (item.indent === baseIndent && item.ordered !== isOrdered) break;

		if (item.indent > baseIndent) {
			const nested = convertListTreeToLatex(items, i, item.indent, state, depth + 1);
			lines.push(nested.tex);
			i = nested.nextIdx;
			continue;
		}

		const itemTex = convertInlineMdToLatex(item.text, state);
		if (item.task !== undefined) {
			const marker = item.task ? "$\\boxtimes$" : "$\\square$";
			lines.push(`  \\item[${marker}] ${itemTex}`);
		} else {
			lines.push(`  \\item ${itemTex}`);
		}

		let nextI = i + 1;
		while (nextI < items.length && items[nextI]!.indent > baseIndent) {
			const nested = convertListTreeToLatex(items, nextI, items[nextI]!.indent, state, depth + 1);
			lines.push(
				nested.tex
					.split("\n")
					.map((l) => `  ${l}`)
					.join("\n"),
			);
			nextI = nested.nextIdx;
		}
		i = nextI;
	}

	lines.push(`\\end{${env}}`);
	return { tex: lines.join("\n"), nextIdx: i };
}

function convertBlocksToLatex(lines: SourceLine[], state: LatexConvertState): string {
	if (state.outputLimitReached) return "";
	if (state.blockDepth >= MAX_MD_RENDER_DEPTH) {
		return appendLatexBudget(
			state,
			escapeLatexText(
				lines
					.map((l) => l.text.trim())
					.filter(Boolean)
					.join(" "),
			),
		);
	}
	state.blockDepth++;
	try {
		return convertBlocksToLatexInner(lines, state);
	} finally {
		state.blockDepth--;
	}
}

function convertBlocksToLatexInner(lines: SourceLine[], state: LatexConvertState): string {
	const blocks: string[] = [];
	let paraLines: SourceLine[] = [];

	const flushPara = () => {
		if (paraLines.length === 0) return;
		const joined = paraLines
			.map((l) => l.text.trim())
			.filter(Boolean)
			.join(" ");
		paraLines = [];
		if (!joined) return;
		blocks.push(convertInlineMdToLatex(joined, state));
	};

	let i = 0;
	while (i < lines.length) {
		const src = lines[i]!;
		const trimmed = src.text.trim();

		if (!trimmed) {
			flushPara();
			i++;
			continue;
		}

		// Fenced code blocks & pgfplots/tikz
		const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
		if (fenceMatch) {
			flushPara();
			const fenceMarker = fenceMatch[1]!;
			const fenceChar = fenceMarker[0]!;
			const fenceLen = fenceMarker.length;
			const infoRaw = (fenceMatch[2] ?? "").trim();

			const codeLines: string[] = [];
			i++;
			while (i < lines.length) {
				const nextTrimmed = lines[i]!.text.trim();
				if (isClosingFence(nextTrimmed, fenceChar, fenceLen)) {
					i++;
					break;
				}
				codeLines.push(lines[i]!.text);
				i++;
			}

			const { text: langPart, attrs: fenceAttrs } = extractTrailingAttrs(infoRaw);
			const lang = langPart.split(/\s+/)[0] ?? "";
			const lowerLang = lang.toLowerCase();

			if (lowerLang === "pgfplots" || lowerLang === "tikz") {
				state.usedPgfplots = true;
				let caption = fenceAttrs.caption ?? "";
				let labelId = fenceAttrs.id ?? "";
				const bodyCodeLines: string[] = [];

				for (const cl of codeLines) {
					const capComment = cl.trim().match(/^%\s*caption\s*:\s*(.+)$/i);
					if (capComment) {
						if (!caption) caption = capComment[1]!.trim();
						continue;
					}
					const lblComment = cl.trim().match(/^%\s*label\s*:\s*([A-Za-z0-9_:-]+)$/i);
					if (lblComment) {
						if (!labelId) labelId = lblComment[1]!.trim();
						continue;
					}
					bodyCodeLines.push(cl);
				}

				if (i < lines.length) {
					const afterCap = parseCaptionLine(lines[i]!.text);
					if (afterCap) {
						if (!caption) caption = afterCap.caption;
						if (!labelId && afterCap.attrs.id) labelId = afterCap.attrs.id;
						i++;
					}
				}

				const innerBody = bodyCodeLines.join("\n").trim();
				const hasTikzEnv = /\\begin\{tikzpicture\}/.test(innerBody);
				const tikzBlock = hasTikzEnv
					? innerBody
					: `\\begin{tikzpicture}\n${innerBody}\n\\end{tikzpicture}`;

				if (caption || labelId) {
					const figLines = [
						"\\begin{figure}[ht]",
						"  \\centering",
						...tikzBlock.split("\n").map((l) => `  ${l}`),
					];
					if (caption) figLines.push(`  \\caption{${convertInlineMdToLatex(caption, state)}}`);
					if (labelId) figLines.push(`  \\label{${labelId}}`);
					figLines.push("\\end{figure}");
					blocks.push(figLines.join("\n"));
				} else {
					blocks.push(tikzBlock);
				}
				continue;
			}

			state.usedListings = true;
			const opts: string[] = [];
			const safeLang = sanitizeLatexCodeLang(lang);
			if (safeLang) opts.push(`language=${safeLang}`);
			if (fenceAttrs.caption) {
				opts.push(
					`caption={${escapeLatexOptBracket(escapeLatexText(stripLatexControlChars(fenceAttrs.caption)))}}`,
				);
			}
			const optStr = opts.length > 0 ? `[${opts.join(", ")}]` : "";
			const safeCodeBody = neutralizeEndLstlisting(codeLines.join("\n"));
			blocks.push(`\\begin{lstlisting}${optStr}\n${safeCodeBody}\n\\end{lstlisting}`);
			continue;
		}

		// Display math $$ ... $$
		if (trimmed.startsWith("$$")) {
			flushPara();
			const afterOpen = trimmed.slice(2);
			let mathRaw = "";
			let trailing = "";

			const sameLineClose = afterOpen.indexOf("$$");
			if (sameLineClose !== -1) {
				mathRaw = afterOpen.slice(0, sameLineClose);
				trailing = afterOpen.slice(sameLineClose + 2).trim();
				i++;
			} else {
				const acc: string[] = afterOpen.trim() ? [afterOpen] : [];
				i++;
				while (i < lines.length) {
					const nextLine = lines[i]!.text;
					const closeIdx = nextLine.indexOf("$$");
					if (closeIdx !== -1) {
						const beforeClose = nextLine.slice(0, closeIdx);
						if (beforeClose.trim()) acc.push(beforeClose);
						trailing = nextLine.slice(closeIdx + 2).trim();
						i++;
						break;
					}
					acc.push(nextLine);
					i++;
				}
				mathRaw = acc.join("\n");
			}

			const { attrs } = extractTrailingAttrs(trailing ? `x ${trailing}` : "");
			const cleaned = mathRaw.trim();
			if (DANGEROUS_TEX_PRIMITIVE_RE.test(cleaned)) {
				blocks.push(escapeLatexText(cleaned));
				continue;
			}
			const isBareAlign =
				!/\\begin\{/.test(cleaned) && cleaned.includes("&") && cleaned.includes("\\\\");
			const baseEnv = isBareAlign ? "align" : "equation";
			const envName = attrs.unnumbered ? `${baseEnv}*` : baseEnv;
			const labelSuffix = attrs.id && !cleaned.includes("\\label{") ? `\\label{${attrs.id}}` : "";
			blocks.push(`\\begin{${envName}}${labelSuffix}\n  ${cleaned}\n\\end{${envName}}`);
			continue;
		}

		// Headings
		const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
		if (headingMatch) {
			flushPara();
			const rawLevel = headingMatch[1]!.length;
			const rawContent = headingMatch[2]!.replace(/\s+#+\s*$/, "").trim();
			const { text: headingText, attrs } = extractTrailingAttrs(rawContent);
			const normLevel = Math.max(1, rawLevel - state.minHeadingLevel + 1);
			const star = !state.numberSections || attrs.unnumbered ? "*" : "";
			const cmd =
				normLevel === 1
					? "section"
					: normLevel === 2
						? "subsection"
						: normLevel === 3
							? "subsubsection"
							: "paragraph";
			const labelPart = attrs.id ? `\\label{${attrs.id}}` : "";
			blocks.push(`\\${cmd}${star}{${convertInlineMdToLatex(headingText, state)}}${labelPart}`);
			i++;
			continue;
		}

		// Horizontal rule
		if (isHorizontalRule(trimmed)) {
			flushPara();
			blocks.push("\\hrulefill");
			i++;
			continue;
		}

		// Blockquotes & callouts
		if (trimmed.startsWith(">")) {
			flushPara();
			const quoteLines: SourceLine[] = [];
			while (i < lines.length && lines[i]!.text.trim().startsWith(">")) {
				quoteLines.push({
					file: lines[i]!.file,
					line: lines[i]!.line,
					text: lines[i]!.text.replace(/^\s*>\s?/, ""),
				});
				i++;
			}

			const firstLineText = quoteLines[0]?.text.trim() ?? "";
			const calloutMatch = firstLineText.match(
				/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|THEOREM|LEMMA|PROPOSITION|COROLLARY|DEFINITION|PROOF)\](.*)$/i,
			);

			if (calloutMatch) {
				const rawType = calloutMatch[1]!.toUpperCase();
				const headerRemainder = (calloutMatch[2] ?? "").trim();
				const { text: customTitle, attrs } = extractTrailingAttrs(headerRemainder);
				const innerTex = convertBlocksToLatex(quoteLines.slice(1), state);

				if (
					rawType === "THEOREM" ||
					rawType === "LEMMA" ||
					rawType === "PROPOSITION" ||
					rawType === "COROLLARY" ||
					rawType === "DEFINITION"
				) {
					state.usedTheorem = true;
					const env = rawType.toLowerCase();
					const opt = customTitle
						? `[${escapeLatexOptBracket(convertInlineMdToLatex(customTitle, state))}]`
						: "";
					const lbl = attrs.id ? `\\label{${attrs.id}}` : "";
					blocks.push(`\\begin{${env}}${opt}${lbl}\n${innerTex}\n\\end{${env}}`);
					continue;
				}

				if (rawType === "PROOF") {
					const opt = customTitle
						? `[${escapeLatexOptBracket(convertInlineMdToLatex(customTitle, state))}]`
						: "";
					blocks.push(`\\begin{proof}${opt}\n${innerTex}\n\\end{proof}`);
					continue;
				}

				state.usedTcolorbox = true;
				const defaultTitle = rawType.charAt(0) + rawType.slice(1).toLowerCase();
				const safeTitle = escapeLatexText(
					stripLatexControlChars(customTitle || defaultTitle),
				).replace(/[[\]]/g, "");
				blocks.push(`\\begin{tcolorbox}[title={${safeTitle}}]\n${innerTex}\n\\end{tcolorbox}`);
				continue;
			}

			const innerTex = convertBlocksToLatex(quoteLines, state);
			blocks.push(`\\begin{quote}\n${innerTex}\n\\end{quote}`);
			continue;
		}

		// Optional caption before GFM table (allowing optional blank line)
		let preCap: { caption: string; attrs: ParsedAttrs } | null = null;
		let tableStartIdx = i;
		const maybePre = parseCaptionLine(trimmed);
		if (maybePre) {
			let nextIdx = i + 1;
			if (nextIdx < lines.length && lines[nextIdx]!.text.trim() === "") nextIdx++;
			if (
				nextIdx + 1 < lines.length &&
				lines[nextIdx]!.text.includes("|") &&
				isGfmDelimiterRow(lines[nextIdx + 1]!.text)
			) {
				preCap = maybePre;
				tableStartIdx = nextIdx;
			}
		}

		// GFM Table -> booktabs table/tabular
		if (
			lines[tableStartIdx]!.text.includes("|") &&
			tableStartIdx + 1 < lines.length &&
			isGfmDelimiterRow(lines[tableStartIdx + 1]!.text)
		) {
			flushPara();
			state.usedTables = true;
			const headerCells = splitGfmRow(lines[tableStartIdx]!.text);
			const alignments = parseTableAlignments(lines[tableStartIdx + 1]!.text);
			const colSpec = headerCells
				.map((_, idx) => {
					const a = alignments[idx] ?? "left";
					return a === "center" ? "c" : a === "right" ? "r" : "l";
				})
				.join("");

			const bodyRows: string[][] = [];
			let cursor = tableStartIdx + 2;
			while (cursor < lines.length) {
				const rowTrimmed = lines[cursor]!.text.trim();
				if (!rowTrimmed || !rowTrimmed.includes("|") || parseCaptionLine(rowTrimmed)) break;
				bodyRows.push(splitGfmRow(lines[cursor]!.text));
				cursor++;
			}

			let postCap: { caption: string; attrs: ParsedAttrs } | null = null;
			if (!preCap) {
				let capIdx = cursor;
				if (capIdx < lines.length && lines[capIdx]!.text.trim() === "") capIdx++;
				if (capIdx < lines.length) {
					const parsedPost = parseCaptionLine(lines[capIdx]!.text);
					if (parsedPost) {
						postCap = parsedPost;
						cursor = capIdx + 1;
					}
				}
			}

			const capInfo = preCap ?? postCap;
			const headerTex = headerCells.map((c) => convertInlineMdToLatex(c, state)).join(" & ");
			const rowsTex = bodyRows.map((row) =>
				headerCells.map((_, idx) => convertInlineMdToLatex(row[idx] ?? "", state)).join(" & "),
			);

			const tabLines = ["\\begin{table}[ht]", "  \\centering"];
			if (capInfo?.caption) {
				tabLines.push(`  \\caption{${convertInlineMdToLatex(capInfo.caption, state)}}`);
			}
			if (capInfo?.attrs.id) {
				tabLines.push(`  \\label{${capInfo.attrs.id}}`);
			}
			tabLines.push(
				`  \\begin{tabular}{${colSpec}}`,
				"    \\toprule",
				`    ${headerTex} \\\\`,
				"    \\midrule",
				...rowsTex.map((r) => `    ${r} \\\\`),
				"    \\bottomrule",
				"  \\end{tabular}",
				"\\end{table}",
			);
			blocks.push(tabLines.join("\n"));
			i = cursor;
			continue;
		}

		// Standalone figure ![Caption](path){#fig:key width=85%}
		const figMatch = trimmed.match(
			/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*(?:\{([^}]*)\})?\s*$/,
		);
		if (figMatch) {
			flushPara();
			state.usedGraphics = true;
			const alt = figMatch[1]!.trim();
			const imgPath = figMatch[2]!.trim();
			const attrs = figMatch[4] ? parseAttrBlock(figMatch[4]) : { unnumbered: false };
			const pct = parseWidthPercentage(attrs.width);
			const defaultWidthSpec = state.figureDefaultWidth || "0.85\\textwidth";
			const widthOpt =
				pct !== undefined
					? `[width=${(pct / 100).toFixed(2)}\\textwidth]`
					: `[width=${defaultWidthSpec}]`;
			const capText = attrs.caption || alt;
			const placement = state.floatPlacement || "ht";

			const safeImgPath = sanitizeLatexPath(imgPath);
			const figLines = [
				`\\begin{figure}[${placement}]`,
				"  \\centering",
				`  \\includegraphics${widthOpt}{${safeImgPath}}`,
			];
			if (capText) figLines.push(`  \\caption{${convertInlineMdToLatex(capText, state)}}`);
			if (attrs.id) figLines.push(`  \\label{${attrs.id}}`);
			figLines.push("\\end{figure}");
			blocks.push(figLines.join("\n"));
			i++;
			continue;
		}

		// Lists
		const firstList = matchListLine(src.text);
		if (firstList) {
			flushPara();
			const listItems: ParsedListItem[] = [];
			while (i < lines.length) {
				const cur = lines[i]!;
				const matched = matchListLine(cur.text);
				if (matched) {
					matched.file = cur.file;
					matched.line = cur.line;
					listItems.push(matched);
					i++;
					continue;
				}
				if (cur.text.trim() && /^(?:\s{2,}|\t)/.test(cur.text) && listItems.length > 0) {
					listItems[listItems.length - 1]!.text += ` ${cur.text.trim()}`;
					i++;
					continue;
				}
				break;
			}
			let cursor = 0;
			while (cursor < listItems.length) {
				const converted = convertListTreeToLatex(
					listItems,
					cursor,
					listItems[cursor]!.indent,
					state,
				);
				blocks.push(converted.tex);
				cursor = converted.nextIdx;
			}
			continue;
		}

		paraLines.push(src);
		i++;
		while (i < lines.length && !isBlockStarter(lines, i)) {
			paraLines.push(lines[i]!);
			i++;
		}
	}

	flushPara();
	return blocks.join("\n\n");
}

function macroArity(body: string): number {
	let max = 0;
	for (const m of body.matchAll(/#([1-9])/g)) {
		const n = Number.parseInt(m[1]!, 10);
		if (n > max) max = n;
	}
	return max;
}

function mapFigureMaxWidthToLatex(raw: string): string {
	const trimmed = raw.trim();
	const pctMatch = trimmed.match(/^([0-9]+(?:\.[0-9]+)?)%$/);
	if (pctMatch) {
		const ratio = Math.min(1, Math.max(0.05, Number(pctMatch[1]) / 100));
		return `${Number(ratio.toFixed(2))}\\textwidth`;
	}
	return trimmed || "0.85\\textwidth";
}

function mapCitationStyleToBibtex(style: CitationStyle): string {
	switch (style) {
		case "ieee":
			return "IEEEtran";
		case "apa":
			return "apalike";
		case "chicago":
			return "chicago";
		case "acm":
			return "ACM-Reference-Format";
		default:
			return "plain";
	}
}

/**
 * Converts a Quarto/Pandoc-style Academic Markdown document into clean,
 * idiomatic, standalone, compilable LaTeX (`.tex`) source.
 */
export function markdownToLatex(
	markdown: string,
	fallbackTitle?: string,
	resolvedOrConfig?: ResolvedOutputConfig | OutputConfig,
): string {
	const parsedFm = parseFrontmatter(markdown, "document.md");
	const fm = parsedFm.data;
	const { bodyLines, defs } = extractFootnoteDefinitions(parsedFm.bodyLines);
	const minHeadingLevel = detectMinHeadingLevel(bodyLines);
	const outCfg: OutputConfig | undefined =
		resolvedOrConfig && "config" in resolvedOrConfig ? resolvedOrConfig.config : resolvedOrConfig;

	const state: LatexConvertState = {
		footnoteDefs: defs,
		visitedFootnotes: new Set(),
		footnoteExpansions: 0,
		footnoteDepth: 0,
		outputChars: 0,
		outputLimitReached: false,
		blockDepth: 0,
		inlineDepth: 0,
		usedCitations: false,
		usedPgfplots: false,
		usedListings: false,
		usedTcolorbox: false,
		usedTheorem: false,
		usedUlem: false,
		usedTables: false,
		usedGraphics: false,
		minHeadingLevel,
		numberSections: outCfg
			? outCfg.structure.secNumDepth > 0 && fm.numberSections
			: fm.numberSections,
		...(outCfg
			? {
					floatPlacement: outCfg.floats.placement,
					figureDefaultWidth: mapFigureMaxWidthToLatex(outCfg.floats.figureMaxWidth),
				}
			: {}),
	};

	const bodyTex = convertBlocksToLatex(bodyLines, state);
	const title = fm.title || fallbackTitle?.trim() || "";
	let preamble: string[];

	if (resolvedOrConfig && outCfg) {
		const extraPkgs: string[] = [];
		if (state.usedPgfplots) extraPkgs.push("pgfplots");
		if (
			state.usedListings &&
			!outCfg.code.lineNumbers &&
			outCfg.code.tabSize === 4 &&
			outCfg.code.wrapLines
		) {
			extraPkgs.push("listings");
		}
		if (state.usedTcolorbox) extraPkgs.push("tcolorbox");
		if (state.usedUlem) extraPkgs.push("ulem");

		const emitted = emitLatexPreamble(resolvedOrConfig, {
			includeDocumentClass: true,
			documentTitle: title,
			documentAuthor: fm.authors.join(", "),
		});
		preamble = [emitted];
		for (const pkg of extraPkgs) {
			if (!emitted.includes(`{${pkg}}`)) {
				preamble.push(`\\usepackage{${pkg}}`);
			}
		}
	} else {
		const packages = ["amsmath,amssymb,amsthm"];
		if (state.usedTables) packages.push("booktabs");
		if (state.usedGraphics) packages.push("graphicx");
		if (state.usedPgfplots) packages.push("pgfplots");
		if (state.usedListings) packages.push("listings");
		if (state.usedTcolorbox) packages.push("tcolorbox");
		if (state.usedUlem) packages.push("ulem");
		packages.push("hyperref");

		preamble = [
			`\\documentclass[${fm.fontSize ?? 11}pt,a4paper]{article}`,
			...packages.map((p) => `\\usepackage{${p}}`),
		];
	}

	const macroEntries = Object.entries(fm.macros).filter(([name, body]) =>
		isSafeLatexMacroDef(name, body),
	);
	if (macroEntries.length > 0) {
		preamble.push("");
		for (const [name, body] of macroEntries) {
			const arity = macroArity(body);
			const argSpec = arity > 0 ? `[${arity}]` : "";
			preamble.push(`\\newcommand{${name}}${argSpec}{${body}}`);
		}
	}

	if (state.usedTheorem) {
		preamble.push("", "\\newtheorem{theorem}{Theorem}");
	}

	const anonymous = Boolean(outCfg?.structure.anonymous);
	if (title || fm.subtitle || fm.authors.length > 0 || fm.institute || fm.date) {
		preamble.push("");
		if (title) preamble.push(`\\title{${convertInlineMdToLatex(title, state)}}`);
		if (fm.subtitle) preamble.push(`\\subtitle{${convertInlineMdToLatex(fm.subtitle, state)}}`);
		if (anonymous && (fm.authors.length > 0 || fm.institute)) {
			preamble.push("\\author{Anonymous Author(s)}");
		} else {
			if (fm.authors.length > 0) {
				const authorsTex = fm.authors.map((a) => convertInlineMdToLatex(a, state)).join(" \\and ");
				preamble.push(`\\author{${authorsTex}}`);
			}
			if (fm.institute) {
				preamble.push(`\\institute{${convertInlineMdToLatex(fm.institute, state)}}`);
			}
		}
		if (fm.date) {
			const dateTex =
				fm.date === "\\today" || fm.date.toLowerCase() === "today"
					? "\\today"
					: convertInlineMdToLatex(fm.date, state);
			preamble.push(`\\date{${dateTex}}`);
		} else if (title) {
			preamble.push("\\date{\\today}");
		}
	}

	const docBody: string[] = [];
	if ((title || fm.authors.length > 0) && outCfg?.structure.titleStyle !== "none") {
		docBody.push("\\maketitle");
	}
	if (fm.abstract.trim()) {
		const absTex = fm.abstract
			.split(/\n\s*\n/)
			.map((p) => convertInlineMdToLatex(p.trim(), state))
			.filter(Boolean)
			.join("\n\n");
		docBody.push(`\\begin{abstract}\n${absTex}\n\\end{abstract}`);
	}
	if (fm.toc || outCfg?.structure.toc) {
		docBody.push("\\tableofcontents");
	}
	if (bodyTex.trim()) {
		docBody.push(bodyTex);
	}
	if (
		state.usedCitations ||
		fm.bibliography.length > 0 ||
		(outCfg?.bibliography.files.length ?? 0) > 0
	) {
		const combinedBibs = [...fm.bibliography, ...(outCfg?.bibliography.files ?? [])];
		const sanitizedBibs = Array.from(
			new Set(combinedBibs.map((b) => sanitizeLatexBibName(b)).filter(Boolean)),
		);
		const bibBases = sanitizedBibs.length > 0 ? sanitizedBibs : ["references"];
		if (outCfg?.bibliography.engine === "biblatex") {
			docBody.push("\\printbibliography");
		} else {
			const bst = outCfg ? mapCitationStyleToBibtex(outCfg.bibliography.style) : "plain";
			docBody.push(`\\bibliographystyle{${bst}}\n\\bibliography{${bibBases.join(",")}}`);
		}
	}

	const fullDoc = `${preamble.join("\n")}\n\n\\begin{document}\n\n${docBody.join("\n\n")}\n\n\\end{document}\n`;
	if (fullDoc.length > MAX_LATEX_OUTPUT_CHARS) {
		return `${fullDoc.slice(0, MAX_LATEX_OUTPUT_CHARS)}\n% [Output truncated: exceeded maximum LaTeX export size limit]\n\\end{document}\n`;
	}
	return fullDoc;
}
