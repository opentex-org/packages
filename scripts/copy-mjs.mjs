import fs from "node:fs";
import path from "node:path";

const cwd = process.cwd();
const srcDir = path.join(cwd, "src");
const distDir = path.join(cwd, "dist");

fs.mkdirSync(distDir, { recursive: true });

for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
	if (!entry.isFile()) continue;
	if (entry.name.endsWith(".mjs") || entry.name.endsWith(".d.mts")) {
		fs.copyFileSync(path.join(srcDir, entry.name), path.join(distDir, entry.name));
	}
}
