import {
	type ChartSpec,
	generatePgfplotsLatex,
	parseCsvData,
	renderChartSvg,
	renderTikzPictureSvg,
} from "../src/index.js";
import { describe, expect, it } from "vitest";

describe("Data Visualization Engine", () => {
	describe("parseCsvData", () => {
		it("parses comma-delimited CSV with quoted fields, escaped quotes, trimming, and numeric coercion", () => {
			const raw = [
				'\uFEFF  model , "accuracy, %" , notes ',
				' "Baseline ""v1""" , 88.5 , "fast, small" ',
				"Transformer, 94.25, -1.5e2",
				"",
			].join("\r\n");

			const parsed = parseCsvData(raw);
			expect(parsed.headers).toEqual(["model", "accuracy, %", "notes"]);
			expect(parsed.rows).toEqual([
				{ model: 'Baseline "v1"', "accuracy, %": 88.5, notes: "fast, small" },
				{ model: "Transformer", "accuracy, %": 94.25, notes: -150 },
			]);
		});

		it("auto-detects tab-delimited TSV files", () => {
			const raw = "epoch\ttrain_loss\tval_loss\n1\t0.92\t1.04\n2\t0.51\t0.63\n";
			const parsed = parseCsvData(raw);

			expect(parsed.headers).toEqual(["epoch", "train_loss", "val_loss"]);
			expect(parsed.rows).toEqual([
				{ epoch: 1, train_loss: 0.92, val_loss: 1.04 },
				{ epoch: 2, train_loss: 0.51, val_loss: 0.63 },
			]);
		});

		it("returns empty structure for blank input", () => {
			expect(parseCsvData("   \n\t  ")).toEqual({ headers: [], rows: [] });
		});
	});

	describe("renderChartSvg", () => {
		it("renders publication-grade multi-series line chart with distinct dashes, markers, grid, and legend", () => {
			const spec: ChartSpec = {
				title: "Convergence Curve",
				xlabel: "Epoch",
				ylabel: "Loss",
				type: "line",
				grid: true,
				showLegend: true,
				series: [
					{
						name: "Train",
						type: "line",
						points: [
							{ x: 1, y: 1.2 },
							{ x: 2, y: 0.7 },
							{ x: 3, y: 0.35 },
						],
					},
					{
						name: "Validation",
						type: "line",
						points: [
							{ x: 1, y: 1.3 },
							{ x: 2, y: 0.85 },
							{ x: 3, y: 0.48 },
						],
					},
				],
			};

			const svg = renderChartSvg(spec);
			expect(svg).toContain('viewBox="0 0 600 340"');
			expect(svg).toContain("Convergence Curve");
			expect(svg).toContain("Epoch");
			expect(svg).toContain("Loss");
			expect(svg).toContain('class="chart-grid"');
			expect(svg).toContain('class="chart-legend"');
			expect(svg).toContain("Train");
			expect(svg).toContain("Validation");
			expect(svg).toContain("#171717");
			expect(svg).toContain("#525252");
			expect(svg).toContain('stroke-dasharray="6,3"');
			expect(svg).toContain("<circle");
			expect(svg).toContain("<rect");
			expect(svg).not.toContain("NaN");
		});

		it("renders grouped bars for multi-series bar charts with categorical x labels", () => {
			const spec: ChartSpec = {
				title: "Benchmark Throughput",
				xlabel: "Hardware",
				ylabel: "Samples/s",
				type: "bar",
				grid: true,
				showLegend: true,
				series: [
					{
						name: "FP32",
						type: "bar",
						points: [
							{ x: "CPU", y: 120 },
							{ x: "GPU", y: 840 },
						],
					},
					{
						name: "INT8",
						type: "bar",
						points: [
							{ x: "CPU", y: 260 },
							{ x: "GPU", y: 1480 },
						],
					},
				],
			};

			const svg = renderChartSvg(spec);
			expect(svg).toContain("Benchmark Throughput");
			expect(svg).toContain("CPU");
			expect(svg).toContain("GPU");
			// 2 categories * 2 series = 4 grouped data bars inside chart-series
			const seriesMatch = /<g class="chart-series"[^>]*>([\s\S]*?)<\/g>/.exec(svg);
			expect(seriesMatch).not.toBeNull();
			const barRects = seriesMatch![1]!.match(/<rect\b/g) ?? [];
			expect(barRects).toHaveLength(4);
			expect(svg).not.toContain("NaN");
		});

		it("renders scatter and area chart types cleanly", () => {
			const spec: ChartSpec = {
				title: "Mixed Overlay",
				xlabel: "X",
				ylabel: "Y",
				type: "area",
				grid: false,
				showLegend: true,
				series: [
					{
						name: "Band",
						type: "area",
						points: [
							{ x: 0, y: 1 },
							{ x: 1, y: 3 },
							{ x: 2, y: 2 },
						],
					},
					{
						name: "Samples",
						type: "scatter",
						points: [
							{ x: 0.5, y: 2.1 },
							{ x: 1.5, y: 2.7 },
						],
					},
				],
			};

			const svg = renderChartSvg(spec);
			expect(svg).toContain("<path d=");
			expect(svg).toContain('fill-opacity="0.14"');
			expect(svg).toContain("<polyline");
			expect(svg).not.toContain('class="chart-grid"');
		});
	});

	describe("renderTikzPictureSvg", () => {
		it("renders pgfplots coordinates plots with axis options and legends", () => {
			const tex = `
% Comment with \\addplot ignored
\\begin{axis}[
  title={Training Loss (\\%)},
  xlabel={Step},
  ylabel={Cross-Entropy},
  grid=both,
  xmin=0, xmax=4, ymin=0, ymax=2,
  legend entries={SGD, AdamW}
]
  \\addplot[color=blue] coordinates { (0, 1.8) (1, 1.1) (2, 0.6) (3, 0.35) };
  \\addplot[teal] coordinates { (0, 1.8) (1, 0.8) (2, 0.35) (3, 0.18) };
\\end{axis}
`;
			const svg = renderTikzPictureSvg(tex, []);
			expect(svg).toContain("Training Loss (%)");
			expect(svg).toContain("Step");
			expect(svg).toContain("Cross-Entropy");
			expect(svg).toContain("SGD");
			expect(svg).toContain("AdamW");
			expect(svg).toContain("#2563eb");
			expect(svg).toContain("#0f766e");
			expect(svg).toContain('class="chart-grid"');
			expect(svg.match(/<polyline\b/g)).toHaveLength(2);
		});

		it("resolves CSV and TSV table plots using normalized project file paths", () => {
			const files = [
				{
					path: "data/metrics.csv",
					content: "epoch,train,val\n1,0.9,1.0\n2,0.5,0.62\n3,0.28,0.41\n",
				},
				{
					path: "data/latency.tsv",
					content: "batch\tms\n1\t4.2\n8\t11.5\n32\t28.9\n",
				},
			];

			const csvTex = `
\\begin{axis}[title={CSV Metrics}, xlabel={Epoch}, ylabel={Loss}, grid=major]
  \\addplot table [x=epoch, y=train, col sep=comma] {./data/../data/metrics.csv};
  \\addplot table [x=epoch, y=val, col sep=comma] {data/metrics.csv};
  \\legend{Train Loss, Val Loss}
\\end{axis}
`;
			const csvSvg = renderTikzPictureSvg(csvTex, files);
			expect(csvSvg).toContain("CSV Metrics");
			expect(csvSvg).toContain("Train Loss");
			expect(csvSvg).toContain("Val Loss");
			expect(csvSvg.match(/<polyline\b/g)).toHaveLength(2);
			expect(csvSvg).not.toContain("Data file not found");

			const tsvTex = `
\\begin{axis}[title={TSV Latency}, only marks]
  \\addplot table [x=batch, y=ms, col sep=tab] {data/latency.tsv};
\\end{axis}
`;
			const tsvSvg = renderTikzPictureSvg(tsvTex, files);
			expect(tsvSvg).toContain("TSV Latency");
			expect(tsvSvg).toContain("<circle");
			expect(tsvSvg).not.toContain("NaN");
		});

		it("renders grouped ybar charts with symbolic x coords", () => {
			const tex = `
\\begin{axis}[
  ybar,
  title={Quarterly Revenue},
  symbolic x coords={Q1, Q2, Q3},
  xtick=data,
  grid=major
]
  \\addplot coordinates { (Q1, 12) (Q2, 18) (Q3, 25) };
  \\addlegendentry{2025}
  \\addplot coordinates { (Q1, 15) (Q2, 22) (Q3, 31) };
  \\addlegendentry{2026}
\\end{axis}
`;
			const svg = renderTikzPictureSvg(tex, []);
			expect(svg).toContain("Quarterly Revenue");
			expect(svg).toContain("Q1");
			expect(svg).toContain("Q2");
			expect(svg).toContain("Q3");
			expect(svg).toContain("2025");
			expect(svg).toContain("2026");
			const seriesMatch = /<g class="chart-series"[^>]*>([\s\S]*?)<\/g>/.exec(svg);
			expect(seriesMatch).not.toBeNull();
			expect((seriesMatch![1]!.match(/<rect\b/g) ?? []).length).toBe(6);
		});

		it("safely evaluates math expression plots like x^2 and sin(x) without eval", () => {
			const tex = `
\\begin{axis}[title={Functions}, xlabel={x}, ylabel={f(x)}, grid=major]
  \\addplot[domain=-2:2, samples=21] { x^2 };
  \\addlegendentry{x^2}
  \\addplot[domain=-3.14159:3.14159, samples=31] { sin(x) + 0.5*cos(2*x) };
  \\addlegendentry{trig}
  \\addplot[domain=0.1:2, samples=15] { ln(x) + sqrt(abs(-x)) + exp(-x) + deg(pi)/180 };
  \\addlegendentry{extra}
\\end{axis}
`;
			const svg = renderTikzPictureSvg(tex, []);
			expect(svg).toContain("Functions");
			expect(svg.match(/<polyline\b/g)).toHaveLength(3);
			expect(svg).not.toContain("NaN");

			// Malicious or non-math payloads must safely produce empty/no-data notice without throwing
			const unsafeTex = `
\\begin{axis}[title={Unsafe}]
  \\addplot[domain=0:1, samples=5] { globalThis.process.exit(1) };
\\end{axis}
`;
			const safeSvg = renderTikzPictureSvg(unsafeTex, []);
			expect(safeSvg).toContain("No plottable data points");
		});

		it("returns lightweight draft frame when draftMode is enabled", () => {
			const svg = renderTikzPictureSvg("\\begin{axis}\\addplot {x^2};\\end{axis}", [], {
				draftMode: true,
			});
			expect(svg).toContain("[Draft mode: pgfplots figure skipped]");
			expect(svg).toContain('class="tex-chart-svg tex-chart-draft"');
			expect(svg).not.toContain("<polyline");
		});

		it("renders a graceful vector notice showing parsed node labels for plain TikZ pictures", () => {
			const plainTikz = `
\\node[draw] (in) at (0,0) {Encoder};
\\node[draw] (mid) at (3,0) {Latent Space};
\\draw[->] (in) -- (mid) node[midway, above] {Projection};
`;
			const svg = renderTikzPictureSvg(plainTikz, []);
			expect(svg).toContain("TikZ Picture");
			expect(svg).toContain("Encoder");
			expect(svg).toContain("Latent Space");
			expect(svg).toContain("Projection");
		});

		it("escapes untrusted XSS payloads in titles, labels, series names, colors, and TikZ nodes", () => {
			const spec: ChartSpec = {
				title: '<script>alert("xss")</script>',
				xlabel: 'X" onload="evil()',
				ylabel: "<img src=x onerror=alert(1)>",
				type: "line",
				grid: true,
				showLegend: true,
				series: [
					{
						name: "<b>Series & 1</b>",
						type: "line",
						color: 'red" onclick="alert(1)',
						points: [
							{ x: "<svg/onload=alert(1)>", y: 10 },
							{ x: "Safe & Sound", y: 20 },
						],
					},
				],
			};

			const svg = renderChartSvg(spec);
			expect(svg).not.toContain("<script>");
			expect(svg).not.toContain("<img ");
			expect(svg).not.toContain("onclick=");
			expect(svg).not.toContain('" onload="');
			expect(svg).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
			expect(svg).toContain("X&quot; onload=&quot;evil()");
			expect(svg).toContain("&lt;img src=x onerror=alert(1)&gt;");
			expect(svg).toContain("&lt;svg/onload=ale");
			expect(svg).toContain("&lt;b&gt;Series &amp; 1&lt;/b&gt;");

			const tikzSvg = renderTikzPictureSvg("\\node at (0,0) {<script>evil()</script>};", []);
			expect(tikzSvg).not.toContain("<script>");
			expect(tikzSvg).toContain("&lt;script&gt;evil()");
		});
	});

	describe("generatePgfplotsLatex", () => {
		it("generates idiomatic coordinates figure LaTeX and round-trips through renderTikzPictureSvg", () => {
			const spec: ChartSpec = {
				title: "Accuracy (%) vs Model_Size & Depth",
				xlabel: "Architecture",
				ylabel: "Top-1 Accuracy (%)",
				type: "bar",
				grid: true,
				showLegend: true,
				caption: "Comparison of model families.",
				label: "fig:acc-compare",
				series: [
					{
						name: "Base",
						type: "bar",
						color: "#171717",
						points: [
							{ x: "Small", y: 76.4 },
							{ x: "Medium", y: 82.1 },
							{ x: "Large", y: 86.5 },
						],
					},
					{
						name: "Distilled",
						type: "bar",
						color: "#2563eb",
						points: [
							{ x: "Small", y: 79.0 },
							{ x: "Medium", y: 83.8 },
							{ x: "Large", y: 87.2 },
						],
					},
				],
			};

			const latex = generatePgfplotsLatex(spec);
			expect(latex).toContain("\\begin{figure}[ht]");
			expect(latex).toContain("\\begin{tikzpicture}");
			expect(latex).toContain("\\begin{axis}[");
			expect(latex).toContain("ybar");
			expect(latex).toContain("grid=major");
			expect(latex).toContain("symbolic x coords={Small, Medium, Large}");
			expect(latex).toContain(
				"\\addplot[color=#171717] coordinates { (Small, 76.4) (Medium, 82.1) (Large, 86.5) };",
			);
			expect(latex).toContain("\\caption{Comparison of model families.}");
			expect(latex).toContain("\\label{fig:acc-compare}");
			expect(latex).toContain("\\end{figure}");

			const roundTrippedSvg = renderTikzPictureSvg(latex, []);
			expect(roundTrippedSvg).toContain("Accuracy (%) vs Model_Size &amp; Depth");
			expect(roundTrippedSvg).toContain("Top-1 Accuracy (%)");
			expect(roundTrippedSvg).toContain("Base");
			expect(roundTrippedSvg).toContain("Distilled");
			expect(roundTrippedSvg).toContain("Small");
			expect(roundTrippedSvg).toContain("Large");
			const seriesMatch = /<g class="chart-series"[^>]*>([\s\S]*?)<\/g>/.exec(roundTrippedSvg);
			expect((seriesMatch![1]!.match(/<rect\b/g) ?? []).length).toBe(6);
		});

		it("generates \\addplot table LaTeX when csvPath is set and round-trips with project files", () => {
			const spec: ChartSpec = {
				title: "Scaling Law",
				xlabel: "tokens",
				ylabel: "loss",
				type: "line",
				grid: true,
				showLegend: true,
				csvPath: "data/scaling.csv",
				series: [
					{ name: "loss", type: "line", points: [] },
					{ name: "baseline", type: "line", points: [] },
				],
			};

			const latex = generatePgfplotsLatex(spec);
			expect(latex).toContain(
				"\\addplot table [x=tokens, y=loss, col sep=comma] {data/scaling.csv};",
			);
			expect(latex).toContain(
				"\\addplot table [x=tokens, y=baseline, col sep=comma] {data/scaling.csv};",
			);

			const svg = renderTikzPictureSvg(latex, [
				{
					path: "data/scaling.csv",
					content: "tokens,loss,baseline\n10,2.4,2.8\n100,1.7,2.1\n1000,1.1,1.6\n",
				},
			]);
			expect(svg).toContain("Scaling Law");
			expect(svg).toContain("loss");
			expect(svg).toContain("baseline");
			expect(svg.match(/<polyline\b/g)).toHaveLength(2);
			expect(svg).not.toContain("Data file not found");
		});
	});
});
