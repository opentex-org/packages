import { normalizePath } from "./path-utils.js";

export type ChartType = "line" | "bar" | "scatter" | "area";

export interface ChartPoint {
	x: number | string;
	y: number;
}

export interface ChartSeries {
	name: string;
	type: ChartType;
	points: ChartPoint[];
	color?: string;
}

export interface ChartSpec {
	title: string;
	xlabel: string;
	ylabel: string;
	type: ChartType;
	grid: boolean;
	showLegend: boolean;
	width?: number;
	height?: number;
	series: ChartSeries[];
	csvPath?: string;
	caption?: string;
	label?: string;
	xmin?: number;
	xmax?: number;
	ymin?: number;
	ymax?: number;
}

export interface ParsedCsv {
	headers: string[];
	rows: Array<Record<string, string | number>>;
}

const ACADEMIC_PALETTE = [
	"#171717",
	"#525252",
	"#2563eb",
	"#0f766e",
	"#b45309",
	"#7c3aed",
] as const;

const LINE_DASHES = ["", "6,3", "2,2", "8,3,2,3", "10,3,2,3,2,3", "4,2"] as const;

type MarkerShape = "circle" | "square" | "diamond" | "triangle";
const MARKER_SHAPES: readonly MarkerShape[] = ["circle", "square", "diamond", "triangle"];

const NAMED_PLOT_COLORS: Record<string, string> = {
	black: "#171717",
	darkgray: "#404040",
	gray: "#525252",
	lightgray: "#737373",
	blue: "#2563eb",
	teal: "#0f766e",
	cyan: "#0e7490",
	green: "#15803d",
	olive: "#4d7c0f",
	orange: "#b45309",
	brown: "#92400e",
	red: "#b91c1c",
	purple: "#7c3aed",
	violet: "#6d28d9",
	magenta: "#a21caf",
};

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const CHART_SERIF_FONT = "'STIX Two Text', 'KaTeX_Main', Georgia, serif";
const CHART_MONO_FONT =
	"'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

export const MAX_SERIES_PER_AXIS = 16;
export const MAX_POINTS_PER_SERIES = 2_000;
export const MAX_SVG_ELEMENTS_PER_CHART = 5_000;
export const MAX_CSV_ROWS = 10_000;
const SVG_CHROME_ELEMENT_RESERVE = 250;

function escapeXml(input: string): string {
	return input
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function sanitizeColor(raw: string | undefined, fallbackIndex: number): string {
	const fallback = ACADEMIC_PALETTE[fallbackIndex % ACADEMIC_PALETTE.length] ?? "#171717";
	if (!raw) return fallback;
	const trimmed = raw.trim();
	if (SAFE_HEX_COLOR_RE.test(trimmed)) return trimmed;
	const lower = trimmed.toLowerCase();
	if (Object.hasOwn(NAMED_PLOT_COLORS, lower)) return NAMED_PLOT_COLORS[lower]!;
	return fallback;
}

function parseFiniteNumber(raw: string | number | undefined): number | undefined {
	if (typeof raw === "number") {
		return Number.isFinite(raw) ? raw : undefined;
	}
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || !STRICT_NUMBER_RE.test(trimmed)) return undefined;
	const num = Number(trimmed);
	return Number.isFinite(num) ? num : undefined;
}

function coerceCell(raw: string): string | number {
	const trimmed = raw.trim();
	const num = parseFiniteNumber(trimmed);
	return num !== undefined ? num : trimmed;
}

function detectDelimiter(content: string): string {
	let inQuotes = false;
	let commaCount = 0;
	let tabCount = 0;
	let semiCount = 0;

	for (let i = 0; i < content.length; i++) {
		const ch = content[i]!;
		if (ch === '"') {
			if (inQuotes && content[i + 1] === '"') {
				i++;
			} else {
				inQuotes = !inQuotes;
			}
			continue;
		}
		if (!inQuotes && (ch === "\n" || ch === "\r")) {
			if (commaCount > 0 || tabCount > 0 || semiCount > 0) break;
			continue;
		}
		if (!inQuotes) {
			if (ch === ",") commaCount++;
			else if (ch === "\t") tabCount++;
			else if (ch === ";") semiCount++;
		}
	}

	if (tabCount > commaCount && tabCount > 0) return "\t";
	if (commaCount > 0) return ",";
	if (semiCount > 0) return ";";
	return ",";
}

function parseDelimitedRows(
	content: string,
	delimiter: string,
	maxRows = MAX_CSV_ROWS + 1,
): string[][] {
	const cleaned = content.replace(/^\uFEFF/, "");
	const rows: string[][] = [];
	let currentRow: string[] = [];
	let cell = "";
	let inQuotes = false;

	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i]!;

		if (inQuotes) {
			if (ch === '"') {
				if (cleaned[i + 1] === '"') {
					cell += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				cell += ch;
			}
			continue;
		}

		if (ch === '"' && cell.trim() === "") {
			inQuotes = true;
			cell = "";
			continue;
		}

		if (ch === delimiter) {
			currentRow.push(cell);
			cell = "";
			continue;
		}

		if (ch === "\r" || ch === "\n") {
			if (ch === "\r" && cleaned[i + 1] === "\n") {
				i++;
			}
			currentRow.push(cell);
			cell = "";
			if (currentRow.some((c) => c.trim().length > 0)) {
				rows.push(currentRow);
				if (rows.length >= maxRows) {
					return rows;
				}
			}
			currentRow = [];
			continue;
		}

		cell += ch;
	}

	if (rows.length < maxRows && (cell.length > 0 || currentRow.length > 0)) {
		currentRow.push(cell);
		if (currentRow.some((c) => c.trim().length > 0)) {
			rows.push(currentRow);
		}
	}

	return rows;
}

