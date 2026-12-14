import { parseBibTeX } from "@opentex/bibtex";
import {
	type ResolvedOutputConfig,
	findProjectConfigFile,
	resolveOutputConfig,
} from "@opentex/config";
import { type CompileResult, type Project, stripLineComment } from "@opentex/engine";

export type VenueProfileId =
	| "neurips"
	| "iclr"
	| "icml"
	| "cvpr"
	| "acl"
	| "nature"
	| "ieee"
	| "arxiv";

export interface VenueProfile {
	id: VenueProfileId;
	label: string;
	pageLimit: number | null;
	doubleBlindDefault: boolean;
	note: string;
}

export const VENUE_PROFILES: ReadonlyArray<VenueProfile> = [
	{
		id: "neurips",
		label: "NeurIPS (9p · Double-Blind)",
		pageLimit: 9,
		doubleBlindDefault: true,
		note: "9 content pages excluding references & checklist; strict double-blind anonymization.",
	},
	{
		id: "iclr",
		label: "ICLR (10p · Double-Blind)",
		pageLimit: 10,
		doubleBlindDefault: true,
		note: "10 content pages on OpenReview; anonymous author block & reproducibility statement.",
	},
	{
		id: "icml",
		label: "ICML (8p · Double-Blind)",
		pageLimit: 8,
		doubleBlindDefault: true,
		note: "8 content pages excluding references & impact statement; double-blind review.",
	},
	{
		id: "cvpr",
		label: "CVPR / ICCV / ECCV (8p · Double-Blind)",
		pageLimit: 8,
		doubleBlindDefault: true,
		note: "8 content pages two-column excluding references; strip author names and repo links.",
	},
	{
		id: "acl",
		label: "ACL / EMNLP (8p · Double-Blind)",
		pageLimit: 8,
		doubleBlindDefault: true,
		note: "8 pages long paper (+ Limitations & Ethics); strict anonymous submission.",
	},
	{
		id: "nature",
		label: "Nature / PNAS (5p · Journal)",
		pageLimit: 5,
		doubleBlindDefault: false,
		note: "Compact high-impact journal article with data availability and crisp figures.",
	},
	{
		id: "ieee",
		label: "IEEE / ACM / USENIX (10p)",
		pageLimit: 10,
		doubleBlindDefault: false,
		note: "Standard proceedings / transactions submission up to 10 pages.",
	},
	{
		id: "arxiv",
		label: "arXiv Camera-Ready (No Cap)",
		pageLimit: null,
		doubleBlindDefault: false,
		note: "Camera-ready preprint with author affiliations, flattened source tree, and zero warnings.",
	},
];

export type PreflightStatus = "pass" | "warn" | "fail";

export interface PreflightFinding {
	message: string;
	file?: string;
	line?: number;
}

export interface PreflightCheck {
	id: string;
	title: string;
	status: PreflightStatus;
	summary: string;
	findings: PreflightFinding[];
}

export interface PreflightReport {
	profile: VenueProfile;
	doubleBlind: boolean;
	activeProfile?: string;
	failOnWarnings?: boolean;
	ignoreDraftMarkers?: boolean;
	score: number;
	ready: boolean;
	passCount: number;
	warnCount: number;
	failCount: number;
	checks: PreflightCheck[];
}

export interface PreflightOptions {
	profileId?: VenueProfileId;
	doubleBlind?: boolean;
	activeProfile?: string;
	pageLimit?: number | null;
	failOnWarnings?: boolean;
	ignoreDraftMarkers?: boolean;
}

export interface ResolvedPreflightSettings {
	profileId: VenueProfileId;
	pageLimit: number | null;
	doubleBlind: boolean;
	failOnWarnings: boolean;
	ignoreDraftMarkers: boolean;
	activeProfile: string;
	outputConfig: ResolvedOutputConfig;
}

const VALID_VENUE_ID_SET = new Set<string>(VENUE_PROFILES.map((p) => p.id));

function isVenueProfileId(value: unknown): value is VenueProfileId {
	return typeof value === "string" && VALID_VENUE_ID_SET.has(value);
}

