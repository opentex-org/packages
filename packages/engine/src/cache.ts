import type { BibEntry } from "@opentex/bibtex";
import type { ParsedProjectConfigResult } from "@opentex/config";
import type { Diagnostic } from "./types.js";

/**
 * Computes a deterministic 32-bit FNV-1a hash encoded as an 8-char hex string.
 */
export function hashString(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Computes a canonical fingerprint for a macro definition map so any added,
 * removed, or edited macro invalidates cached KaTeX outputs deterministically.
 */
export function hashMacros(macros: Record<string, string>): string {
	const keys = Object.keys(macros);
	if (keys.length === 0) return "0";
	keys.sort();
	let combined = "";
	for (const key of keys) {
		combined += `${key}=${macros[key] ?? ""}\0`;
	}
	return hashString(combined);
}

/**
 * Computes a deterministic fingerprint over all data/table files in a project
 * that pgfplots/TikZ charts may read via `\addplot table`.
 */
export function hashDataFiles(
	files: ReadonlyArray<{ path: string; kind?: string; content: string }>,
): string {
	const relevant = files.filter(
		(f) => f.kind === "data" || f.kind === "text" || /\.(?:csv|tsv|dat|txt)$/i.test(f.path),
	);
	if (relevant.length === 0) return "0";
	const sorted = [...relevant].sort((a, b) => a.path.localeCompare(b.path));
	let combined = "";
	for (const file of sorted) {
		combined += `${file.path}:${file.content.length}:${hashString(file.content)}\0`;
	}
	return hashString(combined);
}

/**
 * Bounded least-recently-used cache backed by JavaScript Map insertion order.
 * Pure TypeScript with zero DOM dependency.
 */
export class LruCache<K, V> {
	private readonly store = new Map<K, V>();
	private readonly maxEntries: number;

	constructor(maxEntries: number) {
		this.maxEntries = Math.max(1, Math.floor(maxEntries));
	}

	public get size(): number {
		return this.store.size;
	}

	public get(key: K): V | undefined {
		if (!this.store.has(key)) return undefined;
		const value = this.store.get(key)!;
		// Refresh entry recency
		this.store.delete(key);
		this.store.set(key, value);
		return value;
	}

	public set(key: K, value: V): void {
		if (this.store.has(key)) {
			this.store.delete(key);
		} else if (this.store.size >= this.maxEntries) {
			const oldest = this.store.keys().next();
			if (!oldest.done) {
				this.store.delete(oldest.value);
			}
		}
		this.store.set(key, value);
	}

	public clear(): void {
		this.store.clear();
	}
}

/** Keyed by `${displayMode ? 1 : 0}:${macroHash}:${tex}`. */
export const katexCache = new LruCache<string, string>(1200);

/** Keyed by `${file}:${contentHash}`. */
export const bibtexCache = new LruCache<string, BibEntry[]>(200);

/** Keyed by `${draftMode ? 1 : 0}:${dataHash}:${rawBody}`. */
export const tikzCache = new LruCache<string, string>(200);

/** Keyed by `${file}:${contentHash}`. */
export const lintCache = new LruCache<string, Diagnostic[]>(300);

/** Keyed by content hash of `opentex.toml`. */
export const outputConfigCache = new LruCache<string, ParsedProjectConfigResult>(100);

/** Clears all compiler-resident caches (for deterministic tests and resets). */
export function clearCompilerCaches(): void {
	katexCache.clear();
	bibtexCache.clear();
	tikzCache.clear();
	lintCache.clear();
	outputConfigCache.clear();
}