function parseWhitespaceRows(content: string, maxRows = MAX_CSV_ROWS + 1): string[][] {
	const cleaned = content.replace(/^\uFEFF/, "");
	const lines = cleaned.split(/\r?\n/);
	const rows: string[][] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		rows.push(trimmed.split(/\s+/));
		if (rows.length >= maxRows) break;
	}
	return rows;
}

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sanitizePgfplotsColumnName(raw: string, fallback: string): string {
	const cleaned = raw
		.replace(/[\r\n\t\\{}[\]%,=#$&~^;]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned || fallback;
}

function sanitizePgfplotsPath(raw: string): string {
	const normalized = normalizePath(raw);
	return normalized.replace(/[\r\n\t\\{}[\]%,=#$&~^;"'`]/g, "").trim();
}

function sanitizeLatexLabel(raw: string): string {
	return raw.replace(/[^A-Za-z0-9:_./-]/g, "").trim();
}

function parseCsvWithSeparator(content: string, forcedSep?: string): ParsedCsv {
	if (!content.trim()) {
		return { headers: [], rows: [] };
	}

	let rawRows: string[][];
	if (forcedSep === "space") {
		rawRows = parseWhitespaceRows(content);
	} else {
		const delimiter =
			forcedSep === "tab"
				? "\t"
				: forcedSep === "comma"
					? ","
					: forcedSep === "semicolon"
						? ";"
						: detectDelimiter(content);
		rawRows = parseDelimitedRows(content, delimiter);
	}

	if (rawRows.length === 0) {
		return { headers: [], rows: [] };
	}

	const headerRow = rawRows[0]!;
	const seenHeaders = new Set<string>();
	const safeColumns: Array<{ index: number; name: string }> = [];
	for (let idx = 0; idx < headerRow.length; idx++) {
		const rawHeader = (headerRow[idx] ?? "").trim();
		if (FORBIDDEN_RECORD_KEYS.has(rawHeader)) continue;
		const base = rawHeader || `col_${idx + 1}`;
		let candidate = base;
		let suffix = 2;
		while (seenHeaders.has(candidate) || FORBIDDEN_RECORD_KEYS.has(candidate)) {
			candidate = `${base}_${suffix++}`;
		}
		seenHeaders.add(candidate);
		safeColumns.push({ index: idx, name: candidate });
	}
	const headers = safeColumns.map((col) => col.name);

	const rows: Array<Record<string, string | number>> = [];
	const rowLimit = Math.min(rawRows.length, MAX_CSV_ROWS + 1);
	for (let r = 1; r < rowLimit; r++) {
		const cells = rawRows[r]!;
		const record = Object.create(null) as Record<string, string | number>;
		for (const col of safeColumns) {
			record[col.name] = coerceCell(cells[col.index] ?? "");
		}
		rows.push(record);
	}

	return { headers, rows };
}

/**
 * Parses CSV or TSV content into typed header/row records.
 * Auto-detects comma vs tab delimiter, supports quoted fields, trims whitespace,
 * and coerces finite numeric cells to numbers.
 */
export function parseCsvData(content: string): ParsedCsv {
	return parseCsvWithSeparator(content);
}

// ---------------------------------------------------------------------------
// Safe recursive-descent math expression evaluator (no eval / new Function)
// ---------------------------------------------------------------------------

type MathToken =
	| { kind: "num"; value: number }
	| { kind: "id"; value: string }
	| { kind: "op"; value: "+" | "-" | "*" | "/" | "^" }
	| { kind: "lparen" }
	| { kind: "rparen" };

const MATH_FUNCTIONS: Record<string, (v: number) => number> = {
	sin: (v) => Math.sin(v),
	cos: (v) => Math.cos(v),
	tan: (v) => Math.tan(v),
	asin: (v) => Math.asin(v),
	acos: (v) => Math.acos(v),
	atan: (v) => Math.atan(v),
	exp: (v) => Math.exp(v),
	ln: (v) => Math.log(v),
	log: (v) => Math.log(v),
	log10: (v) => Math.log10(v),
	log2: (v) => Math.log2(v),
	sqrt: (v) => Math.sqrt(v),
	abs: (v) => Math.abs(v),
	deg: (v) => (v * 180) / Math.PI,
	rad: (v) => (v * Math.PI) / 180,
	floor: (v) => Math.floor(v),
	ceil: (v) => Math.ceil(v),
};

function tokenizeMath(expr: string): MathToken[] | null {
	const tokens: MathToken[] = [];
	let i = 0;

	while (i < expr.length) {
		const ch = expr[i]!;
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (ch === "\\") {
			// Skip leading backslash on LaTeX-style math names like \sin or \pi
			i++;
			continue;
		}
		if ((ch >= "0" && ch <= "9") || (ch === "." && /\d/.test(expr[i + 1] ?? ""))) {
			let end = i;
			while (end < expr.length && /\d/.test(expr[end]!)) end++;
			if (expr[end] === ".") {
				end++;
				while (end < expr.length && /\d/.test(expr[end]!)) end++;
			}
			if (expr[end] === "e" || expr[end] === "E") {
				let expEnd = end + 1;
				if (expr[expEnd] === "+" || expr[expEnd] === "-") expEnd++;
				if (expEnd < expr.length && /\d/.test(expr[expEnd]!)) {
					while (expEnd < expr.length && /\d/.test(expr[expEnd]!)) expEnd++;
					end = expEnd;
				}
			}
			const value = Number(expr.slice(i, end));
			if (!Number.isFinite(value)) return null;
			tokens.push({ kind: "num", value });
			i = end;
			continue;
		}
		if (/[a-zA-Z_]/.test(ch)) {
			let end = i + 1;
			while (end < expr.length && /[a-zA-Z0-9_]/.test(expr[end]!)) end++;
			tokens.push({ kind: "id", value: expr.slice(i, end).toLowerCase() });
			i = end;
			continue;
		}
		if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
			tokens.push({ kind: "op", value: ch });
			i++;
			continue;
		}
		if (ch === "(") {
			tokens.push({ kind: "lparen" });
			i++;
			continue;
		}
		if (ch === ")") {
			tokens.push({ kind: "rparen" });
			i++;
			continue;
		}
		return null;
	}

	// Insert implicit multiplication tokens where mathematically standard:
	// e.g. 2x, 2sin(x), 2(x+1), (x+1)(x-1), x(x+1)
	const expanded: MathToken[] = [];
	for (let idx = 0; idx < tokens.length; idx++) {
		const curr = tokens[idx]!;
		const prev = expanded[expanded.length - 1];
		if (prev) {
			const prevIsValue =
				prev.kind === "num" ||
				prev.kind === "rparen" ||
				(prev.kind === "id" && !Object.hasOwn(MATH_FUNCTIONS, prev.value));
			const currStartsValue = curr.kind === "lparen" || curr.kind === "id";
			if (prevIsValue && currStartsValue) {
				expanded.push({ kind: "op", value: "*" });
			}
		}
		expanded.push(curr);
	}

	return expanded;
}

function compileMathExpression(expr: string): ((x: number) => number) | null {
	const tokens = tokenizeMath(expr.trim());
	if (!tokens || tokens.length === 0) return null;

	const MAX_DEPTH = 64;

	const evaluateTokens = (xVal: number): number => {
		let pos = 0;

		const peek = (): MathToken | undefined => tokens[pos];
		const consume = (): MathToken | undefined => tokens[pos++];

		const parseAddSub = (depth: number): number => {
			if (depth > MAX_DEPTH) return Number.NaN;
			let left = parseMulDiv(depth + 1);
			while (true) {
				const tok = peek();
				if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
					consume();
					const right = parseMulDiv(depth + 1);
					left = tok.value === "+" ? left + right : left - right;
				} else {
					break;
				}
			}
			return left;
		};

		const parseMulDiv = (depth: number): number => {
			if (depth > MAX_DEPTH) return Number.NaN;
			let left = parseUnary(depth + 1);
			while (true) {
				const tok = peek();
				if (tok?.kind === "op" && (tok.value === "*" || tok.value === "/")) {
					consume();
					const right = parseUnary(depth + 1);
					left = tok.value === "*" ? left * right : left / right;
				} else {
					break;
				}
			}
			return left;
		};

		const parseUnary = (depth: number): number => {
			if (depth > MAX_DEPTH) return Number.NaN;
			const tok = peek();
			if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
				consume();
				const operand = parseUnary(depth + 1);
				return tok.value === "-" ? -operand : operand;
			}
			return parsePower(depth + 1);
		};

		const parsePower = (depth: number): number => {
			if (depth > MAX_DEPTH) return Number.NaN;
			const base = parsePrimary(depth + 1);
			const tok = peek();
			if (tok?.kind === "op" && tok.value === "^") {
				consume();
				const exp = parseUnary(depth + 1);
				return base ** exp;
			}
			return base;
		};

		const parsePrimary = (depth: number): number => {
			if (depth > MAX_DEPTH) return Number.NaN;
			const tok = consume();
			if (!tok) return Number.NaN;

			if (tok.kind === "num") {
				return tok.value;
			}

			if (tok.kind === "lparen") {
				const value = parseAddSub(depth + 1);
				const closing = consume();
				if (closing?.kind !== "rparen") return Number.NaN;
				return value;
			}

			if (tok.kind === "id") {
				if (tok.value === "x") return xVal;
				if (tok.value === "pi") return Math.PI;
				if (tok.value === "e") return Math.E;

				const fn = Object.hasOwn(MATH_FUNCTIONS, tok.value) ? MATH_FUNCTIONS[tok.value] : undefined;
				if (fn) {
					const next = peek();
					if (next?.kind === "lparen") {
						consume();
						const arg = parseAddSub(depth + 1);
						const closing = consume();
						if (closing?.kind !== "rparen") return Number.NaN;
						return fn(arg);
					}
					const arg = parseUnary(depth + 1);
					return fn(arg);
				}
				return Number.NaN;
			}

			return Number.NaN;
		};

		const result = parseAddSub(0);
		if (pos !== tokens.length) return Number.NaN;
		return result;
	};

	// Smoke-validate syntax on a probe value without rejecting domain-limited expressions like ln(x)
	const probeFinite =
		Number.isFinite(evaluateTokens(1)) ||
		Number.isFinite(evaluateTokens(0.5)) ||
		Number.isFinite(evaluateTokens(2)) ||
		Number.isFinite(evaluateTokens(-1));

	return probeFinite ? evaluateTokens : null;
}

// ---------------------------------------------------------------------------
// LaTeX / pgfplots parsing helpers
// ---------------------------------------------------------------------------

function stripTexComments(source: string): string {
	return source
		.split(/\r?\n/)
		.map((line) => {
			let escaped = false;
			for (let i = 0; i < line.length; i++) {
				const ch = line[i]!;
				if (escaped) {
					escaped = false;
					continue;
				}
				if (ch === "\\") {
					escaped = true;
					continue;
				}
				if (ch === "%") {
					return line.slice(0, i);
				}
			}
			return line;
		})
		.join("\n");
}

function unescapeTexText(raw: string): string {
	let text = raw.trim();
	// Strip outer balanced braces once
	while (text.startsWith("{") && text.endsWith("}")) {
		let depth = 0;
		let wrapsWhole = true;
		for (let i = 0; i < text.length; i++) {
			if (text[i] === "{") depth++;
			else if (text[i] === "}") {
				depth--;
				if (depth === 0 && i < text.length - 1) {
					wrapsWhole = false;
					break;
				}
			}
		}
		if (!wrapsWhole) break;
		text = text.slice(1, -1).trim();
	}

	return text
		.replace(/\\(?:textbf|textit|textrm|textsf|texttt|emph|text)\{([^{}]*)\}/g, "$1")
		.replace(/\\textbackslash\{\}/g, "\\")
		.replace(/\$([^$]+)\$/g, "$1")
		.replace(/\\%/g, "%")
		.replace(/\\_/g, "_")
		.replace(/\\&/g, "&")
		.replace(/\\\$/g, "$")
		.replace(/\\#/g, "#")
		.replace(/\\\{/g, "{")
		.replace(/\\\}/g, "}")
		.replace(/~/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function escapeTexText(raw: string): string {
	return raw
		.replace(/\\/g, "\\textbackslash{}")
		.replace(/%/g, "\\%")
		.replace(/_/g, "\\_")
		.replace(/&/g, "\\&")
		.replace(/\$/g, "\\$")
		.replace(/#/g, "\\#")
		.replace(/\{/g, "\\{")
		.replace(/\}/g, "\\}");
}

function readBalancedGroup(
	text: string,
	startIndex: number,
	openChar: "{" | "[",
	closeChar: "}" | "]",
): { content: string; endIndex: number } | null {
	if (text[startIndex] !== openChar) return null;
	let depth = 0;
	for (let i = startIndex; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === "\\") {
			i++;
			continue;
		}
		if (ch === openChar) {
			depth++;
		} else if (ch === closeChar) {
			depth--;
			if (depth === 0) {
				return {
					content: text.slice(startIndex + 1, i),
					endIndex: i + 1,
				};
			}
		}
	}
	return null;
}

function splitTopLevel(raw: string, separator: string): string[] {
	const parts: string[] = [];
	let braceDepth = 0;
	let bracketDepth = 0;
	let parenDepth = 0;
	let start = 0;

	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch === "\\") {
			i++;
			continue;
		}
		if (ch === "{") braceDepth++;
		else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
		else if (ch === "[") bracketDepth++;
		else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
		else if (ch === "(") parenDepth++;
		else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
		else if (ch === separator && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
			parts.push(raw.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(raw.slice(start));
	return parts;
}

function parseKeyValueOptions(raw: string): Map<string, string> {
	const map = new Map<string, string>();
	for (const entry of splitTopLevel(raw, ",")) {
		const trimmed = entry.trim();
		if (!trimmed) continue;

		let eqIndex = -1;
		let braceDepth = 0;
		let bracketDepth = 0;
		for (let i = 0; i < trimmed.length; i++) {
			const ch = trimmed[i]!;
			if (ch === "{") braceDepth++;
			else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
			else if (ch === "[") bracketDepth++;
			else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
			else if (ch === "=" && braceDepth === 0 && bracketDepth === 0) {
				eqIndex = i;
				break;
			}
		}

		if (eqIndex === -1) {
			const key = trimmed.replace(/\s+/g, " ").toLowerCase();
			map.set(key, "true");
		} else {
			const key = trimmed.slice(0, eqIndex).trim().replace(/\s+/g, " ").toLowerCase();
			let val = trimmed.slice(eqIndex + 1).trim();
			if (val.startsWith("{") && val.endsWith("}")) {
				const inner = readBalancedGroup(val, 0, "{", "}");
				if (inner && inner.endIndex === val.length) {
					val = inner.content.trim();
				}
			}
			map.set(key, val);
		}
	}
	return map;
}

function parseBraceList(raw: string | undefined): string[] {
	if (!raw) return [];
	return splitTopLevel(raw, ",")
		.map((item) => unescapeTexText(item))
		.filter((item) => item.length > 0);
}

function parseDomain(raw: string | undefined): [number, number] {
	if (!raw) return [-5, 5];
	const parts = raw.split(":");
	if (parts.length !== 2) return [-5, 5];
	const min = parseFiniteNumber(parts[0]);
	const max = parseFiniteNumber(parts[1]);
	if (min === undefined || max === undefined || min === max) return [-5, 5];
	return min < max ? [min, max] : [max, min];
}

function resolvePlotColor(opts: Map<string, string>): string | undefined {
	const explicit = opts.get("color") ?? opts.get("draw");
	if (explicit && explicit !== "true") {
		const firstPart = explicit.split("!")[0]?.trim();
		if (firstPart) {
			if (SAFE_HEX_COLOR_RE.test(firstPart)) return firstPart;
			const lower = firstPart.toLowerCase();
			if (Object.hasOwn(NAMED_PLOT_COLORS, lower)) return NAMED_PLOT_COLORS[lower];
		}
	}
	for (const key of opts.keys()) {
		if (Object.hasOwn(NAMED_PLOT_COLORS, key)) {
			return NAMED_PLOT_COLORS[key];
		}
	}
	return undefined;
}

function findProjectFile(
	projectFiles: Array<{ path: string; content: string }>,
	requestedPath: string,
): { path: string; content: string } | undefined {
	const normalizedTarget = normalizePath(requestedPath.trim());
	if (!normalizedTarget) return undefined;

	const exact = projectFiles.find((f) => normalizePath(f.path) === normalizedTarget);
	if (exact) return exact;

	const lowerTarget = normalizedTarget.toLowerCase();
	const caseInsensitive = projectFiles.find(
		(f) => normalizePath(f.path).toLowerCase() === lowerTarget,
	);
	if (caseInsensitive) return caseInsensitive;

	// Fallback: unique basename match
	const suffix = `/${lowerTarget}`;
	const suffixMatches = projectFiles.filter((f) =>
		normalizePath(f.path).toLowerCase().endsWith(suffix),
	);
	if (suffixMatches.length === 1) return suffixMatches[0];

	return undefined;
}

function findColumnName(headers: string[], requested: string): string | undefined {
	const trimmed = requested.trim();
	if (headers.includes(trimmed)) return trimmed;
	const lower = trimmed.toLowerCase();
	return headers.find((h) => h.toLowerCase() === lower);
}

function parseCoordinatesBlock(rawCoords: string, forceSymbolicX: boolean): ChartPoint[] {
	const points: ChartPoint[] = [];
	const tupleRe = /\(([^()]+)\)/g;
	for (const match of rawCoords.matchAll(tupleRe)) {
		if (points.length >= MAX_POINTS_PER_SERIES) break;
		const inner = match[1]?.trim();
		if (!inner) continue;
		const commaIdx = inner.lastIndexOf(",");
		if (commaIdx === -1) continue;

		const rawX = inner.slice(0, commaIdx).trim();
		const rawY = inner.slice(commaIdx + 1).trim();
		const y = parseFiniteNumber(rawY);
		if (y === undefined) continue;

		const numX = forceSymbolicX ? undefined : parseFiniteNumber(rawX);
		const x: number | string = numX !== undefined ? numX : unescapeTexText(rawX);
		points.push({ x, y });
	}
	return points;
}

function findTexCommand(text: string, command: string, fromIndex: number): number {
	let pos = fromIndex;
	while (pos < text.length) {
		const idx = text.indexOf(command, pos);
		if (idx === -1) return -1;
		const nextChar = text[idx + command.length] ?? "";
		if (!/[a-zA-Z]/.test(nextChar)) {
			return idx;
		}
		pos = idx + command.length;
	}
	return -1;
}

interface ParsedAxisBlock {
	spec: ChartSpec;
	symbolicXCoords: string[];
	missingFiles: string[];
}

function parseAxisEnvironment(
	axisOptionsRaw: string,
	axisBody: string,
	projectFiles: Array<{ path: string; content: string }>,
): ParsedAxisBlock {
	const axisOpts = parseKeyValueOptions(axisOptionsRaw);

	const title = axisOpts.has("title") ? unescapeTexText(axisOpts.get("title") ?? "") : "";
	const xlabel = axisOpts.has("xlabel") ? unescapeTexText(axisOpts.get("xlabel") ?? "") : "";
	const ylabel = axisOpts.has("ylabel") ? unescapeTexText(axisOpts.get("ylabel") ?? "") : "";

	let defaultType: ChartType = "line";
	if (axisOpts.has("ybar") || axisOpts.has("ybar stacked")) {
		defaultType = "bar";
	} else if (axisOpts.has("only marks")) {
		defaultType = "scatter";
	} else if (axisOpts.has("area style")) {
		defaultType = "area";
	}

	const gridRaw = (axisOpts.get("grid") ?? "").toLowerCase();
	const grid =
		gridRaw === "major" ||
		gridRaw === "both" ||
		gridRaw === "minor" ||
		gridRaw === "true" ||
		axisOpts.get("ymajorgrids") === "true" ||
		axisOpts.get("xmajorgrids") === "true";

	const symbolicXCoords = parseBraceList(axisOpts.get("symbolic x coords"));
	const axisLegendEntries = parseBraceList(axisOpts.get("legend entries"));
	const defaultDomain = parseDomain(axisOpts.get("domain"));
	const defaultSamplesRaw = parseFiniteNumber(axisOpts.get("samples"));
	const defaultSamples =
		defaultSamplesRaw !== undefined
			? Math.max(2, Math.min(500, Math.round(defaultSamplesRaw)))
			: 60;

	const xmin = parseFiniteNumber(axisOpts.get("xmin"));
	const xmax = parseFiniteNumber(axisOpts.get("xmax"));
	const ymin = parseFiniteNumber(axisOpts.get("ymin"));
	const ymax = parseFiniteNumber(axisOpts.get("ymax"));

	const series: ChartSeries[] = [];
	const legendEntries: string[] = [];
	let explicitLegendSeen = axisLegendEntries.length > 0;
	const missingFiles: string[] = [];
	const csvCache = new Map<string, ParsedCsv>();

	let cursor = 0;
	while (cursor < axisBody.length) {
		const nextAddPlot = findTexCommand(axisBody, "\\addplot", cursor);
		const nextLegendEntry = findTexCommand(axisBody, "\\addlegendentry", cursor);
		const nextLegendList = findTexCommand(axisBody, "\\legend", cursor);

		const candidates = [
			nextAddPlot >= 0 ? { kind: "plot" as const, idx: nextAddPlot } : null,
			nextLegendEntry >= 0 ? { kind: "entry" as const, idx: nextLegendEntry } : null,
			nextLegendList >= 0 ? { kind: "legend" as const, idx: nextLegendList } : null,
		].filter((c): c is { kind: "plot" | "entry" | "legend"; idx: number } => c !== null);

		if (candidates.length === 0) break;
		candidates.sort((a, b) => a.idx - b.idx);
		const first = candidates[0]!;

		if (first.kind === "entry") {
			let p = first.idx + "\\addlegendentry".length;
			while (p < axisBody.length && /\s/.test(axisBody[p]!)) p++;
			if (axisBody[p] === "[") {
				const opt = readBalancedGroup(axisBody, p, "[", "]");
				if (opt) p = opt.endIndex;
				while (p < axisBody.length && /\s/.test(axisBody[p]!)) p++;
			}
			const grp = readBalancedGroup(axisBody, p, "{", "}");
			if (grp) {
				explicitLegendSeen = true;
				legendEntries.push(unescapeTexText(grp.content));
				cursor = grp.endIndex;
			} else {
				cursor = p + 1;
			}
			continue;
		}

		if (first.kind === "legend") {
			let p = first.idx + "\\legend".length;
			while (p < axisBody.length && /\s/.test(axisBody[p]!)) p++;
			const grp = readBalancedGroup(axisBody, p, "{", "}");
			if (grp) {
				explicitLegendSeen = true;
				for (const item of parseBraceList(grp.content)) {
					legendEntries.push(item);
				}
				cursor = grp.endIndex;
			} else {
				cursor = p + 1;
			}
			continue;
		}

		// Handle \addplot[+]?[*]? [opts]? <spec> ;
		let p = first.idx + "\\addplot".length;
		if (axisBody[p] === "+" || axisBody[p] === "*") p++;
		while (p < axisBody.length && /\s/.test(axisBody[p]!)) p++;

		let plotOptsRaw = "";
		if (axisBody[p] === "[") {
			const optGroup = readBalancedGroup(axisBody, p, "[", "]");
			if (optGroup) {
				plotOptsRaw = optGroup.content;
				p = optGroup.endIndex;
			}
		}

		// Find terminating semicolon at top-level depth
		let semiIdx = p;
		let braceDepth = 0;
		let bracketDepth = 0;
		while (semiIdx < axisBody.length) {
			const ch = axisBody[semiIdx]!;
			if (ch === "\\") {
				semiIdx += 2;
				continue;
			}
			if (ch === "{") braceDepth++;
			else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
			else if (ch === "[") bracketDepth++;
			else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
			else if (ch === ";" && braceDepth === 0 && bracketDepth === 0) {
				break;
			}
			semiIdx++;
		}

		const payload = axisBody.slice(p, semiIdx).trim();
		cursor = semiIdx + 1;

		if (series.length >= MAX_SERIES_PER_AXIS) {
			continue;
		}

		const plotOpts = parseKeyValueOptions(plotOptsRaw);
		let seriesType: ChartType = defaultType;
		if (plotOpts.has("ybar")) {
			seriesType = "bar";
		} else if (plotOpts.has("only marks")) {
			seriesType = "scatter";
		} else if (
			plotOpts.has("area style") ||
			plotOpts.has("fill") ||
			payload.includes("\\closedcycle")
		) {
			seriesType = "area";
		}

		const color = resolvePlotColor(plotOpts);
		let points: ChartPoint[] = [];
		let inferredName = "";

		if (/^coordinates\b/.test(payload)) {
			const braceStart = payload.indexOf("{");
			if (braceStart >= 0) {
				const coordGroup = readBalancedGroup(payload, braceStart, "{", "}");
				if (coordGroup) {
					points = parseCoordinatesBlock(coordGroup.content, symbolicXCoords.length > 0);
				}
			}
		} else if (/^table\b/.test(payload)) {
			let tp = "table".length;
			while (tp < payload.length && /\s/.test(payload[tp]!)) tp++;
			let tableOptsRaw = "";
			if (payload[tp] === "[") {
				const tOpt = readBalancedGroup(payload, tp, "[", "]");
				if (tOpt) {
					tableOptsRaw = tOpt.content;
					tp = tOpt.endIndex;
				}
				while (tp < payload.length && /\s/.test(payload[tp]!)) tp++;
			}
			const pathGroup = readBalancedGroup(payload, tp, "{", "}");
			const filePath = pathGroup ? pathGroup.content.trim() : "";
			const tableOpts = parseKeyValueOptions(tableOptsRaw);

			const file = findProjectFile(projectFiles, filePath);
			if (!file) {
				if (filePath) missingFiles.push(filePath);
			} else {
				const colSep = tableOpts.get("col sep")?.toLowerCase();
				const cacheKey = `${file.path}\0${colSep ?? ""}`;
				let parsed = csvCache.get(cacheKey);
				if (!parsed) {
					parsed = parseCsvWithSeparator(file.content, colSep);
					csvCache.set(cacheKey, parsed);
				}
				if (parsed.headers.length >= 2) {
					const xIdxOpt = parseFiniteNumber(tableOpts.get("x index"));
					const yIdxOpt = parseFiniteNumber(tableOpts.get("y index"));
					const xColName =
						(tableOpts.get("x")
							? findColumnName(parsed.headers, tableOpts.get("x")!)
							: undefined) ??
						(xIdxOpt !== undefined ? parsed.headers[Math.round(xIdxOpt)] : undefined) ??
						parsed.headers[0];
					const yColName =
						(tableOpts.get("y")
							? findColumnName(parsed.headers, tableOpts.get("y")!)
							: undefined) ??
						(yIdxOpt !== undefined ? parsed.headers[Math.round(yIdxOpt)] : undefined) ??
						parsed.headers[1];

					if (yColName) {
						inferredName = yColName;
					}
					if (
						xColName &&
						yColName &&
						!FORBIDDEN_RECORD_KEYS.has(xColName) &&
						!FORBIDDEN_RECORD_KEYS.has(yColName)
					) {
						for (const row of parsed.rows) {
							if (points.length >= MAX_POINTS_PER_SERIES) break;
							const rawX = Object.hasOwn(row, xColName) ? row[xColName] : undefined;
							const rawY = Object.hasOwn(row, yColName) ? row[yColName] : undefined;
							const yNum = parseFiniteNumber(rawY);
							if (yNum === undefined || rawX === undefined || rawX === "") continue;
							const xVal: number | string =
								symbolicXCoords.length > 0
									? String(rawX)
									: typeof rawX === "number"
										? rawX
										: (parseFiniteNumber(rawX) ?? rawX);
							points.push({ x: xVal, y: yNum });
						}
					}
				}
			}
		} else {
			// Math expression plot: { expr } [\closedcycle] or bare expr
			const withoutClosed = payload.replace(/\\closedcycle\b/g, "").trim();
			let exprText = withoutClosed;
			if (exprText.startsWith("{")) {
				const exprGroup = readBalancedGroup(exprText, 0, "{", "}");
				if (exprGroup) {
					exprText = exprGroup.content.trim();
				}
			}
			const evaluator = compileMathExpression(exprText);
			if (evaluator) {
				const [dMin, dMax] = plotOpts.has("domain")
					? parseDomain(plotOpts.get("domain"))
					: defaultDomain;
				const plotSamplesRaw = parseFiniteNumber(plotOpts.get("samples"));
				const samples =
					plotSamplesRaw !== undefined
						? Math.max(2, Math.min(500, Math.round(plotSamplesRaw)))
						: defaultSamples;
				for (let s = 0; s < samples; s++) {
					const x = dMin + ((dMax - dMin) * s) / (samples - 1);
					const y = evaluator(x);
					if (Number.isFinite(y)) {
						points.push({ x, y });
					}
				}
				inferredName = exprText;
			}
		}

		series.push({
			name: inferredName,
			type: seriesType,
			points,
			color,
		});
	}

	const combinedLegends = legendEntries.length > 0 ? legendEntries : axisLegendEntries;
	for (let i = 0; i < series.length; i++) {
		const legendLabel = combinedLegends[i];
		if (legendLabel) {
			series[i]!.name = legendLabel;
		} else if (!series[i]!.name) {
			series[i]!.name = `Series ${i + 1}`;
		}
	}

	const showLegend = explicitLegendSeen || series.length > 1;

	return {
		spec: {
			title,
			xlabel,
			ylabel,
			type: defaultType,
			grid,
			showLegend,
			series,
			xmin,
			xmax,
			ymin,
			ymax,
		},
		symbolicXCoords,
		missingFiles,
	};
}

// ---------------------------------------------------------------------------
// Nice axis tick computation & SVG rendering
// ---------------------------------------------------------------------------

function niceStep(roughStep: number): number {
	if (!Number.isFinite(roughStep) || roughStep <= 0) return 1;
	const exponent = Math.floor(Math.log10(roughStep));
	const fraction = roughStep / 10 ** exponent;
	let niceFraction: number;
	if (fraction <= 1.2) niceFraction = 1;
	else if (fraction <= 2.5) niceFraction = 2;
	else if (fraction <= 5.5) niceFraction = 5;
	else niceFraction = 10;
	return niceFraction * 10 ** exponent;
}

function computeNiceTicks(
	dataMin: number,
	dataMax: number,
	targetTicks = 5,
	explicitMin?: number,
	explicitMax?: number,
): { min: number; max: number; ticks: number[] } {
	let min = explicitMin ?? dataMin;
	let max = explicitMax ?? dataMax;

	if (!Number.isFinite(min) || !Number.isFinite(max)) {
		return { min: 0, max: 1, ticks: [0, 0.5, 1] };
	}

	if (min === max) {
		const pad = min === 0 ? 1 : Math.abs(min) * 0.2;
		min = explicitMin ?? min - pad;
		max = explicitMax ?? max + pad;
	} else if (min > max) {
		[min, max] = [max, min];
	}

	const range = max - min;
	const step = niceStep(range / Math.max(2, targetTicks - 1));

	const niceMin = explicitMin !== undefined ? explicitMin : Math.floor(min / step) * step;
	const niceMax = explicitMax !== undefined ? explicitMax : Math.ceil(max / step) * step;

	const ticks: number[] = [];
	const firstTick = Math.ceil((niceMin - step * 1e-9) / step) * step;
	const maxIterations = 30;
	for (let i = 0; i < maxIterations; i++) {
		const value = firstTick + i * step;
		if (value > niceMax + step * 1e-6) break;
		const cleaned = Math.abs(value) < step * 1e-9 ? 0 : Number(value.toPrecision(10));
		ticks.push(cleaned);
	}

	if (ticks.length < 2) {
		return { min: niceMin, max: niceMax, ticks: [niceMin, niceMax] };
	}
	return { min: niceMin, max: niceMax, ticks };
}

function formatTickValue(value: number): string {
	if (!Number.isFinite(value)) return "";
	if (value === 0) return "0";
	const abs = Math.abs(value);
	if (abs >= 1e6 || (abs > 0 && abs < 1e-3)) {
		return value.toExponential(1).replace(/\.0e/, "e");
	}
	if (Number.isInteger(value)) return String(value);
	return Number(value.toFixed(4)).toString();
}

function renderMarker(
	shape: MarkerShape,
	cx: number,
	cy: number,
	size: number,
	color: string,
): string {
	const x = cx.toFixed(2);
	const y = cy.toFixed(2);
	switch (shape) {
		case "circle":
			return `<circle cx="${x}" cy="${y}" r="${size}" fill="${color}" stroke="#ffffff" stroke-width="0.9" />`;
		case "square": {
			const half = size;
			return `<rect x="${(cx - half).toFixed(2)}" y="${(cy - half).toFixed(2)}" width="${(half * 2).toFixed(2)}" height="${(half * 2).toFixed(2)}" fill="${color}" stroke="#ffffff" stroke-width="0.9" />`;
		}
		case "diamond": {
			const r = size * 1.25;
			const pts = [
				`${cx.toFixed(2)},${(cy - r).toFixed(2)}`,
				`${(cx + r).toFixed(2)},${cy.toFixed(2)}`,
				`${cx.toFixed(2)},${(cy + r).toFixed(2)}`,
				`${(cx - r).toFixed(2)},${cy.toFixed(2)}`,
			].join(" ");
			return `<polygon points="${pts}" fill="${color}" stroke="#ffffff" stroke-width="0.9" />`;
		}
		case "triangle": {
			const r = size * 1.3;
			const pts = [
				`${cx.toFixed(2)},${(cy - r).toFixed(2)}`,
				`${(cx + r * 0.92).toFixed(2)},${(cy + r * 0.78).toFixed(2)}`,
				`${(cx - r * 0.92).toFixed(2)},${(cy + r * 0.78).toFixed(2)}`,
			].join(" ");
			return `<polygon points="${pts}" fill="${color}" stroke="#ffffff" stroke-width="0.9" />`;
		}
	}
}

function renderChartInternal(
	spec: ChartSpec,
	extra?: { symbolicXCoords?: string[]; emptyNotice?: string },
): string {
	const width = spec.width && spec.width >= 200 ? spec.width : 600;
	const height = spec.height && spec.height >= 160 ? spec.height : 340;
	const ariaLabel = escapeXml(spec.title || "Data visualization chart");

	const cappedSeries: ChartSeries[] = spec.series.slice(0, MAX_SERIES_PER_AXIS).map((s) => ({
		...s,
		points:
			s.points.length > MAX_POINTS_PER_SERIES ? s.points.slice(0, MAX_POINTS_PER_SERIES) : s.points,
	}));

	const allPoints = cappedSeries.flatMap((s) => s.points);
	const validSeries = cappedSeries.filter((s) => s.points.length > 0);

	if (allPoints.length === 0 || validSeries.length === 0) {
		const notice = escapeXml(extra?.emptyNotice ?? "No plottable data points");
		const titleEl = spec.title
			? `<text x="${width / 2}" y="26" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="13" font-weight="700" fill="#171717">${escapeXml(spec.title)}</text>`
			: "";
		return [
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${ariaLabel}" class="tex-chart-svg" style="width:100%;max-width:${width}px;height:auto;display:block;margin:0 auto;">`,
			`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`,
			titleEl,
			`<rect x="52" y="44" width="${width - 76}" height="${height - 86}" fill="#fafafa" stroke="#d4d4d4" stroke-width="1" stroke-dasharray="4,3" />`,
			`<text x="${width / 2}" y="${height / 2 + 4}" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="11.5" fill="#525252">${notice}</text>`,
			"</svg>",
		].join("");
	}

	const hasBarSeries = spec.type === "bar" || cappedSeries.some((s) => s.type === "bar");
	const hasSymbolicX =
		(extra?.symbolicXCoords && extra.symbolicXCoords.length > 0) ||
		allPoints.some((p) => typeof p.x === "string");
	const isCategoricalX = hasBarSeries || hasSymbolicX;

	const categories: string[] = [];
	if (isCategoricalX) {
		const seen = new Set<string>();
		for (const label of extra?.symbolicXCoords ?? []) {
			if (!seen.has(label)) {
				seen.add(label);
				categories.push(label);
			}
		}
		for (const s of cappedSeries) {
			for (const pt of s.points) {
				const key = String(pt.x);
				if (!seen.has(key)) {
					seen.add(key);
					categories.push(key);
				}
			}
		}
	}

	// Compute Y domain
	let rawYMin = Number.POSITIVE_INFINITY;
	let rawYMax = Number.NEGATIVE_INFINITY;
	for (const pt of allPoints) {
		if (pt.y < rawYMin) rawYMin = pt.y;
		if (pt.y > rawYMax) rawYMax = pt.y;
	}
	if (hasBarSeries && spec.ymin === undefined && rawYMin > 0) {
		rawYMin = 0;
	}
	if (hasBarSeries && spec.ymax === undefined && rawYMax < 0) {
		rawYMax = 0;
	}
	const yAxis = computeNiceTicks(rawYMin, rawYMax, 5, spec.ymin, spec.ymax);

	// Compute numeric X domain when not categorical
	let xAxis: { min: number; max: number; ticks: number[] } | null = null;
	if (!isCategoricalX) {
		let rawXMin = Number.POSITIVE_INFINITY;
		let rawXMax = Number.NEGATIVE_INFINITY;
		for (const pt of allPoints) {
			const xv = typeof pt.x === "number" ? pt.x : Number(pt.x);
			if (Number.isFinite(xv)) {
				if (xv < rawXMin) rawXMin = xv;
				if (xv > rawXMax) rawXMax = xv;
			}
		}
		xAxis = computeNiceTicks(rawXMin, rawXMax, 6, spec.xmin, spec.xmax);
	}

	const legendItems = spec.showLegend
		? cappedSeries.map((s, idx) => ({
				name: s.name || `Series ${idx + 1}`,
				type: s.type || spec.type,
				color: sanitizeColor(s.color, idx),
				dash: LINE_DASHES[idx % LINE_DASHES.length] ?? "",
				marker: MARKER_SHAPES[idx % MARKER_SHAPES.length] ?? "circle",
			}))
		: [];

	const maxYTickChars = Math.max(...yAxis.ticks.map((t) => formatTickValue(t).length), 2);
	const marginLeft = Math.max(
		spec.ylabel ? 62 : 46,
		Math.min(88, maxYTickChars * 6.5 + (spec.ylabel ? 34 : 18)),
	);
	const marginRight = 22;
	const hasTitle = spec.title.trim().length > 0;
	const hasLegend = legendItems.length > 0;
	const marginTop = (hasTitle ? 34 : 14) + (hasLegend ? 28 : 4);
	const marginBottom = spec.xlabel.trim().length > 0 ? 52 : 34;

	const plotLeft = marginLeft;
	const plotRight = width - marginRight;
	const plotTop = marginTop;
	const plotBottom = height - marginBottom;
	const plotWidth = Math.max(40, plotRight - plotLeft);
	const plotHeight = Math.max(40, plotBottom - plotTop);

	const mapY = (y: number): number => {
		const span = yAxis.max - yAxis.min || 1;
		return plotBottom - ((y - yAxis.min) / span) * plotHeight;
	};

	const mapNumericX = (x: number): number => {
		if (!xAxis) return plotLeft;
		const span = xAxis.max - xAxis.min || 1;
		return plotLeft + ((x - xAxis.min) / span) * plotWidth;
	};

	const categoryIndex = new Map<string, number>();
	categories.forEach((cat, idx) => categoryIndex.set(cat, idx));
	const bandWidth = categories.length > 0 ? plotWidth / categories.length : plotWidth;
	const mapCategoryCenter = (cat: string): number => {
		const idx = categoryIndex.get(cat) ?? 0;
		return plotLeft + (idx + 0.5) * bandWidth;
	};

	const parts: string[] = [];
	parts.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${ariaLabel}" class="tex-chart-svg" style="width:100%;max-width:${width}px;height:auto;display:block;margin:0 auto;">`,
	);
	parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`);

	// Clip path for plot contents (geometry-keyed ID avoids collisions across multiple inline SVGs)
	const clipId = `ot-clip-${Math.round(width)}-${Math.round(height)}-${Math.round(plotLeft)}-${Math.round(plotTop)}-${Math.round(plotWidth)}-${Math.round(plotHeight)}`;
	parts.push(
		`<defs><clipPath id="${clipId}"><rect x="${plotLeft.toFixed(1)}" y="${plotTop.toFixed(1)}" width="${plotWidth.toFixed(1)}" height="${plotHeight.toFixed(1)}" /></clipPath></defs>`,
	);

	// Title
	if (hasTitle) {
		parts.push(
			`<text x="${(width / 2).toFixed(1)}" y="24" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="13" font-weight="700" fill="#171717">${escapeXml(spec.title)}</text>`,
		);
	}

	// Neat horizontal legend box positioned above the plot frame (zero data overlap)
	if (hasLegend) {
		const legendY = hasTitle ? 44 : 24;
		const itemWidths = legendItems.map((item) => Math.max(56, item.name.length * 6.4 + 28));
		const totalLegendW =
			itemWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, legendItems.length - 1) * 12 + 16;
		const boxW = Math.min(width - 32, totalLegendW);
		const boxX = (width - boxW) / 2;

		parts.push('<g class="chart-legend">');
		parts.push(
			`<rect x="${boxX.toFixed(1)}" y="${(legendY - 12).toFixed(1)}" width="${boxW.toFixed(1)}" height="21" rx="2" fill="#fafafa" stroke="#d4d4d4" stroke-width="0.8" />`,
		);

		let cursorX = boxX + 8;
		for (let i = 0; i < legendItems.length; i++) {
			const item = legendItems[i]!;
			const itemW = itemWidths[i]!;
			if (cursorX + 22 > boxX + boxW) break;

			if (item.type === "bar") {
				parts.push(
					`<rect x="${cursorX.toFixed(1)}" y="${(legendY - 6).toFixed(1)}" width="12" height="9" fill="${item.color}" fill-opacity="0.82" stroke="${item.color}" stroke-width="0.9" />`,
				);
			} else if (item.type === "scatter") {
				parts.push(renderMarker(item.marker, cursorX + 6, legendY - 1.5, 3.2, item.color));
			} else {
				const dashAttr = item.dash ? ` stroke-dasharray="${item.dash}"` : "";
				parts.push(
					`<line x1="${cursorX.toFixed(1)}" y1="${(legendY - 1.5).toFixed(1)}" x2="${(cursorX + 16).toFixed(1)}" y2="${(legendY - 1.5).toFixed(1)}" stroke="${item.color}" stroke-width="1.8"${dashAttr} />`,
				);
				parts.push(renderMarker(item.marker, cursorX + 8, legendY - 1.5, 2.6, item.color));
			}

			parts.push(
				`<text x="${(cursorX + 20).toFixed(1)}" y="${(legendY + 2).toFixed(1)}" font-family="${CHART_SERIF_FONT}" font-size="10.5" fill="#262626">${escapeXml(item.name)}</text>`,
			);
			cursorX += itemW + 12;
		}
		parts.push("</g>");
	}

	// Gridlines
	if (spec.grid) {
		parts.push('<g class="chart-grid">');
		for (const tick of yAxis.ticks) {
			const y = mapY(tick);
			if (y < plotTop - 0.5 || y > plotBottom + 0.5) continue;
			parts.push(
				`<line x1="${plotLeft.toFixed(1)}" y1="${y.toFixed(2)}" x2="${plotRight.toFixed(1)}" y2="${y.toFixed(2)}" stroke="#e5e5e5" stroke-width="0.8" stroke-dasharray="2,2" />`,
			);
		}
		if (xAxis) {
			for (const tick of xAxis.ticks) {
				const x = mapNumericX(tick);
				if (x < plotLeft - 0.5 || x > plotRight + 0.5) continue;
				parts.push(
					`<line x1="${x.toFixed(2)}" y1="${plotTop.toFixed(1)}" x2="${x.toFixed(2)}" y2="${plotBottom.toFixed(1)}" stroke="#e5e5e5" stroke-width="0.8" stroke-dasharray="2,2" />`,
				);
			}
		}
		parts.push("</g>");
	}

	// Zero baseline inside plot when range crosses zero
	if (yAxis.min < 0 && yAxis.max > 0) {
		const y0 = mapY(0);
		parts.push(
			`<line x1="${plotLeft.toFixed(1)}" y1="${y0.toFixed(2)}" x2="${plotRight.toFixed(1)}" y2="${y0.toFixed(2)}" stroke="#a3a3a3" stroke-width="0.9" />`,
		);
	}

	// Data series (clipped to plot bounds)
	parts.push(`<g class="chart-series" clip-path="url(#${clipId})">`);

	const barSeriesIndices = cappedSeries
		.map((s, idx) => ({ s, idx }))
		.filter(({ s }) => (s.type || spec.type) === "bar");
	const numBarSeries = barSeriesIndices.length;
	let seriesElementsRendered = 0;
	const maxSeriesElements = MAX_SVG_ELEMENTS_PER_CHART - SVG_CHROME_ELEMENT_RESERVE;

	for (let sIdx = 0; sIdx < cappedSeries.length; sIdx++) {
		if (seriesElementsRendered >= maxSeriesElements) break;
		const s = cappedSeries[sIdx]!;
		if (s.points.length === 0) continue;

		const seriesType = s.type || spec.type;
		const color = sanitizeColor(s.color, sIdx);
		const dash = LINE_DASHES[sIdx % LINE_DASHES.length] ?? "";
		const marker = MARKER_SHAPES[sIdx % MARKER_SHAPES.length] ?? "circle";

		if (seriesType === "bar") {
			const barPos = barSeriesIndices.findIndex((b) => b.idx === sIdx);
			const groupWidth = Math.min(bandWidth * 0.74, Math.max(24, numBarSeries * 34));
			const innerGap = numBarSeries > 1 ? 2.5 : 0;
			const barW = Math.max(
				4,
				(groupWidth - innerGap * (numBarSeries - 1)) / Math.max(1, numBarSeries),
			);
			const baseY = mapY(Math.max(yAxis.min, Math.min(yAxis.max, 0)));

			for (const pt of s.points) {
				if (seriesElementsRendered >= maxSeriesElements) break;
				const center = mapCategoryCenter(String(pt.x));
				const groupStart = center - groupWidth / 2;
				const bx = groupStart + barPos * (barW + innerGap);
				const py = mapY(pt.y);
				const rectY = Math.min(py, baseY);
				const rectH = Math.max(0.8, Math.abs(baseY - py));
				parts.push(
					`<rect x="${bx.toFixed(2)}" y="${rectY.toFixed(2)}" width="${barW.toFixed(2)}" height="${rectH.toFixed(2)}" fill="${color}" fill-opacity="0.82" stroke="${color}" stroke-width="0.9" rx="1" />`,
				);
				seriesElementsRendered++;
			}
			continue;
		}

		const coords = s.points
			.map((pt) => {
				const px = isCategoricalX
					? mapCategoryCenter(String(pt.x))
					: mapNumericX(typeof pt.x === "number" ? pt.x : Number(pt.x));
				const py = mapY(pt.y);
				return Number.isFinite(px) && Number.isFinite(py) ? { x: px, y: py } : null;
			})
			.filter((c): c is { x: number; y: number } => c !== null);

		if (coords.length === 0) continue;

		if (seriesType === "area" && coords.length >= 2) {
			if (seriesElementsRendered >= maxSeriesElements) break;
			const baselineY = mapY(Math.max(yAxis.min, Math.min(yAxis.max, 0)));
			const firstPt = coords[0]!;
			const lastPt = coords[coords.length - 1]!;
			const pathD = [
				`M ${firstPt.x.toFixed(2)},${baselineY.toFixed(2)}`,
				...coords.map((c) => `L ${c.x.toFixed(2)},${c.y.toFixed(2)}`),
				`L ${lastPt.x.toFixed(2)},${baselineY.toFixed(2)}`,
				"Z",
			].join(" ");
			parts.push(`<path d="${pathD}" fill="${color}" fill-opacity="0.14" stroke="none" />`);
			seriesElementsRendered++;
		}

		if (seriesType === "line" || seriesType === "area") {
			if (seriesElementsRendered >= maxSeriesElements) break;
			const polyPoints = coords.map((c) => `${c.x.toFixed(2)},${c.y.toFixed(2)}`).join(" ");
			const dashAttr = dash ? ` stroke-dasharray="${dash}"` : "";
			parts.push(
				`<polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"${dashAttr} points="${polyPoints}" />`,
			);
			seriesElementsRendered++;
			if (coords.length <= 24) {
				for (const c of coords) {
					if (seriesElementsRendered >= maxSeriesElements) break;
					parts.push(renderMarker(marker, c.x, c.y, 3.1, color));
					seriesElementsRendered++;
				}
			}
		} else if (seriesType === "scatter") {
			for (const c of coords) {
				if (seriesElementsRendered >= maxSeriesElements) break;
				parts.push(renderMarker(marker, c.x, c.y, 3.6, color));
				seriesElementsRendered++;
			}
		}
	}

	parts.push("</g>");

	// Plot border frame (classic academic box)
	parts.push(
		`<rect x="${plotLeft.toFixed(1)}" y="${plotTop.toFixed(1)}" width="${plotWidth.toFixed(1)}" height="${plotHeight.toFixed(1)}" fill="none" stroke="#262626" stroke-width="1" />`,
	);

	// Y-axis ticks & labels
	parts.push('<g class="chart-y-axis">');
	for (const tick of yAxis.ticks) {
		const y = mapY(tick);
		if (y < plotTop - 0.5 || y > plotBottom + 0.5) continue;
		parts.push(
			`<line x1="${(plotLeft - 4).toFixed(1)}" y1="${y.toFixed(2)}" x2="${plotLeft.toFixed(1)}" y2="${y.toFixed(2)}" stroke="#262626" stroke-width="0.9" />`,
		);
		parts.push(
			`<text x="${(plotLeft - 7).toFixed(1)}" y="${(y + 3.4).toFixed(2)}" text-anchor="end" font-family="${CHART_SERIF_FONT}" font-size="10" style="font-variant-numeric:tabular-nums" fill="#525252">${escapeXml(formatTickValue(tick))}</text>`,
		);
	}
	parts.push("</g>");

	// X-axis ticks & labels
	parts.push('<g class="chart-x-axis">');
	if (isCategoricalX) {
		const maxLabels = Math.max(2, Math.floor(plotWidth / 48));
		const step = Math.max(1, Math.ceil(categories.length / maxLabels));
		for (let i = 0; i < categories.length; i += step) {
			const label = categories[i]!;
			const x = mapCategoryCenter(label);
			parts.push(
				`<line x1="${x.toFixed(2)}" y1="${plotBottom.toFixed(1)}" x2="${x.toFixed(2)}" y2="${(plotBottom + 4).toFixed(1)}" stroke="#262626" stroke-width="0.9" />`,
			);
			const clipped = label.length > 16 ? `${label.slice(0, 15)}…` : label;
			parts.push(
				`<text x="${x.toFixed(2)}" y="${(plotBottom + 16).toFixed(1)}" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="10" style="font-variant-numeric:tabular-nums" fill="#525252">${escapeXml(clipped)}</text>`,
			);
		}
	} else if (xAxis) {
		for (const tick of xAxis.ticks) {
			const x = mapNumericX(tick);
			if (x < plotLeft - 0.5 || x > plotRight + 0.5) continue;
			parts.push(
				`<line x1="${x.toFixed(2)}" y1="${plotBottom.toFixed(1)}" x2="${x.toFixed(2)}" y2="${(plotBottom + 4).toFixed(1)}" stroke="#262626" stroke-width="0.9" />`,
			);
			parts.push(
				`<text x="${x.toFixed(2)}" y="${(plotBottom + 16).toFixed(1)}" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="10" style="font-variant-numeric:tabular-nums" fill="#525252">${escapeXml(formatTickValue(tick))}</text>`,
			);
		}
	}
	parts.push("</g>");

	// Axis titles
	if (spec.xlabel.trim()) {
		parts.push(
			`<text x="${(plotLeft + plotWidth / 2).toFixed(1)}" y="${(height - 12).toFixed(1)}" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="11" font-weight="600" fill="#262626">${escapeXml(spec.xlabel)}</text>`,
		);
	}
	if (spec.ylabel.trim()) {
		const yMid = plotTop + plotHeight / 2;
		parts.push(
			`<text x="16" y="${yMid.toFixed(1)}" text-anchor="middle" transform="rotate(-90 16 ${yMid.toFixed(1)})" font-family="${CHART_SERIF_FONT}" font-size="11" font-weight="600" fill="#262626">${escapeXml(spec.ylabel)}</text>`,
		);
	}

	parts.push("</svg>");
	return parts.join("");
}

/**
 * Renders a publication-grade academic inline SVG from a structured `ChartSpec`.
 */
export function renderChartSvg(spec: ChartSpec): string {
	return renderChartInternal(spec);
}

// ---------------------------------------------------------------------------
// Plain TikZ fallback notice renderer
// ---------------------------------------------------------------------------

function extractTikzNodeLabels(body: string): string[] {
	const labels: string[] = [];
	const nodeRe = /\\?node\b(?:\s*\[[^\]]*\])?(?:\s*\([^)]*\))?(?:\s*at\s*\([^)]*\))?\s*\{/g;
	for (const match of body.matchAll(nodeRe)) {
		if (labels.length >= 64) break;
		const braceIdx = (match.index ?? 0) + match[0].length - 1;
		const grp = readBalancedGroup(body, braceIdx, "{", "}");
		if (!grp) continue;
		const cleaned = unescapeTexText(grp.content);
		if (cleaned && !labels.includes(cleaned)) {
			labels.push(cleaned);
		}
	}
	return labels;
}