function getResolvedProjectOutputConfig(
	project: Project,
	compileResult?: CompileResult | null,
	activeProfileOverride?: string,
): ResolvedOutputConfig {
	const requestedProfile = (
		activeProfileOverride ??
		project.activeProfile ??
		project.compileConfig?.activeProfile ??
		""
	).trim();
	if (
		compileResult?.outputConfig &&
		(!requestedProfile || compileResult.outputConfig.activeProfile === requestedProfile)
	) {
		return compileResult.outputConfig;
	}
	const configFile = findProjectConfigFile(project);
	return resolveOutputConfig({
		tomlText: configFile?.content,
		activeProfile: requestedProfile || undefined,
		projectCompileConfig: project.compileConfig as Record<string, unknown> | undefined,
		inlineMeta: compileResult?.metadata.inlineConfig,
	});
}

function inferVenueFromProjectMetadata(project: Project): VenueProfileId {
	const id = `${project.templateId ?? ""} ${project.name}`.toLowerCase();
	if (id.includes("neurips")) return "neurips";
	if (id.includes("iclr")) return "iclr";
	if (id.includes("icml")) return "icml";
	if (id.includes("cvpr") || id.includes("eccv") || id.includes("iccv")) return "cvpr";
	if (id.includes("acl") || id.includes("emnlp")) return "acl";
	if (id.includes("nature") || id.includes("pnas") || id.includes("science")) return "nature";
	if (
		id.includes("ieee") ||
		id.includes("acm") ||
		id.includes("usenix") ||
		id.includes("sigcomm")
	) {
		return "ieee";
	}
	return "arxiv";
}

export function inferVenueProfileId(project: Project, activeProfile?: string): VenueProfileId {
	const configFile = findProjectConfigFile(project);
	if (configFile || activeProfile || project.activeProfile) {
		const resolved = getResolvedProjectOutputConfig(project, null, activeProfile);
		const configuredVenue = resolved.config.preflight.venue;
		if (configuredVenue !== "auto" && isVenueProfileId(configuredVenue)) {
			return configuredVenue;
		}
	}
	return inferVenueFromProjectMetadata(project);
}

export function resolvePreflightDefaults(
	project: Project,
	compileResult: CompileResult | null = null,
	activeProfile?: string,
): ResolvedPreflightSettings {
	const outputConfig = getResolvedProjectOutputConfig(project, compileResult, activeProfile);
	const pf = outputConfig.config.preflight;
	const profileId =
		pf.venue !== "auto" && isVenueProfileId(pf.venue)
			? pf.venue
			: inferVenueFromProjectMetadata(project);
	const baseProfile = getVenueProfile(profileId);
	const pageLimit =
		typeof pf.pageLimit === "number" && Number.isFinite(pf.pageLimit) && pf.pageLimit > 0
			? pf.pageLimit
			: baseProfile.pageLimit;
	const doubleBlind =
		typeof pf.doubleBlind === "boolean"
			? pf.doubleBlind
			: outputConfig.config.structure.anonymous
				? true
				: baseProfile.doubleBlindDefault;
	return {
		profileId,
		pageLimit,
		doubleBlind,
		failOnWarnings: Boolean(pf.failOnWarnings),
		ignoreDraftMarkers: Boolean(pf.ignoreDraftMarkers),
		activeProfile: outputConfig.activeProfile,
		outputConfig,
	};
}

export function getVenueProfile(id: VenueProfileId): VenueProfile {
	return VENUE_PROFILES.find((p) => p.id === id) ?? VENUE_PROFILES[VENUE_PROFILES.length - 1]!;
}

const DRAFT_MARKER_RE = /\b(TODO|FIXME|XXX|TBD|TK)\b|\[citation needed\]|\\textcolor\{red\}/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const REPO_URL_RE =
	/https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\/[A-Za-z0-9_.-]+/i;
