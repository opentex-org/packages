import {
	ALLOWED_TEX_FLAGS,
	BUILT_IN_PROFILES,
	BUILT_IN_PROFILE_NAMES,
	type ConfigFieldSchema,
	type ConfigSectionSchema,
	OUTPUT_CONFIG_SCHEMA,
	VENUE_IDS,
} from "@opentex/config";
import { VENUE_PROFILES } from "@opentex/preflight";
import type { CompletionProjectIndex } from "./latex-completion.js";
import { getTomlDocStructure, stripTomlLineComment } from "./toml-language.js";
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

const SECTION_BY_NAME = new Map<string, ConfigSectionSchema>(
	OUTPUT_CONFIG_SCHEMA.map((sec) => [sec.section, sec]),
);

const VENUE_BY_ID = new Map<string, (typeof VENUE_PROFILES)[number]>(
	VENUE_PROFILES.map((v) => [v.id, v]),
);

const PROFILE_META_FIELDS: ReadonlyArray<ConfigFieldSchema> = [
	{
		tomlKey: "extends",
		propKey: "extends",
		path: "profiles.extends",
		type: "string",
		defaultValue: "",
		description: "Base built-in or custom profile to inherit overrides from (max depth 4)",
		completionHint: "profile",
	},
	{
		tomlKey: "description",
		propKey: "description",
		path: "profiles.description",
		type: "string",
		defaultValue: "",
		description: "Short human-readable description shown in the Studio profile switcher",
	},
];

const COLOR_PRESETS: ReadonlyArray<{ value: string; detail: string }> = [
	{ value: "inherit", detail: "Inherit body text color (monochrome)" },
	{ value: "#1d4ed8", detail: "Academic blue" },
	{ value: "#2563eb", detail: "Vivid royal blue" },
	{ value: "#0f172a", detail: "Slate ink" },
	{ value: "#000000", detail: "Print black" },
];

const NATBIB_OPTIONS = [
	"numbers",
	"authoryear",
	"compress",
	"sort&compress",
	"square",
	"round",
	"super",
	"semicolon",
	"comma",
];

function getLengthPresets(tomlKey: string): ReadonlyArray<string> {
	if (tomlKey.startsWith("margin_")) {
		return ["0.75in", "1in", "1.25in", "20mm", "25mm", "2.5cm"];
	}
	if (tomlKey === "column_gap") {
		return ["0.25in", "6mm", "8mm", "12pt"];
	}
	if (tomlKey === "par_indent") {
		return ["0pt", "1em", "1.5em", "2em"];
	}
	if (tomlKey === "par_skip") {
		return ["0pt", "4pt", "6pt", "0.5em"];
	}
	if (tomlKey === "figure_max_width") {
		return ["100%", "92%", "85%", "75%", "65%"];
	}
	if (tomlKey === "font_size") {
		return ["0.86em", "0.82em", "0.9em", "9pt", "10pt"];
	}
	return ["1in", "25mm", "12pt", "1em"];
}

function formatDefaultValue(value: unknown): string {
	if (value === null || value === undefined) return "none";
	if (typeof value === "string") return value === "" ? '""' : JSON.stringify(value);
	if (Array.isArray(value)) {
		if (value.length === 0) return "[]";
		return `[${value.map((v) => JSON.stringify(v)).join(", ")}]`;
	}
	return String(value);
}

function formatFieldDetail(field: ConfigFieldSchema): string {
	const defaultText = formatDefaultValue(field.defaultValue);
	return `${field.type} · default: ${defaultText}`;
}

