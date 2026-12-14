import { stripLineComment } from "./preprocess.js";
import type { Diagnostic, ProjectFile } from "./types.js";

interface EnvFrame {
	name: string;
	line: number;
	column: number;
}

/**
 * Replaces `\verb<c>...<c>` and `\verb*<c>...<c>` spans with spaces of equal length
 * in guaranteed linear time, avoiding quadratic regex backtracking on unclosed delimiters.
 */
function stripVerbSpans(line: string): string {
	let idx = line.indexOf("\\verb");
	if (idx === -1) return line;

	const parts: string[] = [];
	let cursor = 0;
	const missingDelims = new Set<string>();
	let failedLookups = 0;
	let lastPosByChar: Map<string, number> | null = null;

	while (idx !== -1) {
		let j = idx + 5;
		const hasStar = line[j] === "*";
		if (hasStar) j++;
		if (j >= line.length) break;

		const delim = line[j]!;
		if (!hasStar && /[A-Za-z]/.test(delim)) {
			idx = line.indexOf("\\verb", j);
			continue;
		}
		if (missingDelims.has(delim)) {
			idx = line.indexOf("\\verb", j + 1);
			continue;
		}
		if (lastPosByChar !== null && (lastPosByChar.get(delim) ?? -1) <= j) {
			idx = line.indexOf("\\verb", j + 1);
			continue;
		}

		const closeIdx = line.indexOf(delim, j + 1);
		if (closeIdx === -1) {
			missingDelims.add(delim);
			failedLookups++;
			if (failedLookups >= 32 && lastPosByChar === null && line.length > 2048) {
				lastPosByChar = new Map<string, number>();
				for (let k = line.length - 1; k > j; k--) {
					const ch = line[k]!;
					if (!lastPosByChar.has(ch)) {
						lastPosByChar.set(ch, k);
					}
				}
			}
			idx = line.indexOf("\\verb", j + 1);
			continue;
		}

		if (idx > cursor) parts.push(line.slice(cursor, idx));
		parts.push(" ".repeat(closeIdx + 1 - idx));
		cursor = closeIdx + 1;
		idx = line.indexOf("\\verb", cursor);
	}

	if (cursor === 0) return line;
	if (cursor < line.length) parts.push(line.slice(cursor));
	return parts.join("");
}

/**
 * Fast static analyzer for a single `.tex` file.
 * Detects unmatched `\begin`/`\end` environments, unbalanced braces, and
 * unclosed inline math delimiters with accurate line and column coordinates.
 */
