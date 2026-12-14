import type { TomlLocation } from "./toml-core.mjs";

export type OutputPreambleMode = "override-inline" | "respect-inline";
export type PaperSizeId = "a4" | "letter" | "b5" | "legal" | "executive" | "a5" | "custom";
export type PageOrientation = "portrait" | "landscape";
export type TextAlignMode = "justify" | "left";
export type OutputFontPreset =
	| "auto"
	| "computer-modern"
	| "stix"
	| "source-serif"
	| "ibm-plex-sans"
	| "palatino"
	| "times"
	| "libertinus"
	| "charter"
	| "custom";
export type OutputFontSizePt = 9 | 10 | 11 | 12;
export type HeadingFontMode =
	| "match-body"
	| "sans"
	| "computer-modern"
	| "stix"
	| "source-serif"
	| "palatino"
	| "ibm-plex-sans";
export type HeadingScaleMode = "compact" | "standard" | "editorial";
export type HeadingWeightMode = "regular" | "semibold" | "bold";
export type NumeralStyleMode = "lining" | "oldstyle" | "tabular";
export type LigatureMode = "standard" | "discretionary" | "none";
export type TypographyPresetId =
	| "classic-tex"
	| "academic-times"
	| "editorial-serif"
	| "swiss-technical"
	| "book-monograph";
export type EquationNumberingMode = "global" | "section" | "chapter" | "none";
export type EquationAlignMode = "center" | "left";
export type TheoremNumberingMode = "global" | "section" | "chapter" | "per-type";
export type TheoremStyleMode = "plain" | "definition" | "remark";
export type PageStyleMode = "plain" | "headings" | "fancy" | "empty";
export type PageNumberingStyle = "arabic" | "roman" | "Roman" | "alph" | "none";
export type TitleStyleMode = "centered" | "left" | "rule" | "journal" | "none";
export type AbstractStyleMode = "classic" | "boxed" | "ruled" | "inline";
export type BibliographyEngineMode = "bibtex" | "biblatex" | "natbib";
export type BibliographySortOrder = "appearance" | "author-year" | "alphabetical";
export type CaptionStyleMode = "bold-label" | "small-caps" | "italic" | "standard";
export type CaptionSeparatorMode = "colon" | "period" | "quad" | "newline";
export type CaptionAlignMode = "center" | "left" | "justify";
export type FloatCaptionPosition = "top" | "bottom";
export type TableStyleMode = "booktabs" | "grid" | "minimal" | "striped";
export type TableFontSizeMode = "normal" | "small" | "footnotesize";
export type CodeThemeMode = "subtle" | "dark" | "paper";
export type OutputVenueId =
	| "auto"
	| "neurips"
	| "iclr"
	| "icml"
	| "cvpr"
	| "acl"
	| "nature"
	| "ieee"
	| "arxiv";
export type OutputPresetId =
	| "neurips-icml"
	| "ieee-twocol"
	| "nature-preprint"
	| "monograph"
	| "clean-draft";
export type BuiltInProfileName =
	| "default"
	| "draft"
	| "review"
	| "camera-ready"
	| "preprint"
	| "slides";

export interface DocumentOutputConfig {
	class: string;
	classOptions: string[];
	preambleMode: OutputPreambleMode;
	language: string;
}

export interface LayoutOutputConfig {
	paper: PaperSizeId;
	paperWidth: string;
	paperHeight: string;
	orientation: PageOrientation;
	columns: 1 | 2;
	columnGap: string;
	marginTop: string;
	marginRight: string;
	marginBottom: string;
	marginLeft: string;
	parIndent: string;
	parSkip: string;
	lineSpacing: number;
	textAlign: TextAlignMode;
}