const THANKS_RE = /\\thanks\{|\\section\*?\{Acknowledgements?\}|^\s*#{1,6}\s+Acknowledgements?\b/i;

export function runSubmissionPreflight(
	project: Project,
	compileResult: CompileResult | null,
	options: PreflightOptions = {},
): PreflightReport {
	const defaults = resolvePreflightDefaults(project, compileResult, options.activeProfile);
	const baseProfile = getVenueProfile(options.profileId ?? defaults.profileId);
	const configuredPageLimit =
		options.pageLimit !== undefined
			? options.pageLimit
			: options.profileId !== undefined && options.profileId !== defaults.profileId
				? typeof defaults.outputConfig.config.preflight.pageLimit === "number" &&
					defaults.outputConfig.config.preflight.pageLimit > 0
					? defaults.outputConfig.config.preflight.pageLimit
					: baseProfile.pageLimit
				: defaults.pageLimit;
	const profile: VenueProfile =
		configuredPageLimit !== baseProfile.pageLimit
			? { ...baseProfile, pageLimit: configuredPageLimit }
			: baseProfile;
	const configDoubleBlind = defaults.outputConfig.config.preflight.doubleBlind;
	const doubleBlind =
		options.doubleBlind !== undefined
			? options.doubleBlind
			: typeof configDoubleBlind === "boolean"
				? configDoubleBlind
				: defaults.outputConfig.config.structure.anonymous
					? true
					: baseProfile.doubleBlindDefault;
	const failOnWarnings = options.failOnWarnings ?? defaults.failOnWarnings;
	const ignoreDraftMarkers = options.ignoreDraftMarkers ?? defaults.ignoreDraftMarkers;
	const checks: PreflightCheck[] = [];

	// 1. Compiler cleanliness
	const diagnostics = compileResult?.diagnostics ?? [];
	const errors = diagnostics.filter((d) => d.severity === "error");
	const warnings = diagnostics.filter((d) => d.severity === "warning");
	checks.push({
		id: "compiler",
		title: "Compiler Diagnostics",
		status: errors.length > 0 ? "fail" : warnings.length > 0 ? "warn" : "pass",
		summary:
			errors.length > 0
				? `${errors.length} error${errors.length === 1 ? "" : "s"} and ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`
				: warnings.length > 0
					? `0 errors, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`
					: "Zero errors and zero warnings",
		findings: diagnostics.slice(0, 8).map((d) => ({
			message: `[${d.code}] ${d.message}`,
			file: d.file,
			line: d.line,
		})),
	});

	// 2. Page & Word Budget
	const pageEst = compileResult?.stats.pageEstimate ?? 0;
	const wordCount = compileResult?.stats.wordCount ?? 0;
	if (profile.pageLimit !== null) {
		const overLimit = pageEst > profile.pageLimit;
		const nearLimit = !overLimit && pageEst === profile.pageLimit;
		checks.push({
			id: "budget",
			title: "Venue Page Budget",
			status: overLimit ? "fail" : nearLimit ? "warn" : "pass",
			summary: overLimit
				? `Estimated ~${pageEst} pages exceeds ${profile.pageLimit}-page limit (${wordCount.toLocaleString()} words)`
				: `Estimated ~${pageEst} / ${profile.pageLimit} pages (${wordCount.toLocaleString()} words)`,
			findings: overLimit
				? [
						{
							message: `Trim ~${pageEst - profile.pageLimit} page${pageEst - profile.pageLimit === 1 ? "" : "s"} or move proofs/ablations to the appendix.`,
						},
					]
				: [],
		});
	} else {
		checks.push({
			id: "budget",
			title: "Document Length",
			status: wordCount < 50 ? "warn" : "pass",
			summary: `~${pageEst} pages · ${wordCount.toLocaleString()} words (no hard cap for ${profile.label})`,
			findings: wordCount < 50 ? [{ message: "Document body looks very short (< 50 words)." }] : [],
		});
	}

	// 3. Citations & BibTeX Hygiene
	const missingCites = diagnostics.filter((d) => d.code.includes("CITE"));
	const citedKeys = new Set<string>();
	for (const file of project.files) {
		if (file.kind !== "tex" && file.kind !== "md") continue;
		const src =
			file.kind === "tex"
				? file.content
						.split(/\r?\n/)
						.map((line) => stripLineComment(line))
						.join("\n")
				: file.content.replace(/```[\s\S]*?```/g, "");
		for (const m of src.matchAll(/\\cite[a-zA-Z*]*\s*(?:\[[^\]]*\]\s*)*\{([^}]+)\}/g)) {
			for (const rawKey of (m[1] ?? "").split(",")) {
				const k = rawKey.trim();
				if (k) citedKeys.add(k);
			}
		}
		let bracketPos = 0;
		while (bracketPos < src.length) {
			const openIdx = src.indexOf("[", bracketPos);
			if (openIdx === -1) break;
			const closeIdx = src.indexOf("]", openIdx + 1);
			if (closeIdx === -1) break;
			const inner = src.slice(openIdx + 1, closeIdx);
			if (inner.includes("@")) {
				for (const km of inner.matchAll(/@([A-Za-z0-9_:-]+)/g)) {
					const k = km[1]?.trim();
					if (k && !/^(?:sec|eq|fig|tab|thm):/i.test(k)) citedKeys.add(k);
				}
			}
			bracketPos = closeIdx + 1;
		}
		if (file.kind === "md") {
			// Also capture narrative Pandoc/Quarto citations (@key) outside emails and cross-refs
			for (const nm of src.matchAll(/(?:^|[^A-Za-z0-9._%+-])@([A-Za-z][A-Za-z0-9_:-]*)/g)) {
				const k = (nm[1] ?? "").replace(/[.:-]+$/, "").trim();
				if (k && !/^(?:sec|eq|fig|tab|thm):/i.test(k)) citedKeys.add(k);
			}
		}
	}
	const allBibEntries = project.files
		.filter((f) => f.kind === "bib" || f.path.toLowerCase().endsWith(".bib"))
		.flatMap((f) => parseBibTeX(f.content, f.path));
	const unusedBib = allBibEntries.filter((entry) => !citedKeys.has(entry.key));
	const citeFindings: PreflightFinding[] = [
		...missingCites.map((d) => ({ message: d.message, file: d.file, line: d.line })),
		...unusedBib.slice(0, 6).map((b) => ({
			message: `Unused BibTeX entry "${b.key}" in ${b.file}`,
			file: b.file,
			line: b.line,
		})),
	];
	checks.push({
		id: "citations",
		title: "Citations & BibTeX Hygiene",
		status: missingCites.length > 0 ? "fail" : unusedBib.length > 0 ? "warn" : "pass",
		summary:
			missingCites.length > 0
				? `${missingCites.length} unresolved citation${missingCites.length === 1 ? "" : "s"}`
				: unusedBib.length > 0
					? `${citedKeys.size} cited · ${unusedBib.length} unused .bib entr${unusedBib.length === 1 ? "y" : "ies"}`
					: `${citedKeys.size} citation${citedKeys.size === 1 ? "" : "s"} verified against bibliography`,
		findings: citeFindings,
	});

	// 4. Cross-References
	const missingRefs = diagnostics.filter(
		(d) => d.code.includes("REF") || d.code.includes("DUPLICATE_LABEL"),
	);
	const labelCount = compileResult?.labels.length ?? 0;
	checks.push({
		id: "refs",
		title: "Cross-References & Labels",
		status: missingRefs.length > 0 ? "fail" : "pass",
		summary:
			missingRefs.length > 0
				? `${missingRefs.length} unresolved or duplicate reference${missingRefs.length === 1 ? "" : "s"}`
				: `${labelCount} anchor label${labelCount === 1 ? "" : "s"} resolved cleanly`,
		findings: missingRefs.slice(0, 6).map((d) => ({
			message: d.message,
			file: d.file,
			line: d.line,
		})),
	});

	// 5. Figures & Media Integrity
	const html = compileResult?.html ?? "";
	const placeholderCount = (html.match(/tex-figure-placeholder/g) ?? []).length;
	checks.push({
		id: "media",
		title: "Figures & Assets",
		status: placeholderCount > 0 ? "fail" : "pass",
		summary:
			placeholderCount > 0
				? `${placeholderCount} missing figure or draft placeholder${placeholderCount === 1 ? "" : "s"} in output`
				: "All referenced figures and vector graphics resolved",
		findings:
			placeholderCount > 0
				? [
						{
							message: "Upload missing figure assets or turn off Draft Mode before final export.",
						},
					]
				: [],
	});

	// 6. Draft Markers (TODO / FIXME / XXX / red review text)
	const draftFindings: PreflightFinding[] = [];
	const proseFiles = project.files.filter((f) => f.kind === "tex" || f.kind === "md");
	if (!ignoreDraftMarkers) {
		for (const file of proseFiles) {
			const lines = file.content.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				const raw = lines[i] ?? "";
				const stripped = file.kind === "tex" ? stripLineComment(raw) : raw;
				const match = stripped.match(DRAFT_MARKER_RE);
				if (match) {
					draftFindings.push({
						message: `Draft marker "${match[0]}" found in ${file.path}:${i + 1}`,
						file: file.path,
						line: i + 1,
					});
				}
			}
		}
	}
	checks.push({
		id: "drafts",
		title: "Draft Markers & Cleanup",
		status: ignoreDraftMarkers ? "pass" : draftFindings.length > 0 ? "warn" : "pass",
		summary: ignoreDraftMarkers
			? "Draft marker scan bypassed (ignore_draft_markers enabled)"
			: draftFindings.length > 0
				? `${draftFindings.length} unresolved draft marker${draftFindings.length === 1 ? "" : "s"} (TODO/FIXME/TBD)`
				: "No TODO, FIXME, or red review markers found",
		findings: draftFindings.slice(0, 8),
	});

	// 7. Double-Blind Anonymization Check
	if (doubleBlind) {
		const anonFindings: PreflightFinding[] = [];
		for (const file of proseFiles) {
			const lines = file.content.split(/\r?\n/);
			const hasFrontmatter =
				file.kind === "md" &&
				lines[0]?.trim() === "---" &&
				lines.slice(1).some((l) => l.trim() === "---");
			let inFrontmatter = hasFrontmatter;
			let activeFrontmatterField: "author" | "institute" | null = null;

			for (let i = 0; i < lines.length; i++) {
				const raw = lines[i] ?? "";
				const stripped = file.kind === "tex" ? stripLineComment(raw) : raw;

				if (file.kind === "md" && inFrontmatter) {
					if (i > 0 && raw.trim() === "---") {
						inFrontmatter = false;
						activeFrontmatterField = null;
						continue;
					}
					if (i > 0) {
						const fieldMatch = raw.match(/^\s*(authors?|institute|affiliations?)\s*:\s*(.*)$/i);
						if (fieldMatch) {
							const key = fieldMatch[1]!.toLowerCase();
							const value = fieldMatch[2]!
								.trim()
								.replace(/^["']|["']$/g, "")
								.trim();
							const fieldKind = key.startsWith("author") ? "author" : "institute";
							if (value && value !== "[]" && !/anonymous/i.test(value)) {
								anonFindings.push({
									message: `Frontmatter ${fieldMatch[1]} does not mention "Anonymous" in ${file.path}:${i + 1}`,
									file: file.path,
									line: i + 1,
								});
								activeFrontmatterField = null;
							} else {
								activeFrontmatterField = value ? null : fieldKind;
							}
						} else if (activeFrontmatterField && /^\s*-\s+(.+)$/.test(raw)) {
							const itemVal = raw
								.replace(/^\s*-\s+/, "")
								.trim()
								.replace(/^["']|["']$/g, "");
							if (itemVal && !/anonymous/i.test(itemVal)) {
								anonFindings.push({
									message: `Frontmatter ${activeFrontmatterField} entry does not mention "Anonymous" in ${file.path}:${i + 1}`,
									file: file.path,
									line: i + 1,
								});
							}
						} else if (/^\s*[A-Za-z0-9_-]+\s*:/.test(raw)) {
							activeFrontmatterField = null;
						}
					}
				}

				if (EMAIL_RE.test(stripped)) {
					anonFindings.push({
						message: `Possible identifying email address in ${file.path}:${i + 1}`,
						file: file.path,
						line: i + 1,
					});
				}
				if (REPO_URL_RE.test(stripped)) {
					anonFindings.push({
						message: `Non-anonymous repository URL in ${file.path}:${i + 1} (use an anonymous mirror for review)`,
						file: file.path,
						line: i + 1,
					});
				}
				if (THANKS_RE.test(stripped)) {
					anonFindings.push({
						message: `Acknowledgements or \\thanks block detected in ${file.path}:${i + 1}`,
						file: file.path,
						line: i + 1,
					});
				}
				if (/\\author\{/.test(stripped) && !/anonymous/i.test(stripped)) {
					anonFindings.push({
						message: `\\author{...} does not mention "Anonymous" in ${file.path}:${i + 1}`,
						file: file.path,
						line: i + 1,
					});
				}
			}
		}
		checks.push({
			id: "anonymization",
			title: "Double-Blind Anonymization",
			status: anonFindings.length > 0 ? "warn" : "pass",
			summary:
				anonFindings.length > 0
					? `${anonFindings.length} potential deanonymization leak${anonFindings.length === 1 ? "" : "s"}`
					: "Author block, URLs, and acknowledgements pass anonymization scan",
			findings: anonFindings.slice(0, 8),
		});
	}

	const passCount = checks.filter((c) => c.status === "pass").length;
	const warnCount = checks.filter((c) => c.status === "warn").length;
	const failCount = checks.filter((c) => c.status === "fail").length;
	const weighted = passCount + warnCount * 0.5;
	const score = checks.length > 0 ? Math.round((weighted / checks.length) * 100) : 100;

	return {
		profile,
		doubleBlind,
		activeProfile: defaults.activeProfile,
		failOnWarnings,
		ignoreDraftMarkers,
		score,
		ready: failCount === 0 && (!failOnWarnings || warnCount === 0),
		passCount,
		warnCount,
		failCount,
		checks,
	};
}

/**
 * Formats a PreflightReport into a timestamped Markdown sign-off document
 * suitable for lab submission trackers, PRs, or advisor reviews (OpenTeX Lab).
 */
export function formatPreflightMarkdownReport(
	projectName: string,
	report: PreflightReport,
): string {
	const lines: string[] = [
		`# Camera-Ready Submission Audit — ${projectName}`,
		"",
		`- **Venue Profile:** ${report.profile.label}`,
		...(report.activeProfile && report.activeProfile !== "default"
			? [`- **Output Profile:** ${report.activeProfile}`]
			: []),
		`- **Double-Blind Enforced:** ${report.doubleBlind ? "Yes" : "No"}`,
		...(report.failOnWarnings ? ["- **Strict Mode:** Fail on warnings"] : []),
		`- **Readiness Score:** ${report.score}% (${report.passCount} pass · ${report.warnCount} warn · ${report.failCount} fail)`,
		`- **Generated:** ${new Date().toISOString()}`,
		"",
		"## Audit Breakdown",
		"",
		"| Check | Status | Summary |",
		"| :--- | :--- | :--- |",
	];

	for (const check of report.checks) {
		lines.push(`| ${check.title} | ${check.status.toUpperCase()} | ${check.summary} |`);
	}

	const findings = report.checks.flatMap((c) => c.findings.map((f) => ({ check: c.title, ...f })));
	if (findings.length > 0) {
		lines.push("", "## Action Items", "");
		for (const f of findings) {
			const loc = f.file && typeof f.line === "number" ? ` (\`${f.file}:${f.line}\`)` : "";
			lines.push(`- [ ] **${f.check}:** ${f.message}${loc}`);
		}
	} else {
		lines.push("", "## Sign-Off", "", "- [x] All deterministic submission checks passed cleanly.");
	}

	return `${lines.join("\n")}\n`;
}
