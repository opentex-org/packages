import { stripLineComment } from "./preprocess.js";
import type { Diagnostic, ExtensionLintRule, ProjectFile } from "./types.js";

const MAX_QUANTIFIER_BOUND = 32;
const VALID_SEVERITIES = new Set(["error", "warning", "info"]);
const MAX_PATTERN_LENGTH = 256;
const MAX_GROUP_DEPTH = 12;
const MAX_UNBOUNDED_WILDCARDS = 2;
const MAX_UNBOUNDED_REPEATERS_PER_BRANCH = 3;
const MAX_MATCHES_PER_RULE_PER_FILE = 40;

interface ParsedQuantifier {
	endIdx: number;
	repeats: boolean;
	unbounded: boolean;
	variable: boolean;
	nullable: boolean;
}

function parseQuantifierAt(pattern: string, idx: number): ParsedQuantifier | null {
	const ch = pattern[idx];
	if (ch === "+" || ch === "*") {
		let endIdx = idx + 1;
		if (pattern[endIdx] === "?") endIdx++;
		return { endIdx, repeats: true, unbounded: true, variable: true, nullable: ch === "*" };
	}
	if (ch === "?") {
		let endIdx = idx + 1;
		if (pattern[endIdx] === "?") endIdx++;
		return { endIdx, repeats: false, unbounded: false, variable: true, nullable: true };
	}
	if (ch === "{") {
		const m = pattern.slice(idx).match(/^\{(\d+)(?:,(\d*))?\}\??/);
		if (m) {
			const min = Number.parseInt(m[1]!, 10);
			const hasComma = m[0].includes(",");
			const maxStr = m[2];
			const unbounded = hasComma && (!maxStr || maxStr.length === 0);
			const max = unbounded ? Number.POSITIVE_INFINITY : maxStr ? Number.parseInt(maxStr, 10) : min;
			if (
				min > MAX_QUANTIFIER_BOUND ||
				(Number.isFinite(max) && max > MAX_QUANTIFIER_BOUND) ||
				max < min
			) {
				return { endIdx: -1, repeats: true, unbounded: true, variable: true, nullable: true };
			}
			const repeats = unbounded || max > 1 || min > 1;
			const variable = unbounded || max !== min;
			const nullable = min === 0;
			return { endIdx: idx + m[0].length, repeats, unbounded, variable, nullable };
		}
	}
	return null;
}

interface RegexGroupFrame {
	hasQuantifier: boolean;
	hasAlternation: boolean;
	branchUnbounded: number;
	maxBranchUnbounded: number;
	branchWildcards: number;
	maxBranchWildcards: number;
	prevAtomWasUnbounded: boolean;
}

function createGroupFrame(): RegexGroupFrame {
	return {
		hasQuantifier: false,
		hasAlternation: false,
		branchUnbounded: 0,
		maxBranchUnbounded: 0,
		branchWildcards: 0,
		maxBranchWildcards: 0,
		prevAtomWasUnbounded: false,
	};
}

/**
 * Rejects regex patterns with catastrophic-backtracking or unsafe constructs
 * (nested quantifiers, quantified alternations, chained overlapping repeaters,
 * backreferences, lookarounds, or excessive depth/length).
 */