export interface TypographyOutputConfig {
	font: OutputFontPreset;
	headingFont: HeadingFontMode;
	sansFont: string;
	monoFont: string;
	customSerifFont: string;
	fontSize: OutputFontSizePt;
	headingScale: HeadingScaleMode;
	headingWeight: HeadingWeightMode;
	letterSpacing: number;
	headingTracking: number;
	mathScale: number;
	numeralStyle: NumeralStyleMode;
	ligatures: LigatureMode;
	opticalSizing: boolean;
	hangingPunctuation: boolean;
	indentFirst: boolean;
	microtype: boolean;
	microtypeExpansion: boolean;
	hyphenation: boolean;
	frenchSpacing: boolean;
}

export interface MathOutputConfig {
	equationNumbering: EquationNumberingMode;
	equationAlign: EquationAlignMode;
	theoremNumbering: TheoremNumberingMode;
	theoremStyle: TheoremStyleMode;
	macros: Record<string, string>;
	operators: Record<string, string>;
}

export interface StructureOutputConfig {
	secNumDepth: number;
	toc: boolean;
	tocDepth: number;
	pageStyle: PageStyleMode;
	pageNumbering: PageNumberingStyle;
	headerLeft: string;
	headerCenter: string;
	headerRight: string;
	footerLeft: string;
	footerCenter: string;
	footerRight: string;
	headerRule: boolean;
	footerRule: boolean;
	titleStyle: TitleStyleMode;
	abstractStyle: AbstractStyleMode;
	lineNumbers: boolean;
	anonymous: boolean;
}

export interface BibliographyOutputConfig {
	style: "ieee" | "apa" | "chicago" | "acm" | "plain";
	engine: BibliographyEngineMode;
	natbibOptions: string[];
	files: string[];
	sortOrder: BibliographySortOrder;
	heading: string;
	linkColor: string;
	citeColor: string;
	urlColor: string;
	backref: boolean;
}

export interface FloatsOutputConfig {
	placement: string;
	figureMaxWidth: string;
	graphicsPaths: string[];
	captionStyle: CaptionStyleMode;
	captionSeparator: CaptionSeparatorMode;
	captionAlign: CaptionAlignMode;
	tableCaptionPosition: FloatCaptionPosition;
	figureCaptionPosition: FloatCaptionPosition;
}

export interface TablesOutputConfig {
	style: TableStyleMode;
	rowStretch: number;
	fontSize: TableFontSizeMode;
}

export interface CodeOutputConfig {
	theme: CodeThemeMode;
	lineNumbers: boolean;
	tabSize: number;
	wrapLines: boolean;
	fontSize: string;
}

export interface BuildOutputConfig {
	engine: "opentex-fast" | "remote-tex";
	texFlavor: "pdflatex" | "xelatex" | "lualatex";
	remoteEndpoint: string;
	draftMode: boolean;
	strictLint: boolean;
	shellEscape: boolean;
	texFlags: string[];
}

export interface PreflightOutputConfig {
	venue: OutputVenueId;
	pageLimit: number | null;
	doubleBlind: boolean | null;
	failOnWarnings: boolean;
	ignoreDraftMarkers: boolean;
}

export interface ArxivOutputConfig {
	flattenInputs: boolean;
	stripComments: boolean;
	embedPreamble: boolean;
	exclude: string[];
	emitReadme: boolean;
}

export interface MetadataOutputConfig {
	title: string;
	shortTitle: string;
	author: string;
	subject: string;
	keywords: string[];
	creator: string;
}

export interface LatexOutputConfig {
	packages: string[];
	preamble: string;
}

export interface OutputConfig {
	document: DocumentOutputConfig;
	layout: LayoutOutputConfig;
	typography: TypographyOutputConfig;
	math: MathOutputConfig;
	structure: StructureOutputConfig;
	bibliography: BibliographyOutputConfig;
	floats: FloatsOutputConfig;
	tables: TablesOutputConfig;
	code: CodeOutputConfig;
	build: BuildOutputConfig;
	preflight: PreflightOutputConfig;
	arxiv: ArxivOutputConfig;
	metadata: MetadataOutputConfig;
	latex: LatexOutputConfig;
}

