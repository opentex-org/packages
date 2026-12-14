import {
	type ConfigDiagnostic,
	type InlineOverrideConflict,
	parseProjectConfigToml,
} from "@opentex/config";
import { type Action, type Diagnostic as CmDiagnostic, linter } from "@codemirror/lint";
import { type Extension, StateEffect, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Diagnostic } from "./types.js";

/**
 * Dispatch this effect (optionally followed by `forceLinting(view)`) when
 * external worker diagnostics or inline-override conflicts change for an open TOML file.
 */
export const refreshTomlLintEffect = StateEffect.define<null>();

export interface TomlLintOptions {
	/**
	 * Optional inline-override conflicts from `ResolvedOutputConfig.conflicts`
	 * surfaced directly on the conflicting `opentex.toml` keys.
	 */
	conflicts?: ReadonlyArray<InlineOverrideConflict>;
	/**
	 * Optional external worker diagnostics (e.g. `I_CONFIG_OVERRIDE` or
	 * `W_CONFIG_TRUST_STRIPPED`) merged without duplicating local parse diagnostics.
	 */
	externalDiagnostics?: ReadonlyArray<Diagnostic>;
	/** Active file path for filtering `externalDiagnostics` (defaults to `"opentex.toml"`). */
	filePath?: string;
}

export interface CreateTomlLinterOptions {
	/** Debounce delay in milliseconds after edits (default 150ms). */
	delay?: number;
	/** Getter for latest inline-override conflicts. */
	getConflicts?: () => ReadonlyArray<InlineOverrideConflict> | undefined;
	/** Getter for latest worker diagnostics. */
	getExternalDiagnostics?: () => ReadonlyArray<Diagnostic> | undefined;
	/** Getter for the active TOML file path (defaults to `"opentex.toml"`). */
	getFilePath?: () => string;
}

const SUGGESTION_HINT_RE = /^Did you mean '([^']+)'\?$/;

/**
 * Converts a 1-based `{ line, column, endColumn }` diagnostic location into
 * clamped CodeMirror 6 document offsets `{ from, to }`.
 */
export function configDiagnosticToCmRange(
	doc: Text,
	loc: { line: number; column: number; endColumn?: number },
): { from: number; to: number } {
	if (doc.lines === 0) return { from: 0, to: 0 };

	const lineNum = Math.max(1, Math.min(doc.lines, loc.line || 1));
	const line = doc.line(lineNum);
	const startCol = Math.max(1, loc.column || 1);
	const rawFrom = line.from + (startCol - 1);
	const from = Math.max(line.from, Math.min(line.to, rawFrom));

	let to: number;
	if (typeof loc.endColumn === "number" && loc.endColumn > startCol) {
		const rawTo = line.from + (loc.endColumn - 1);
		to = Math.min(line.to, Math.max(from + 1, rawTo));
	} else {
		to = line.to;
	}

	if (from >= to && line.length > 0) {
		return { from: Math.max(line.from, line.to - 1), to: line.to };
	}
	return { from, to };
}

function buildQuickFixActions(diag: ConfigDiagnostic): Action[] | undefined {
	if (!diag.hint) return undefined;
	const match = diag.hint.match(SUGGESTION_HINT_RE);
	const suggestion = match?.[1];
	if (!suggestion) return undefined;

	if (diag.code === "W_CONFIG_UNKNOWN_KEY") {
		return [
			{
				name: `Use "${suggestion}"`,
				apply(view: EditorView, from: number, to: number) {
					const slice = view.state.sliceDoc(from, to);
					const eqIdx = slice.indexOf("=");
					const keySegment = eqIdx >= 0 ? slice.slice(0, eqIdx) : slice;
					const trimmedEnd = keySegment.trimEnd().length;
					if (trimmedEnd === 0) return;
					const dotIdx = keySegment.slice(0, trimmedEnd).lastIndexOf(".");
					const replaceFrom = from + (dotIdx >= 0 ? dotIdx + 1 : 0);
					const replaceTo = from + trimmedEnd;
					view.dispatch({
						changes: { from: replaceFrom, to: replaceTo, insert: suggestion },
					});
				},
			},
		];
	}

	if (diag.code === "W_CONFIG_UNKNOWN_SECTION") {
		return [
			{
				name: `Use ${suggestion}`,
				apply(view: EditorView, from: number, to: number) {
					view.dispatch({
						changes: { from, to, insert: suggestion },
					});
				},
			},
		];
	}

	if (diag.code === "E_CONFIG_ENUM") {
		return [
			{
				name: `Use "${suggestion}"`,
				apply(view: EditorView, from: number, to: number) {
					const slice = view.state.sliceDoc(from, to);
					const eqIdx = slice.indexOf("=");
					if (eqIdx === -1) return;
					const afterEq = slice.slice(eqIdx + 1);
					const leadingWs = afterEq.length - afterEq.trimStart().length;
					const valStart = from + eqIdx + 1 + leadingWs;
					const valText = afterEq.trim();
					const quote = valText.startsWith("'") ? "'" : '"';
					view.dispatch({
						changes: { from: valStart, to, insert: `${quote}${suggestion}${quote}` },
					});
				},
			},
		];
	}

	return undefined;
}

