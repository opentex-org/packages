import { findProjectConfigFile, parseInlinePreambleConfig } from "@opentex/config";
import {
	type Diagnostic,
	type DocumentClassKind,
	type DocumentFontFamily,
	type DocumentMetadata,
	type Project,
	type ProjectFile,
	type TheoremDef,
	normalizePath,
} from "./types.js";

export interface SourceLine {
	file: string;
	line: number;
	text: string;
}

export interface PreprocessedDocument {
	metadata: DocumentMetadata;
	bodyLines: SourceLine[];
	preambleLines: SourceLine[];
	diagnostics: Diagnostic[];
	includedFiles: string[];
}

const MAX_INPUT_EXPANSIONS = 64;
const MAX_INPUT_DEPTH = 16;
const MAX_EXPANDED_CHARS = 2 * 1024 * 1024;
const MAX_EXPANDED_LINES = 100_000;
const MAX_MACRO_BODY_CHARS = 4_096;
const MAX_PREAMBLE_MACROS = 256;
const FORBIDDEN_MAP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function createTheoremMap(seed?: Record<string, TheoremDef>): Record<string, TheoremDef> {
	const map = Object.create(null) as Record<string, TheoremDef>;
	if (seed) {
		for (const [k, v] of Object.entries(seed)) {
			if (!FORBIDDEN_MAP_KEYS.has(k)) {
				map[k] = v;
			}
		}
	}
	return map;
}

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

const FONT_PACKAGE_MAP: Record<string, DocumentFontFamily> = {
	stix: "stix",
	stix2: "stix",
	newtxtext: "stix",
	mathptmx: "stix",
	times: "stix",
	palatino: "source-serif",
	mathpazo: "source-serif",
	libertine: "source-serif",
	ebgaramond: "source-serif",
	sourceserifpro: "source-serif",
	charter: "source-serif",
	bookman: "source-serif",
	plex: "ibm-plex-sans",
	helvet: "ibm-plex-sans",
	inter: "ibm-plex-sans",
	sfdefault: "ibm-plex-sans",
	fira: "ibm-plex-sans",
	lmodern: "computer-modern",
	cmbright: "computer-modern",
};

/**
 * Resolves a TeX path argument (e.g. `sections/intro` -> `sections/intro.tex`)
 * against the project's virtual file system.
 */
export function resolveProjectFile(
	project: Project,
	requestedPath: string,
	defaultExtension: string,
	searchDirs?: ReadonlyArray<string>,
): ProjectFile | undefined {
	const cleaned = normalizePath(requestedPath);
	const tryResolve = (candidate: string): ProjectFile | undefined => {
		const exact = project.files.find((f) => normalizePath(f.path) === candidate);
		if (exact) return exact;
		if (defaultExtension && !candidate.endsWith(defaultExtension)) {
			const withExt = `${candidate}${defaultExtension}`;
			return project.files.find((f) => normalizePath(f.path) === withExt);
		}
		return undefined;
	};

	const direct = tryResolve(cleaned);
	if (direct) return direct;

	if (searchDirs && searchDirs.length > 0) {
		for (const rawDir of searchDirs) {
			const dir = normalizePath(rawDir).replace(/\/+$/, "");
			if (!dir) continue;
			const found = tryResolve(normalizePath(`${dir}/${cleaned}`));
			if (found) return found;
		}
	}
	return undefined;
}

/**
 * Strips unescaped `%` comments from a single LaTeX line while preserving `\%`.
 */
export function stripLineComment(line: string): string {
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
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
}

function classifyDocumentClass(rawClass: string): DocumentClassKind {
	const lower = rawClass.toLowerCase();
	if (lower === "beamer") return "beamer";
	if (lower === "letter") return "letter";
	if (lower === "report") return "report";
	if (lower === "book") return "book";
	if (lower.includes("cv") || lower.includes("resume")) return "cv";
	return "article";
}

/**
 * Expands `\input{...}` and `\include{...}` recursively with cycle detection,
 * splits preamble from document body, and extracts document metadata and macros.
 */
