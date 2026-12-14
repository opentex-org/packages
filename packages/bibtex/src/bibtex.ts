import type { BibEntry } from "./types.js";

const FORBIDDEN_BIB_FIELD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Parses a BibTeX source string into structured bibliography entries while
 * tracking exact line numbers for diagnostics and editor jump-to-definition.
 */
export function parseBibTeX(source: string, file: string): BibEntry[] {
	const entries: BibEntry[] = [];
	const len = source.length;
	let i = 0;
	let line = 1;

	const advance = (count = 1) => {
		for (let k = 0; k < count && i < len; k++) {
			if (source[i] === "\n") line++;
			i++;
		}
	};

	const skipWsAndComments = () => {
		while (i < len) {
			const ch = source[i];
			if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
				advance();
			} else if (ch === "%") {
				while (i < len && source[i] !== "\n") advance();
			} else {
				break;
			}
		}
	};

	const readBalanced = (openCh: string, closeCh: string): string => {
		let depth = 0;
		let out = "";
		while (i < len) {
			const ch = source[i]!;
			if (ch === "\\" && i + 1 < len) {
				out += ch + source[i + 1]!;
				advance(2);
				continue;
			}
			if (ch === openCh) {
				if (depth > 0) out += ch;
				depth++;
				advance();
				continue;
			}
			if (ch === closeCh) {
				depth--;
				advance();
				if (depth <= 0) break;
				out += ch;
				continue;
			}
			out += ch;
			advance();
		}
		return out;
	};

	const readQuoted = (): string => {
		// Opening quote already checked
		advance();
		let depth = 0;
		let out = "";
		while (i < len) {
			const ch = source[i]!;
			if (ch === "\\" && i + 1 < len) {
				out += ch + source[i + 1]!;
				advance(2);
				continue;
			}
			if (ch === "{") depth++;
			else if (ch === "}" && depth > 0) depth--;
			else if (ch === '"' && depth === 0) {
				advance();
				break;
			}
			out += ch;
			advance();
		}
		return out;
	};

	while (i < len) {
		skipWsAndComments();
		if (i >= len) break;

		if (source[i] !== "@") {
			advance();
			continue;
		}

		const entryLine = line;
		advance(); // skip '@'
		const typeStart = i;
		while (i < len && /[A-Za-z]/.test(source[i]!)) advance();
		const type = source.slice(typeStart, i).toLowerCase();

		skipWsAndComments();
		if (i >= len || (source[i] !== "{" && source[i] !== "(")) continue;
		const openDelim = source[i]!;
		const closeDelim = openDelim === "{" ? "}" : ")";

		if (type === "comment" || type === "preamble" || type === "string") {
			readBalanced(openDelim, closeDelim);
			continue;
		}

		advance(); // skip opening brace/paren
		skipWsAndComments();

		const keyStart = i;
		while (i < len && source[i] !== "," && source[i] !== closeDelim && !/\s/.test(source[i]!)) {
			advance();
		}
		const key = source.slice(keyStart, i).trim();

		const fields = Object.create(null) as Record<string, string>;

		while (i < len) {
			skipWsAndComments();
			if (i >= len) break;
			if (source[i] === ",") {
				advance();
				continue;
			}
			if (source[i] === closeDelim) {
				advance();
				break;
			}

			const nameStart = i;
			while (i < len && /[A-Za-z0-9_-]/.test(source[i]!)) advance();
			const fieldName = source.slice(nameStart, i).toLowerCase();
			skipWsAndComments();

			if (source[i] !== "=") {
				// Skip malformed token to avoid infinite loop
				advance();
				continue;
			}
			advance(); // skip '='
			skipWsAndComments();

			const valueParts: string[] = [];
			while (i < len) {
				skipWsAndComments();
				const ch = source[i];
				if (ch === "{") {
					valueParts.push(readBalanced("{", "}"));
				} else if (ch === '"') {
					valueParts.push(readQuoted());
				} else {
					const bareStart = i;
					while (i < len && source[i] !== "," && source[i] !== closeDelim && source[i] !== "#") {
						advance();
					}
					valueParts.push(source.slice(bareStart, i).trim());
				}
				skipWsAndComments();
				if (source[i] === "#") {
					advance();
					continue;
				}
				break;
			}

			if (fieldName && !FORBIDDEN_BIB_FIELD_KEYS.has(fieldName)) {
				fields[fieldName] = cleanBibValue(valueParts.join(""));
			}
		}

		if (key) {
			entries.push({ key, type, fields, file, line: entryLine });
		}
	}

	return entries;
}

function cleanBibValue(raw: string): string {
	return raw
		.replace(/\s+/g, " ")
		.replace(/\{([^{}]+)\}/g, "$1")
		.replace(/--/g, "–")
		.replace(/\\'([a-zA-Z])/g, (_, c: string) => accentMap.acute[c] ?? c)
		.replace(/\\"([a-zA-Z])/g, (_, c: string) => accentMap.umlaut[c] ?? c)
		.replace(/\\`([a-zA-Z])/g, (_, c: string) => accentMap.grave[c] ?? c)
		.replace(/\\~([a-zA-Z])/g, (_, c: string) => accentMap.tilde[c] ?? c)
		.trim();
}

const accentMap: {
	acute: Record<string, string>;
	umlaut: Record<string, string>;
	grave: Record<string, string>;
	tilde: Record<string, string>;
} = {
	acute: { a: "á", e: "é", i: "í", o: "ó", u: "ú", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú" },
	umlaut: { a: "ä", e: "ë", i: "ï", o: "ö", u: "ü", A: "Ä", E: "Ë", I: "Ï", O: "Ö", U: "Ü" },
	grave: { a: "à", e: "è", i: "ì", o: "ò", u: "ù", A: "À", E: "È", I: "Ì", O: "Ò", U: "Ù" },
	tilde: { a: "ã", n: "ñ", o: "õ", A: "Ã", N: "Ñ", O: "Õ" },
};

export function formatAuthors(rawAuthor: string): string {
	if (!rawAuthor) return "";
	const authors = rawAuthor
		.split(/\s+and\s+/i)
		.map((part) => part.trim())
		.filter(Boolean)
		.map((name) => {
			if (name.includes(",")) {
				const [last, first] = name.split(",").map((s) => s.trim());
				return first ? `${first} ${last}` : (last ?? name);
			}
			return name;
		});

	if (authors.length <= 1) return authors[0] ?? "";
	if (authors.length === 2) return `${authors[0]} and ${authors[1]}`;
	return `${authors.slice(0, -1).join(", ")}, and ${authors[authors.length - 1]}`;
}
