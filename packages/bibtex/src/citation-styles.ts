import { formatAuthors } from "./bibtex.js";
import type { BibEntry, CitationStyle } from "./types.js";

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

interface ParsedAuthor {
	first: string;
	last: string;
}

function parseAuthorList(rawAuthor: string): ParsedAuthor[] {
	if (!rawAuthor.trim()) return [];
	return rawAuthor
		.split(/\s+and\s+/i)
		.map((part) => part.trim())
		.filter((part) => part.length > 0 && part.toLowerCase() !== "others")
		.map((name) => {
			if (name.includes(",")) {
				const [last = "", first = ""] = name.split(",").map((s) => s.trim());
				return { first, last: last || name };
			}
			const tokens = name.split(/\s+/).filter(Boolean);
			if (tokens.length === 1) {
				return { first: "", last: tokens[0]! };
			}
			return {
				first: tokens.slice(0, -1).join(" "),
				last: tokens[tokens.length - 1]!,
			};
		});
}

function formatInitials(firstName: string): string {
	if (!firstName.trim()) return "";
	return firstName
		.split(/[\s-]+/)
		.filter(Boolean)
		.map((part) => {
			if (part.endsWith(".")) return part;
			return `${part[0]!.toUpperCase()}.`;
		})
		.join(" ");
}