export function isSafeRegexPattern(pattern: string): boolean {
	if (!pattern || pattern.length > MAX_PATTERN_LENGTH) return false;

	const frames: RegexGroupFrame[] = [createGroupFrame()];

	const markAncestorsQuantified = () => {
		for (const frame of frames) {
			frame.hasQuantifier = true;
		}
	};

	const markAncestorsAlternation = () => {
		for (const frame of frames) {
			frame.hasAlternation = true;
		}
	};

	const consumeAtomQuantifier = (atomEndIdx: number, isDot: boolean): number => {
		const top = frames[frames.length - 1]!;
		const quant = parseQuantifierAt(pattern, atomEndIdx + 1);
		if (!quant) {
			top.prevAtomWasUnbounded = false;
			return atomEndIdx;
		}
		if (quant.endIdx === -1) return -1;
		if (parseQuantifierAt(pattern, quant.endIdx) !== null) return -1;

		if (quant.unbounded) {
			if (top.prevAtomWasUnbounded) return -1;
			top.branchUnbounded++;
			if (top.branchUnbounded > MAX_UNBOUNDED_REPEATERS_PER_BRANCH) return -1;
			if (isDot) {
				top.branchWildcards++;
				if (top.branchWildcards > MAX_UNBOUNDED_WILDCARDS) return -1;
			}
			top.prevAtomWasUnbounded = true;
		} else if (!quant.nullable) {
			top.prevAtomWasUnbounded = false;
		}

		if (quant.repeats || quant.variable) {
			markAncestorsQuantified();
		}
		return quant.endIdx - 1;
	};

	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i]!;
		const top = frames[frames.length - 1]!;

		if (ch === "\\") {
			if (i + 1 >= pattern.length) return false;
			const next = pattern[i + 1]!;
			if ((next >= "1" && next <= "9") || next === "k") {
				return false;
			}
			if (next === "b" || next === "B") {
				if (parseQuantifierAt(pattern, i + 2) !== null) return false;
				top.prevAtomWasUnbounded = false;
				i++;
				continue;
			}
			const nextIdx = consumeAtomQuantifier(i + 1, false);
			if (nextIdx === -1) return false;
			i = nextIdx;
			continue;
		}

		if (ch === "[") {
			let j = i + 1;
			let closed = false;
			while (j < pattern.length) {
				if (pattern[j] === "\\") {
					if (j + 1 >= pattern.length) return false;
					j += 2;
					continue;
				}
				if (pattern[j] === "]") {
					closed = true;
					break;
				}
				j++;
			}
			if (!closed) return false;
			const nextIdx = consumeAtomQuantifier(j, false);
			if (nextIdx === -1) return false;
			i = nextIdx;
			continue;
		}

		if (ch === "(") {
			if (frames.length > MAX_GROUP_DEPTH) return false;
			if (pattern[i + 1] === "?") {
				if (
					pattern.startsWith("(?=", i) ||
					pattern.startsWith("(?!", i) ||
					pattern.startsWith("(?<=", i) ||
					pattern.startsWith("(?<!", i)
				) {
					return false;
				}
				if (pattern.startsWith("(?:", i)) {
					i += 2;
				} else {
					const namedMatch = pattern.slice(i).match(/^\(\?<[A-Za-z_$][A-Za-z0-9_$]*>/);
					if (!namedMatch) return false;
					i += namedMatch[0].length - 1;
				}
			}
			frames.push(createGroupFrame());
			continue;
		}

		if (ch === "|") {
			top.hasAlternation = true;
			top.maxBranchUnbounded = Math.max(top.maxBranchUnbounded, top.branchUnbounded);
			top.maxBranchWildcards = Math.max(top.maxBranchWildcards, top.branchWildcards);
			top.branchUnbounded = 0;
			top.branchWildcards = 0;
			top.prevAtomWasUnbounded = false;
			continue;
		}

		if (ch === ")") {
			if (frames.length <= 1) return false;
			const closed = frames.pop()!;
			const parent = frames[frames.length - 1]!;
			const groupMaxUnbounded = Math.max(closed.maxBranchUnbounded, closed.branchUnbounded);
			const groupMaxWildcards = Math.max(closed.maxBranchWildcards, closed.branchWildcards);
			const quant = parseQuantifierAt(pattern, i + 1);

			if (quant) {
				if (quant.endIdx === -1) return false;
				if (parseQuantifierAt(pattern, quant.endIdx) !== null) return false;
				if (quant.repeats && (closed.hasQuantifier || closed.hasAlternation)) {
					return false;
				}
				if (quant.unbounded) {
					if (parent.prevAtomWasUnbounded) return false;
					parent.branchUnbounded += Math.max(1, groupMaxUnbounded);
					if (parent.branchUnbounded > MAX_UNBOUNDED_REPEATERS_PER_BRANCH) return false;
					parent.prevAtomWasUnbounded = true;
				} else {
					parent.branchUnbounded += groupMaxUnbounded;
					if (parent.branchUnbounded > MAX_UNBOUNDED_REPEATERS_PER_BRANCH) return false;
					parent.prevAtomWasUnbounded = false;
				}
				parent.branchWildcards += groupMaxWildcards;
				if (parent.branchWildcards > MAX_UNBOUNDED_WILDCARDS) return false;

				if (quant.repeats || quant.variable || closed.hasQuantifier) {
					markAncestorsQuantified();
				}
				if (closed.hasAlternation) {
					markAncestorsAlternation();
				}
				i = quant.endIdx - 1;
			} else {
				if (parent.prevAtomWasUnbounded && groupMaxUnbounded > 0) {
					return false;
				}
				parent.branchUnbounded += groupMaxUnbounded;
				if (parent.branchUnbounded > MAX_UNBOUNDED_REPEATERS_PER_BRANCH) return false;
				parent.branchWildcards += groupMaxWildcards;
				if (parent.branchWildcards > MAX_UNBOUNDED_WILDCARDS) return false;
				parent.prevAtomWasUnbounded = closed.prevAtomWasUnbounded;
				if (closed.hasQuantifier) {
					markAncestorsQuantified();
				}
				if (closed.hasAlternation) {
					markAncestorsAlternation();
				}
			}
			continue;
		}

		if (ch === "+" || ch === "*" || ch === "?") {
			return false;
		}

		if (ch === "^" || ch === "$") {
			if (parseQuantifierAt(pattern, i + 1) !== null) return false;
			top.prevAtomWasUnbounded = false;
			continue;
		}

		if (ch === ".") {
			const nextIdx = consumeAtomQuantifier(i, true);
			if (nextIdx === -1) return false;
			i = nextIdx;
			continue;
		}

		const nextIdx = consumeAtomQuantifier(i, false);
		if (nextIdx === -1) return false;
		i = nextIdx;
	}

	if (frames.length !== 1) return false;

	try {
		new RegExp(pattern, "g");
		return true;
	} catch {
		return false;
	}
}

