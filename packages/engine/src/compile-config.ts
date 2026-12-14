import type {
	CitationStyle,
	CompileConfig,
	DocumentFontFamily,
	EngineId,
	TexFlavor,
} from "./types.js";

export const DEFAULT_COMPILE_CONFIG: CompileConfig = {
	engineId: "opentex-fast",
	texFlavor: "pdflatex",
	citationStyle: "ieee",
	paperSize: "a4",
	documentFont: "auto",
	documentFontSize: "auto",
	draftMode: false,
	strictLint: false,
	remoteEndpoint: "",
	customMacros: {},
};

const VALID_ENGINE_IDS = new Set<EngineId>(["opentex-fast", "remote-tex"]);
const VALID_TEX_FLAVORS = new Set<TexFlavor>(["pdflatex", "xelatex", "lualatex"]);
const VALID_CITATION_STYLES = new Set<CitationStyle>(["ieee", "apa", "chicago", "acm", "plain"]);
const VALID_DOCUMENT_FONTS = new Set<"auto" | DocumentFontFamily>([
	"auto",
	"computer-modern",
	"stix",
	"source-serif",
	"ibm-plex-sans",
]);
const VALID_DOCUMENT_FONT_SIZES = new Set<"auto" | 10 | 11 | 12>(["auto", 10, 11, 12]);
const VALID_EXT_LINT_SEVERITIES = new Set<"error" | "warning" | "info">([
	"error",
	"warning",
	"info",
]);
const VALID_EXT_ENV_ACCENTS = new Set<"neutral" | "info" | "warning" | "success" | "danger">([
	"neutral",
	"info",
	"warning",
	"success",
	"danger",
]);

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_CUSTOM_MACROS = 200;
const MAX_MACRO_KEY_LENGTH = 64;
const MAX_MACRO_BODY_LENGTH = 4096;

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/]+=*$/i;

export function isSafeImageDataUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return false;
	if (!SAFE_IMAGE_DATA_URL_RE.test(trimmed)) return false;
	if (/["'<>]/.test(trimmed)) return false;
	for (let i = 0; i < trimmed.length; i++) {
		const code = trimmed.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return false;
	}
	return true;
}

export function sanitizeImageDataUrl(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return isSafeImageDataUrl(trimmed) ? trimmed : undefined;
}

function sanitizeMacros(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	let count = 0;
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (count >= MAX_CUSTOM_MACROS) break;
		const key = k.trim();
		if (
			typeof v === "string" &&
			key.length > 0 &&
			key.length <= MAX_MACRO_KEY_LENGTH &&
			!FORBIDDEN_RECORD_KEYS.has(key) &&
			v.length <= MAX_MACRO_BODY_LENGTH
		) {
			out[key] = v;
			count++;
		}
	}
	return out;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
	const parts = host.split(".");
	if (parts.length !== 4) return null;
	const nums: number[] = [];
	for (const part of parts) {
		if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
		const val = Number.parseInt(part, 10);
		if (val < 0 || val > 255) return null;
		nums.push(val);
	}
	return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isPrivateIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
	if (a === 0) return true;
	if (a === 10) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 0 && c === 0) return true;
	if (a === 192 && b === 0 && c === 2) return true;
	if (a === 192 && b === 168) return true;
	if (a === 198 && (b === 18 || b === 19)) return true;
	if (a === 198 && b === 51 && c === 100) return true;
	if (a === 203 && b === 0 && c === 113) return true;
	if (a >= 224) return true;
	return false;
}