export interface PartialOutputConfig {
	document?: Partial<DocumentOutputConfig>;
	layout?: Partial<LayoutOutputConfig>;
	typography?: Partial<TypographyOutputConfig>;
	math?: Partial<Omit<MathOutputConfig, "macros" | "operators">> & {
		macros?: Record<string, string | null | undefined>;
		operators?: Record<string, string | null | undefined>;
	};
	structure?: Partial<StructureOutputConfig>;
	bibliography?: Partial<BibliographyOutputConfig>;
	floats?: Partial<FloatsOutputConfig>;
	tables?: Partial<TablesOutputConfig>;
	code?: Partial<CodeOutputConfig>;
	build?: Partial<BuildOutputConfig>;
	preflight?: Partial<PreflightOutputConfig>;
	arxiv?: Partial<ArxivOutputConfig>;
	metadata?: Partial<MetadataOutputConfig>;
	latex?: Partial<LatexOutputConfig>;
}

export interface OutputProfileConfig extends PartialOutputConfig {
	extends?: string;
	description?: string;
}

export interface ProjectOutputConfig extends PartialOutputConfig {
	profiles?: Record<string, OutputProfileConfig>;
}

export interface ConfigDiagnostic {
	severity: "error" | "warning" | "info";
	code: string;
	file: string;
	line: number;
	column: number;
	endColumn: number;
	message: string;
	path?: string;
	hint?: string;
}

export interface ParsedProjectConfigResult {
	config: ProjectOutputConfig;
	rawData: Record<string, unknown>;
	diagnostics: ConfigDiagnostic[];
	hasSyntaxErrors: boolean;
	locations: Record<string, TomlLocation>;
}

export type ConfigSourceLayer =
	| "default"
	| "workspace"
	| "compile-config"
	| "inline"
	| "toml"
	| "profile"
	| "override";

export interface ConfigFieldProvenance {
	layer: ConfigSourceLayer;
	source: string;
	line?: number;
}

export interface InlineFieldSource {
	file: string;
	line: number;
	directive: string;
	rawValue: string;
}

export interface InlinePreambleConfig {
	partial: PartialOutputConfig;
	sources: Record<string, InlineFieldSource>;
}

export interface InlineOverrideConflict {
	field: string;
	tomlPath: string;
	inlineDirective: string;
	inlineValue: unknown;
	inlineFile: string;
	inlineLine: number;
	effectiveValue: unknown;
	effectiveLayer: ConfigSourceLayer;
	overriddenByConfig: boolean;
}

export interface PageMetrics {
	widthPx: number;
	heightPx: number;
	marginTopPx: number;
	marginRightPx: number;
	marginBottomPx: number;
	marginLeftPx: number;
	columnGapPx: number;
	columns: 1 | 2;
	orientation: PageOrientation;
	paper: PaperSizeId;
	label: string;
}

export interface ResolvedOutputConfig {
	config: OutputConfig;
	activeProfile: string;
	availableProfiles: string[];
	customProfiles: string[];
	hasTomlFile: boolean;
	hasSyntaxErrors: boolean;
	provenance: Record<string, ConfigFieldProvenance>;
	conflicts: InlineOverrideConflict[];
	diagnostics: ConfigDiagnostic[];
	cssVars: Record<string, string>;
	docClasses: string[];
	pageMetrics: PageMetrics;
}

export interface ConfigFieldSchema {
	readonly tomlKey: string;
	readonly propKey: string;
	readonly path: string;
	readonly type:
		| "string"
		| "number"
		| "integer"
		| "boolean"
		| "enum"
		| "length"
		| "color"
		| "string[]";
	readonly enumValues?: ReadonlyArray<string | number>;
	readonly min?: number;
	readonly max?: number;
	readonly nullable?: boolean;
	readonly defaultValue: unknown;
	readonly description: string;
	readonly latexEquivalent?: string;
	readonly completionHint?: "bib-file" | "venue" | "tex-flag" | "profile" | "class";
}