export function preprocessProject(project: Project): PreprocessedDocument {
	const diagnostics: Diagnostic[] = [];
	const includedFiles = new Set<string>();
	let diagCounter = 0;

	const pushDiag = (
		severity: Diagnostic["severity"],
		code: string,
		file: string,
		line: number,
		message: string,
		hint?: string,
	) => {
		diagnostics.push({
			id: `pre-${++diagCounter}`,
			severity,
			code,
			file,
			line,
			column: 1,
			message,
			hint,
		});
	};

	const rootFile =
		resolveProjectFile(project, project.rootFile, ".tex") ??
		project.files.find((f) => f.kind === "tex");

	const emptyMetadata: DocumentMetadata = {
		documentClass: "article",
		rawClass: "article",
		classOptions: [],
		title: "",
		subtitle: "",
		author: "",
		institute: "",
		date: "",
		packages: [],
		macros: Object.create(null) as Record<string, string>,
		theorems: createTheoremMap(DEFAULT_THEOREMS),
		bibliographyFiles: [],
	};

	if (!rootFile) {
		pushDiag(
			"error",
			"E_NO_ROOT",
			project.rootFile,
			1,
			`Root TeX file "${project.rootFile}" not found in project.`,
			"Create a .tex file or update the project root file.",
		);
		return {
			metadata: emptyMetadata,
			bodyLines: [],
			preambleLines: [],
			diagnostics,
			includedFiles: [],
		};
	}

	let totalInputExpansions = 0;
	let totalExpandedChars = 0;
	let totalExpandedLines = 0;
	let inputLimitWarned = false;

	const warnInputLimit = (file: string, line: number, reason: string) => {
		if (inputLimitWarned) return;
		inputLimitWarned = true;
		pushDiag(
			"warning",
			"W_INPUT_LIMIT",
			file,
			line,
			reason,
			"Reduce nested or repeated \\input / \\include directives or split oversized files.",
		);
	};

	const expandFile = (file: ProjectFile, stack: string[]): SourceLine[] => {
		includedFiles.add(file.path);
		const rawLines = file.content.split(/\r?\n/);
		const result: SourceLine[] = [];

		for (let idx = 0; idx < rawLines.length; idx++) {
			const lineNum = idx + 1;
			const rawLine = rawLines[idx] ?? "";

			if (
				totalExpandedLines >= MAX_EXPANDED_LINES ||
				totalExpandedChars + rawLine.length + 1 > MAX_EXPANDED_CHARS
			) {
				warnInputLimit(
					file.path,
					lineNum,
					`Expanded document exceeded size budget (${MAX_EXPANDED_CHARS} chars / ${MAX_EXPANDED_LINES} lines); remaining content truncated.`,
				);
				break;
			}

			const stripped = stripLineComment(rawLine);

			const includeMatch = stripped.match(/^\s*\\(input|include)\{([^}]+)\}\s*$/);
			if (includeMatch) {
				const cmd = includeMatch[1]!;
				const target = includeMatch[2]!.trim();
				const resolved = resolveProjectFile(project, target, ".tex");

				if (!resolved) {
					pushDiag(
						"error",
						"E_MISSING_INPUT",
						file.path,
						lineNum,
						`Cannot find included file "${target}" referenced by \\${cmd}{${target}}.`,
						`Create "${target.endsWith(".tex") ? target : `${target}.tex`}" in the project explorer.`,
					);
					continue;
				}

				if (stack.includes(resolved.path)) {
					pushDiag(
						"error",
						"E_CIRCULAR_INPUT",
						file.path,
						lineNum,
						`Circular file include detected: ${[...stack, resolved.path].join(" -> ")}.`,
						"Remove the cyclic \\input or \\include directive.",
					);
					continue;
				}

				if (totalInputExpansions >= MAX_INPUT_EXPANSIONS || stack.length >= MAX_INPUT_DEPTH) {
					warnInputLimit(
						file.path,
						lineNum,
						`Exceeded maximum \\input/\\include expansion budget (${MAX_INPUT_EXPANSIONS} total inclusions, depth ${MAX_INPUT_DEPTH}); skipping \\${cmd}{${target}}.`,
					);
					continue;
				}

				totalInputExpansions++;
				if (cmd === "include") {
					result.push({ file: file.path, line: lineNum, text: "\\clearpage" });
					totalExpandedLines++;
					totalExpandedChars += "\\clearpage".length + 1;
				}
				result.push(...expandFile(resolved, [...stack, resolved.path]));
				if (inputLimitWarned && totalExpandedChars >= MAX_EXPANDED_CHARS) {
					break;
				}
				continue;
			}

			result.push({ file: file.path, line: lineNum, text: rawLine });
			totalExpandedLines++;
			totalExpandedChars += rawLine.length + 1;
		}

		return result;
	};

	const expanded = expandFile(rootFile, [rootFile.path]);

	// Locate \begin{document} and \end{document}
	let beginIdx = -1;
	let endIdx = -1;
	for (let i = 0; i < expanded.length; i++) {
		const stripped = stripLineComment(expanded[i]!.text);
		if (beginIdx === -1 && /\\begin\{document\}/.test(stripped)) {
			beginIdx = i;
		} else if (beginIdx !== -1 && /\\end\{document\}/.test(stripped)) {
			endIdx = i;
			break;
		}
	}

	let preambleLines: SourceLine[];
	let bodyLines: SourceLine[];

	if (beginIdx === -1) {
		// Allow preamble-less documents cleanly when opentex.toml is present;
		// otherwise surface a gentle warning for standalone fragments.
		preambleLines = [];
		bodyLines = expanded;
		if (!findProjectConfigFile(project)) {
			pushDiag(
				"warning",
				"W_NO_BEGIN_DOC",
				rootFile.path,
				1,
				"Missing \\begin{document}; rendering entire file as document body.",
				"Wrap your text inside \\begin{document} ... \\end{document} so OpenTeX knows where the document starts.",
			);
		}
	} else {
		preambleLines = expanded.slice(0, beginIdx);
		const afterBegin = expanded[beginIdx]!.text.replace(/^[\s\S]*?\\begin\{document\}/, "");
		const sliceEnd = endIdx === -1 ? expanded.length : endIdx;
		bodyLines = [];
		if (afterBegin.trim().length > 0) {
			bodyLines.push({
				file: expanded[beginIdx]!.file,
				line: expanded[beginIdx]!.line,
				text: afterBegin,
			});
		}
		bodyLines.push(...expanded.slice(beginIdx + 1, sliceEnd));

		if (endIdx === -1) {
			pushDiag(
				"error",
				"E_UNCLOSED_DOCUMENT",
				expanded[beginIdx]!.file,
				expanded[beginIdx]!.line,
				"Unclosed \\begin{document}: missing matching \\end{document}.",
				"Add \\end{document} at the end of your main file.",
			);
		}
	}

	const metadata = parsePreamble(preambleLines, bodyLines, emptyMetadata, rootFile.path);

	return {
		metadata,
		bodyLines,
		preambleLines,
		diagnostics,
		includedFiles: Array.from(includedFiles),
	};
}

