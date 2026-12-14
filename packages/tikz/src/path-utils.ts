function stripControlChars(input: string): string {
	let out = "";
	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f) {
			out += input[i];
		}
	}
	return out;
}

export function normalizePath(raw: string): string {
	let cleaned = stripControlChars(raw).replace(/\\/g, "/").trim();
	while (true) {
		const next = cleaned.replace(/^\/+/, "").replace(/^[A-Za-z]:/, "");
		if (next === cleaned) break;
		cleaned = next;
	}
	cleaned = cleaned.replace(/\/+/g, "/").trim();
	const parts = cleaned.split("/").filter((p) => p !== "" && p !== ".");
	const resolved: string[] = [];
	for (const rawPart of parts) {
		if (rawPart === "..") {
			resolved.pop();
			continue;
		}
		const part = rawPart.replace(/:/g, "").trim();
		if (!part || part === "." || part === "..") continue;
		resolved.push(part);
	}
	return resolved.join("/");
}