function parseIpv6Hextets(rawHost: string): number[] | null {
	let host = rawHost.toLowerCase();
	if (host.startsWith("[") && host.endsWith("]")) {
		host = host.slice(1, -1);
	}
	const zoneIdx = host.indexOf("%");
	if (zoneIdx !== -1) host = host.slice(0, zoneIdx);
	if (!host.includes(":")) return null;

	let ipv4SuffixHextets: number[] | null = null;
	const lastColon = host.lastIndexOf(":");
	const tail = host.slice(lastColon + 1);
	if (tail.includes(".")) {
		const octets = parseIpv4Octets(tail);
		if (!octets) return null;
		ipv4SuffixHextets = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
		host = host.slice(0, lastColon);
	}

	const doubleColonParts = host.split("::");
	if (doubleColonParts.length > 2) return null;

	const parseGroupList = (segment: string): number[] | null => {
		if (!segment) return [];
		const groups = segment.split(":");
		const parsed: number[] = [];
		for (const g of groups) {
			if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
			parsed.push(Number.parseInt(g, 16));
		}
		return parsed;
	};

	const left = parseGroupList(doubleColonParts[0] ?? "");
	const right = doubleColonParts.length === 2 ? parseGroupList(doubleColonParts[1] ?? "") : [];
	if (!left || !right) return null;

	const suffix = ipv4SuffixHextets ?? [];
	const totalProvided = left.length + right.length + suffix.length;
	if (doubleColonParts.length === 1) {
		if (totalProvided !== 8) return null;
		return [...left, ...suffix];
	}
	if (totalProvided >= 8) return null;
	const zeros = new Array<number>(8 - totalProvided).fill(0);
	return [...left, ...zeros, ...right, ...suffix];
}

function isPrivateIpv6Hextets(h: number[]): boolean {
	const firstSixZero =
		h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
	if (firstSixZero && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;

	const isV4Mapped =
		h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
	const isV4Compatible = firstSixZero && (h[6] !== 0 || (h[7] ?? 0) > 1);
	const isNat64 =
		h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
	if (isV4Mapped || isV4Compatible || isNat64) {
		const a = ((h[6] ?? 0) >> 8) & 0xff;
		const b = (h[6] ?? 0) & 0xff;
		const c = ((h[7] ?? 0) >> 8) & 0xff;
		const d = (h[7] ?? 0) & 0xff;
		return isPrivateIpv4Octets(a, b, c, d);
	}

	if (h[0] === 0x2002) {
		const a = ((h[1] ?? 0) >> 8) & 0xff;
		const b = (h[1] ?? 0) & 0xff;
		const c = ((h[2] ?? 0) >> 8) & 0xff;
		const d = (h[2] ?? 0) & 0xff;
		return isPrivateIpv4Octets(a, b, c, d);
	}

	if (((h[0] ?? 0) & 0xfe00) === 0xfc00) return true;
	if (((h[0] ?? 0) & 0xffc0) === 0xfe80 || ((h[0] ?? 0) & 0xffc0) === 0xfec0) return true;
	if (((h[0] ?? 0) & 0xff00) === 0xff00) return true;
	if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
	if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
	return false;
}

export function isPrivateOrReservedHost(rawHostname: string): boolean {
	let host = rawHostname.trim().toLowerCase();
	if (host.startsWith("[") && host.endsWith("]")) {
		host = host.slice(1, -1);
	}
	host = host.replace(/\.+$/, "");
	if (!host) return true;

	if (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "localhost.localdomain" ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host.endsWith(".home.arpa") ||
		host === "metadata"
	) {
		return true;
	}

	if (host.includes(":")) {
		const hextets = parseIpv6Hextets(host);
		if (!hextets) return true;
		return isPrivateIpv6Hextets(hextets);
	}

	const ipv4 = parseIpv4Octets(host);
	if (ipv4) {
		return isPrivateIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
	}

	if (/^[0-9]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
		return true;
	}

	if (!host.includes(".")) {
		return true;
	}

	return false;
}

export function validateRemoteEndpointUrl(
	raw: string,
	currentOrigin?: string,
): { valid: true; url: string } | { valid: false; reason: string } {
	const trimmed = raw.trim();
	if (!trimmed) {
		return { valid: false, reason: "Enter an HTTPS endpoint URL." };
	}
	for (let i = 0; i < trimmed.length; i++) {
		const code = trimmed.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) {
			return { valid: false, reason: "Endpoint URL cannot contain control characters." };
		}
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { valid: false, reason: "Enter a valid HTTPS URL." };
	}

	if (parsed.protocol !== "https:") {
		return { valid: false, reason: "Remote TeX endpoints must use https://." };
	}

	if (parsed.username || parsed.password) {
		return { valid: false, reason: "Endpoint URL cannot include embedded credentials." };
	}

	let activeOrigin = currentOrigin;
	if (activeOrigin === undefined) {
		try {
			if (
				typeof globalThis !== "undefined" &&
				"location" in globalThis &&
				globalThis.location &&
				typeof globalThis.location.origin === "string"
			) {
				activeOrigin = globalThis.location.origin;
			}
		} catch {
			activeOrigin = undefined;
		}
	}
	if (activeOrigin && activeOrigin !== "null" && parsed.origin === activeOrigin) {
		return { valid: false, reason: "Endpoint cannot target the current origin." };
	}

	if (isPrivateOrReservedHost(parsed.hostname)) {
		return {
			valid: false,
			reason: "Endpoint cannot target localhost, loopback, private, or link-local hosts.",
		};
	}

	return { valid: true, url: parsed.href };
}