export function lintTexFile(file: ProjectFile): Diagnostic[] {
	if (file.kind !== "tex") return [];
	const diagnostics: Diagnostic[] = [];
	let seq = 0;

	const push = (
		severity: Diagnostic["severity"],
		code: string,
		line: number,
		column: number,
		message: string,
		hint?: string,
	) => {
		diagnostics.push({
			id: `lint-${file.path}-${++seq}`,
			severity,
			code,
			file: file.path,
			line,
			column,
			message,
			hint,
		});
	};

	const lines = file.content.split(/\r?\n/);
	const envStack: EnvFrame[] = [];
	let inVerbatim = false;
	let verbatimEnv = "";

	for (let idx = 0; idx < lines.length; idx++) {
		const lineNum = idx + 1;
		const raw = lines[idx] ?? "";

		if (inVerbatim) {
			const endVerb = raw.match(new RegExp(`\\\\end\\{${verbatimEnv}\\}`));
			if (endVerb) {
				inVerbatim = false;
				if (envStack.length > 0 && envStack[envStack.length - 1]!.name === verbatimEnv) {
					envStack.pop();
				}
			}
			continue;
		}

		const line = stripLineComment(raw);

		// Strip \verb|...| spans so arbitrary characters inside don't trigger brace/math warnings
		const cleanedLine = stripVerbSpans(line);

		// Check \begin{env} and \end{env}
		const envRegex = /\\(begin|end)\{([^}]+)\}/g;
		for (const m of cleanedLine.matchAll(envRegex)) {
			const kind = m[1]!;
			const envName = m[2]!.trim();
			const col = (m.index ?? 0) + 1;

			if (kind === "begin") {
				envStack.push({ name: envName, line: lineNum, column: col });
				if (envName === "verbatim" || envName === "lstlisting") {
					inVerbatim = true;
					verbatimEnv = envName;
					break;
				}
			} else {
				if (envStack.length === 0) {
					push(
						"error",
						"E_UNMATCHED_END",
						lineNum,
						col,
						`Unexpected \\end{${envName}} with no matching \\begin{${envName}}.`,
						`Remove \\end{${envName}} or add a matching \\begin{${envName}}.`,
					);
				} else {
					const top = envStack[envStack.length - 1]!;
					if (top.name === envName) {
						envStack.pop();
					} else {
						// Check if envName exists deeper on the stack
						const deeperIdx = envStack.findLastIndex((f) => f.name === envName);
						if (deeperIdx !== -1) {
							while (envStack.length - 1 > deeperIdx) {
								const unclosed = envStack.pop()!;
								push(
									"error",
									"E_UNCLOSED_ENV",
									unclosed.line,
									unclosed.column,
									`Environment \\begin{${unclosed.name}} was not closed before \\end{${envName}} on line ${lineNum}.`,
									`Add \\end{${unclosed.name}} before line ${lineNum}.`,
								);
							}
							envStack.pop();
						} else {
							push(
								"error",
								"E_MISMATCHED_END",
								lineNum,
								col,
								`Mismatched \\end{${envName}}: expected \\end{${top.name}} (opened on line ${top.line}).`,
								`Change to \\end{${top.name}} or close the inner environment first.`,
							);
						}
					}
				}
			}
		}

		if (inVerbatim) continue;

		// Check inline math $ balance on single lines (excluding $$)
		let singleDollarCount = 0;
		let lastDollarCol = 1;
		for (let c = 0; c < cleanedLine.length; c++) {
			const ch = cleanedLine[c];
			if (ch === "\\") {
				c++;
				continue;
			}
			if (ch === "$") {
				if (cleanedLine[c + 1] === "$") {
					c++; // skip $$
					continue;
				}
				singleDollarCount++;
				lastDollarCol = c + 1;
			}
		}
		if (singleDollarCount % 2 === 1) {
			push(
				"warning",
				"W_UNCLOSED_MATH",
				lineNum,
				lastDollarCol,
				"Unmatched inline math delimiter `$` on this line.",
				"Close inline math with a matching `$` or escape a literal dollar sign with `\\$`.",
			);
		}
	}

	// Report remaining unclosed environments
	for (const frame of envStack) {
		if (frame.name === "document") continue; // already checked by preprocessor
		push(
			"error",
			"E_UNCLOSED_ENV",
			frame.line,
			frame.column,
			`Unclosed environment \\begin{${frame.name}}.`,
			`Add \\end{${frame.name}}.`,
		);
	}

	// Whole-file brace balance check (skipping verbatim & comments)
	let braceDepth = 0;
	let lastOpenLine = 1;
	let lastOpenCol = 1;
	let skipVerb = false;
	let skipVerbName = "";

	for (let idx = 0; idx < lines.length; idx++) {
		const lineNum = idx + 1;
		const raw = lines[idx] ?? "";
		if (skipVerb) {
			if (new RegExp(`\\\\end\\{${skipVerbName}\\}`).test(raw)) {
				skipVerb = false;
			}
			continue;
		}
		const line = stripVerbSpans(stripLineComment(raw));
		const beginVerb = line.match(/\\begin\{(verbatim|lstlisting)\}/);
		if (beginVerb) {
			skipVerb = true;
			skipVerbName = beginVerb[1]!;
			continue;
		}

		for (let c = 0; c < line.length; c++) {
			const ch = line[c];
			if (ch === "\\") {
				c++;
				continue;
			}
			if (ch === "{") {
				if (braceDepth === 0) {
					lastOpenLine = lineNum;
					lastOpenCol = c + 1;
				}
				braceDepth++;
			} else if (ch === "}") {
				braceDepth--;
				if (braceDepth < 0) {
					push(
						"error",
						"E_EXTRA_CLOSE_BRACE",
						lineNum,
						c + 1,
						"Unexpected closing brace `}` with no matching `{`.",
						"Remove the extra `}` or escape it as `\\}`.",
					);
					braceDepth = 0;
				}
			}
		}
	}

	if (braceDepth > 0) {
		push(
			"error",
			"E_UNCLOSED_BRACE",
			lastOpenLine,
			lastOpenCol,
			`Unclosed group brace \`{\` (${braceDepth} unclosed at end of file).`,
			"Add the missing closing `}`.",
		);
	}

	return diagnostics;
}
