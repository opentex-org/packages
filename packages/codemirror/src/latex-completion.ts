import type { BibEntry, ExtensionSlashCommand, LabelEntry, ProjectFile } from "./types.js";
import {
	type Completion,
	type CompletionContext,
	type CompletionResult,
	snippetCompletion,
} from "@codemirror/autocomplete";

export interface CompletionProjectIndex {
	labels: LabelEntry[];
	citations: BibEntry[];
	files: ProjectFile[];
	extensionSlashCommands?: ExtensionSlashCommand[];
}

const ENVIRONMENTS: Array<{ name: string; detail: string; body: string }> = [
	{ name: "equation", detail: "Numbered equation", body: "  ${1:E = mc^2}\n" },
	{ name: "equation*", detail: "Unnumbered equation", body: "  ${1:E = mc^2}\n" },
	{
		name: "align",
		detail: "Multi-line aligned equations",
		body: "  ${1:a} &= ${2:b} \\\\\n  ${3:c} &= ${4:d}\n",
	},
	{ name: "align*", detail: "Unnumbered aligned equations", body: "  ${1:a} &= ${2:b}\n" },
	{
		name: "itemize",
		detail: "Bulleted list",
		body: "  \\item ${1:First item}\n  \\item ${2:Second item}\n",
	},
	{
		name: "enumerate",
		detail: "Numbered list",
		body: "  \\item ${1:First step}\n  \\item ${2:Second step}\n",
	},
	{
		name: "description",
		detail: "Labeled description list",
		body: "  \\item[${1:Term}] ${2:Definition}\n",
	},
	{
		name: "figure",
		detail: "Floating figure with caption",
		body: "  \\centering\n  \\includegraphics[width=0.8\\textwidth]{${1:figures/diagram.svg}}\n  \\caption{${2:Figure caption.}}\n  \\label{fig:${3:key}}\n",
	},
	{
		name: "table",
		detail: "Floating booktabs table",
		body: "  \\centering\n  \\caption{${1:Table caption.}}\n  \\label{tab:${2:key}}\n  \\begin{tabular}{lrr}\n    \\toprule\n    ${3:Column A} & ${4:Column B} & ${5:Column C} \\\\\n    \\midrule\n    Item & 1.0 & 2.0 \\\\\n    \\bottomrule\n  \\end{tabular}\n",
	},
	{
		name: "tabular",
		detail: "Table grid",
		body: "  \\toprule\n  ${1:Header 1} & ${2:Header 2} \\\\\n  \\midrule\n  Cell 1 & Cell 2 \\\\\n  \\bottomrule\n",
	},
	{ name: "theorem", detail: "Numbered theorem", body: "  ${1:Statement of theorem.}\n" },
	{ name: "lemma", detail: "Numbered lemma", body: "  ${1:Statement of lemma.}\n" },
	{ name: "definition", detail: "Numbered definition", body: "  ${1:Formal definition.}\n" },
	{ name: "proof", detail: "Mathematical proof with QED", body: "  ${1:Proof steps.}\n" },
	{ name: "abstract", detail: "Paper abstract", body: "  ${1:Summary of contributions.}\n" },
	{
		name: "frame",
		detail: "Beamer presentation slide",
		body: "  \\frametitle{${1:Slide Title}}\n  ${2:Slide content}\n",
	},
	{ name: "block", detail: "Beamer callout block", body: "  ${1:Block content.}\n" },
	{
		name: "alertblock",
		detail: "Beamer alert callout",
		body: "  ${1:Key warning or highlight.}\n",
	},
	{ name: "exampleblock", detail: "Beamer example callout", body: "  ${1:Concrete example.}\n" },
	{ name: "lstlisting", detail: "Code listing block", body: "${1:// code}\n" },
	{ name: "verbatim", detail: "Preformatted verbatim text", body: "${1:verbatim text}\n" },
	{ name: "quote", detail: "Block quotation", body: "  ${1:Quotation text.}\n" },
	{
		name: "pmatrix",
		detail: "Parenthesized matrix (math)",
		body: "  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n",
	},
	{
		name: "cases",
		detail: "Piecewise function (math)",
		body: "  ${1:x} & \\text{if } x \\ge 0 \\\\\n  ${2:-x} & \\text{otherwise}\n",
	},
];

