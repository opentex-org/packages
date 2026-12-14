export interface TomlParseError {
	code: string;
	message: string;
	line: number;
	column: number;
	endColumn: number;
	hint?: string;
}

export interface TomlLocation {
	line: number;
	column: number;
	endColumn: number;
}

export interface TomlParseResult {
	data: Record<string, unknown>;
	errors: TomlParseError[];
	locations: Record<string, TomlLocation>;
}

export interface TomlSerializeOptions {
	sectionOrder?: string[];
	inlineTableKeys?: string[];
}

export interface TomlPatchOp {
	section: string[];
	key: string;
	value: unknown;
}

export function formatTomlValue(value: unknown): string;
export function parseToml(source: string): TomlParseResult;
export function serializeToml(obj: Record<string, unknown>, options?: TomlSerializeOptions): string;
export function patchToml(rawSource: string, ops: ReadonlyArray<TomlPatchOp>): string;
