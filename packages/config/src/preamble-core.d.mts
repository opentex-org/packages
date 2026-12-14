import type {
	InlinePreambleConfig,
	OutputConfig,
	ProjectOutputConfig,
	ResolvedOutputConfig,
} from "./project-config-core.mjs";

export const PREAMBLE_SENTINEL_BEGIN_PREFIX: string;
export const PREAMBLE_SENTINEL_END: string;

export interface ExpandedLineLike {
	file: string;
	line: number;
	text: string;
}

export interface EmitPreambleOptions {
	includeDocumentClass?: boolean;
	includeSentinel?: boolean;
	documentTitle?: string;
	documentAuthor?: string;
	existingPackages?: ReadonlyArray<string>;
	texFlavor?: "pdflatex" | "xelatex" | "lualatex";
}

export interface PortableLatexProjectOptions extends EmitPreambleOptions {
	rootFile?: string;
	includeReadme?: boolean;
}

export interface MinimalProjectFileLike {
	path: string;
	kind: string;
	content: string;
	updatedAt: number;
	binaryDataUrl?: string;
}

export interface MinimalProjectLike<F extends MinimalProjectFileLike = MinimalProjectFileLike> {
	rootFile: string;
	files: F[];
}

export interface PortableLatexProjectResult<P extends MinimalProjectLike = MinimalProjectLike> {
	project: P;
	rootTex: string;
	effectivePreamble: string;
	readmeContent: string | null;
}

export interface ExtractPreambleResult {
	toml: string;
	cleanedTex: string;
	config: ProjectOutputConfig;
	extractedKeys: string[];
	preservedPackages: string[];
	preservedRawLines: string[];
}

export function isSafeLatexMacroDef(name: string, body: string): boolean;

export function parseInlinePreambleConfig(
	input: string | ReadonlyArray<string | ExpandedLineLike>,
	fallbackFile?: string,
): InlinePreambleConfig;

export function emitLatexPreamble(
	resolvedOrConfig: ResolvedOutputConfig | OutputConfig,
	options?: EmitPreambleOptions,
): string;

export const generateEffectivePreamble: typeof emitLatexPreamble;

export function ejectConfigToInlineLatex(
	mainTex: string,
	resolvedOrConfig: ResolvedOutputConfig | OutputConfig,
	options?: EmitPreambleOptions,
): string;

export function buildArxivReadme(
	resolvedOrConfig: ResolvedOutputConfig | OutputConfig,
	rootFile?: string,
): string | null;

export function composePortableLatexProject<P extends MinimalProjectLike>(
	project: P,
	resolvedOrConfig: ResolvedOutputConfig | OutputConfig,
	options?: PortableLatexProjectOptions,
): PortableLatexProjectResult<P>;

export function extractInlinePreambleToConfig(
	mainTex: string,
	existingToml?: string,
): ExtractPreambleResult;