function formatApaAuthors(rawAuthor: string): string {
	const authors = parseAuthorList(rawAuthor);
	if (authors.length === 0) return "";
	const formatted = authors.map((a) => {
		const initials = formatInitials(a.first);
		return initials ? `${a.last}, ${initials}` : a.last;
	});
	if (formatted.length === 1) return formatted[0]!;
	if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`;
	return `${formatted.slice(0, -1).join(", ")}, & ${formatted[formatted.length - 1]}`;
}

function formatChicagoAuthors(rawAuthor: string): string {
	const authors = parseAuthorList(rawAuthor);
	if (authors.length === 0) return "";
	const firstAuthor = authors[0]!;
	const firstStr = firstAuthor.first
		? `${firstAuthor.last}, ${firstAuthor.first}`
		: firstAuthor.last;
	if (authors.length === 1) return firstStr;
	const rest = authors.slice(1).map((a) => (a.first ? `${a.first} ${a.last}` : a.last));
	if (rest.length === 1) return `${firstStr}, and ${rest[0]}`;
	return `${firstStr}, ${rest.slice(0, -1).join(", ")}, and ${rest[rest.length - 1]}`;
}

function formatShortInlineAuthors(
	rawAuthor: string,
	style: CitationStyle,
	narrative: boolean,
): string {
	const authors = parseAuthorList(rawAuthor);
	if (authors.length === 0) return "";
	if (authors.length === 1) return authors[0]!.last;
	if (authors.length === 2) {
		const conj = style === "apa" && !narrative ? "&" : "and";
		return `${authors[0]!.last} ${conj} ${authors[1]!.last}`;
	}
	return `${authors[0]!.last} et al.`;
}

function isNarrativeCmd(cmd: string): boolean {
	return cmd === "citet" || cmd === "textcite";
}

function isAuthorYearStyle(style: CitationStyle): boolean {
	return style === "apa" || style === "chicago";
}

export function formatInlineCitation(
	entries: Array<{ key: string; num: number; entry?: BibEntry }>,
	style: CitationStyle,
	cmd: string,
	note: string,
): string {
	const narrative = isNarrativeCmd(cmd);
	const escapedNote = note ? escapeHtml(note) : "";

	if (isAuthorYearStyle(style)) {
		if (narrative) {
			const parts = entries.map(({ key, entry }) => {
				if (!entry) return `<span class="tex-ref-missing">?</span>`;
				const authorSource = entry.fields.author || entry.fields.editor || "";
				const shortAuthor = formatShortInlineAuthors(authorSource, style, true) || key;
				const year = entry.fields.year || "n.d.";
				const titleAttr = escapeHtml(entry.fields.title ?? key);
				const suffix = escapedNote ? `, ${escapedNote}` : "";
				return `<a class="tex-cite" href="#bib-${escapeHtml(key)}" title="${titleAttr}">${escapeHtml(shortAuthor)} (${escapeHtml(year)}${suffix})</a>`;
			});
			return `<span class="tex-cite-group">${parts.join("; ")}</span>`;
		}

		const parts = entries.map(({ key, entry }) => {
			if (!entry) return `<span class="tex-ref-missing">?</span>`;
			const authorSource = entry.fields.author || entry.fields.editor || "";
			const shortAuthor = formatShortInlineAuthors(authorSource, style, false) || key;
			const year = entry.fields.year || "n.d.";
			const titleAttr = escapeHtml(entry.fields.title ?? key);
			const sep = style === "apa" ? ", " : " ";
			return `<a class="tex-cite" href="#bib-${escapeHtml(key)}" title="${titleAttr}">${escapeHtml(shortAuthor)}${sep}${escapeHtml(year)}</a>`;
		});
		const suffix = escapedNote ? `, ${escapedNote}` : "";
		return `<span class="tex-cite-group">(${parts.join("; ")}${suffix})</span>`;
	}

	// Numeric styles: ieee, acm, plain
	if (narrative) {
		const parts = entries.map(({ key, num, entry }) => {
			if (!entry) return `<span class="tex-ref-missing">?</span>`;
			const authorSource = entry.fields.author || entry.fields.editor || "";
			const shortAuthor = formatShortInlineAuthors(authorSource, style, true);
			const titleAttr = escapeHtml(entry.fields.title ?? key);
			const suffix = escapedNote ? `, ${escapedNote}` : "";
			const link = `<a class="tex-cite" href="#bib-${escapeHtml(key)}" title="${titleAttr}">${num}</a>`;
			return shortAuthor ? `${escapeHtml(shortAuthor)} [${link}${suffix}]` : `[${link}${suffix}]`;
		});
		return `<span class="tex-cite-group">${parts.join(", ")}</span>`;
	}

	const parts = entries.map(({ key, num, entry }) => {
		if (!entry) return `<span class="tex-ref-missing">?</span>`;
		const titleAttr = escapeHtml(entry.fields.title ?? key);
		return `<a class="tex-cite" href="#bib-${escapeHtml(key)}" title="${titleAttr}">${num}</a>`;
	});
	const suffix = escapedNote ? `, ${escapedNote}` : "";
	return `<span class="tex-cite-group">[${parts.join(", ")}${suffix}]</span>`;
}

function renderLinkSuffix(fields: Record<string, string>, style: CitationStyle): string {
	if (fields.doi) {
		const cleanDoi = fields.doi.trim();
		if (cleanDoi) {
			const href = sanitizeUrl(`https://doi.org/${cleanDoi}`);
			if (style === "apa" || style === "acm") {
				return `<a class="tex-link" href="${href}" target="_blank" rel="noopener noreferrer">https://doi.org/${escapeHtml(cleanDoi)}</a>`;
			}
			return `<a class="tex-link" href="${href}" target="_blank" rel="noopener noreferrer">doi:${escapeHtml(cleanDoi)}</a>`;
		}
	}
	if (fields.url) {
		const href = sanitizeUrl(fields.url);
		if (href !== "#") {
			return `<a class="tex-link" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(fields.url.trim())}</a>`;
		}
	}
	return "";
}

