import { StreamLanguage, type StringStream, foldService } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

type TomlStringKind = '"""' | "'''" | '"' | "'";

interface TomlStreamState {
	inString: TomlStringKind | null;
	inHeader: false | 1 | 2;
	headerSegmentIndex: number;
	containers: Array<"{" | "[">;
	expectKey: boolean;
}

const BARE_KEY_RE = /^[A-Za-z0-9_-]+/;
const BASIC_STRING_NO_ESCAPE_RE = /^"[^"\\]*"/;
const LITERAL_STRING_RE = /^'[^']*'/;
const QUOTED_KEY_BASIC_RE = /^"(?:[^"\\]|\\.)*"/;
const QUOTED_KEY_LITERAL_RE = /^'[^']*'/;
const ESCAPE_RE = /^\\(?:[btnfr"\\]|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/;
const BOOL_ATOM_RE = /^(?:true|false)(?![A-Za-z0-9_-])/;
const SPECIAL_FLOAT_RE = /^[+-]?(?:inf|nan)(?![A-Za-z0-9_-])/;
const DATETIME_RE =
	/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?(?![A-Za-z0-9_-])/;
const TIME_RE = /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?![A-Za-z0-9_-])/;
const RADIX_NUMBER_RE = /^0(?:x[0-9A-Fa-f][0-9A-Fa-f_]*|o[0-7][0-7_]*|b[01][01_]*)(?![A-Za-z0-9_])/;
const DECIMAL_OR_LENGTH_RE =
	/^[+-]?(?:[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?)(?:pt|bp|mm|cm|in|em|ex|px|%)?(?![A-Za-z0-9_])/;

/**
 * CodeMirror 6 StreamLanguage tokenizer for TOML (`opentex.toml`).
 * Supports `[section]` / `[profiles.review]` / `[[array]]` headers, bare & quoted
 * keys, `'...'` literal and `'''...'''` multiline literal strings, `"..."` and
 * `"""..."""` basic strings with escape highlighting, numbers/lengths/dates,
 * booleans, `#` comments, inline tables, and multiline arrays.
 */
export const tomlLanguage = StreamLanguage.define<TomlStreamState>({
	name: "toml",
	startState: (): TomlStreamState => ({
		inString: null,
		inHeader: false,
		headerSegmentIndex: 0,
		containers: [],
		expectKey: true,
	}),
	copyState(state: TomlStreamState): TomlStreamState {
		return {
			inString: state.inString,
			inHeader: state.inHeader,
			headerSegmentIndex: state.headerSegmentIndex,
			containers: [...state.containers],
			expectKey: state.expectKey,
		};
	},
	blankLine(state: TomlStreamState): void {
		if (state.inString === '"' || state.inString === "'") {
			state.inString = null;
		}
		state.inHeader = false;
		state.headerSegmentIndex = 0;
		if (state.containers.length === 0) {
			state.expectKey = true;
		}
	},
	languageData: {
		commentTokens: { line: "#" },
		closeBrackets: { brackets: ["[", "{", '"', "'"] },
	},
	token(stream: StringStream, state: TomlStreamState): string | null {
		if (stream.sol()) {
			if (state.inString === '"' || state.inString === "'") {
				state.inString = null;
			}
			state.inHeader = false;
			state.headerSegmentIndex = 0;
			if (state.inString === null) {
				if (state.containers.length === 0) {
					state.expectKey = true;
				} else if (state.containers[state.containers.length - 1] === "[") {
					state.expectKey = false;
				}
			}
		}

		// 1. Continue multiline literal string `'''...'''` (no escapes in TOML 1.0)
		if (state.inString === "'''") {
			if (stream.match(/^'{3,5}/)) {
				state.inString = null;
				return "string";
			}
			if (stream.match(/^[^']+/)) return "string";
			if (stream.match(/^'{1,2}/)) return "string";
			stream.next();
			return "string";
		}

		// 2. Continue multiline basic string `"""..."""`
		if (state.inString === '"""') {
			if (stream.match(/^"{3,5}/)) {
				state.inString = null;
				return "string";
			}
			if (stream.peek() === "\\") {
				if (stream.match(ESCAPE_RE)) return "escape";
				if (stream.match(/^\\\s*$/)) return "escape";
				stream.next();
				if (!stream.eol()) stream.next();
				return "escape";
			}
			if (stream.match(/^[^"\\]+/)) return "string";
			if (stream.match(/^"{1,2}/)) return "string";
			stream.next();
			return "string";
		}

		// 3. Continue single-line basic string `"..."` (when it contains escapes or is unclosed)
		if (state.inString === '"') {
			if (stream.eat('"')) {
				state.inString = null;
				return "string";
			}
			if (stream.peek() === "\\") {
				if (stream.match(ESCAPE_RE)) return "escape";
				stream.next();
				if (!stream.eol()) stream.next();
				return "escape";
			}
			if (stream.match(/^[^"\\]+/)) return "string";
			stream.next();
			return "string";
		}

		// 4. Inside `[table]` or `[[array_of_tables]]` header
		if (state.inHeader !== false) {
			if (stream.eatSpace()) return null;
			if (state.inHeader === 2 && stream.match("]]")) {
				state.inHeader = false;
				state.headerSegmentIndex = 0;
				state.expectKey = false;
				return "bracket";
			}
			if (state.inHeader === 1 && stream.eat("]")) {
				state.inHeader = false;
				state.headerSegmentIndex = 0;
				state.expectKey = false;
				return "bracket";
			}
			if (stream.eat(".")) return "operator";
			if (stream.peek() === "#") {
				state.inHeader = false;
				state.headerSegmentIndex = 0;
				stream.skipToEnd();
				return "comment";
			}
			if (
				stream.match(QUOTED_KEY_BASIC_RE) ||
				stream.match(QUOTED_KEY_LITERAL_RE) ||
				stream.match(BARE_KEY_RE)
			) {
				const tokenType = state.headerSegmentIndex === 0 ? "keyword" : "typeName";
				state.headerSegmentIndex++;
				return tokenType;
			}
			stream.next();
			return null;
		}

		// 5. Whitespace
		if (stream.eatSpace()) return null;

		// 6. Line comments
		if (stream.peek() === "#") {
			stream.skipToEnd();
			return "comment";
		}

		// 7. Table header opening at line start (outside inline containers)
		if (state.containers.length === 0 && state.expectKey && stream.peek() === "[") {
			if (stream.match("[[")) {
				state.inHeader = 2;
				state.headerSegmentIndex = 0;
				return "bracket";
			}
			if (stream.eat("[")) {
				state.inHeader = 1;
				state.headerSegmentIndex = 0;
				return "bracket";
			}
		}

		// 8. Key position (top-level line start or inside `{ ... }` inline table)
		if (state.expectKey) {
			if (stream.eat("}")) {
				if (state.containers[state.containers.length - 1] === "{") {
					state.containers.pop();
				}
				state.expectKey = false;
				return "bracket";
			}
			if (stream.eat("=")) {
				state.expectKey = false;
				return "operator";
			}
			if (stream.eat(".")) {
				return "operator";
			}
			if (
				stream.match(QUOTED_KEY_BASIC_RE) ||
				stream.match(QUOTED_KEY_LITERAL_RE) ||
				stream.match(BARE_KEY_RE)
			) {
				return "propertyName";
			}
			// Fallback if malformed token appears in key position
			state.expectKey = false;
		}

		// 9. Value position: punctuation & nested containers
		if (stream.eat("=")) {
			state.expectKey = false;
			return "operator";
		}
		if (stream.eat(",")) {
			if (state.containers[state.containers.length - 1] === "{") {
				state.expectKey = true;
			}
			return "operator";
		}
		if (stream.eat("[")) {
			state.containers.push("[");
			state.expectKey = false;
			return "bracket";
		}
		if (stream.eat("]")) {
			if (state.containers[state.containers.length - 1] === "[") {
				state.containers.pop();
			}
			return "bracket";
		}
		if (stream.eat("{")) {
			state.containers.push("{");
			state.expectKey = true;
			return "bracket";
		}
		if (stream.eat("}")) {
			if (state.containers[state.containers.length - 1] === "{") {
				state.containers.pop();
			}
			state.expectKey = false;
			return "bracket";
		}

		// 10. Strings: check triple quotes before single-line quotes
		if (stream.match('"""')) {
			state.inString = '"""';
			return "string";
		}
		if (stream.match("'''")) {
			state.inString = "'''";
			return "string";
		}
		if (stream.match(BASIC_STRING_NO_ESCAPE_RE)) {
			return "string";
		}
		if (stream.eat('"')) {
			state.inString = '"';
			return "string";
		}
		if (stream.match(LITERAL_STRING_RE)) {
			return "string";
		}
		if (stream.eat("'")) {
			stream.skipToEnd();
			return "string";
		}

		// 11. Booleans & special float atoms
		if (stream.match(BOOL_ATOM_RE) || stream.match(SPECIAL_FLOAT_RE)) {
			return "atom";
		}

		// 12. ISO dates/times, numbers & lengths
		if (
			stream.match(DATETIME_RE) ||
			stream.match(TIME_RE) ||
			stream.match(RADIX_NUMBER_RE) ||
			stream.match(DECIMAL_OR_LENGTH_RE)
		) {
			return "number";
		}

		stream.next();
		return null;
	},
});

export type MultilineStringDelim = "'''" | '"""' | null;

export interface TomlDocStructure {
	/** Whether line `ln` (1-based) begins inside an open multiline string. */
	startsInMultiline: Uint8Array;
	/** Maps 1-based line numbers of valid `[table]` / `[[table]]` headers to normalized section paths. */
	tableHeaders: Map<number, string>;
	/** Maps 1-based opening line of a multiline string to its 1-based closing line. */
	multilineStringEnd: Map<number, number>;
	/** Maps 1-based opening line of a multiline `[...]` array to its 1-based closing line. */
	multilineArrayEnd: Map<number, number>;
}

const tomlStructureCache = new WeakMap<EditorState["doc"], TomlDocStructure>();

/**
 * Strips a trailing `# ...` comment from a TOML line while respecting single-line strings.
 */
export function stripTomlLineComment(line: string): string {
	let i = 0;
	while (i < line.length) {
		const ch = line[i];
		if (ch === "#") return line.slice(0, i);
		if (ch === '"') {
			if (line.startsWith('"""', i)) {
				const close = findClosingTripleDouble(line, i + 3);
				if (close === -1) return line;
				i = close;
				continue;
			}
			i++;
			while (i < line.length) {
				if (line[i] === "\\") {
					i += 2;
					continue;
				}
				if (line[i] === '"') {
					i++;
					break;
				}
				i++;
			}
			continue;
		}
		if (ch === "'") {
			if (line.startsWith("'''", i)) {
				const close = findClosingTripleSingle(line, i + 3);
				if (close === -1) return line;
				i = close;
				continue;
			}
			i++;
			while (i < line.length && line[i] !== "'") i++;
			if (i < line.length) i++;
			continue;
		}
		i++;
	}
	return line;
}

function findClosingTripleSingle(line: string, start: number): number {
	let i = start;
	while (i < line.length) {
		if (line[i] === "'" && line[i + 1] === "'" && line[i + 2] === "'") {
			let end = i + 3;
			while (end < line.length && end < i + 5 && line[end] === "'") end++;
			return end;
		}
		i++;
	}
	return -1;
}

function findClosingTripleDouble(line: string, start: number): number {
	let i = start;
	while (i < line.length) {
		if (line[i] === "\\") {
			i += 2;
			continue;
		}
		if (line[i] === '"' && line[i + 1] === '"' && line[i + 2] === '"') {
			let end = i + 3;
			while (end < line.length && end < i + 5 && line[end] === '"') end++;
			return end;
		}
		i++;
	}
	return -1;
}

/**
 * Parses a TOML `[table]` or `[[table]]` header line and returns the normalized
 * dotted section path (e.g. `"layout"`, `"math.macros"`, `"profiles.review"`),
 * or `null` if the line is not a table header.
 */
export function parseTomlTableHeader(line: string): string | null {
	const code = stripTomlLineComment(line).trim();
	let inner: string | null = null;
	if (code.startsWith("[[") && code.endsWith("]]") && code.length > 4) {
		inner = code.slice(2, -2).trim();
	} else if (code.startsWith("[") && code.endsWith("]") && code.length > 2) {
		// Reject array literals on continuation lines or empty headers
		if (code.startsWith("[[")) return null;
		inner = code.slice(1, -1).trim();
	}
	if (!inner) return null;

	const segments: string[] = [];
	let i = 0;
	while (i < inner.length) {
		while (i < inner.length && (inner[i] === " " || inner[i] === "\t")) i++;
		if (i >= inner.length) break;

		if (inner[i] === '"') {
			i++;
			let seg = "";
			let closed = false;
			while (i < inner.length) {
				if (inner[i] === "\\") {
					seg += inner[i + 1] ?? "";
					i += 2;
					continue;
				}
				if (inner[i] === '"') {
					i++;
					closed = true;
					break;
				}
				seg += inner[i]!;
				i++;
			}
			if (!closed || seg.length === 0) return null;
			segments.push(seg);
		} else if (inner[i] === "'") {
			i++;
			const start = i;
			while (i < inner.length && inner[i] !== "'") i++;
			if (i >= inner.length) return null;
			const seg = inner.slice(start, i);
			if (seg.length === 0) return null;
			i++;
			segments.push(seg);
		} else {
			const rest = inner.slice(i);
			const match = rest.match(BARE_KEY_RE);
			if (!match) return null;
			segments.push(match[0]);
			i += match[0].length;
		}

		while (i < inner.length && (inner[i] === " " || inner[i] === "\t")) i++;
		if (i < inner.length) {
			if (inner[i] !== ".") return null;
			i++;
		}
	}

	return segments.length > 0 ? segments.join(".") : null;
}

/**
 * Scans a TOML document once (cached per immutable `Text` instance) to track
 * multiline string spans and multiline array spans for folding and completion.
 */
export function getTomlDocStructure(doc: EditorState["doc"]): TomlDocStructure {
	const cached = tomlStructureCache.get(doc);
	if (cached) return cached;

	const startsInMultiline = new Uint8Array(doc.lines + 1);
	const tableHeaders = new Map<number, string>();
	const multilineStringEnd = new Map<number, number>();
	const multilineArrayEnd = new Map<number, number>();

	let activeString: MultilineStringDelim = null;
	let stringStartLine = 0;
	const arrayStack: number[] = [];

	for (let ln = 1; ln <= doc.lines; ln++) {
		startsInMultiline[ln] = activeString !== null ? 1 : 0;
		const text = doc.line(ln).text;
		let i = 0;

		// Skip table header lines from array bracket tracking (only when not inside a string or array)
		if (activeString === null && arrayStack.length === 0) {
			const headerName = parseTomlTableHeader(text);
			if (headerName !== null) {
				tableHeaders.set(ln, headerName);
				continue;
			}
		}

		while (i < text.length) {
			if (activeString === "'''") {
				const close = findClosingTripleSingle(text, i);
				if (close === -1) break;
				activeString = null;
				if (ln > stringStartLine) {
					multilineStringEnd.set(stringStartLine, ln);
				}
				i = close;
				continue;
			}
			if (activeString === '"""') {
				const close = findClosingTripleDouble(text, i);
				if (close === -1) break;
				activeString = null;
				if (ln > stringStartLine) {
					multilineStringEnd.set(stringStartLine, ln);
				}
				i = close;
				continue;
			}

			const ch = text[i];
			if (ch === "#") break;

			if (ch === "'") {
				if (text.startsWith("'''", i)) {
					const close = findClosingTripleSingle(text, i + 3);
					if (close === -1) {
						activeString = "'''";
						stringStartLine = ln;
						break;
					}
					i = close;
					continue;
				}
				i++;
				while (i < text.length && text[i] !== "'") i++;
				if (i < text.length) i++;
				continue;
			}

			if (ch === '"') {
				if (text.startsWith('"""', i)) {
					const close = findClosingTripleDouble(text, i + 3);
					if (close === -1) {
						activeString = '"""';
						stringStartLine = ln;
						break;
					}
					i = close;
					continue;
				}
				i++;
				while (i < text.length) {
					if (text[i] === "\\") {
						i += 2;
						continue;
					}
					if (text[i] === '"') {
						i++;
						break;
					}
					i++;
				}
				continue;
			}

			if (ch === "[") {
				arrayStack.push(ln);
			} else if (ch === "]") {
				const openLn = arrayStack.pop();
				if (openLn !== undefined && ln > openLn && !multilineArrayEnd.has(openLn)) {
					multilineArrayEnd.set(openLn, ln);
				}
			}

			i++;
		}
	}

	const structure: TomlDocStructure = {
		startsInMultiline,
		tableHeaders,
		multilineStringEnd,
		multilineArrayEnd,
	};
	tomlStructureCache.set(doc, structure);
	return structure;
}

/**
 * CodeMirror 6 fold service for TOML (`opentex.toml`):
 * 1. Folds multiline string blocks (`'''...'''` and `"""..."""`).
 * 2. Folds `[table]` and `[[table]]` sections up to the next table header (ignoring
 *    bracketed lines inside multiline strings or multiline arrays).
 * 3. Folds multiline `[ ... ]` arrays.
 */
export const tomlFoldService = foldService.of(
	(state: EditorState, lineStart: number, lineEnd: number) => {
		const doc = state.doc;
		const currentLine = doc.lineAt(lineStart);
		const structure = getTomlDocStructure(doc);

		// Never initiate a new fold from inside a multiline string body
		if (structure.startsInMultiline[currentLine.number] === 1) {
			return null;
		}

		// 1. Multiline string block (`'''...'''` / `"""..."""`)
		const stringEndLine = structure.multilineStringEnd.get(currentLine.number);
		if (stringEndLine !== undefined) {
			const foldTo = doc.line(stringEndLine).to;
			return foldTo > lineEnd ? { from: lineEnd, to: foldTo } : null;
		}

		// 2. `[section]` / `[[section]]` table header fold
		if (structure.tableHeaders.has(currentLine.number)) {
			let foldToLine = currentLine.number;
			for (let ln = currentLine.number + 1; ln <= doc.lines; ln++) {
				if (structure.tableHeaders.has(ln)) {
					break;
				}
				foldToLine = ln;
			}

			while (foldToLine > currentLine.number && doc.line(foldToLine).text.trim() === "") {
				foldToLine--;
			}

			if (foldToLine > currentLine.number) {
				const foldTo = doc.line(foldToLine).to;
				return foldTo > lineEnd ? { from: lineEnd, to: foldTo } : null;
			}
			return null;
		}

		// 3. Multiline array fold (`key = [\n  ...\n]`)
		const arrayEndLine = structure.multilineArrayEnd.get(currentLine.number);
		if (arrayEndLine !== undefined) {
			const foldTo = doc.line(arrayEndLine).to;
			return foldTo > lineEnd ? { from: lineEnd, to: foldTo } : null;
		}

		return null;
	},
);
