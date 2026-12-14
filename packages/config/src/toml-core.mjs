/**
 * Deterministic zero-dependency TOML 1.0 subset parser, canonical serializer,
 * and comment-preserving surgical patcher shared by browser studio, Web Worker,
 * server, and Node CLI.
 */

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BARE_KEY_RE = /^[A-Za-z0-9_-]+$/;

function createNullMap() {
	return Object.create(null);
}

function isPlainObject(value) {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isForbiddenKey(key) {
	return FORBIDDEN_KEYS.has(key);
}

function splitLinesWithOffsets(source) {
	const cleaned = source.replace(/^\uFEFF/, "");
	const lines = [];
	let start = 0;
	for (let i = 0; i < cleaned.length; i += 1) {
		const ch = cleaned[i];
		if (ch === "\n") {
			const end = i > start && cleaned[i - 1] === "\r" ? i - 1 : i;
			lines.push({ text: cleaned.slice(start, end), start, end, rawEnd: i + 1 });
			start = i + 1;
		}
	}
	if (start <= cleaned.length) {
		lines.push({
			text: cleaned.slice(start),
			start,
			end: cleaned.length,
			rawEnd: cleaned.length,
		});
	}
	return { cleaned, lines };
}

function formatKeySegment(key) {
	if (BARE_KEY_RE.test(key)) return key;
	return `"${escapeBasicString(key)}"`;
}

function escapeBasicString(str) {
	let out = "";
	for (let i = 0; i < str.length; i += 1) {
		const ch = str[i];
		const code = str.charCodeAt(i);
		if (ch === "\\") out += "\\\\";
		else if (ch === '"') out += '\\"';
		else if (ch === "\b") out += "\\b";
		else if (ch === "\t") out += "\\t";
		else if (ch === "\n") out += "\\n";
		else if (ch === "\f") out += "\\f";
		else if (ch === "\r") out += "\\r";
		else if (code < 0x20 || code === 0x7f) {
			out += `\\u${code.toString(16).padStart(4, "0")}`;
		} else {
			out += ch;
		}
	}
	return out;
}

function hasControlCharsExceptTab(str) {
	for (let i = 0; i < str.length; i += 1) {
		const code = str.charCodeAt(i);
		if (code === 0x09) continue;
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

function hasControlCharsExceptNewlineTab(str) {
	for (let i = 0; i < str.length; i += 1) {
		const code = str.charCodeAt(i);
		if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

/**
 * Formats a JavaScript scalar, array, or inline object as valid canonical TOML.
 * Prefers literal strings ('...' / '''...''') when strings contain backslashes
 * (e.g. LaTeX macros or raw preambles) so backslashes remain unescaped.
 */
export function formatTomlValue(value) {
	if (typeof value === "boolean") {
		return value ? "true" : "false";
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) return "0";
		return String(value);
	}
	if (typeof value === "string") {
		if (value.includes("\n")) {
			if (!value.includes("'''") && !hasControlCharsExceptNewlineTab(value)) {
				return `'''\n${value.endsWith("\n") ? value : `${value}\n`}'''`;
			}
			const escaped = value.replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"');
			return `"""\n${escaped.endsWith("\n") ? escaped : `${escaped}\n`}"""`;
		}
		if (value.includes("\\") && !value.includes("'") && !hasControlCharsExceptTab(value)) {
			return `'${value}'`;
		}
		return `"${escapeBasicString(value)}"`;
	}
	if (Array.isArray(value)) {
		if (value.length === 0) return "[]";
		const parts = value.map((item) => formatTomlValue(item));
		return `[${parts.join(", ")}]`;
	}
	if (isPlainObject(value)) {
		const entries = Object.entries(value).filter(
			([k, v]) => !isForbiddenKey(k) && v !== undefined && v !== null,
		);
		if (entries.length === 0) return "{}";
		const parts = entries.map(([k, v]) => `${formatKeySegment(k)} = ${formatTomlValue(v)}`);
		return `{ ${parts.join(", ")} }`;
	}
	return '""';
}

/**
 * Parses a TOML 1.0 subset document into a plain JS object while collecting
 * exact 1-based line/column parse diagnostics and key source locations.
 */
export function parseToml(source) {
	const cleaned = typeof source === "string" ? source.replace(/^\uFEFF/, "") : "";
	const len = cleaned.length;
	const root = createNullMap();
	const errors = [];
	const locations = createNullMap();
	const explicitTables = new Set();
	const declaredKeys = new Set();

	let pos = 0;
	let line = 1;
	let col = 1;
	let currentTablePath = [];
	let currentTable = root;

	const pushError = (code, message, errLine, errCol, endCol, hint) => {
		errors.push({
			code,
			message,
			line: errLine,
			column: errCol,
			endColumn: Math.max(errCol + 1, endCol ?? errCol + 1),
			...(hint ? { hint } : {}),
		});
	};

	const peek = (offset = 0) => cleaned[pos + offset];

	const advance = (count = 1) => {
		for (let i = 0; i < count && pos < len; i += 1) {
			if (cleaned[pos] === "\n") {
				line += 1;
				col = 1;
			} else {
				col += 1;
			}
			pos += 1;
		}
	};

	const skipInlineWs = () => {
		while (pos < len) {
			const ch = cleaned[pos];
			if (ch === " " || ch === "\t") {
				advance();
			} else {
				break;
			}
		}
	};

	const skipToEndOfLine = () => {
		while (pos < len && cleaned[pos] !== "\n") {
			advance();
		}
		if (pos < len && cleaned[pos] === "\n") {
			advance();
		}
	};

	const skipWsAndComments = (allowNewlines) => {
		while (pos < len) {
			const ch = cleaned[pos];
			if (ch === " " || ch === "\t" || ch === "\r") {
				advance();
				continue;
			}
			if (allowNewlines && ch === "\n") {
				advance();
				continue;
			}
			if (ch === "#") {
				while (pos < len && cleaned[pos] !== "\n") {
					advance();
				}
				continue;
			}
			break;
		}
	};

	const parseBasicString = (multiline) => {
		const startLine = line;
		const startCol = col;
		advance(multiline ? 3 : 1);
		if (multiline) {
			if (peek() === "\r" && peek(1) === "\n") advance(2);
			else if (peek() === "\n") advance(1);
		}
		let out = "";
		while (pos < len) {
			const ch = peek();
			if (multiline) {
				if (ch === '"' && peek(1) === '"' && peek(2) === '"') {
					let extraQuotes = 0;
					while (peek(3 + extraQuotes) === '"' && extraQuotes < 2) {
						extraQuotes += 1;
					}
					if (extraQuotes > 0) {
						out += '"'.repeat(extraQuotes);
						advance(extraQuotes);
					}
					advance(3);
					return out;
				}
			} else {
				if (ch === '"') {
					advance(1);
					return out;
				}
				if (ch === "\n" || ch === "\r") {
					pushError(
						"E_TOML_UNTERMINATED_STRING",
						"Unterminated basic string before end of line.",
						startLine,
						startCol,
						col,
						'Close the string with `"` or use `"""..."""` for multiline text.',
					);
					return out;
				}
			}

			if (ch === "\\") {
				advance(1);
				const esc = peek();
				if (esc === undefined) break;
				if (multiline && (esc === "\n" || esc === "\r" || esc === " " || esc === "\t")) {
					// Line-ending backslash trims newline and leading whitespace
					let look = 0;
					while (peek(look) === " " || peek(look) === "\t") look += 1;
					if (peek(look) === "\r" || peek(look) === "\n") {
						advance(look);
						while (
							pos < len &&
							(peek() === " " || peek() === "\t" || peek() === "\r" || peek() === "\n")
						) {
							advance(1);
						}
						continue;
					}
				}
				if (esc === "b") {
					out += "\b";
					advance(1);
				} else if (esc === "t") {
					out += "\t";
					advance(1);
				} else if (esc === "n") {
					out += "\n";
					advance(1);
				} else if (esc === "f") {
					out += "\f";
					advance(1);
				} else if (esc === "r") {
					out += "\r";
					advance(1);
				} else if (esc === '"') {
					out += '"';
					advance(1);
				} else if (esc === "\\") {
					out += "\\";
					advance(1);
				} else if (esc === "u" || esc === "U") {
					const hexLen = esc === "u" ? 4 : 8;
					const hex = cleaned.slice(pos + 1, pos + 1 + hexLen);
					if (/^[0-9A-Fa-f]+$/.test(hex) && hex.length === hexLen) {
						const cp = Number.parseInt(hex, 16);
						if (cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
							out += String.fromCodePoint(cp);
						} else {
							pushError(
								"E_TOML_BAD_ESCAPE",
								`Invalid Unicode scalar value \\${esc}${hex}.`,
								line,
								col,
								col + hexLen + 1,
							);
						}
						advance(1 + hexLen);
					} else {
						pushError(
							"E_TOML_BAD_ESCAPE",
							`Malformed Unicode escape sequence \\${esc}.`,
							line,
							col,
							col + 2,
						);
						advance(1);
					}
				} else {
					pushError(
						"E_TOML_BAD_ESCAPE",
						`Invalid escape sequence "\\${esc}" in basic string.`,
						line,
						col - 1,
						col + 1,
						"Use single-quoted literal strings ('...') for LaTeX backslashes.",
					);
					out += esc;
					advance(1);
				}
				continue;
			}

			out += ch;
			advance(1);
		}

		pushError(
			"E_TOML_UNTERMINATED_STRING",
			multiline ? "Unterminated multiline basic string." : "Unterminated basic string.",
			startLine,
			startCol,
			col,
		);
		return out;
	};

	const parseLiteralString = (multiline) => {
		const startLine = line;
		const startCol = col;
		advance(multiline ? 3 : 1);
		if (multiline) {
			if (peek() === "\r" && peek(1) === "\n") advance(2);
			else if (peek() === "\n") advance(1);
		}
		let out = "";
		while (pos < len) {
			const ch = peek();
			if (multiline) {
				if (ch === "'" && peek(1) === "'" && peek(2) === "'") {
					let extraQuotes = 0;
					while (peek(3 + extraQuotes) === "'" && extraQuotes < 2) {
						extraQuotes += 1;
					}
					if (extraQuotes > 0) {
						out += "'".repeat(extraQuotes);
						advance(extraQuotes);
					}
					advance(3);
					return out;
				}
			} else {
				if (ch === "'") {
					advance(1);
					return out;
				}
				if (ch === "\n" || ch === "\r") {
					pushError(
						"E_TOML_UNTERMINATED_STRING",
						"Unterminated literal string before end of line.",
						startLine,
						startCol,
						col,
						"Close the literal string with `'` or use `'''...'''` for multiline text.",
					);
					return out;
				}
			}
			out += ch;
			advance(1);
		}
		pushError(
			"E_TOML_UNTERMINATED_STRING",
			multiline ? "Unterminated multiline literal string." : "Unterminated literal string.",
			startLine,
			startCol,
			col,
		);
		return out;
	};

	const parseKeySegment = () => {
		skipInlineWs();
		const ch = peek();
		if (ch === '"') {
			if (peek(1) === '"' && peek(2) === '"') {
				pushError("E_TOML_INVALID_KEY", "Multiline strings cannot be used as keys.", line, col);
				return null;
			}
			return parseBasicString(false);
		}
		if (ch === "'") {
			if (peek(1) === "'" && peek(2) === "'") {
				pushError("E_TOML_INVALID_KEY", "Multiline strings cannot be used as keys.", line, col);
				return null;
			}
			return parseLiteralString(false);
		}
		const start = pos;
		while (pos < len && /[A-Za-z0-9_-]/.test(cleaned[pos])) {
			advance(1);
		}
		if (pos === start) return null;
		return cleaned.slice(start, pos);
	};

	const parseDottedKey = () => {
		const segments = [];
		const first = parseKeySegment();
		if (first === null) return null;
		segments.push(first);
		while (pos < len) {
			skipInlineWs();
			if (peek() !== ".") break;
			advance(1);
			const nextSeg = parseKeySegment();
			if (nextSeg === null) {
				pushError("E_TOML_INVALID_KEY", "Expected key segment after '.'.", line, col);
				return null;
			}
			segments.push(nextSeg);
		}
		return segments;
	};

	const ensureTablePath = (baseObj, basePath, segments, errLine, errCol) => {
		let cur = baseObj;
		const fullPath = [...basePath];
		for (const seg of segments) {
			if (isForbiddenKey(seg)) {
				pushError("E_TOML_FORBIDDEN_KEY", `Forbidden key "${seg}".`, errLine, errCol);
				return null;
			}
			fullPath.push(seg);
			if (!Object.hasOwn(cur, seg)) {
				cur[seg] = createNullMap();
			} else if (!isPlainObject(cur[seg])) {
				pushError(
					"E_TOML_KEY_CONFLICT",
					`Cannot define table "${fullPath.join(".")}" because a non-table value already exists.`,
					errLine,
					errCol,
				);
				return null;
			}
			cur = cur[seg];
		}
		return { target: cur, fullPath };
	};

	const parseArray = (depth) => {
		const startLine = line;
		const startCol = col;
		if (depth > 16) {
			pushError("E_TOML_MAX_DEPTH", "Maximum TOML nesting depth exceeded.", startLine, startCol);
			advance(1);
			return [];
		}
		advance(1); // skip '['
		const arr = [];
		while (pos < len) {
			skipWsAndComments(true);
			if (peek() === "]") {
				advance(1);
				return arr;
			}
			if (pos >= len) break;
			const val = parseValue(depth + 1);
			arr.push(val);
			skipWsAndComments(true);
			if (peek() === ",") {
				advance(1);
				continue;
			}
			if (peek() === "]") {
				advance(1);
				return arr;
			}
			pushError("E_TOML_EXPECTED_COMMA", "Expected ',' or ']' inside array.", line, col, col + 1);
			// Recover until next comma, closing bracket, or newline
			while (pos < len && peek() !== "," && peek() !== "]" && peek() !== "\n") {
				advance(1);
			}
			if (peek() === ",") advance(1);
		}
		pushError("E_TOML_UNTERMINATED_ARRAY", "Unterminated array '['.", startLine, startCol, col);
		return arr;
	};

	const parseInlineTable = (depth, basePath) => {
		const startLine = line;
		const startCol = col;
		if (depth > 16) {
			pushError("E_TOML_MAX_DEPTH", "Maximum TOML nesting depth exceeded.", startLine, startCol);
			advance(1);
			return createNullMap();
		}
		advance(1); // skip '{'
		const table = createNullMap();
		const localDeclared = new Set();
		while (pos < len) {
			skipInlineWs();
			if (peek() === "}") {
				advance(1);
				return table;
			}
			if (peek() === "\n" || peek() === "\r") {
				pushError(
					"E_TOML_INLINE_TABLE_NEWLINE",
					"Inline tables must be written on a single line.",
					line,
					col,
				);
				return table;
			}
			const keyLine = line;
			const keyCol = col;
			const segments = parseDottedKey();
			if (!segments) {
				pushError("E_TOML_INVALID_KEY", "Expected key inside inline table.", line, col);
				while (pos < len && peek() !== "}" && peek() !== "\n") advance(1);
				if (peek() === "}") advance(1);
				return table;
			}
			skipInlineWs();
			if (peek() !== "=") {
				pushError(
					"E_TOML_EXPECTED_EQUALS",
					`Expected '=' after key "${segments.join(".")}".`,
					line,
					col,
				);
				while (pos < len && peek() !== "}" && peek() !== "," && peek() !== "\n") advance(1);
				if (peek() === ",") {
					advance(1);
					continue;
				}
				if (peek() === "}") advance(1);
				return table;
			}
			advance(1); // skip '='
			skipInlineWs();
			const val = parseValue(depth + 1, [...basePath, ...segments]);
			const parentSegs = segments.slice(0, -1);
			const leafKey = segments[segments.length - 1];
			if (isForbiddenKey(leafKey)) {
				pushError("E_TOML_FORBIDDEN_KEY", `Forbidden key "${leafKey}".`, keyLine, keyCol);
			} else {
				const resolved = ensureTablePath(table, basePath, parentSegs, keyLine, keyCol);
				if (resolved) {
					const localPath = segments.join(".");
					if (localDeclared.has(localPath)) {
						pushError(
							"E_TOML_DUPLICATE_KEY",
							`Duplicate key "${localPath}" in inline table.`,
							keyLine,
							keyCol,
							keyCol + leafKey.length,
						);
					} else {
						localDeclared.add(localPath);
						resolved.target[leafKey] = val;
						const fullDot = [...basePath, ...segments].join(".");
						locations[fullDot] = {
							line: keyLine,
							column: keyCol,
							endColumn: Math.max(keyCol + 1, col),
						};
					}
				}
			}
			skipInlineWs();
			if (peek() === ",") {
				advance(1);
				continue;
			}
			if (peek() === "}") {
				advance(1);
				return table;
			}
			pushError(
				"E_TOML_EXPECTED_COMMA",
				"Expected ',' or '}' inside inline table.",
				line,
				col,
				col + 1,
			);
			while (pos < len && peek() !== "}" && peek() !== "\n") advance(1);
			if (peek() === "}") advance(1);
			return table;
		}
		pushError(
			"E_TOML_UNTERMINATED_INLINE_TABLE",
			"Unterminated inline table '{'.",
			startLine,
			startCol,
			col,
		);
		return table;
	};

	const parseValue = (depth = 0, valuePath = []) => {
		skipInlineWs();
		const ch = peek();
		if (ch === undefined || ch === "\n" || ch === "\r" || ch === "#") {
			pushError("E_TOML_MISSING_VALUE", "Expected a TOML value after '='.", line, col);
			return "";
		}
		if (ch === '"') {
			if (peek(1) === '"' && peek(2) === '"') {
				return parseBasicString(true);
			}
			return parseBasicString(false);
		}
		if (ch === "'") {
			if (peek(1) === "'" && peek(2) === "'") {
				return parseLiteralString(true);
			}
			return parseLiteralString(false);
		}
		if (ch === "[") {
			return parseArray(depth);
		}
		if (ch === "{") {
			return parseInlineTable(depth, valuePath);
		}

		const start = pos;
		const startLine = line;
		const startCol = col;
		while (pos < len) {
			const c = cleaned[pos];
			if (
				c === " " ||
				c === "\t" ||
				c === "\r" ||
				c === "\n" ||
				c === "#" ||
				c === "," ||
				c === "]" ||
				c === "}"
			) {
				break;
			}
			advance(1);
		}
		const token = cleaned.slice(start, pos);
		if (token === "true") return true;
		if (token === "false") return false;
		if (token === "null") {
			pushError(
				"E_TOML_INVALID_VALUE",
				"TOML does not support `null`; omit the key to inherit defaults.",
				startLine,
				startCol,
				col,
			);
			return null;
		}

		// Integer or float (with optional underscore digit separators)
		if (/^[+-]?\d(?:_?\d)*(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/.test(token)) {
			const normalized = token.replace(/_/g, "");
			const num = Number(normalized);
			if (Number.isFinite(num)) {
				return num;
			}
		}

		pushError(
			"E_TOML_INVALID_VALUE",
			`Invalid TOML value "${token}". Strings must be quoted with "..." or '...'.`,
			startLine,
			startCol,
			col,
			`Wrap text values in quotes, e.g. "${token}".`,
		);
		return token;
	};

	while (pos < len) {
		skipWsAndComments(true);
		if (pos >= len) break;

		const stmtLine = line;
		const stmtCol = col;

		// Table header [a.b]
		if (peek() === "[") {
			if (peek(1) === "[") {
				pushError(
					"E_TOML_UNSUPPORTED_ARRAY_TABLE",
					"Array-of-tables syntax `[[...]]` is not supported in opentex.toml; use an inline array of tables instead.",
					stmtLine,
					stmtCol,
					stmtCol + 2,
				);
				skipToEndOfLine();
				continue;
			}
			advance(1); // skip '['
			const segments = parseDottedKey();
			skipInlineWs();
			if (!segments || segments.length === 0) {
				pushError("E_TOML_INVALID_TABLE", "Expected table name inside [...].", stmtLine, stmtCol);
				skipToEndOfLine();
				continue;
			}
			if (peek() !== "]") {
				pushError(
					"E_TOML_UNTERMINATED_TABLE",
					`Expected closing ']' after table header "[${segments.join(".")}".`,
					line,
					col,
				);
				skipToEndOfLine();
				continue;
			}
			advance(1); // skip ']'
			const headerEndCol = col;
			skipInlineWs();
			if (pos < len && peek() !== "\n" && peek() !== "\r" && peek() !== "#") {
				pushError(
					"E_TOML_TRAILING_TOKEN",
					"Unexpected trailing characters after table header.",
					line,
					col,
				);
				skipToEndOfLine();
				continue;
			}
			const tableDot = segments.join(".");
			if (explicitTables.has(tableDot)) {
				pushError(
					"E_TOML_DUPLICATE_TABLE",
					`Duplicate table header "[${tableDot}]".`,
					stmtLine,
					stmtCol,
					headerEndCol,
				);
				skipToEndOfLine();
				continue;
			}
			const ensured = ensureTablePath(root, [], segments, stmtLine, stmtCol);
			if (ensured) {
				explicitTables.add(tableDot);
				currentTablePath = ensured.fullPath;
				currentTable = ensured.target;
				locations[tableDot] = {
					line: stmtLine,
					column: stmtCol,
					endColumn: headerEndCol,
				};
			}
			skipToEndOfLine();
			continue;
		}

		// Key = Value assignment
		const segments = parseDottedKey();
		if (!segments || segments.length === 0) {
			pushError("E_TOML_SYNTAX", "Expected a key name or [table] header.", stmtLine, stmtCol);
			skipToEndOfLine();
			continue;
		}
		skipInlineWs();
		if (peek() !== "=") {
			pushError(
				"E_TOML_EXPECTED_EQUALS",
				`Expected '=' after key "${segments.join(".")}".`,
				line,
				col,
				col + 1,
			);
			skipToEndOfLine();
			continue;
		}
		advance(1); // skip '='
		skipInlineWs();

		const parentSegs = segments.slice(0, -1);
		const leafKey = segments[segments.length - 1];
		const fullPath = [...currentTablePath, ...segments];
		const fullDot = fullPath.join(".");
		const val = parseValue(0, fullPath);
		const valEndCol = col;

		skipInlineWs();
		if (pos < len && peek() !== "\n" && peek() !== "\r" && peek() !== "#") {
			pushError(
				"E_TOML_TRAILING_TOKEN",
				`Unexpected trailing token on line ${line} after value for "${fullDot}".`,
				line,
				col,
			);
			skipToEndOfLine();
		} else {
			if (peek() === "#") {
				while (pos < len && peek() !== "\n") advance(1);
			}
			if (peek() === "\r") advance(1);
			if (peek() === "\n") advance(1);
		}

		if (isForbiddenKey(leafKey)) {
			pushError("E_TOML_FORBIDDEN_KEY", `Forbidden key "${leafKey}".`, stmtLine, stmtCol);
			continue;
		}

		const resolved = ensureTablePath(currentTable, currentTablePath, parentSegs, stmtLine, stmtCol);
		if (!resolved) continue;

		if (declaredKeys.has(fullDot)) {
			pushError(
				"E_TOML_DUPLICATE_KEY",
				`Duplicate key "${fullDot}".`,
				stmtLine,
				stmtCol,
				stmtCol + leafKey.length,
			);
			continue;
		}
		declaredKeys.add(fullDot);
		resolved.target[leafKey] = val;
		locations[fullDot] = {
			line: stmtLine,
			column: stmtCol,
			endColumn: Math.max(stmtCol + leafKey.length, valEndCol),
		};
	}

	return { data: root, errors, locations };
}

function isSimpleInlineObject(obj) {
	if (!isPlainObject(obj)) return false;
	const entries = Object.entries(obj).filter(
		([k, v]) => !isForbiddenKey(k) && v !== undefined && v !== null,
	);
	if (entries.length === 0 || entries.length > 6) return false;
	return entries.every(
		([, v]) =>
			typeof v === "string" ||
			typeof v === "number" ||
			typeof v === "boolean" ||
			(Array.isArray(v) && v.every((x) => typeof x !== "object")),
	);
}

const DEFAULT_SECTION_ORDER = [
	"document",
	"layout",
	"typography",
	"math",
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

/**
 * Serializes a nested config object into canonical, deterministic TOML.
 * Top-level scalars come first, followed by ordered `[section]` tables.
 * Objects listed in `inlineTableKeys` (e.g. `margins`, `header`, `footer`)
 * are formatted concisely as single-line inline tables.
 */
export function serializeToml(obj, options = {}) {
	if (!isPlainObject(obj)) return "";
	const sectionOrder = Array.isArray(options.sectionOrder)
		? options.sectionOrder
		: DEFAULT_SECTION_ORDER;
	const inlineTableKeys = new Set(
		options.inlineTableKeys ?? ["margins", "header", "footer", "paper"],
	);
	const blocks = [];

	const emitTable = (tablePath, tableObj) => {
		const scalarLines = [];
		const subTables = [];

		const keys = Object.keys(tableObj).filter(
			(k) => !isForbiddenKey(k) && tableObj[k] !== undefined && tableObj[k] !== null,
		);

		if (tablePath.length === 0) {
			keys.sort((a, b) => {
				const aObj = isPlainObject(tableObj[a]);
				const bObj = isPlainObject(tableObj[b]);
				if (aObj !== bObj) return aObj ? 1 : -1;
				const idxA = sectionOrder.indexOf(a);
				const idxB = sectionOrder.indexOf(b);
				if (idxA !== -1 && idxB !== -1) return idxA - idxB;
				if (idxA !== -1) return -1;
				if (idxB !== -1) return 1;
				return a.localeCompare(b);
			});
		}

		for (const key of keys) {
			const val = tableObj[key];
			const fullKey = [...tablePath, key].join(".");
			const forceInline =
				inlineTableKeys.has(key) ||
				inlineTableKeys.has(fullKey) ||
				(tablePath[0] === "math" && tablePath[1] === "operators" && isSimpleInlineObject(val));

			if (isPlainObject(val) && !forceInline) {
				const childEntries = Object.entries(val).filter(
					([ck, cv]) => !isForbiddenKey(ck) && cv !== undefined && cv !== null,
				);
				if (childEntries.length === 0) continue;
				subTables.push([key, val]);
			} else {
				scalarLines.push(`${formatKeySegment(key)} = ${formatTomlValue(val)}`);
			}
		}

		if (tablePath.length === 0) {
			if (scalarLines.length > 0) {
				blocks.push(scalarLines.join("\n"));
			}
		} else if (scalarLines.length > 0) {
			const header = `[${tablePath.map(formatKeySegment).join(".")}]`;
			blocks.push(`${header}\n${scalarLines.join("\n")}`);
		}

		for (const [subKey, subVal] of subTables) {
			emitTable([...tablePath, subKey], subVal);
		}
	};

	emitTable([], obj);
	if (blocks.length === 0) return "";
	return `${blocks.join("\n\n")}\n`;
}

function parseHeaderLine(trimmed) {
	if (!trimmed.startsWith("[") || trimmed.startsWith("[[")) return null;
	// Strip comment outside quotes
	let endBracket = -1;
	let quote = null;
	for (let i = 1; i < trimmed.length; i += 1) {
		const ch = trimmed[i];
		if (quote) {
			if (ch === "\\" && quote === '"') {
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === "]") {
			endBracket = i;
			break;
		}
	}
	if (endBracket === -1) return null;
	const after = trimmed.slice(endBracket + 1).trim();
	if (after && !after.startsWith("#")) return null;
	const inner = trimmed.slice(1, endBracket).trim();
	if (!inner) return null;
	// Parse dotted segments
	const segs = [];
	let cur = "";
	quote = null;
	for (let i = 0; i < inner.length; i += 1) {
		const ch = inner[i];
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
				cur += inner[i + 1];
				i += 1;
				continue;
			}
			if (ch === quote) {
				quote = null;
				continue;
			}
			cur += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === ".") {
			segs.push(cur.trim());
			cur = "";
			continue;
		}
		cur += ch;
	}
	segs.push(cur.trim());
	return segs.every(Boolean) ? segs : null;
}

function parseAssignmentLineMeta(rawLine) {
	const trimmed = rawLine.trim();
	if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) return null;
	let quote = null;
	let eqIdx = -1;
	for (let i = 0; i < rawLine.length; i += 1) {
		const ch = rawLine[i];
		if (quote) {
			if (ch === "\\" && quote === '"') {
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === "#") break;
		if (ch === "=") {
			eqIdx = i;
			break;
		}
	}
	if (eqIdx === -1) return null;
	const lhs = rawLine.slice(0, eqIdx).trim();
	const rhs = rawLine.slice(eqIdx + 1);
	if (!lhs) return null;

	// Split dotted LHS segments
	const segs = [];
	let cur = "";
	quote = null;
	for (let i = 0; i < lhs.length; i += 1) {
		const ch = lhs[i];
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < lhs.length) {
				cur += lhs[i + 1];
				i += 1;
				continue;
			}
			if (ch === quote) {
				quote = null;
				continue;
			}
			cur += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === ".") {
			segs.push(cur.trim());
			cur = "";
			continue;
		}
		cur += ch;
	}
	segs.push(cur.trim());
	if (!segs.every(Boolean)) return null;

	// Extract trailing inline comment if single-line value
	let comment = "";
	let inQ = null;
	let bracketDepth = 0;
	let braceDepth = 0;
	for (let i = 0; i < rhs.length; i += 1) {
		const ch = rhs[i];
		if (inQ) {
			if (inQ === "'''" || inQ === '"""') {
				if (rhs.startsWith(inQ, i)) {
					inQ = null;
					i += 2;
				}
				continue;
			}
			if (ch === "\\" && inQ === '"') {
				i += 1;
				continue;
			}
			if (ch === inQ) inQ = null;
			continue;
		}
		if (rhs.startsWith("'''", i)) {
			inQ = "'''";
			i += 2;
			continue;
		}
		if (rhs.startsWith('"""', i)) {
			inQ = '"""';
			i += 2;
			continue;
		}
		if (ch === '"' || ch === "'") {
			inQ = ch;
			continue;
		}
		if (ch === "[") bracketDepth += 1;
		else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
		else if (ch === "{") braceDepth += 1;
		else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
		else if (ch === "#" && bracketDepth === 0 && braceDepth === 0) {
			comment = rhs.slice(i);
			break;
		}
	}

	const indent = rawLine.match(/^(\s*)/)?.[1] ?? "";
	return {
		segments: segs,
		indent,
		rhs: rhs.trim(),
		inlineComment: comment,
		multilineOpen: inQ === "'''" || inQ === '"""' ? inQ : bracketDepth > 0 ? "]" : null,
	};
}

function findStatementEndLine(lines, startIdx, multilineOpen) {
	if (!multilineOpen) return startIdx;
	if (multilineOpen === "'''" || multilineOpen === '"""') {
		for (let i = startIdx + 1; i < lines.length; i += 1) {
			if (lines[i].includes(multilineOpen)) {
				return i;
			}
		}
		return lines.length - 1;
	}
	// Multiline array
	let depth = 0;
	let inQ = null;
	for (let i = startIdx; i < lines.length; i += 1) {
		const text = lines[i];
		for (let c = 0; c < text.length; c += 1) {
			const ch = text[c];
			if (inQ) {
				if (ch === "\\" && inQ === '"') {
					c += 1;
					continue;
				}
				if (ch === inQ) inQ = null;
				continue;
			}
			if (ch === '"' || ch === "'") {
				inQ = ch;
				continue;
			}
			if (ch === "#") break;
			if (ch === "[") depth += 1;
			else if (ch === "]") {
				depth -= 1;
				if (depth <= 0 && i >= startIdx) return i;
			}
		}
	}
	return lines.length - 1;
}

/**
 * Applies surgical, comment-preserving edits to an existing TOML document.
 * Each op specifies `{ section: string[], key: string, value: unknown }`.
 * Setting `value` to `undefined` deletes the key.
 */
export function patchToml(rawSource, ops) {
	if (!Array.isArray(ops) || ops.length === 0) {
		return typeof rawSource === "string" ? rawSource : "";
	}
	const { cleaned } = splitLinesWithOffsets(typeof rawSource === "string" ? rawSource : "");
	const lines = cleaned.length > 0 ? cleaned.replace(/\r\n/g, "\n").split("\n") : [];
	// Remove a single trailing empty line for editing; we re-append trailing newline at the end
	if (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}

	const scanStructure = () => {
		const sections = []; // { path: string[], headerLine: number, startLine: number, endLine: number }
		const assignments = []; // { sectionPath: string[], fullPath: string[], startLine: number, endLine: number, indent: string, inlineComment: string }
		let curSection = { path: [], headerLine: -1, startLine: 0, endLine: -1 };
		sections.push(curSection);

		let i = 0;
		while (i < lines.length) {
			const trimmed = lines[i].trim();
			const hdr = parseHeaderLine(trimmed);
			if (hdr) {
				curSection.endLine = i - 1;
				curSection = { path: hdr, headerLine: i, startLine: i + 1, endLine: lines.length - 1 };
				sections.push(curSection);
				i += 1;
				continue;
			}
			const meta = parseAssignmentLineMeta(lines[i]);
			if (meta) {
				const endLine = findStatementEndLine(lines, i, meta.multilineOpen);
				assignments.push({
					sectionPath: curSection.path,
					fullPath: [...curSection.path, ...meta.segments],
					keySegments: meta.segments,
					startLine: i,
					endLine,
					indent: meta.indent,
					inlineComment: endLine === i ? meta.inlineComment : "",
				});
				i = endLine + 1;
				continue;
			}
			i += 1;
		}
		curSection.endLine = lines.length - 1;
		return { sections, assignments };
	};

	for (const op of ops) {
		if (!op || typeof op.key !== "string" || !op.key) continue;
		const section = Array.isArray(op.section) ? op.section.filter(Boolean) : [];
		if (section.some(isForbiddenKey) || isForbiddenKey(op.key)) continue;

		const targetFullDot = [...section, op.key].join(".");
		const sectionDot = section.join(".");
		const { sections, assignments } = scanStructure();

		const existing = assignments.find((a) => a.fullPath.join(".") === targetFullDot);

		if (op.value === undefined) {
			if (!existing) continue;
			lines.splice(existing.startLine, existing.endLine - existing.startLine + 1);
			// Clean up now-empty section header if it contains no remaining assignments or comments
			if (section.length > 0) {
				const rescanned = scanStructure();
				const sec = rescanned.sections.find((s) => s.path.join(".") === sectionDot);
				if (sec && sec.headerLine !== -1) {
					let hasContent = false;
					for (let k = sec.startLine; k <= sec.endLine; k += 1) {
						if (lines[k] && lines[k].trim().length > 0) {
							hasContent = true;
							break;
						}
					}
					if (!hasContent) {
						const removeStart =
							sec.headerLine > 0 && lines[sec.headerLine - 1].trim() === ""
								? sec.headerLine - 1
								: sec.headerLine;
						const removeEnd = Math.max(sec.headerLine, sec.endLine);
						lines.splice(removeStart, removeEnd - removeStart + 1);
					}
				}
			}
			continue;
		}

		const formattedVal = formatTomlValue(op.value);
		if (existing) {
			const keyText = existing.keySegments.map(formatKeySegment).join(".");
			const suffix =
				existing.inlineComment && !formattedVal.includes("\n") ? ` ${existing.inlineComment}` : "";
			const replacementLines = `${existing.indent}${keyText} = ${formattedVal}${suffix}`.split(
				"\n",
			);
			lines.splice(
				existing.startLine,
				existing.endLine - existing.startLine + 1,
				...replacementLines,
			);
			continue;
		}

		const newEntryLines = `${formatKeySegment(op.key)} = ${formattedVal}`.split("\n");

		if (section.length === 0) {
			// Insert before first table header
			const firstTable = sections.find((s) => s.headerLine !== -1);
			let insertAt = firstTable ? firstTable.headerLine : lines.length;
			while (insertAt > 0 && lines[insertAt - 1].trim() === "") {
				insertAt -= 1;
			}
			lines.splice(insertAt, 0, ...newEntryLines);
			if (firstTable && lines[insertAt + newEntryLines.length]?.trim() !== "") {
				lines.splice(insertAt + newEntryLines.length, 0, "");
			}
			continue;
		}

		const matchingSection = sections.find((s) => s.path.join(".") === sectionDot);
		if (matchingSection && matchingSection.headerLine !== -1) {
			let insertAt = matchingSection.endLine + 1;
			while (insertAt > matchingSection.startLine && lines[insertAt - 1].trim() === "") {
				insertAt -= 1;
			}
			lines.splice(insertAt, 0, ...newEntryLines);
		} else {
			if (lines.length > 0 && lines[lines.length - 1].trim() !== "") {
				lines.push("");
			}
			lines.push(`[${section.map(formatKeySegment).join(".")}]`);
			lines.push(...newEntryLines);
		}
	}

	if (lines.length === 0) return "";
	return `${lines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd()}\n`;
}