const COMMAND_SNIPPETS: Completion[] = [
	// Structure
	snippetCompletion("\\section{${1:Title}}\\label{sec:${2:key}}", {
		label: "\\section",
		detail: "Numbered section",
		type: "keyword",
	}),
	snippetCompletion("\\subsection{${1:Title}}", {
		label: "\\subsection",
		detail: "Numbered subsection",
		type: "keyword",
	}),
	snippetCompletion("\\subsubsection{${1:Title}}", {
		label: "\\subsubsection",
		detail: "Numbered subsubsection",
		type: "keyword",
	}),
	snippetCompletion("\\chapter{${1:Title}}", {
		label: "\\chapter",
		detail: "Report/book chapter",
		type: "keyword",
	}),
	snippetCompletion("\\begin{${1:equation}}\n  ${2}\n\\end{${1:equation}}", {
		label: "\\begin",
		detail: "Environment block",
		type: "keyword",
	}),
	snippetCompletion("\\input{${1:sections/file}}", {
		label: "\\input",
		detail: "Include .tex file",
		type: "keyword",
	}),
	snippetCompletion("\\usepackage{${1:amsmath}}", {
		label: "\\usepackage",
		detail: "Load package",
		type: "keyword",
	}),
	snippetCompletion("\\newcommand{\\${1:cmd}}{${2:definition}}", {
		label: "\\newcommand",
		detail: "Define custom macro",
		type: "keyword",
	}),
	snippetCompletion("\\DeclareMathOperator{\\${1:op}}{${2:name}}", {
		label: "\\DeclareMathOperator",
		detail: "Define math operator",
		type: "keyword",
	}),
	snippetCompletion("\\newtheorem{${1:theorem}}{${2:Theorem}}", {
		label: "\\newtheorem",
		detail: "Declare theorem env",
		type: "keyword",
	}),
	{ label: "\\maketitle", detail: "Render document title header", type: "keyword" },
	{ label: "\\tableofcontents", detail: "Insert automatic Table of Contents", type: "keyword" },
	{ label: "\\newpage", detail: "Page break", type: "keyword" },
	{ label: "\\appendix", detail: "Switch to appendix numbering", type: "keyword" },

	// Formatting
	snippetCompletion("\\textbf{${1:bold text}}", {
		label: "\\textbf",
		detail: "Bold text",
		type: "function",
	}),
	snippetCompletion("\\textit{${1:italic text}}", {
		label: "\\textit",
		detail: "Italic text",
		type: "function",
	}),
	snippetCompletion("\\emph{${1:emphasized}}", {
		label: "\\emph",
		detail: "Emphasized text",
		type: "function",
	}),
	snippetCompletion("\\texttt{${1:monospace}}", {
		label: "\\texttt",
		detail: "Monospace code",
		type: "function",
	}),
	snippetCompletion("\\textsc{${1:Small Caps}}", {
		label: "\\textsc",
		detail: "Small caps",
		type: "function",
	}),
	snippetCompletion("\\underline{${1:text}}", {
		label: "\\underline",
		detail: "Underlined text",
		type: "function",
	}),
	snippetCompletion("\\textcolor{${1:blue}}{${2:text}}", {
		label: "\\textcolor",
		detail: "Colored text",
		type: "function",
	}),
	snippetCompletion("\\footnote{${1:Footnote text.}}", {
		label: "\\footnote",
		detail: "Add footnote",
		type: "function",
	}),

	// Cross-refs & links
	snippetCompletion("\\label{${1:key}}", {
		label: "\\label",
		detail: "Define cross-ref anchor",
		type: "variable",
	}),
	snippetCompletion("\\ref{${1:key}}", {
		label: "\\ref",
		detail: "Reference section/fig/tab",
		type: "variable",
	}),
	snippetCompletion("\\eqref{${1:eq:key}}", {
		label: "\\eqref",
		detail: "Reference equation (n)",
		type: "variable",
	}),
	snippetCompletion("\\autoref{${1:key}}", {
		label: "\\autoref",
		detail: "Auto-prefixed reference",
		type: "variable",
	}),
	snippetCompletion("\\cite{${1:key}}", {
		label: "\\cite",
		detail: "Cite bibliography entry",
		type: "variable",
	}),
	snippetCompletion("\\href{${1:https://}}{${2:label}}", {
		label: "\\href",
		detail: "Hyperlink with label",
		type: "variable",
	}),
	snippetCompletion("\\url{${1:https://}}", {
		label: "\\url",
		detail: "Clickable URL",
		type: "variable",
	}),
	snippetCompletion("\\includegraphics[width=${1:0.8}\\textwidth]{${2:figures/img.svg}}", {
		label: "\\includegraphics",
		detail: "Embed project figure",
		type: "function",
	}),
	snippetCompletion("\\caption{${1:Caption text.}}", {
		label: "\\caption",
		detail: "Float caption",
		type: "function",
	}),

	// Math structures
	snippetCompletion("\\frac{${1:num}}{${2:den}}", {
		label: "\\frac",
		detail: "Fraction a/b",
		type: "method",
	}),
	snippetCompletion("\\sqrt{${1:x}}", { label: "\\sqrt", detail: "Square root", type: "method" }),
	snippetCompletion("\\sum_{${1:i=1}}^{${2:n}}", {
		label: "\\sum",
		detail: "Summation ∑",
		type: "method",
	}),
	snippetCompletion("\\prod_{${1:i=1}}^{${2:n}}", {
		label: "\\prod",
		detail: "Product ∏",
		type: "method",
	}),
	snippetCompletion("\\int_{${1:0}}^{${2:\\infty}}", {
		label: "\\int",
		detail: "Definite integral ∫",
		type: "method",
	}),
	snippetCompletion("\\lim_{${1:n \\to \\infty}}", {
		label: "\\lim",
		detail: "Limit",
		type: "method",
	}),
	snippetCompletion("\\mathbb{${1:R}}", {
		label: "\\mathbb",
		detail: "Blackboard bold ℝ, 𝔼",
		type: "method",
	}),
	snippetCompletion("\\mathcal{${1:L}}", {
		label: "\\mathcal",
		detail: "Calligraphic letter ℒ",
		type: "method",
	}),
	snippetCompletion("\\mathbf{${1:x}}", {
		label: "\\mathbf",
		detail: "Bold math vector",
		type: "method",
	}),
	snippetCompletion("\\text{${1:if }}", {
		label: "\\text",
		detail: "Upright text in math",
		type: "method",
	}),
	snippetCompletion("\\left( ${1} \\right)", {
		label: "\\left(",
		detail: "Auto-sized parentheses",
		type: "method",
	}),
	snippetCompletion("\\left[ ${1} \\right]", {
		label: "\\left[",
		detail: "Auto-sized brackets",
		type: "method",
	}),
	snippetCompletion("\\operatorname{${1:Tr}}", {
		label: "\\operatorname",
		detail: "Custom upright operator",
		type: "method",
	}),

	// Common math symbols & Greek
	{ label: "\\alpha", detail: "α", type: "constant" },
	{ label: "\\beta", detail: "β", type: "constant" },
	{ label: "\\gamma", detail: "γ", type: "constant" },
	{ label: "\\delta", detail: "δ", type: "constant" },
	{ label: "\\epsilon", detail: "ε", type: "constant" },
	{ label: "\\varepsilon", detail: "ε (var)", type: "constant" },
	{ label: "\\theta", detail: "θ", type: "constant" },
	{ label: "\\lambda", detail: "λ", type: "constant" },
	{ label: "\\mu", detail: "μ", type: "constant" },
	{ label: "\\pi", detail: "π", type: "constant" },
	{ label: "\\sigma", detail: "σ", type: "constant" },
	{ label: "\\tau", detail: "τ", type: "constant" },
	{ label: "\\phi", detail: "φ", type: "constant" },
	{ label: "\\omega", detail: "ω", type: "constant" },
	{ label: "\\Delta", detail: "Δ", type: "constant" },
	{ label: "\\Lambda", detail: "Λ", type: "constant" },
	{ label: "\\Sigma", detail: "Σ", type: "constant" },
	{ label: "\\Omega", detail: "Ω", type: "constant" },
	{ label: "\\nabla", detail: "∇ nabla/gradient", type: "constant" },
	{ label: "\\partial", detail: "∂ partial derivative", type: "constant" },
	{ label: "\\infty", detail: "∞ infinity", type: "constant" },
	{ label: "\\forall", detail: "∀ for all", type: "constant" },
	{ label: "\\exists", detail: "∃ exists", type: "constant" },
	{ label: "\\in", detail: "∈ element of", type: "constant" },
	{ label: "\\notin", detail: "∉ not in", type: "constant" },
	{ label: "\\subset", detail: "⊂ subset", type: "constant" },
	{ label: "\\subseteq", detail: "⊆ subset or equal", type: "constant" },
	{ label: "\\approx", detail: "≈ approximately", type: "constant" },
	{ label: "\\equiv", detail: "≡ equivalent", type: "constant" },
	{ label: "\\neq", detail: "≠ not equal", type: "constant" },
	{ label: "\\le", detail: "≤ less or equal", type: "constant" },
	{ label: "\\ge", detail: "≥ greater or equal", type: "constant" },
	{ label: "\\to", detail: "→ right arrow", type: "constant" },
	{ label: "\\implies", detail: "⟹ implies", type: "constant" },
	{ label: "\\iff", detail: "⟺ if and only if", type: "constant" },
	{ label: "\\cdot", detail: "· centered dot", type: "constant" },
	{ label: "\\times", detail: "× cross product", type: "constant" },
	{ label: "\\pm", detail: "± plus-minus", type: "constant" },
	{ label: "\\dots", detail: "… ellipsis", type: "constant" },
	{ label: "\\quad", detail: "1em math space", type: "constant" },
	{ label: "\\LaTeX", detail: "LaTeX logo", type: "constant" },
	{ label: "\\today", detail: "Current formatted date", type: "constant" },
];