export function formatBibliographyItem(entry: BibEntry, num: number, style: CitationStyle): string {
	const f = entry.fields;
	const isBook =
		entry.type === "book" || entry.type === "phdthesis" || entry.type === "mastersthesis";
	const linkHtml = renderLinkSuffix(f, style);

	switch (style) {
		case "apa": {
			const parts: string[] = [];
			const authorText = formatApaAuthors(f.author || f.editor || "");
			if (authorText) {
				parts.push(`<span class="tex-bib-author">${escapeHtml(authorText)}</span>`);
			}
			parts.push(`(${escapeHtml(f.year || "n.d.")}).`);
			if (f.title) {
				parts.push(
					isBook
						? `<em class="tex-bib-title">${escapeHtml(f.title)}</em>.`
						: `<span class="tex-bib-title">${escapeHtml(f.title)}</span>.`,
				);
			}
			if (f.journal) {
				let venue = `<em>${escapeHtml(f.journal)}</em>`;
				if (f.volume) {
					venue += `, <em>${escapeHtml(f.volume)}</em>`;
					if (f.number) venue += `(${escapeHtml(f.number)})`;
				}
				if (f.pages) venue += `, ${escapeHtml(f.pages)}`;
				parts.push(`${venue}.`);
			} else if (f.booktitle) {
				let venue = `In <em>${escapeHtml(f.booktitle)}</em>`;
				if (f.pages) venue += ` (pp. ${escapeHtml(f.pages)})`;
				if (f.publisher) venue += `. ${escapeHtml(f.publisher)}`;
				parts.push(`${venue}.`);
			} else if (f.publisher) {
				parts.push(`${escapeHtml(f.publisher)}.`);
			}
			if (linkHtml) parts.push(linkHtml);
			return `<span>${parts.join(" ")}</span>`;
		}

		case "chicago": {
			const parts: string[] = [];
			const authorText = formatChicagoAuthors(f.author || f.editor || "");
			if (authorText) {
				parts.push(`<span class="tex-bib-author">${escapeHtml(authorText)}</span>.`);
			}
			if (f.year) parts.push(`${escapeHtml(f.year)}.`);
			if (f.title) {
				parts.push(
					isBook
						? `<em class="tex-bib-title">${escapeHtml(f.title)}</em>.`
						: `<span class="tex-bib-title">&ldquo;${escapeHtml(f.title)}.&rdquo;</span>`,
				);
			}
			if (f.journal) {
				let venue = `<em>${escapeHtml(f.journal)}</em>`;
				if (f.volume) venue += ` ${escapeHtml(f.volume)}`;
				if (f.number) venue += `, no. ${escapeHtml(f.number)}`;
				if (f.pages) venue += `: ${escapeHtml(f.pages)}`;
				parts.push(`${venue}.`);
			} else if (f.booktitle) {
				let venue = `In <em>${escapeHtml(f.booktitle)}</em>`;
				if (f.pages) venue += `, ${escapeHtml(f.pages)}`;
				if (f.publisher) venue += `. ${escapeHtml(f.publisher)}`;
				parts.push(`${venue}.`);
			} else if (f.publisher) {
				parts.push(`${escapeHtml(f.publisher)}.`);
			}
			if (linkHtml) parts.push(linkHtml);
			return `<span>${parts.join(" ")}</span>`;
		}

		case "acm": {
			const parts: string[] = [];
			const authorText = formatAuthors(f.author || f.editor || "");
			if (authorText) {
				parts.push(`<span class="tex-bib-author">${escapeHtml(authorText)}</span>.`);
			}
			if (f.year) parts.push(`${escapeHtml(f.year)}.`);
			if (f.title) {
				parts.push(
					isBook
						? `<em class="tex-bib-title">${escapeHtml(f.title)}</em>.`
						: `<span class="tex-bib-title">${escapeHtml(f.title)}</span>.`,
				);
			}
			if (f.journal) {
				let venue = `<em>${escapeHtml(f.journal)}</em>`;
				if (f.volume) venue += ` ${escapeHtml(f.volume)}`;
				if (f.number) venue += `, ${escapeHtml(f.number)}`;
				if (f.year) venue += ` (${escapeHtml(f.year)})`;
				if (f.pages) venue += `, ${escapeHtml(f.pages)}`;
				parts.push(`${venue}.`);
			} else if (f.booktitle) {
				let venue = `In <em>${escapeHtml(f.booktitle)}</em>`;
				if (f.publisher) venue += `. ${escapeHtml(f.publisher)}`;
				if (f.pages) venue += `, ${escapeHtml(f.pages)}`;
				parts.push(`${venue}.`);
			} else if (f.publisher) {
				parts.push(`${escapeHtml(f.publisher)}.`);
			}
			if (linkHtml) parts.push(linkHtml);
			return `<span class="tex-bib-num">[${num}]</span> <span>${parts.join(" ")}</span>`;
		}

		case "plain": {
			const parts: string[] = [];
			const authorText = formatAuthors(f.author || f.editor || "");
			if (authorText) {
				parts.push(`<span class="tex-bib-author">${escapeHtml(authorText)}</span>.`);
			}
			if (f.title) {
				parts.push(
					isBook
						? `<em class="tex-bib-title">${escapeHtml(f.title)}</em>.`
						: `<span class="tex-bib-title">${escapeHtml(f.title)}</span>.`,
				);
			}
			if (f.journal) {
				let venue = `<em>${escapeHtml(f.journal)}</em>`;
				if (f.volume) {
					venue += `, ${escapeHtml(f.volume)}`;
					if (f.number) venue += `(${escapeHtml(f.number)})`;
				}
				if (f.pages) venue += `:${escapeHtml(f.pages)}`;
				if (f.year) venue += `, ${escapeHtml(f.year)}`;
				parts.push(`${venue}.`);
			} else if (f.booktitle) {
				let venue = `In <em>${escapeHtml(f.booktitle)}</em>`;
				if (f.pages) venue += `, pages ${escapeHtml(f.pages)}`;
				if (f.publisher) venue += `. ${escapeHtml(f.publisher)}`;
				if (f.year) venue += `, ${escapeHtml(f.year)}`;
				parts.push(`${venue}.`);
			} else {
				const tail: string[] = [];
				if (f.publisher) tail.push(escapeHtml(f.publisher));
				if (f.year) tail.push(escapeHtml(f.year));
				if (tail.length > 0) parts.push(`${tail.join(", ")}.`);
			}
			if (linkHtml) parts.push(linkHtml);
			return `<span class="tex-bib-num">[${num}]</span> <span>${parts.join(" ")}</span>`;
		}

		default: {
			// ieee
			const parts: string[] = [];
			const authorText = formatAuthors(f.author || f.editor || "");
			if (authorText) {
				parts.push(`<span class="tex-bib-author">${escapeHtml(authorText)}</span>.`);
			}
			if (f.title) {
				parts.push(`<span class="tex-bib-title">&ldquo;${escapeHtml(f.title)}.&rdquo;</span>`);
			}
			if (f.journal) parts.push(`<em>${escapeHtml(f.journal)}</em>`);
			else if (f.booktitle) parts.push(`In <em>${escapeHtml(f.booktitle)}</em>`);
			else if (f.publisher) parts.push(`${escapeHtml(f.publisher)}`);

			const pubDetails: string[] = [];
			if (f.volume) pubDetails.push(`vol. ${escapeHtml(f.volume)}`);
			if (f.number) pubDetails.push(`no. ${escapeHtml(f.number)}`);
			if (f.pages) pubDetails.push(`pp. ${escapeHtml(f.pages)}`);
			if (f.year) pubDetails.push(escapeHtml(f.year));
			if (pubDetails.length > 0) parts.push(`${pubDetails.join(", ")}.`);

			if (linkHtml) parts.push(linkHtml);
			return `<span class="tex-bib-num">[${num}]</span> <span>${parts.join(" ")}</span>`;
		}
	}
}