export function isAllowedRemoteEndpoint(raw: string, currentOrigin?: string): boolean {
	return validateRemoteEndpointUrl(raw, currentOrigin).valid;
}

export function stripUntrustedRemoteConfig(
	raw?: Partial<CompileConfig>,
): Partial<CompileConfig> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const safe: Partial<CompileConfig> = {};
	if (raw.texFlavor !== undefined) safe.texFlavor = raw.texFlavor;
	if (raw.citationStyle !== undefined) safe.citationStyle = raw.citationStyle;
	if (raw.paperSize !== undefined) safe.paperSize = raw.paperSize;
	if (raw.documentFont !== undefined) safe.documentFont = raw.documentFont;
	if (raw.documentFontSize !== undefined) safe.documentFontSize = raw.documentFontSize;
	if (raw.draftMode !== undefined) safe.draftMode = raw.draftMode;
	if (raw.strictLint !== undefined) safe.strictLint = raw.strictLint;
	if (typeof raw.activeProfile === "string") {
		const prof = raw.activeProfile.trim();
		if (prof && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(prof)) {
			safe.activeProfile = prof;
		}
	}
	return safe;
}

export function mergeCompileConfig(
	...partials: Array<Partial<CompileConfig> | undefined>
): CompileConfig {
	const merged: CompileConfig = {
		...DEFAULT_COMPILE_CONFIG,
		customMacros: { ...DEFAULT_COMPILE_CONFIG.customMacros },
	};

	let engineLocked = false;
	let remoteEndpointLocked = false;

	for (const part of partials) {
		if (!part) continue;
		if (!engineLocked && part.engineId && VALID_ENGINE_IDS.has(part.engineId)) {
			merged.engineId = part.engineId;
			engineLocked = true;
		}
		if (part.texFlavor && VALID_TEX_FLAVORS.has(part.texFlavor)) {
			merged.texFlavor = part.texFlavor;
		}
		if (part.citationStyle && VALID_CITATION_STYLES.has(part.citationStyle)) {
			merged.citationStyle = part.citationStyle;
		}
		if (part.paperSize === "a4" || part.paperSize === "letter") {
			merged.paperSize = part.paperSize;
		}
		if (part.documentFont && VALID_DOCUMENT_FONTS.has(part.documentFont)) {
			merged.documentFont = part.documentFont;
		}
		if (
			part.documentFontSize !== undefined &&
			VALID_DOCUMENT_FONT_SIZES.has(part.documentFontSize)
		) {
			merged.documentFontSize = part.documentFontSize;
		}
		if (typeof part.draftMode === "boolean") {
			merged.draftMode = part.draftMode;
		}
		if (typeof part.strictLint === "boolean") {
			merged.strictLint = part.strictLint;
		}
		if (typeof part.activeProfile === "string") {
			const prof = part.activeProfile.trim();
			if (prof && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(prof) && !FORBIDDEN_RECORD_KEYS.has(prof)) {
				merged.activeProfile = prof;
			}
		}
		if (!remoteEndpointLocked && typeof part.remoteEndpoint === "string") {
			if (!engineLocked || merged.engineId === "remote-tex" || part.remoteEndpoint === "") {
				merged.remoteEndpoint = part.remoteEndpoint;
			}
			remoteEndpointLocked = true;
		}
		if (part.customMacros && typeof part.customMacros === "object") {
			merged.customMacros = {
				...merged.customMacros,
				...sanitizeMacros(part.customMacros),
			};
		}
		if (Array.isArray(part.extensionLintRules)) {
			const validRules: NonNullable<CompileConfig["extensionLintRules"]> = [];
			for (const rawRule of part.extensionLintRules) {
				if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) continue;
				const rec = rawRule as unknown as Record<string, unknown>;
				if (
					typeof rec.id !== "string" ||
					!rec.id.trim() ||
					typeof rec.code !== "string" ||
					!rec.code.trim() ||
					typeof rec.pattern !== "string" ||
					!rec.pattern ||
					typeof rec.message !== "string" ||
					!rec.message.trim()
				) {
					continue;
				}
				const severity =
					typeof rec.severity === "string" &&
					VALID_EXT_LINT_SEVERITIES.has(rec.severity as "error" | "warning" | "info")
						? (rec.severity as "error" | "warning" | "info")
						: "warning";
				const flags = typeof rec.flags === "string" ? rec.flags.replace(/[^im]/g, "") : undefined;
				const hint = typeof rec.hint === "string" ? rec.hint : undefined;
				let fileKinds: Array<"tex" | "md"> | undefined;
				if (rec.fileKinds !== undefined) {
					if (!Array.isArray(rec.fileKinds)) continue;
					const filtered = rec.fileKinds.filter(
						(k): k is "tex" | "md" => k === "tex" || k === "md",
					);
					if (filtered.length > 0) fileKinds = filtered;
				}
				validRules.push({
					id: rec.id,
					code: rec.code,
					severity,
					pattern: rec.pattern,
					...(flags !== undefined ? { flags } : {}),
					message: rec.message,
					...(hint !== undefined ? { hint } : {}),
					...(fileKinds !== undefined ? { fileKinds } : {}),
				});
			}
			merged.extensionLintRules = validRules;
		}
		if (Array.isArray(part.extensionEnvironments)) {
			const validEnvs: NonNullable<CompileConfig["extensionEnvironments"]> = [];
			for (const rawEnv of part.extensionEnvironments) {
				if (!rawEnv || typeof rawEnv !== "object" || Array.isArray(rawEnv)) continue;
				const rec = rawEnv as unknown as Record<string, unknown>;
				if (typeof rec.env !== "string" || typeof rec.title !== "string") continue;
				const envName = rec.env.trim();
				const title = rec.title.trim();
				if (!envName || !title || FORBIDDEN_RECORD_KEYS.has(envName)) continue;
				const accent =
					typeof rec.accent === "string" &&
					VALID_EXT_ENV_ACCENTS.has(
						rec.accent as "neutral" | "info" | "warning" | "success" | "danger",
					)
						? (rec.accent as "neutral" | "info" | "warning" | "success" | "danger")
						: "neutral";
				validEnvs.push({
					env: envName,
					title,
					accent,
					...(typeof rec.numbered === "boolean" ? { numbered: rec.numbered } : {}),
					...(typeof rec.monospace === "boolean" ? { monospace: rec.monospace } : {}),
				});
			}
			merged.extensionEnvironments = validEnvs;
		}
	}

	return merged;
}