function formatDiagnosticMessage(message: string, hint?: string): string {
	return hint ? `${message} — ${hint}` : message;
}

/**
 * Pure TOML document linter producing CodeMirror 6 diagnostics from
 * `parseProjectConfigToml`, optional `InlineOverrideConflict` entries, and
 * optional external worker diagnostics.
 */
export function lintTomlDocument(doc: Text, options: TomlLintOptions = {}): CmDiagnostic[] {
	const raw = doc.toString();
	const parsed = parseProjectConfigToml(raw);
	const cmDiagnostics: CmDiagnostic[] = [];
	const seenKeys = new Set<string>();

	for (const diag of parsed.diagnostics) {
		const { from, to } = configDiagnosticToCmRange(doc, diag);
		const actions = buildQuickFixActions(diag);
		const dedupeKey = `${diag.code}:${diag.line}:${diag.column}`;
		seenKeys.add(dedupeKey);
		seenKeys.add(`${diag.code}:${diag.line}`);

		cmDiagnostics.push({
			from,
			to,
			severity: diag.severity,
			message: formatDiagnosticMessage(diag.message, diag.hint),
			source: diag.code,
			...(actions ? { actions } : {}),
		});
	}

	if (options.conflicts && options.conflicts.length > 0) {
		for (const conflict of options.conflicts) {
			const loc = parsed.locations[conflict.tomlPath] ?? parsed.locations[conflict.field];
			if (!loc) continue;
			const { from, to } = configDiagnosticToCmRange(doc, loc);
			const inlineRef = `${conflict.inlineFile}:${conflict.inlineLine}`;
			const message = conflict.overriddenByConfig
				? `Overrides inline ${conflict.inlineDirective} in ${inlineRef}.`
				: `Overridden by inline ${conflict.inlineDirective} in ${inlineRef} (document.preamble_mode = "respect-inline").`;
			const code = "I_CONFIG_INLINE_CONFLICT";
			const dedupeKey = `${code}:${loc.line}:${conflict.tomlPath}`;
			if (seenKeys.has(dedupeKey)) continue;
			seenKeys.add(dedupeKey);

			cmDiagnostics.push({
				from,
				to,
				severity: conflict.overriddenByConfig ? "info" : "warning",
				message,
				source: code,
			});
		}
	}

	if (options.externalDiagnostics && options.externalDiagnostics.length > 0) {
		const targetFile = options.filePath ?? "opentex.toml";
		for (const ext of options.externalDiagnostics) {
			if (ext.file !== targetFile) continue;
			if (
				seenKeys.has(`${ext.code}:${ext.line}:${ext.column}`) ||
				seenKeys.has(`${ext.code}:${ext.line}`)
			) {
				continue;
			}
			const { from, to } = configDiagnosticToCmRange(doc, ext);
			seenKeys.add(`${ext.code}:${ext.line}:${ext.column}`);
			cmDiagnostics.push({
				from,
				to,
				severity: ext.severity,
				message: formatDiagnosticMessage(ext.message, ext.hint),
				source: ext.code,
			});
		}
	}

	return cmDiagnostics;
}

/**
 * Creates a live CodeMirror 6 linter extension for `opentex.toml`.
 */
export function createTomlLinter(options: CreateTomlLinterOptions = {}): Extension {
	return linter(
		(view) =>
			lintTomlDocument(view.state.doc, {
				conflicts: options.getConflicts?.(),
				externalDiagnostics: options.getExternalDiagnostics?.(),
				filePath: options.getFilePath?.() ?? "opentex.toml",
			}),
		{
			delay: options.delay ?? 150,
			needsRefresh(update) {
				return update.transactions.some((tr) =>
					tr.effects.some((e) => e.is(refreshTomlLintEffect)),
				);
			},
		},
	);
}