const PREFERRED_BIB_FIELD_ORDER = [
	"author",
	"editor",
	"title",
	"journal",
	"booktitle",
	"publisher",
	"year",
	"month",
	"volume",
	"number",
	"pages",
	"doi",
	"url",
	"isbn",
	"issn",
	"note",
];

const SAFE_BIB_FIELD_NAME_RE = /^[a-z0-9_-]+$/i;
const FORBIDDEN_BIB_FIELD_NAMES = new Set(["__proto__", "constructor", "prototype"]);

function sanitizeBibFieldValue(raw: string): string {
	const singleLine = raw.replace(/\r\n|\r|\n/g, " ").trim();
	if (!singleLine) return "";

	// Track brace balance so balanced inner pairs like {DNA} stay intact while
	// unmatched '{' or '}' characters that could break out of a field are removed.
	const chars = Array.from(singleLine);
	const keep = new Array<boolean>(chars.length).fill(true);
	const openStack: number[] = [];

	for (let i = 0; i < chars.length; i++) {
		const ch = chars[i];
		if (ch === "{") {
			openStack.push(i);
		} else if (ch === "}") {
			if (openStack.length > 0) {
				openStack.pop();
			} else {
				keep[i] = false;
			}
		}
	}
	for (const unmatchedOpenIdx of openStack) {
		keep[unmatchedOpenIdx] = false;
	}

	let balanced = "";
	for (let i = 0; i < chars.length; i++) {
		if (keep[i]) balanced += chars[i]!;
	}

	// Strip trailing backslashes that would escape the closing '}' delimiter.
	return balanced.trim().replace(/\\+$/, "").trimEnd();
}