function extractBalancedBraceArg(source: string, startIdx: number): [string, number] | null {
	let i = startIdx;
	while (i < source.length && /\s/.test(source[i]!)) i++;
	if (source[i] !== "{") return null;
	i++;
	let depth = 1;
	const start = i;
	while (i < source.length && depth > 0) {
		const ch = source[i]!;
		if (ch === "\\" && i + 1 < source.length) {
			i += 2;
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}") depth--;
		i++;
	}
	if (depth !== 0) return null;
	return [source.slice(start, i - 1), i];
}

function extractOptionalBracketArg(source: string, startIdx: number): [string, number] | null {
	let i = startIdx;
	while (i < source.length && /\s/.test(source[i]!)) i++;
	if (source[i] !== "[") return null;
	i++;
	let depth = 1;
	const start = i;
	while (i < source.length && depth > 0) {
		const ch = source[i]!;
		if (ch === "\\" && i + 1 < source.length) {
			i += 2;
			continue;
		}
		if (ch === "[") depth++;
		else if (ch === "]") depth--;
		i++;
	}
	if (depth !== 0) return null;
	return [source.slice(start, i - 1), i];
}

function parsePreamble(
	preambleLines: SourceLine[],
	bodyLines: SourceLine[],
	base: DocumentMetadata,
	rootFilePath = "main.tex",
): DocumentMetadata {
	const metadata: DocumentMetadata = {
		...base,
		classOptions: [],
		packages: [],
		macros: Object.create(null) as Record<string, string>,
		macroSpecs: Object.create(null) as NonNullable<DocumentMetadata["macroSpecs"]>,
		theorems: createTheoremMap(DEFAULT_THEOREMS),
		bibliographyFiles: [],
	};

	const preambleText = preambleLines.map((l) => stripLineComment(l.text)).join("\n");
	const fullText = `${preambleText}\n${bodyLines.map((l) => stripLineComment(l.text)).join("\n")}`;

	// \documentclass[opts]{class}
	const docClassMatch = preambleText.match(/\\documentclass(?:\[([^\]]*)\])?\{([^}]+)\}/);
	if (docClassMatch) {
		metadata.rawClass = docClassMatch[2]!.trim();
		metadata.documentClass = classifyDocumentClass(metadata.rawClass);
		if (docClassMatch[1]) {
			metadata.classOptions = docClassMatch[1]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			for (const opt of metadata.classOptions) {
				const lower = opt.toLowerCase();
				if (lower === "10pt") metadata.detectedFontSize = 10;
				else if (lower === "11pt") metadata.detectedFontSize = 11;
				else if (lower === "12pt") metadata.detectedFontSize = 12;
			}
		}
	}

	// \usepackage[opts]{pkg1,pkg2}
	for (const match of preambleText.matchAll(/\\usepackage(?:\[([^\]]*)\])?\{([^}]+)\}/g)) {
		const optList = (match[1] ?? "")
			.split(",")
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean);
		const pkgs = match[2]!
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		metadata.packages.push(...pkgs);
		for (const pkg of pkgs) {
			const lowerPkg = pkg.toLowerCase();
			if (Object.hasOwn(FONT_PACKAGE_MAP, lowerPkg)) {
				metadata.detectedFont = FONT_PACKAGE_MAP[lowerPkg];
			}
		}
		if (optList.includes("sfdefault")) {
			metadata.detectedFont = "ibm-plex-sans";
		}
	}

	// Title / subtitle / author / institute / date
	const extractCmdValue = (text: string, cmd: string): string => {
		const regex = new RegExp(`\\\\${cmd}(?:\\[[^\\]]*\\])?\\s*(?=\\{)`);
		const m = regex.exec(text);
		if (!m) return "";
		const parsed = extractBalancedBraceArg(text, m.index + m[0].length);
		return parsed ? parsed[0].trim() : "";
	};

	metadata.title = extractCmdValue(fullText, "title");
	metadata.subtitle = extractCmdValue(fullText, "subtitle");
	metadata.author = extractCmdValue(fullText, "author");
	metadata.institute = extractCmdValue(fullText, "institute");
	metadata.date = extractCmdValue(fullText, "date");

	// \newcommand / \renewcommand -> pass to KaTeX macros
	const cmdRegex = /\\(?:re)?newcommand\*?\s*/g;
	for (const match of preambleText.matchAll(cmdRegex)) {
		let pos = (match.index ?? 0) + match[0].length;
		let macroName = "";
		const braceName = extractBalancedBraceArg(preambleText, pos);
		if (braceName) {
			macroName = braceName[0].trim();
			pos = braceName[1];
		} else {
			const bare = preambleText.slice(pos).match(/^(\\[A-Za-z]+)/);
			if (bare) {
				macroName = bare[1]!;
				pos += bare[0].length;
			}
		}
		if (!macroName.startsWith("\\")) continue;

		// Optional [argc] and optional [default]
		let parsedArgCount: number | undefined;
		let defaultArg: string | undefined;
		const opt1 = extractOptionalBracketArg(preambleText, pos);
		if (opt1) {
			const parsed = Number.parseInt(opt1[0].trim(), 10);
			if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 9) {
				parsedArgCount = parsed;
			}
			pos = opt1[1];
			const opt2 = extractOptionalBracketArg(preambleText, pos);
			if (opt2) {
				if (parsedArgCount !== undefined && parsedArgCount >= 1) {
					defaultArg = opt2[0];
				}
				pos = opt2[1];
			}
		}

		const body = extractBalancedBraceArg(preambleText, pos);
		if (body) {
			if (body[0].length > MAX_MACRO_BODY_CHARS) continue;
			if (
				!Object.hasOwn(metadata.macros, macroName) &&
				Object.keys(metadata.macros).length >= MAX_PREAMBLE_MACROS
			) {
				continue;
			}
			metadata.macros[macroName] = body[0];
			let inferredMaxArg = 0;
			for (const m of body[0].matchAll(/#([1-9])/g)) {
				const n = Number.parseInt(m[1]!, 10);
				if (n > inferredMaxArg) inferredMaxArg = n;
			}
			const argCount = parsedArgCount ?? inferredMaxArg;
			if (!metadata.macroSpecs) metadata.macroSpecs = {};
			metadata.macroSpecs[macroName] = {
				body: body[0],
				argCount,
				...(defaultArg !== undefined ? { defaultArg } : {}),
			};
		}
	}

	// \DeclareMathOperator{\argmin}{arg\,min}
	for (const match of preambleText.matchAll(
		/\\DeclareMathOperator(\*?)\s*\{(\\[A-Za-z]+)\}\s*\{([^}]+)\}/g,
	)) {
		const isStar = match[1] === "*";
		const name = match[2]!;
		const op = match[3]!;
		const expanded = isStar ? `\\operatorname*{${op}}` : `\\operatorname{${op}}`;
		metadata.macros[name] = expanded;
		if (!metadata.macroSpecs) metadata.macroSpecs = {};
		metadata.macroSpecs[name] = { body: expanded, argCount: 0 };
	}

	// \newtheorem{env}[counter]{Title}[parent]
	for (const match of preambleText.matchAll(
		/\\newtheorem(\*?)\{([^}]+)\}(?:\[[^\]]+\])?\{([^}]+)\}/g,
	)) {
		const numbered = match[1] !== "*";
		const env = match[2]!.trim();
		const title = match[3]!.trim();
		if (!env || FORBIDDEN_MAP_KEYS.has(env)) continue;
		metadata.theorems[env] = { env, title, numbered, userDeclared: true };
	}

	// \bibliography{refs} and \addbibresource{refs.bib}
	for (const match of fullText.matchAll(/\\(?:bibliography|addbibresource)\{([^}]+)\}/g)) {
		const files = match[1]!
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		for (const f of files) {
			if (!metadata.bibliographyFiles.includes(f)) {
				metadata.bibliographyFiles.push(f);
			}
		}
	}

	metadata.inlineConfig = parseInlinePreambleConfig([...preambleLines, ...bodyLines], rootFilePath);

	return metadata;
}