function renderPlainTikzNoticeSvg(rawBody: string): string {
	const labels = extractTikzNodeLabels(rawBody);
	const width = 600;
	const rowCount = labels.length > 0 ? Math.min(3, Math.ceil(labels.length / 4)) : 0;
	const height = Math.max(120, 92 + rowCount * 36);

	const parts: string[] = [];
	parts.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="TikZ diagram preview" class="tex-chart-svg tex-tikz-notice" style="width:100%;max-width:${width}px;height:auto;display:block;margin:0 auto;">`,
	);
	parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`);
	parts.push(
		`<rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="4" fill="#fafafa" stroke="#d4d4d4" stroke-width="1" stroke-dasharray="4,3" />`,
	);
	parts.push(
		`<text x="${width / 2}" y="38" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="13" font-weight="700" fill="#171717">TikZ Picture</text>`,
	);

	if (labels.length === 0) {
		parts.push(
			`<text x="${width / 2}" y="68" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="11" fill="#525252">Non-axis TikZ graphics (compile with TeX engine for full vector output)</text>`,
		);
	} else {
		const shown = labels.slice(0, 12);
		parts.push(
			`<text x="${width / 2}" y="58" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="10.5" fill="#525252">Parsed diagram nodes (${labels.length})</text>`,
		);
		const cols = Math.min(4, shown.length);
		const chipW = Math.min(126, (width - 64 - (cols - 1) * 12) / cols);
		const startX = (width - (cols * chipW + (cols - 1) * 12)) / 2;
		for (let i = 0; i < shown.length; i++) {
			const col = i % cols;
			const row = Math.floor(i / cols);
			const x = startX + col * (chipW + 12);
			const y = 72 + row * 34;
			const text = shown[i]!;
			const clipped = text.length > 18 ? `${text.slice(0, 17)}…` : text;
			parts.push(
				`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${chipW.toFixed(1)}" height="24" rx="3" fill="#ffffff" stroke="#525252" stroke-width="0.9" />`,
			);
			parts.push(
				`<text x="${(x + chipW / 2).toFixed(1)}" y="${(y + 15.5).toFixed(1)}" text-anchor="middle" font-family="${CHART_SERIF_FONT}" font-size="10" fill="#171717">${escapeXml(clipped)}</text>`,
			);
		}
	}

	parts.push("</svg>");
	return parts.join("");
}