export function serializeBibEntry(entry: {
	key: string;
	type: string;
	fields: Record<string, string>;
}): string {
	const cleanType =
		entry.type
			.replace(/^@/, "")
			.replace(/[^A-Za-z]/g, "")
			.toLowerCase() || "misc";
	const cleanKey = entry.key.trim().replace(/[\s,{}()="%#~\\]+/g, "_") || "ref";

	const entries = Object.entries(entry.fields)
		.filter((pair): pair is [string, string] => typeof pair[1] === "string")
		.map(([k, v]) => [k.trim().toLowerCase(), sanitizeBibFieldValue(v)] as const)
		.filter(
			([k, v]) =>
				k.length > 0 &&
				SAFE_BIB_FIELD_NAME_RE.test(k) &&
				!FORBIDDEN_BIB_FIELD_NAMES.has(k) &&
				v.length > 0,
		);

	entries.sort(([a], [b]) => {
		const idxA = PREFERRED_BIB_FIELD_ORDER.indexOf(a);
		const idxB = PREFERRED_BIB_FIELD_ORDER.indexOf(b);
		if (idxA !== -1 && idxB !== -1) return idxA - idxB;
		if (idxA !== -1) return -1;
		if (idxB !== -1) return 1;
		return a.localeCompare(b);
	});

	if (entries.length === 0) {
		return `@${cleanType}{${cleanKey},\n}`;
	}

	const lines = entries.map(([field, value]) => `  ${field} = {${value}},`);
	return `@${cleanType}{${cleanKey},\n${lines.join("\n")}\n}`;
}

const TITLE_STOP_WORDS = new Set([
	"a",
	"an",
	"the",
	"on",
	"of",
	"in",
	"for",
	"to",
	"and",
	"or",
	"with",
	"by",
	"from",
	"toward",
	"towards",
	"using",
]);

function slugWord(raw: string): string {
	return raw
		.normalize("NFD")
		.replace(/\p{Mn}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");
}

export function generateBibKey(author: string, year: string, title: string): string {
	const authors = parseAuthorList(author);
	const surname = slugWord(authors[0]?.last ?? "") || "ref";

	const yearMatch = year.match(/\d{4}/);
	const yearPart = yearMatch ? yearMatch[0] : "";

	const titleWords = title
		.split(/[\s\-/:,.;!?()[\]{}"']+/)
		.map(slugWord)
		.filter(Boolean);
	const meaningful = titleWords.find((w) => !TITLE_STOP_WORDS.has(w)) ?? titleWords[0] ?? "";

	return `${surname}${yearPart}${meaningful}` || "ref";
}