function formatFieldInfo(field: ConfigFieldSchema): string {
	const lines: string[] = [field.description];
	const typeParts: string[] = [`Type: ${field.type}`];
	if (field.enumValues && field.enumValues.length > 0) {
		const preview = field.enumValues
			.slice(0, 8)
			.map((v) => (typeof v === "string" ? `"${v}"` : String(v)));
		const suffix = field.enumValues.length > 8 ? ", …" : "";
		typeParts.push(`(${preview.join(" | ")}${suffix})`);
	} else if (field.min !== undefined || field.max !== undefined) {
		typeParts.push(`(${field.min ?? ""}..${field.max ?? ""})`);
	}
	lines.push(typeParts.join(" "));
	lines.push(`Default: ${formatDefaultValue(field.defaultValue)}`);
	if (field.latexEquivalent) {
		lines.push(`LaTeX: ${field.latexEquivalent}`);
	}
	return lines.join("\n");
}

function unquoteKeyToken(raw: string): string {
	if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
		return raw.slice(1, -1);
	}
	return raw;
}

/**
 * Checks whether the cursor offset on the current line falls inside a `#` comment
 * or inside a multiline string opened earlier in the document or earlier on this line.
 */
function analyzeLineBeforeCursor(
	beforeCursor: string,
	startsInMultiline: boolean,
): {
	blocked: boolean;
	inQuote: '"' | "'" | null;
	quoteStartOffset: number;
	equalsOffset: number;
	openArrayOffset: number;
} {
	if (startsInMultiline) {
		return {
			blocked: true,
			inQuote: null,
			quoteStartOffset: -1,
			equalsOffset: -1,
			openArrayOffset: -1,
		};
	}

	let inQuote: '"' | "'" | null = null;
	let inTriple: '"""' | "'''" | null = null;
	let quoteStartOffset = -1;
	let equalsOffset = -1;
	const arrayOffsets: number[] = [];

	let i = 0;
	while (i < beforeCursor.length) {
		const ch = beforeCursor[i];

		if (inTriple === "'''") {
			if (beforeCursor.startsWith("'''", i)) {
				inTriple = null;
				i += 3;
				continue;
			}
			i++;
			continue;
		}
		if (inTriple === '"""') {
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (beforeCursor.startsWith('"""', i)) {
				inTriple = null;
				i += 3;
				continue;
			}
			i++;
			continue;
		}
		if (inQuote === '"') {
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (ch === '"') {
				inQuote = null;
				quoteStartOffset = -1;
			}
			i++;
			continue;
		}
		if (inQuote === "'") {
			if (ch === "'") {
				inQuote = null;
				quoteStartOffset = -1;
			}
			i++;
			continue;
		}

		if (ch === "#") {
			return {
				blocked: true,
				inQuote: null,
				quoteStartOffset: -1,
				equalsOffset,
				openArrayOffset: arrayOffsets[arrayOffsets.length - 1] ?? -1,
			};
		}
		if (ch === '"' && beforeCursor.startsWith('"""', i)) {
			inTriple = '"""';
			i += 3;
			continue;
		}
		if (ch === "'" && beforeCursor.startsWith("'''", i)) {
			inTriple = "'''";
			i += 3;
			continue;
		}
		if (ch === '"') {
			inQuote = '"';
			quoteStartOffset = i;
			i++;
			continue;
		}
		if (ch === "'") {
			inQuote = "'";
			quoteStartOffset = i;
			i++;
			continue;
		}
		if (ch === "=" && equalsOffset === -1) {
			equalsOffset = i;
		} else if (ch === "[") {
			arrayOffsets.push(i);
		} else if (ch === "]") {
			arrayOffsets.pop();
		}
		i++;
	}

	return {
		blocked: inTriple !== null,
		inQuote,
		quoteStartOffset,
		equalsOffset,
		openArrayOffset: arrayOffsets[arrayOffsets.length - 1] ?? -1,
	};
}

function getActiveSection(
	doc: Text,
	lineNumber: number,
): { section: string | null; headerLine: number; sectionEndLine: number } {
	const structure = getTomlDocStructure(doc);
	let activeSection: string | null = null;
	let headerLine = 0;

	for (let ln = lineNumber - 1; ln >= 1; ln--) {
		const header = structure.tableHeaders.get(ln);
		if (header !== undefined) {
			activeSection = header;
			headerLine = ln;
			break;
		}
	}

	let sectionEndLine = doc.lines;
	if (headerLine > 0) {
		for (let ln = headerLine + 1; ln <= doc.lines; ln++) {
			if (structure.tableHeaders.has(ln)) {
				sectionEndLine = ln - 1;
				break;
			}
		}
	}

	return { section: activeSection, headerLine, sectionEndLine };
}