function renderDraftFrameSvg(): string {
	return [
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 96" role="img" aria-label="Draft mode pgfplots placeholder" class="tex-chart-svg tex-chart-draft" style="width:100%;max-width:600px;height:auto;display:block;margin:0 auto;">',
		'<rect x="0" y="0" width="600" height="96" fill="#ffffff" />',
		'<rect x="10" y="10" width="580" height="76" rx="3" fill="#fafafa" stroke="#a3a3a3" stroke-width="1" stroke-dasharray="5,4" />',
		`<text x="300" y="52" text-anchor="middle" font-family="${CHART_MONO_FONT}" font-size="11" fill="#525252">[Draft mode: pgfplots figure skipped]</text>`,
		"</svg>",
	].join("");
}

/**
 * Compiles a `tikzpicture` / `pgfplots` LaTeX body into a publication-grade inline SVG.
 */
export function renderTikzPictureSvg(
	rawBody: string,
	projectFiles: Array<{ path: string; content: string }>,
	options?: { draftMode?: boolean },
): string {
	if (options?.draftMode) {
		return renderDraftFrameSvg();
	}

	const cleaned = stripTexComments(rawBody);
	const axisMatch = /\\begin\{(axis|semilogxaxis|semilogyaxis|loglogaxis)\}/.exec(cleaned);
	if (!axisMatch || axisMatch.index === undefined) {
		return renderPlainTikzNoticeSvg(cleaned);
	}

	const envName = axisMatch[1]!;
	let pos = axisMatch.index + axisMatch[0].length;
	while (pos < cleaned.length && /\s/.test(cleaned[pos]!)) pos++;

	let axisOptionsRaw = "";
	if (cleaned[pos] === "[") {
		const optGroup = readBalancedGroup(cleaned, pos, "[", "]");
		if (optGroup) {
			axisOptionsRaw = optGroup.content;
			pos = optGroup.endIndex;
		}
	}

	const endTag = `\\end{${envName}}`;
	const endIdx = cleaned.indexOf(endTag, pos);
	const axisBody = endIdx >= 0 ? cleaned.slice(pos, endIdx) : cleaned.slice(pos);

	const parsed = parseAxisEnvironment(axisOptionsRaw, axisBody, projectFiles);
	const emptyNotice =
		parsed.missingFiles.length > 0 ? `Data file not found: ${parsed.missingFiles[0]}` : undefined;

	return renderChartInternal(parsed.spec, {
		symbolicXCoords: parsed.symbolicXCoords,
		emptyNotice,
	});
}