/**
 * Context-aware LaTeX completion engine supporting:
 * - `\begin{...}` environment snippets with auto-closing `\end{...}`
 * - `\ref{...}` / `\eqref{...}` / `\autoref{...}` live label index
 * - `\cite{...}` live BibTeX keys with title/author metadata
 * - `\input{...}` / `\include{...}` workspace `.tex` paths
 * - 100+ LaTeX & math command snippets
 */
export function createLatexCompletionSource(getIndex: () => CompletionProjectIndex) {
	return (context: CompletionContext): CompletionResult | null => {
		const line = context.state.doc.lineAt(context.pos);
		const beforeCursor = line.text.slice(0, context.pos - line.from);

		// 1. Inside \begin{...
		const envMatch = beforeCursor.match(/\\begin\{([A-Za-z*]*)$/);
		if (envMatch) {
			const prefix = envMatch[1]!;
			const from = context.pos - prefix.length;
			const afterCursor = line.text.slice(context.pos - line.from);
			const alreadyHasBrace = afterCursor.startsWith("}");

			const options: Completion[] = ENVIRONMENTS.map((env) =>
				snippetCompletion(
					`${env.name}${alreadyHasBrace ? "" : "}"}\n${env.body}\\end{${env.name}}`,
					{
						label: env.name,
						detail: env.detail,
						type: "type",
					},
				),
			);
			return { from, options, validFor: /^[A-Za-z*]*$/ };
		}

		// 2. Inside \ref{...} / \eqref{...} / \autoref{...}
		const refMatch = beforeCursor.match(/\\(?:ref|eqref|autoref|pageref)\{([^},]*)$/);
		if (refMatch) {
			const prefix = refMatch[1]!;
			const from = context.pos - prefix.length;
			const { labels } = getIndex();
			const options: Completion[] = labels.map((l) => ({
				label: l.key,
				detail: `${l.kind} ${l.number}`,
				info: l.title ? `${l.title} (${l.file}:${l.line})` : `${l.file}:${l.line}`,
				type: "variable",
			}));
			return { from, options, validFor: /^[^},]*$/ };
		}

		// 3. Inside \cite{...} (supports comma-separated keys)
		const citeMatch = beforeCursor.match(/\\cite[a-z]*\{(?:[^}]*,)?\s*([^},]*)$/);
		if (citeMatch) {
			const prefix = citeMatch[1]!;
			const from = context.pos - prefix.length;
			const { citations } = getIndex();
			const options: Completion[] = citations.map((c) => ({
				label: c.key,
				detail: c.fields.year ? `${c.fields.year}` : c.type,
				info: [c.fields.title, c.fields.author].filter(Boolean).join(" — "),
				type: "constant",
			}));
			return { from, options, validFor: /^[^},]*$/ };
		}

		// 4. Inside \input{...} or \include{...}
		const inputMatch = beforeCursor.match(/\\(?:input|include)\{([^}]*)$/);
		if (inputMatch) {
			const prefix = inputMatch[1]!;
			const from = context.pos - prefix.length;
			const { files } = getIndex();
			const options: Completion[] = files
				.filter((f) => f.kind === "tex")
				.map((f) => ({
					label: f.path.replace(/\.tex$/, ""),
					detail: f.path,
					type: "text",
				}));
			return { from, options, validFor: /^[^}]*$/ };
		}

		// 5. General \command completion
		const cmdMatch = beforeCursor.match(/\\[A-Za-z]*$/);
		if (cmdMatch && (cmdMatch[0].length > 1 || context.explicit)) {
			return {
				from: context.pos - cmdMatch[0].length,
				options: COMMAND_SNIPPETS,
				validFor: /^\\[A-Za-z]*$/,
			};
		}

		return null;
	};
}