function collectPresentKeysInSection(
	doc: Text,
	headerLine: number,
	sectionEndLine: number,
	excludeLine: number,
): Set<string> {
	const structure = getTomlDocStructure(doc);
	const keys = new Set<string>();
	const startLine = Math.max(1, headerLine + 1);

	for (let ln = startLine; ln <= sectionEndLine; ln++) {
		if (ln === excludeLine) continue;
		if (structure.startsInMultiline[ln] === 1) continue;
		if (structure.tableHeaders.has(ln)) continue;

		const code = stripTomlLineComment(doc.line(ln).text);
		const match = code.match(/^\s*([A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')\s*=/);
		if (match?.[1]) {
			keys.add(unquoteKeyToken(match[1]));
		}
	}

	return keys;
}

function collectDeclaredCustomProfiles(doc: Text): string[] {
	const structure = getTomlDocStructure(doc);
	const builtInSet = new Set<string>(BUILT_IN_PROFILE_NAMES);
	const custom = new Set<string>();
	for (const header of structure.tableHeaders.values()) {
		const match = header.match(/^profiles\.([a-z0-9][a-z0-9_-]*)(?:\.|$)/);
		const name = match?.[1];
		if (name && !builtInSet.has(name)) {
			custom.add(name);
		}
	}
	return [...custom];
}

function resolveSectionFields(section: string): {
	schema: ConfigSectionSchema | null;
	fields: ReadonlyArray<ConfigFieldSchema>;
	profileName?: string;
} {
	const direct = SECTION_BY_NAME.get(section);
	if (direct) {
		return { schema: direct, fields: direct.freeform ? [] : direct.fields };
	}

	const profileRoot = section.match(/^profiles\.([a-z0-9][a-z0-9_-]*)$/);
	if (profileRoot?.[1]) {
		return { schema: null, fields: PROFILE_META_FIELDS, profileName: profileRoot[1] };
	}

	const profileSub = section.match(/^profiles\.([a-z0-9][a-z0-9_-]*)\.(.+)$/);
	if (profileSub?.[1] && profileSub[2]) {
		const inner = SECTION_BY_NAME.get(profileSub[2]);
		if (inner) {
			return {
				schema: inner,
				fields: inner.freeform ? [] : inner.fields,
				profileName: profileSub[1],
			};
		}
	}

	return { schema: null, fields: [] };
}

function resolveFieldForAssignment(
	activeSection: string | null,
	rawKeyPath: string,
): { field: ConfigFieldSchema | null; profileName?: string } {
	const segments = rawKeyPath
		.split(".")
		.map((s) => unquoteKeyToken(s.trim()))
		.filter(Boolean);
	if (segments.length === 0) return { field: null };

	// Simple key inside active section
	if (segments.length === 1 && activeSection) {
		const resolved = resolveSectionFields(activeSection);
		const leaf = segments[0]!;
		const found = resolved.fields.find((f) => f.tomlKey === leaf) ?? null;
		return { field: found, profileName: resolved.profileName };
	}

	// Dotted key like `layout.paper = ` (at root or inside `[profiles.<name>]`)
	if (segments.length >= 2) {
		const leaf = segments[segments.length - 1]!;
		const prefixSec = segments.slice(0, -1).join(".");
		const direct = SECTION_BY_NAME.get(prefixSec);
		if (direct) {
			const found = direct.fields.find((f) => f.tomlKey === leaf) ?? null;
			return { field: found };
		}
		if (activeSection) {
			const combined = `${activeSection}.${prefixSec}`;
			const resolved = resolveSectionFields(combined);
			const found = resolved.fields.find((f) => f.tomlKey === leaf) ?? null;
			return { field: found, profileName: resolved.profileName };
		}
	}

	return { field: null };
}

function applyTableHeader(sectionName: string) {
	return (view: EditorView, _completion: Completion, from: number, to: number): void => {
		const hasClosingBracket = view.state.sliceDoc(to, to + 1) === "]";
		const insert = `[${sectionName}]`;
		view.dispatch({
			changes: { from, to: hasClosingBracket ? to + 1 : to, insert },
			selection: { anchor: from + insert.length },
		});
	};
}

function applyQuotedStringValue(value: string, inQuote: '"' | "'" | null) {
	return (view: EditorView, _completion: Completion, from: number, to: number): void => {
		if (inQuote) {
			const nextChar = view.state.sliceDoc(to, to + 1);
			const hasClosing = nextChar === inQuote;
			const insert = hasClosing ? value : `${value}${inQuote}`;
			const endPos = hasClosing ? from + value.length + 1 : from + insert.length;
			view.dispatch({
				changes: { from, to, insert },
				selection: { anchor: endPos },
			});
			return;
		}
		const insert = JSON.stringify(value);
		view.dispatch({
			changes: { from, to, insert },
			selection: { anchor: from + insert.length },
		});
	};
}

function extractQuotedStringsFromText(text: string, excludeOffset?: number): Set<string> {
	const items = new Set<string>();
	for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)) {
		const start = match.index ?? -1;
		const end = start + match[0].length;
		if (excludeOffset !== undefined && start <= excludeOffset && excludeOffset <= end) {
			continue;
		}
		const val = match[1] ?? match[2];
		if (val !== undefined) items.add(val);
	}
	return items;
}

/**
 * Finds the enclosing `key = [` assignment if the cursor is on a continuation line
 * of a multiline array (closed or still being typed), e.g. `files = [\n  "ref|`.
 */
function findEnclosingMultilineArrayKey(
	doc: Text,
	lineNumber: number,
	headerLine: number,
	sectionEndLine: number,
): {
	keyPath: string;
	existingItems: Set<string>;
} | null {
	const structure = getTomlDocStructure(doc);
	const openLines: number[] = [];

	for (let ln = Math.max(1, headerLine + 1); ln < lineNumber; ln++) {
		if (structure.startsInMultiline[ln] === 1) continue;
		if (structure.tableHeaders.has(ln)) {
			openLines.length = 0;
			continue;
		}
		const code = stripTomlLineComment(doc.line(ln).text);
		let inQuote: '"' | "'" | null = null;
		for (let i = 0; i < code.length; i++) {
			const ch = code[i];
			if (inQuote === '"') {
				if (ch === "\\") {
					i++;
					continue;
				}
				if (ch === '"') inQuote = null;
				continue;
			}
			if (inQuote === "'") {
				if (ch === "'") inQuote = null;
				continue;
			}
			if (ch === '"' || ch === "'") {
				inQuote = ch;
				continue;
			}
			if (ch === "[") {
				openLines.push(ln);
			} else if (ch === "]") {
				openLines.pop();
			}
		}
	}

	const openLine = openLines[0];
	if (openLine === undefined) return null;

	const openText = stripTomlLineComment(doc.line(openLine).text);
	const match = openText.match(/^\s*([A-Za-z0-9_."' -]+?)\s*=\s*\[/);
	if (!match?.[1]) return null;

	const closeLine = structure.multilineArrayEnd.get(openLine) ?? sectionEndLine;
	const existingItems = new Set<string>();
	for (let ln = openLine; ln <= closeLine; ln++) {
		if (ln === lineNumber) continue;
		if (structure.startsInMultiline[ln] === 1) continue;
		for (const item of extractQuotedStringsFromText(stripTomlLineComment(doc.line(ln).text))) {
			existingItems.add(item);
		}
	}

	return { keyPath: match[1].trim(), existingItems };
}

function buildTableHeaderCompletions(
	doc: Text,
	currentLineNumber: number,
	lineFrom: number,
	beforeCursor: string,
): CompletionResult | null {
	const headerMatch = beforeCursor.match(/^(\s*)\[([A-Za-z0-9_.-]*)$/);
	if (!headerMatch) return null;

	const leadingSpaces = headerMatch[1]?.length ?? 0;
	const prefix = headerMatch[2] ?? "";
	const from = lineFrom + leadingSpaces;

	const structure = getTomlDocStructure(doc);
	const existingHeaders = new Set<string>();
	for (const [ln, name] of structure.tableHeaders.entries()) {
		if (ln !== currentLineNumber) {
			existingHeaders.add(name);
		}
	}

	// Sub-section completion inside `[profiles.<name>.`
	const profileSubMatch = prefix.match(/^profiles\.([a-z0-9][a-z0-9_-]*)\.(.*)$/i);
	if (profileSubMatch?.[1]) {
		const profileName = profileSubMatch[1];
		const options: Completion[] = [];
		for (const sec of OUTPUT_CONFIG_SCHEMA) {
			const fullName = `profiles.${profileName}.${sec.section}`;
			if (existingHeaders.has(fullName)) continue;
			options.push({
				label: `[${fullName}]`,
				detail: sec.description,
				type: "keyword",
				section: `Profile "${profileName}" overrides`,
				apply: applyTableHeader(fullName),
			});
		}
		if (options.length === 0) return null;
		return {
			from,
			options,
			validFor: /^\[profiles\.[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]*$/,
		};
	}

	const options: Completion[] = [];

	for (const sec of OUTPUT_CONFIG_SCHEMA) {
		if (existingHeaders.has(sec.section)) continue;
		options.push({
			label: `[${sec.section}]`,
			detail: sec.description,
			type: "keyword",
			section: "Sections",
			boost: 10,
			apply: applyTableHeader(sec.section),
		});
	}

	for (const profileName of BUILT_IN_PROFILE_NAMES) {
		if (profileName === "default") continue;
		const fullName = `profiles.${profileName}`;
		if (existingHeaders.has(fullName)) continue;
		const profile = BUILT_IN_PROFILES[profileName];
		options.push({
			label: `[${fullName}]`,
			detail: profile.description ?? `Overrides for the ${profileName} build profile`,
			type: "type",
			section: "Profiles",
			boost: 5,
			apply: applyTableHeader(fullName),
		});
	}

	if (options.length === 0) return null;

	return {
		from,
		options,
		// Re-query once the user types a second dot (e.g. `[profiles.review.`)
		validFor: /^\[[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*)?$/,
	};
}

function buildValueOptionsForField(
	field: ConfigFieldSchema,
	index: CompletionProjectIndex,
	doc: Text,
	inQuote: '"' | "'" | null,
	inArray: boolean,
	existingArrayItems: Set<string>,
	currentProfileName?: string,
): Completion[] {
	const makeStringOption = (
		rawVal: string,
		meta: { detail?: string; info?: string; type?: string; boost?: number },
	): Completion => {
		if (field.type === "string[]" && !inArray && !inQuote) {
			const arrayLiteral = `[${JSON.stringify(rawVal)}]`;
			return {
				label: arrayLiteral,
				detail: meta.detail,
				info: meta.info,
				type: meta.type ?? "text",
				boost: meta.boost,
				apply: arrayLiteral,
			};
		}
		return {
			label: inQuote ? rawVal : JSON.stringify(rawVal),
			detail: meta.detail,
			info: meta.info,
			type: meta.type ?? "constant",
			boost: meta.boost,
			apply: applyQuotedStringValue(rawVal, inQuote),
		};
	};

	// 1. Boolean fields
	if (field.type === "boolean") {
		if (inQuote) return [];
		const def = field.defaultValue;
		return [
			{
				label: "true",
				detail: def === true ? "boolean (default)" : "boolean",
				type: "constant",
				boost: def === true ? 2 : 1,
			},
			{
				label: "false",
				detail: def === false ? "boolean (default)" : "boolean",
				type: "constant",
				boost: def === false ? 2 : 1,
			},
		];
	}

	// 2. Project `.bib` files (`[bibliography].files`)
	if (field.completionHint === "bib-file") {
		const bibFiles = index.files.filter(
			(f) => f.kind === "bib" || f.path.toLowerCase().endsWith(".bib"),
		);
		const options: Completion[] = [];
		for (const file of bibFiles) {
			if (inArray && existingArrayItems.has(file.path)) continue;
			options.push(
				makeStringOption(file.path, {
					detail: "BibTeX file",
					info: `Project bibliography file: ${file.path}`,
					type: "text",
					boost: 10,
				}),
			);
		}
		return options;
	}

	// 3. Target submission venue IDs (`[preflight].venue`)
	if (field.completionHint === "venue") {
		return VENUE_IDS.map((venueId) => {
			const profile = VENUE_BY_ID.get(venueId);
			return makeStringOption(venueId, {
				detail: profile ? profile.label : "Auto-detect from template/project name",
				info: profile?.note,
				type: "enum",
				boost: venueId === field.defaultValue ? 5 : 1,
			});
		});
	}

	// 4. Allowlisted local TeX flags (`[build].tex_flags`)
	if (field.completionHint === "tex-flag") {
		return ALLOWED_TEX_FLAGS.filter((flag) => !(inArray && existingArrayItems.has(flag))).map(
			(flag) =>
				makeStringOption(flag, {
					detail: "Allowlisted TeX CLI flag",
					type: "constant",
				}),
		);
	}

	// 5. Profile inheritance (`[profiles.<name>].extends`)
	if (field.completionHint === "profile") {
		const customProfiles = collectDeclaredCustomProfiles(doc);
		const candidates = [
			...BUILT_IN_PROFILE_NAMES.filter((p) => p !== "default"),
			...customProfiles,
		].filter((p) => p !== currentProfileName);

		return candidates.map((profileName) => {
			const builtIn = BUILT_IN_PROFILES[profileName as keyof typeof BUILT_IN_PROFILES];
			return makeStringOption(profileName, {
				detail: builtIn?.description ?? "Custom profile in opentex.toml",
				type: "type",
			});
		});
	}

	// 6. Schema enum values (both strict `type === "enum"` and suggested enums like `document.class`, `document.language`, `floats.placement`)
	if (field.enumValues && field.enumValues.length > 0) {
		const options: Completion[] = [];
		for (const val of field.enumValues) {
			if (typeof val === "number") {
				if (inQuote) continue;
				const isDef = val === field.defaultValue;
				options.push({
					label: String(val),
					detail: isDef ? `${field.type} (default)` : field.type,
					info: field.latexEquivalent ? `LaTeX: ${field.latexEquivalent}` : undefined,
					type: "constant",
					boost: isDef ? 4 : 1,
				});
			} else {
				const isDef = val === field.defaultValue;
				options.push(
					makeStringOption(val, {
						detail: isDef ? `${field.type} (default)` : field.type,
						info: field.latexEquivalent ? `LaTeX: ${field.latexEquivalent}` : undefined,
						type: "enum",
						boost: isDef ? 4 : 1,
					}),
				);
			}
		}
		return options;
	}

	// 7. Color presets (`link_color`, `cite_color`, `url_color`)
	if (field.type === "color") {
		return COLOR_PRESETS.map((preset) =>
			makeStringOption(preset.value, {
				detail: preset.detail,
				type: "constant",
				boost: preset.value === field.defaultValue ? 4 : 1,
			}),
		);
	}

	// 8. Common length presets (`margin_*`, `column_gap`, `figure_max_width`, etc.)
	if (field.type === "length") {
		return getLengthPresets(field.tomlKey).map((len) =>
			makeStringOption(len, {
				detail: len === field.defaultValue ? "length (default)" : "CSS/TeX length",
				type: "constant",
				boost: len === field.defaultValue ? 4 : 1,
			}),
		);
	}

	// 9. Natbib options (`[bibliography].natbib_options`)
	if (field.path === "bibliography.natbib_options") {
		return NATBIB_OPTIONS.filter((opt) => !(inArray && existingArrayItems.has(opt))).map((opt) =>
			makeStringOption(opt, {
				detail: "natbib package option",
				type: "constant",
			}),
		);
	}

	// 10. Graphics search directories (`[floats].graphics_paths`)
	if (field.path === "floats.graphics_paths") {
		const dirs = new Set<string>();
		for (const file of index.files) {
			if (file.kind === "asset") {
				const slash = file.path.lastIndexOf("/");
				if (slash > 0) {
					dirs.add(`${file.path.slice(0, slash + 1)}`);
				}
			}
		}
		if (dirs.size === 0) dirs.add("figures/");
		return [...dirs]
			.filter((dir) => !(inArray && existingArrayItems.has(dir)))
			.map((dir) =>
				makeStringOption(dir, {
					detail: "Asset directory",
					type: "text",
				}),
			);
	}

	return [];
}

/**
 * Schema-driven CodeMirror 6 completion source for `opentex.toml`:
 * 1. `[` table header completions (all `OUTPUT_CONFIG_SCHEMA` sections + built-in profiles + profile sub-sections).
 * 2. Active-section key completions (skipping keys already defined in that section, with type, default & LaTeX equivalent).
 * 3. Value completions (`key = ` and array elements) for enums, booleans, `.bib` files, venues, colors, lengths, and flags.
 */
export function createTomlCompletionSource(getIndex: () => CompletionProjectIndex) {
	return (context: CompletionContext): CompletionResult | null => {
		const doc = context.state.doc;
		const line = doc.lineAt(context.pos);
		const offsetInLine = context.pos - line.from;
		const beforeCursor = line.text.slice(0, offsetInLine);
		const afterCursor = line.text.slice(offsetInLine);

		const structure = getTomlDocStructure(doc);
		const startsInMultiline = structure.startsInMultiline[line.number] === 1;
		const lineState = analyzeLineBeforeCursor(beforeCursor, startsInMultiline);
		if (lineState.blocked) return null;

		const active = getActiveSection(doc, line.number);

		// 1. Table header completion at start of line: `[...`
		if (
			lineState.equalsOffset === -1 &&
			lineState.inQuote === null &&
			/^\s*\[/.test(beforeCursor)
		) {
			// Do not mistake an array continuation line inside a multiline array for a table header
			const inMultilineArray =
				findEnclosingMultilineArrayKey(
					doc,
					line.number,
					active.headerLine,
					active.sectionEndLine,
				) !== null;
			if (!inMultilineArray) {
				return buildTableHeaderCompletions(doc, line.number, line.from, beforeCursor);
			}
		}

		// 2. Value completion on the right side of `=` (single-line scalar or inline array)
		if (lineState.equalsOffset !== -1) {
			const rawKeyPath = beforeCursor.slice(0, lineState.equalsOffset).trim();
			const { field, profileName } = resolveFieldForAssignment(active.section, rawKeyPath);
			if (!field) return null;

			const afterEq = beforeCursor.slice(lineState.equalsOffset + 1);
			const inArray = lineState.openArrayOffset > lineState.equalsOffset;
			const fullRightSide = stripTomlLineComment(line.text.slice(lineState.equalsOffset + 1));
			const cursorOffsetInRight = offsetInLine - (lineState.equalsOffset + 1);
			const existingArrayItems = inArray
				? extractQuotedStringsFromText(fullRightSide, cursorOffsetInRight)
				: new Set<string>();

			let from: number;
			let validFor: RegExp;
			if (lineState.inQuote !== null) {
				from = line.from + lineState.quoteStartOffset + 1;
				validFor = lineState.inQuote === '"' ? /^[^"\n]*$/ : /^[^'\n]*$/;
			} else if (inArray) {
				const segmentAfterArrayStart = beforeCursor.slice(lineState.openArrayOffset + 1);
				const lastComma = segmentAfterArrayStart.lastIndexOf(",");
				const itemSlice =
					lastComma >= 0 ? segmentAfterArrayStart.slice(lastComma + 1) : segmentAfterArrayStart;
				const leadingWs = itemSlice.length - itemSlice.trimStart().length;
				const tokenStartOffset =
					lineState.openArrayOffset + 1 + (lastComma >= 0 ? lastComma + 1 : 0) + leadingWs;
				from = line.from + tokenStartOffset;
				validFor = /^[A-Za-z0-9_./#%-]*$/;
			} else {
				const leadingWs = afterEq.length - afterEq.trimStart().length;
				from = line.from + lineState.equalsOffset + 1 + leadingWs;
				validFor = /^[A-Za-z0-9_./#%-]*$/;
			}

			const options = buildValueOptionsForField(
				field,
				getIndex(),
				doc,
				lineState.inQuote,
				inArray,
				existingArrayItems,
				profileName,
			);
			if (options.length === 0) return null;

			return { from, options, validFor };
		}

		// 3. Value completion inside a multiline array continuation line (`files = [\n  "ref|`)
		const multilineArray = findEnclosingMultilineArrayKey(
			doc,
			line.number,
			active.headerLine,
			active.sectionEndLine,
		);
		if (multilineArray) {
			const { field, profileName } = resolveFieldForAssignment(
				active.section,
				multilineArray.keyPath,
			);
			if (!field) return null;

			// Also collect items already on the current line outside the active cursor token
			const existingItems = new Set(multilineArray.existingItems);
			for (const item of extractQuotedStringsFromText(
				stripTomlLineComment(line.text),
				offsetInLine,
			)) {
				existingItems.add(item);
			}

			let from: number;
			let validFor: RegExp;
			if (lineState.inQuote !== null) {
				from = line.from + lineState.quoteStartOffset + 1;
				validFor = lineState.inQuote === '"' ? /^[^"\n]*$/ : /^[^'\n]*$/;
			} else {
				const lastComma = beforeCursor.lastIndexOf(",");
				const slice = lastComma >= 0 ? beforeCursor.slice(lastComma + 1) : beforeCursor;
				const leadingWs = slice.length - slice.trimStart().length;
				from = line.from + (lastComma >= 0 ? lastComma + 1 : 0) + leadingWs;
				validFor = /^[A-Za-z0-9_./#%-]*$/;
			}

			const options = buildValueOptionsForField(
				field,
				getIndex(),
				doc,
				lineState.inQuote,
				true,
				existingItems,
				profileName,
			);
			if (options.length === 0) return null;

			return { from, options, validFor };
		}

		// 4. Key completion inside active `[section]`
		if (active.section === null || lineState.inQuote !== null) return null;

		const keyPrefixMatch = beforeCursor.match(/^(\s*)([A-Za-z0-9_-]*)$/);
		if (!keyPrefixMatch) return null;

		const prefix = keyPrefixMatch[2] ?? "";
		if (prefix.length === 0 && !context.explicit) return null;

		const { fields } = resolveSectionFields(active.section);
		if (fields.length === 0) return null;

		const presentKeys = collectPresentKeysInSection(
			doc,
			active.headerLine,
			active.sectionEndLine,
			line.number,
		);
		const alreadyHasEquals = /^\s*=/.test(afterCursor);
		const from = context.pos - prefix.length;

		const options: Completion[] = [];
		for (const field of fields) {
			if (presentKeys.has(field.tomlKey)) continue;
			options.push({
				label: field.tomlKey,
				detail: formatFieldDetail(field),
				info: formatFieldInfo(field),
				type: "property",
				apply: alreadyHasEquals ? field.tomlKey : `${field.tomlKey} = `,
			});
		}

		if (options.length === 0) return null;

		return {
			from,
			options,
			validFor: /^[A-Za-z0-9_-]*$/,
		};
	};
}