export function runExtensionLintRules(
	file: ProjectFile,
	rules: ReadonlyArray<ExtensionLintRule>,
): Diagnostic[] {
	if (!Array.isArray(rules) || rules.length === 0) return [];
	if (file.kind !== "tex" && file.kind !== "md") return [];

	const applicable: Array<{ rule: ExtensionLintRule; regex: RegExp }> = [];
	for (const rule of rules) {
		if (!rule || typeof rule !== "object" || Array.isArray(rule)) continue;
		if (
			typeof rule.id !== "string" ||
			!rule.id.trim() ||
			typeof rule.code !== "string" ||
			!rule.code.trim() ||
			typeof rule.pattern !== "string" ||
			typeof rule.message !== "string"
		) {
			continue;
		}
		if (rule.fileKinds !== undefined) {
			if (!Array.isArray(rule.fileKinds) || !rule.fileKinds.includes(file.kind)) continue;
		}
		if (!isSafeRegexPattern(rule.pattern)) continue;
		const baseFlags = typeof rule.flags === "string" ? rule.flags.replace(/[^im]/g, "") : "";
		const severity = VALID_SEVERITIES.has(String(rule.severity))
			? (rule.severity as "error" | "warning" | "info")
			: "warning";
		const normalizedRule: ExtensionLintRule = {
			...rule,
			severity,
			flags: baseFlags || undefined,
			hint: typeof rule.hint === "string" ? rule.hint : undefined,
		};
		try {
			applicable.push({
				rule: normalizedRule,
				regex: new RegExp(rule.pattern, `${baseFlags}g`),
			});
		} catch {
			// Skip malformed pattern defensively.
		}
	}
	if (applicable.length === 0) return [];

	const diagnostics: Diagnostic[] = [];
	const lines = file.content.split(/\r?\n/);
	let inVerbatim = false;
	let inCodeFence = false;
	const hasClosingFrontmatter =
		file.kind === "md" &&
		lines[0]?.trim() === "---" &&
		lines.slice(1).some((l) => l.trim() === "---");
	let inFrontmatter = hasClosingFrontmatter;
	let seq = 0;

	const countsByRule = new Map<string, number>();

	for (let idx = 0; idx < lines.length; idx++) {
		const raw = lines[idx] ?? "";
		const trimmed = raw.trim();

		if (file.kind === "md") {
			if (inFrontmatter) {
				if (idx > 0 && trimmed === "---") {
					inFrontmatter = false;
				}
				continue;
			}
			if (trimmed.startsWith("```")) {
				inCodeFence = !inCodeFence;
				continue;
			}
			if (inCodeFence) continue;
		} else {
			if (inVerbatim) {
				if (/\\end\{(?:verbatim|lstlisting|minted)\}/.test(raw)) {
					inVerbatim = false;
				}
				continue;
			}
			if (/\\begin\{(?:verbatim|lstlisting|minted)\}/.test(raw)) {
				if (!/\\end\{(?:verbatim|lstlisting|minted)\}/.test(raw)) {
					inVerbatim = true;
				}
				continue;
			}
		}

		const searchable = file.kind === "tex" ? stripLineComment(raw) : raw;
		if (!searchable.trim()) continue;

		for (const { rule, regex } of applicable) {
			const seenCount = countsByRule.get(rule.id) ?? 0;
			if (seenCount >= MAX_MATCHES_PER_RULE_PER_FILE) continue;

			regex.lastIndex = 0;
			const match = regex.exec(searchable);
			if (!match || match[0].length === 0) continue;

			countsByRule.set(rule.id, seenCount + 1);
			const col = (match.index ?? 0) + 1;
			diagnostics.push({
				id: `ext-lint-${rule.id}-${file.path}-${++seq}`,
				severity: rule.severity,
				code: rule.code,
				file: file.path,
				line: idx + 1,
				column: col,
				endColumn: col + match[0].length,
				message: rule.message,
				hint: rule.hint,
			});
		}
	}

	return diagnostics;
}
