import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = path.join(ROOT, "packages");

const dirs = fs
	.readdirSync(PACKAGES_DIR, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => entry.name)
	.sort();

for (const dir of dirs) {
	const pkgDir = path.join(PACKAGES_DIR, dir);
	const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
	const exportsMap = pkgJson.exports ?? {};
	for (const [subpath, target] of Object.entries(exportsMap)) {
		const pathsToCheck =
			typeof target === "string"
				? [target]
				: Object.values(target ?? {}).filter((v) => typeof v === "string");
		for (const rel of pathsToCheck) {
			const abs = path.join(pkgDir, rel);
			if (!fs.existsSync(abs)) {
				throw new Error(`${pkgJson.name}: missing exported file ${rel} (for ${subpath})`);
			}
		}
	}
	const out = execFileSync("pnpm", ["pack", "--dry-run"], {
		cwd: pkgDir,
		encoding: "utf8",
	});
	if (!out.includes("dist/")) {
		throw new Error(`${pkgJson.name}: pnpm pack --dry-run did not include dist/ files`);
	}
	console.log(`ok  ${pkgJson.name}@${pkgJson.version}`);
}
