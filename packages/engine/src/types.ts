import type { BibEntry, CitationStyle } from "@opentex/bibtex";
import type { InlinePreambleConfig, ResolvedOutputConfig } from "@opentex/config";

export type { BibEntry, CitationStyle };

export type FileKind = "tex" | "bib" | "sty" | "asset" | "data" | "md" | "config" | "text";

export type TexFlavor = "pdflatex" | "xelatex" | "lualatex";

export type EngineId = "opentex-fast" | "remote-tex";

export type DocumentFontFamily = "computer-modern" | "stix" | "source-serif" | "ibm-plex-sans";

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface ExtensionLintRule {
	id: string;
	code: string;
	severity: DiagnosticSeverity;
	pattern: string;
	flags?: string;
	message: string;
	hint?: string;
	fileKinds?: Array<"tex" | "md">;
}

export interface ExtensionEnvRenderer {
	env: string;
	title: string;
	accent?: "neutral" | "info" | "warning" | "success" | "danger";
	numbered?: boolean;
	monospace?: boolean;
}

export interface CompileConfig {
	engineId: EngineId;
	texFlavor: TexFlavor;
	citationStyle: CitationStyle;
	paperSize: "a4" | "letter";
	draftMode: boolean;
	strictLint: boolean;
	remoteEndpoint: string;
	customMacros: Record<string, string>;
	documentFont?: "auto" | DocumentFontFamily;
	documentFontSize?: "auto" | 10 | 11 | 12;
	activeProfile?: string;
	extensionLintRules?: ExtensionLintRule[];
	extensionEnvironments?: ExtensionEnvRenderer[];
}

export interface ProjectFile {
	path: string;
	kind: FileKind;
	content: string;
	updatedAt?: number;
	binaryDataUrl?: string;
}

export interface Project {
	id?: string;
	name: string;
	templateId?: string;
	rootFile: string;
	activeFile?: string;
	files: ProjectFile[];
	createdAt?: number;
	updatedAt?: number;
	compileConfig?: Partial<CompileConfig>;
	activeProfile?: string;
}

export interface Diagnostic {
	id: string;
	severity: DiagnosticSeverity;
	code: string;
	file: string;
	line: number;
	column: number;
	endColumn?: number;
	message: string;
	hint?: string;
}

export interface OutlineItem {
	id: string;
	title: string;
	level: number;
	number: string;
	file: string;
	line: number;
}

export type LabelKind = "section" | "equation" | "figure" | "table" | "theorem" | "item";

export interface LabelEntry {
	key: string;
	kind: LabelKind;
	number: string;
	title?: string;
	file: string;
	line: number;
}

export type DocumentClassKind = "article" | "report" | "book" | "beamer" | "letter" | "cv";

export interface TheoremDef {
	env: string;
	title: string;
	numbered: boolean;
	userDeclared?: boolean;
}

export interface MacroSpec {
	body: string;
	argCount: number;
	defaultArg?: string;
}

export interface DocumentMetadata {
	documentClass: DocumentClassKind;
	rawClass: string;
	classOptions: string[];
	title: string;
	subtitle: string;
	author: string;
	institute: string;
	date: string;
	packages: string[];
	macros: Record<string, string>;
	macroSpecs?: Record<string, MacroSpec>;
	theorems: Record<string, TheoremDef>;
	bibliographyFiles: string[];
	detectedFont?: DocumentFontFamily;
	detectedFontSize?: 10 | 11 | 12;
	inlineConfig?: InlinePreambleConfig;
}

export interface CompileStageTimings {
	preprocessMs: number;
	lintMs: number;
	renderMs: number;
}

export interface CompileStats {
	durationMs: number;
	wordCount: number;
	pageEstimate: number;
	equationCount: number;
	citationCount: number;
	fileCount: number;
	cacheHits?: number;
	cacheMisses?: number;
	stageTimings?: CompileStageTimings;
}

export interface CompileResult {
	ok: boolean;
	html: string;
	metadata: DocumentMetadata;
	diagnostics: Diagnostic[];
	outline: OutlineItem[];
	labels: LabelEntry[];
	citations: BibEntry[];
	stats: CompileStats;
	logs: string[];
	outputConfig?: ResolvedOutputConfig;
	effectivePreamble?: string;
}

export function inferFileKind(path: string): FileKind {
	const lower = path.toLowerCase();
	if (lower.endsWith(".tex")) return "tex";
	if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".qmd")) return "md";
	if (lower.endsWith(".bib")) return "bib";
	if (lower.endsWith(".sty") || lower.endsWith(".cls")) return "sty";
	if (lower.endsWith(".toml")) return "config";
	if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "data";
	if (
		lower.endsWith(".png") ||
		lower.endsWith(".jpg") ||
		lower.endsWith(".jpeg") ||
		lower.endsWith(".svg") ||
		lower.endsWith(".webp") ||
		lower.endsWith(".gif")
	) {
		return "asset";
	}
	return "text";
}

function stripControlChars(input: string): string {
	let out = "";
	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) continue;
		out += input[i]!;
	}
	return out;
}

export function hasUnsafeArchivePathChars(raw: string): boolean {
	if (!raw) return true;
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	const unified = raw.replace(/\\/g, "/").trim();
	if (!unified) return true;
	if (/^\/+[A-Za-z]:/.test(unified) || /^[A-Za-z]:/.test(unified)) return true;
	if (unified.includes(":")) return true;
	return false;
}

export function isSafeRelativePath(path: string): boolean {
	if (!path) return false;
	for (let i = 0; i < path.length; i++) {
		const code = path.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return false;
	}
	if (path.startsWith("/") || path.includes("\\") || path.includes(":")) return false;
	if (/^[A-Za-z]:/.test(path)) return false;
	const parts = path.split("/");
	for (const part of parts) {
		if (!part || part === "." || part === "..") return false;
	}
	return true;
}

export function normalizePath(raw: string): string {
	let cleaned = stripControlChars(raw).replace(/\\/g, "/").trim();
	while (true) {
		const next = cleaned.replace(/^\/+/, "").replace(/^[A-Za-z]:/, "");
		if (next === cleaned) break;
		cleaned = next;
	}
	cleaned = cleaned.replace(/\/+/g, "/").trim();
	const parts = cleaned.split("/").filter((p) => p !== "" && p !== ".");
	const resolved: string[] = [];
	for (const rawPart of parts) {
		if (rawPart === "..") {
			resolved.pop();
			continue;
		}
		const part = rawPart.replace(/:/g, "").trim();
		if (!part || part === "." || part === "..") continue;
		resolved.push(part);
	}
	return resolved.join("/");
}
