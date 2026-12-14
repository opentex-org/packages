export {
	type CompletionProjectIndex,
	createLatexCompletionSource,
} from "./latex-completion.js";
export { bibtexLanguage, latexFoldService, latexLanguage } from "./latex-language.js";
export { createTomlCompletionSource } from "./toml-completion.js";
export {
	type MultilineStringDelim,
	type TomlDocStructure,
	getTomlDocStructure,
	parseTomlTableHeader,
	stripTomlLineComment,
	tomlFoldService,
	tomlLanguage,
} from "./toml-language.js";
export {
	type CreateTomlLinterOptions,
	type TomlLintOptions,
	configDiagnosticToCmRange,
	createTomlLinter,
	lintTomlDocument,
	refreshTomlLintEffect,
} from "./toml-lint.js";
export type {
	BibEntry,
	Diagnostic,
	DiagnosticSeverity,
	ExtensionSlashCommand,
	FileKind,
	LabelEntry,
	LabelKind,
	ProjectFile,
} from "./types.js";
