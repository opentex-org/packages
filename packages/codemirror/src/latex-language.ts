import { StreamLanguage, type StringStream, foldService } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

interface LatexStreamState {
	inMath: false | "$" | "$$" | "bracket";
	expectEnvArg: boolean;
}

const STRUCTURAL_COMMANDS = new Set([
	"documentclass",
	"usepackage",
	"begin",
	"end",
	"part",
	"chapter",
	"section",
	"subsection",
	"subsubsection",
	"paragraph",
	"cvsection",
	"title",
	"subtitle",
	"author",
	"institute",
	"date",
	"maketitle",
	"tableofcontents",
	"input",
	"include",
	"bibliography",
	"bibliographystyle",
	"addbibresource",
	"newcommand",
	"renewcommand",
	"DeclareMathOperator",
	"newtheorem",
	"appendix",
	"frame",
	"frametitle",
	"framesubtitle",
]);

const REFERENCE_COMMANDS = new Set([
	"label",
	"ref",
	"eqref",
	"autoref",
	"pageref",
	"cite",
	"citep",
	"citet",
	"href",
	"url",
	"includegraphics",
]);

export const latexLanguage = StreamLanguage.define<LatexStreamState>({
	name: "latex",
	startState: () => ({ inMath: false, expectEnvArg: false }),
	languageData: {
		commentTokens: { line: "%" },
		closeBrackets: { brackets: ["{", "[", "(", "$"] },
	},
	token(stream: StringStream, state: LatexStreamState): string | null {
		// Inside \begin{ENV} or \end{ENV}
		if (state.expectEnvArg) {
			if (stream.eat("{")) return "bracket";
			if (stream.match(/[^}]+/)) return "typeName";
			if (stream.eat("}")) {
				state.expectEnvArg = false;
				return "bracket";
			}
			state.expectEnvArg = false;
		}

		// Line comment
		if (stream.peek() === "%") {
			stream.skipToEnd();
			return "comment";
		}

		// Display math $$
		if (stream.match("$$")) {
			state.inMath = state.inMath === "$$" ? false : "$$";
			return "operatorKeyword";
		}

		// Inline math $
		if (stream.eat("$")) {
			state.inMath = state.inMath === "$" ? false : "$";
			return "operatorKeyword";
		}

		// Escaped sequences & commands
		if (stream.eat("\\")) {
			if (stream.eat("[")) {
				state.inMath = "bracket";
				return "operatorKeyword";
			}
			if (stream.eat("]")) {
				if (state.inMath === "bracket") state.inMath = false;
				return "operatorKeyword";
			}
			if (stream.eat("(")) {
				state.inMath = "$";
				return "operatorKeyword";
			}
			if (stream.eat(")")) {
				if (state.inMath === "$") state.inMath = false;
				return "operatorKeyword";
			}
			if (stream.match(/^[A-Za-z]+\*?/)) {
				const name = stream.current().slice(1).replace(/\*$/, "");
				if (name === "begin" || name === "end") {
					state.expectEnvArg = true;
					return "keyword";
				}
				if (STRUCTURAL_COMMANDS.has(name)) {
					return "keyword";
				}
				if (REFERENCE_COMMANDS.has(name)) {
					return "link";
				}
				return state.inMath ? "atom" : "tagName";
			}
			// Single-char escaped symbol (\%, \&, \\, \,)
			stream.next();
			return "escape";
		}

		// Braces and brackets
		if (stream.match(/^[{}[\]]/)) {
			return "bracket";
		}

		// Math mode tokens
		if (state.inMath) {
			if (stream.match(/^[0-9]+(?:\.[0-9]+)?/)) return "number";
			if (stream.match(/^[_^&=+\-*/<>|!]+/)) return "operator";
			stream.next();
			return "string";
		}

		// Table cell separator &
		if (stream.eat("&")) return "operator";

		// Numbers
		if (stream.match(/^[0-9]+(?:\.[0-9]+)?(?:pt|em|ex|cm|mm|in|px|%)?/)) {
			return "number";
		}

		// Consume plain text chunk quickly
		if (stream.match(/^[^\\$%{}[\]&0-9]+/)) {
			return null;
		}

		stream.next();
		return null;
	},
});

