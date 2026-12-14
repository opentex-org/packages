export type CitationStyle = "ieee" | "apa" | "chicago" | "acm" | "plain";

export interface BibEntry {
	key: string;
	type: string;
	fields: Record<string, string>;
	file: string;
	line: number;
}
