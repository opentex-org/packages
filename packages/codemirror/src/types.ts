export type DiagnosticSeverity = "error" | "warning" | "info";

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

export type LabelKind = "section" | "equation" | "figure" | "table" | "theorem" | "item";

export interface LabelEntry {
	key: string;
	kind: LabelKind;
	number: string;
	title?: string;
	file: string;
	line: number;
}

export interface BibEntry {
	key: string;
	type: string;
	fields: Record<string, string>;
	file: string;
	line: number;
}

export type FileKind = "tex" | "bib" | "sty" | "asset" | "data" | "md" | "config" | "text";

export interface ProjectFile {
	path: string;
	kind: FileKind;
	content: string;
	updatedAt?: number;
	binaryDataUrl?: string;
}

export interface ExtensionSlashCommand {
	label: string;
	detail: string;
	snippet: string;
	section?: string;
	modes?: Array<"tex" | "md">;
}
