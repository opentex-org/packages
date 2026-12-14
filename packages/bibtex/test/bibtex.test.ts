import { describe, expect, it } from "vitest";
import {
	formatAuthors,
	formatBibliographyItem,
	formatInlineCitation,
	generateBibKey,
	parseBibTeX,
	serializeBibEntry,
} from "../src/index.js";

describe("@opentex/bibtex", () => {
	describe("parseBibTeX", () => {
		it("parses standard entries, accents, line numbers, comments, and # concatenation", () => {
			const source = `
% Leading comment
@string{neurips = "Advances in Neural Information Processing Systems"}

@inproceedings{vaswani2017attention,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  title = {{Attention Is All You Need}},
  booktitle = "Advances in " # {Neural Information Processing Systems},
  year = 2017,
  pages = {5998--6008},
  doi = {10.48550/arXiv.1706.03762},
}

@article{schrodinger1935,
  author = {Schr\\"odinger, Erwin and Garc\\'ia, Jos\\'e},
  title = {Die gegenw\\"artige Situation in der Quantenmechanik},
  journal = {Naturwissenschaften},
  year = {1935},
}
`;
			const entries = parseBibTeX(source, "references.bib");
			expect(entries).toHaveLength(2);

			const first = entries[0]!;
			expect(first.key).toBe("vaswani2017attention");
			expect(first.type).toBe("inproceedings");
			expect(first.file).toBe("references.bib");
			expect(first.line).toBe(5);
			expect(first.fields.title).toBe("Attention Is All You Need");
			expect(first.fields.booktitle).toBe("Advances in Neural Information Processing Systems");
			expect(first.fields.pages).toBe("5998–6008");
			expect(first.fields.year).toBe("2017");

			const second = entries[1]!;
			expect(second.fields.author).toBe("Schrödinger, Erwin and García, José");
			expect(second.fields.title).toContain("gegenwärtige");
		});

		it("blocks prototype pollution keys in BibTeX fields", () => {
			const malicious = `@misc{evil,
  __proto__ = {polluted},
  constructor = {bad},
  prototype = {bad},
  title = {Safe Title},
}`;
			const entries = parseBibTeX(malicious, "refs.bib");
			expect(entries).toHaveLength(1);
			const fields = entries[0]!.fields;
			expect(Object.getPrototypeOf(fields)).toBeNull();
			expect(fields.title).toBe("Safe Title");
			expect(Object.hasOwn(fields, "__proto__")).toBe(false);
			expect(Object.hasOwn(fields, "constructor")).toBe(false);
			expect(Object.hasOwn(fields, "prototype")).toBe(false);
		});
	});

	describe("formatAuthors", () => {
		it("normalizes Last, First order and joins 1, 2, and 3+ authors cleanly", () => {
			expect(formatAuthors("Knuth, Donald E.")).toBe("Donald E. Knuth");
			expect(formatAuthors("Knuth, Donald and Lamport, Leslie")).toBe(
				"Donald Knuth and Leslie Lamport",
			);
			expect(formatAuthors("Vaswani, Ashish and Shazeer, Noam and Parmar, Niki")).toBe(
				"Ashish Vaswani, Noam Shazeer, and Niki Parmar",
			);
		});
	});

	describe("formatInlineCitation and formatBibliographyItem", () => {
		const entries = parseBibTeX(
			`
@article{knuth1984literate,
  author = {Knuth, Donald E.},
  title = {Literate Programming},
  journal = {The Computer Journal},
  volume = {27},
  number = {2},
  pages = {97--111},
  year = {1984},
  doi = {10.1093/comjnl/27.2.97},
}
@inproceedings{vaswani2017,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  title = {Attention Is All You Need},
  booktitle = {NeurIPS},
  year = {2017},
}
`,
			"refs.bib",
		);
		const knuth = entries[0]!;
		const vaswani = entries[1]!;

		it("renders numeric (ieee, acm, plain) and author-year (apa, chicago) inline citations", () => {
			const ieee = formatInlineCitation(
				[{ key: knuth.key, num: 1, entry: knuth }],
				"ieee",
				"cite",
				"p. 99",
			);
			expect(ieee).toContain('[<a class="tex-cite"');
			expect(ieee).toContain(">1</a>, p. 99]");

			const apaParen = formatInlineCitation(
				[{ key: vaswani.key, num: 2, entry: vaswani }],
				"apa",
				"citep",
				"",
			);
			expect(apaParen).toContain("Vaswani et al., 2017");
			expect(apaParen).toContain('(<a class="tex-cite"');

			const apaNarr = formatInlineCitation(
				[{ key: knuth.key, num: 1, entry: knuth }],
				"apa",
				"citet",
				"p. 100",
			);
			expect(apaNarr).toContain("Knuth (1984, p. 100)");

			const chicago = formatInlineCitation(
				[{ key: knuth.key, num: 1, entry: knuth }],
				"chicago",
				"cite",
				"",
			);
			expect(chicago).toContain("Knuth 1984");
		});

		it("formats bibliography entries across all 5 citation styles and escapes XSS payloads", () => {
			for (const style of ["ieee", "apa", "chicago", "acm", "plain"] as const) {
				const html = formatBibliographyItem(knuth, 1, style);
				expect(html).toContain("Literate Programming");
				expect(html).toContain("The Computer Journal");
				expect(html).toContain("https://doi.org/10.1093/comjnl/27.2.97");
			}

			const xssEntry = {
				key: "evil",
				type: "misc",
				file: "refs.bib",
				line: 1,
				fields: {
					author: "<script>alert(1)</script>",
					title: 'Bad "Title"',
					url: "javascript:alert(1)",
				},
			};
			const html = formatBibliographyItem(xssEntry, 1, "ieee");
			expect(html).not.toContain("<script>");
			expect(html).not.toContain("javascript:");
			expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		});
	});

	describe("serializeBibEntry and generateBibKey", () => {
		it("round-trips serialized BibTeX entries safely and strips unbalanced braces", () => {
			const serialized = serializeBibEntry({
				key: "knuth 1984!",
				type: "@Article",
				fields: {
					title: "The {TeX}book } unmatched {",
					author: "Donald E. Knuth\\",
					year: "1984",
					__proto__: "pollute",
				},
			});
			expect(serialized).toContain("@article{knuth_1984!,");
			expect(serialized).not.toContain("__proto__");

			const parsed = parseBibTeX(serialized, "roundtrip.bib");
			expect(parsed).toHaveLength(1);
			expect(parsed[0]!.fields.author).toBe("Donald E. Knuth");
			expect(parsed[0]!.fields.year).toBe("1984");
		});

		it("generates canonical citation keys skipping stop words and diacritics", () => {
			expect(generateBibKey("Garc\\'ia, María", "2025", "On the Dynamics of Neural Scaling")).toBe(
				"garcia2025dynamics",
			);
			expect(
				generateBibKey("Ashish Vaswani and Noam Shazeer", "2017", "Attention Is All You Need"),
			).toBe("vaswani2017attention");
		});
	});
});