// ---------------------------------------------------------------------------
// Portable pgfplots LaTeX code generator
// ---------------------------------------------------------------------------

/**
 * Generates clean, portable LaTeX `figure` / `tikzpicture` / `pgfplots` source
 * from a structured `ChartSpec`.
 */
export function generatePgfplotsLatex(spec: ChartSpec): string {
	const axisOptions: string[] = ["width=0.85\\linewidth", "height=6cm"];

	if (spec.title.trim()) {
		axisOptions.push(`title={${escapeTexText(spec.title.trim())}}`);
	}
	if (spec.xlabel.trim()) {
		axisOptions.push(`xlabel={${escapeTexText(spec.xlabel.trim())}}`);
	}
	if (spec.ylabel.trim()) {
		axisOptions.push(`ylabel={${escapeTexText(spec.ylabel.trim())}}`);
	}
	if (spec.type === "bar") {
		axisOptions.push("ybar");
	} else if (spec.type === "scatter") {
		axisOptions.push("only marks");
	}
	if (spec.grid) {
		axisOptions.push("grid=major");
	}
	if (spec.xmin !== undefined && Number.isFinite(spec.xmin)) {
		axisOptions.push(`xmin=${spec.xmin}`);
	}
	if (spec.xmax !== undefined && Number.isFinite(spec.xmax)) {
		axisOptions.push(`xmax=${spec.xmax}`);
	}
	if (spec.ymin !== undefined && Number.isFinite(spec.ymin)) {
		axisOptions.push(`ymin=${spec.ymin}`);
	}
	if (spec.ymax !== undefined && Number.isFinite(spec.ymax)) {
		axisOptions.push(`ymax=${spec.ymax}`);
	}

	const allPoints = spec.series.flatMap((s) => s.points);
	const needsSymbolicX = allPoints.some((p) => typeof p.x === "string");
	if (needsSymbolicX) {
		const categories: string[] = [];
		const seen = new Set<string>();
		for (const pt of allPoints) {
			const label = String(pt.x);
			if (!seen.has(label)) {
				seen.add(label);
				categories.push(escapeTexText(label));
			}
		}
		if (categories.length > 0) {
			axisOptions.push(`symbolic x coords={${categories.join(", ")}}`);
			axisOptions.push("xtick=data");
		}
	}

	if (spec.showLegend) {
		axisOptions.push("legend pos=north west");
	}

	const plotLines: string[] = [];
	const rawCsvPath = spec.csvPath?.trim();
	const csvPath = rawCsvPath ? sanitizePgfplotsPath(rawCsvPath) : "";
	const colSep = csvPath.toLowerCase().endsWith(".tsv") ? "tab" : "comma";

	for (let i = 0; i < spec.series.length; i++) {
		const s = spec.series[i]!;
		const seriesType = s.type || spec.type;
		const plotOpts: string[] = [];

		if (s.color && SAFE_HEX_COLOR_RE.test(s.color.trim())) {
			plotOpts.push(`color=${s.color.trim()}`);
		} else if (s.color && Object.hasOwn(NAMED_PLOT_COLORS, s.color.trim().toLowerCase())) {
			plotOpts.push(s.color.trim().toLowerCase());
		}

		if (seriesType === "bar" && spec.type !== "bar") {
			plotOpts.push("ybar");
		} else if (seriesType === "scatter" && spec.type !== "scatter") {
			plotOpts.push("only marks");
		} else if (seriesType === "area") {
			plotOpts.push("area style");
		}

		const optPrefix = plotOpts.length > 0 ? `[${plotOpts.join(", ")}]` : "";

		if (csvPath) {
			const xCol = sanitizePgfplotsColumnName(spec.xlabel, "x");
			const yCol = sanitizePgfplotsColumnName(s.name.trim() || spec.ylabel, `series_${i + 1}`);
			const closedSuffix = seriesType === "area" ? " \\closedcycle" : "";
			plotLines.push(
				`      \\addplot${optPrefix} table [x=${xCol}, y=${yCol}, col sep=${colSep}] {${csvPath}}${closedSuffix};`,
			);
		} else {
			const coordStr = s.points
				.map((pt) => {
					const xFormatted = typeof pt.x === "number" ? String(pt.x) : escapeTexText(pt.x);
					return `(${xFormatted}, ${pt.y})`;
				})
				.join(" ");
			const closedSuffix = seriesType === "area" ? " \\closedcycle" : "";
			plotLines.push(`      \\addplot${optPrefix} coordinates { ${coordStr} }${closedSuffix};`);
		}

		if (spec.showLegend && s.name.trim()) {
			plotLines.push(`      \\addlegendentry{${escapeTexText(s.name.trim())}}`);
		}
	}

	const lines: string[] = [
		"\\begin{figure}[ht]",
		"  \\centering",
		"  \\begin{tikzpicture}",
		"    \\begin{axis}[",
		...axisOptions.map((opt, idx) => `      ${opt}${idx < axisOptions.length - 1 ? "," : ""}`),
		"    ]",
		...plotLines,
		"    \\end{axis}",
		"  \\end{tikzpicture}",
	];

	if (spec.caption?.trim()) {
		lines.push(`  \\caption{${escapeTexText(spec.caption.trim())}}`);
	}
	const safeLabel = spec.label ? sanitizeLatexLabel(spec.label) : "";
	if (safeLabel) {
		lines.push(`  \\label{${safeLabel}}`);
	}
	lines.push("\\end{figure}");

	return lines.join("\n");
}