export const bibtexLanguage = StreamLanguage.define({
	name: "bibtex",
	startState: () => ({}),
	languageData: {
		commentTokens: { line: "%" },
		closeBrackets: { brackets: ["{", '"', "("] },
	},
	token(stream: StringStream): string | null {
		if (stream.peek() === "%") {
			stream.skipToEnd();
			return "comment";
		}
		if (stream.match(/^@[A-Za-z]+/)) return "keyword";
		if (stream.match(/^[A-Za-z0-9_-]+(?=\s*=)/)) return "propertyName";
		if (stream.match(/^"[^"]*"/)) return "string";
		if (stream.match(/^[0-9]+/)) return "number";
		if (stream.match(/^[{}(),=]/)) return "bracket";
		stream.next();
		return null;
	},
});

const SECTION_RANK: Record<string, number> = {
	part: 0,
	chapter: 1,
	section: 2,
	cvsection: 2,
	subsection: 3,
	subsubsection: 4,
};

function stripLatexComment(line: string): string {
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === "\\") {
			i++;
			continue;
		}
		if (ch === "%") {
			return line.slice(0, i);
		}
	}
	return line;
}

/**
 * CodeMirror 6 fold service for LaTeX:
 * 1. Folds matching `\begin{env} ... \end{env}` blocks (respecting nesting and `%` comments).
 * 2. Folds `\chapter`, `\section`, `\subsection`, `\subsubsection` regions.
 */
export const latexFoldService = foldService.of(
	(state: EditorState, lineStart: number, lineEnd: number) => {
		const doc = state.doc;
		const currentLine = doc.lineAt(lineStart);
		const code = stripLatexComment(currentLine.text);

		// 1. Environment fold: \begin{env}
		const beginMatch = code.match(/\\begin\{([^}]+)\}/);
		if (beginMatch) {
			const envName = beginMatch[1]!.trim();
			const beginToken = `\\begin{${envName}}`;
			const endToken = `\\end{${envName}}`;
			// Skip single-line environments
			if (code.includes(endToken)) return null;

			let depth = 1;
			for (let ln = currentLine.number + 1; ln <= doc.lines; ln++) {
				const l = doc.line(ln);
				const lineCode = stripLatexComment(l.text);
				if (lineCode.includes(beginToken)) depth++;
				if (lineCode.includes(endToken)) {
					depth--;
					if (depth === 0) {
						const foldTo = l.from - 1;
						return foldTo > lineEnd ? { from: lineEnd, to: foldTo } : null;
					}
				}
			}
			return null;
		}

		// 2. Section fold: \section{...}, \subsection{...}, etc.
		const secMatch = code.match(
			/^\s*\\(part|chapter|section|cvsection|subsection|subsubsection)\*?\{/,
		);
		if (secMatch) {
			const cmd = secMatch[1]!;
			const myRank = SECTION_RANK[cmd] ?? 2;
			let foldToLine = currentLine.number;

			for (let ln = currentLine.number + 1; ln <= doc.lines; ln++) {
				const l = doc.line(ln);
				const lineCode = stripLatexComment(l.text);
				if (/^\s*\\end\{document\}/.test(lineCode)) break;
				const nextSec = lineCode.match(
					/^\s*\\(part|chapter|section|cvsection|subsection|subsubsection)\*?\{/,
				);
				if (nextSec) {
					const nextRank = SECTION_RANK[nextSec[1]!] ?? 2;
					if (nextRank <= myRank) break;
				}
				foldToLine = ln;
			}

			while (foldToLine > currentLine.number && doc.line(foldToLine).text.trim() === "") {
				foldToLine--;
			}

			if (foldToLine > currentLine.number) {
				const foldTo = doc.line(foldToLine).to;
				if (foldTo > lineEnd) {
					return { from: lineEnd, to: foldTo };
				}
			}
		}

		return null;
	},
);