export interface ConfigSectionSchema {
	readonly section: string;
	readonly propKey: keyof OutputConfig;
	readonly subPropKey?: string;
	readonly description: string;
	readonly freeform?: boolean;
	readonly fields: ReadonlyArray<ConfigFieldSchema>;
}

export interface OutputPresetDefinition {
	readonly id: OutputPresetId;
	readonly name: string;
	readonly tagline: string;
	readonly badges: ReadonlyArray<string>;
	readonly config: ProjectOutputConfig;
}

export interface TypographyPresetDefinition {
	readonly id: TypographyPresetId;
	readonly name: string;
	readonly summary: string;
	readonly config: ProjectOutputConfig;
}

export interface MeasureEstimate {
	charsPerLine: number;
	columnWidthPt: number;
	band: "narrow" | "optimal" | "wide";
	label: string;
}

export interface ResolveOutputConfigInput {
	tomlText?: string;
	parsedToml?: ParsedProjectConfigResult;
	activeProfile?: string;
	workspaceDefaults?: Record<string, unknown>;
	projectCompileConfig?: Record<string, unknown>;
	inlineMeta?: InlinePreambleConfig;
	runtimeOverrides?: PartialOutputConfig;
	documentClassKind?: "article" | "report" | "book" | "beamer" | "letter" | "cv";
	trustLocalBuild?: boolean;
}

export const ALLOWED_TEX_FLAGS: ReadonlyArray<string>;
export const VENUE_IDS: ReadonlyArray<OutputVenueId>;
export const PAPER_DIMENSIONS_PX: Readonly<
	Record<
		Exclude<PaperSizeId, "custom">,
		{ readonly width: number; readonly height: number; readonly label: string }
	>
>;
export const DEFAULT_OUTPUT_CONFIG: OutputConfig;
export const BUILT_IN_PROFILES: Readonly<Record<BuiltInProfileName, OutputProfileConfig>>;
export const BUILT_IN_PROFILE_NAMES: ReadonlyArray<BuiltInProfileName>;
export const OUTPUT_PRESETS: ReadonlyArray<OutputPresetDefinition>;
export const TYPOGRAPHY_PRESETS: ReadonlyArray<TypographyPresetDefinition>;
export const OUTPUT_CONFIG_SCHEMA: ReadonlyArray<ConfigSectionSchema>;

export function isValidCssLength(value: unknown): boolean;
export function isValidColorValue(value: unknown): boolean;
export function parseLengthToPx(
	raw: string | undefined,
	fallbackPx?: number,
	baseFontPx?: number,
): number;
export function parseProjectConfigToml(rawToml: string): ParsedProjectConfigResult;
export function serializeProjectConfigToml(config: ProjectOutputConfig): string;
export function patchProjectConfigToml(
	rawToml: string,
	patch: ProjectOutputConfig & { extends?: string | null; description?: string | null },
	profileName?: string | { profile?: string },
): string;
export function stripUntrustedOutputConfig(partial: ProjectOutputConfig): {
	config: ProjectOutputConfig;
	strippedFields: string[];
};
export function computePageMetrics(layout: Partial<LayoutOutputConfig>): PageMetrics;
export function computeMeasureEstimate(
	layout: Partial<LayoutOutputConfig>,
	typography?: Partial<TypographyOutputConfig>,
): MeasureEstimate;
export function buildOutputCssVars(config: OutputConfig): Record<string, string>;
export function buildOutputDocClasses(
	config: OutputConfig,
	documentClassKind?: "article" | "report" | "book" | "beamer" | "letter" | "cv",
): string[];
export function formatCssVarsStyleAttr(cssVars: Record<string, string>): string;
export function formatPageNumber(pageNum: number, style?: PageNumberingStyle): string;
export function findProjectConfigFile<T extends { path: string }>(project: {
	files: ReadonlyArray<T>;
}): T | undefined;
export function resolveOutputConfig(input?: ResolveOutputConfigInput): ResolvedOutputConfig;
export function mapRawClassToKind(
	rawClass: string,
): "article" | "report" | "book" | "beamer" | "letter" | "cv";
