/**
 * Conflict-safe per-file project merge for multi-user Team Workspaces.
 *
 * When two teammates edit different files concurrently (e.g. `sections/intro.tex`
 * vs `sections/method.tex`), both changes are preserved cleanly without clobbering.
 * When both modify the exact same file concurrently, the newer edit is kept and
 * `conflicts` lists the affected file paths so the server can snapshot a conflict backup.
 */
export function mergeProjectsForTeam(existing, incoming) {
	const serverNow = Date.now();
	if (!existing || !Array.isArray(existing.files)) {
		const { baseRevision: _drop, baseUpdatedAt: _dropTs, ...cleanIncoming } = incoming;
		return {
			project: { ...cleanIncoming, revision: 1, updatedAt: serverNow },
			merged: false,
			conflicts: [],
		};
	}

	const existingRev =
		typeof existing.revision === "number" && Number.isFinite(existing.revision)
			? Math.trunc(existing.revision)
			: 1;
	const baseRev =
		typeof incoming.baseRevision === "number" && Number.isInteger(incoming.baseRevision)
			? incoming.baseRevision
			: typeof incoming.revision === "number" && Number.isInteger(incoming.revision)
				? incoming.revision
				: 0;

	// Fast path: incoming save must match the exact latest server revision.
	if (baseRev === existingRev) {
		const { baseRevision: _drop, baseUpdatedAt: _dropTs, ...cleanIncoming } = incoming;
		return {
			project: { ...cleanIncoming, revision: existingRev + 1, updatedAt: serverNow },
			merged: false,
			conflicts: [],
		};
	}

	// Concurrent edit detected (baseRev < existingRev): merge per-file by updatedAt.
	const baseStamp =
		typeof incoming.baseUpdatedAt === "number" && Number.isFinite(incoming.baseUpdatedAt)
			? incoming.baseUpdatedAt
			: 0;
	const existingByPath = new Map(existing.files.map((f) => [f.path, f]));
	const incomingByPath = new Map(
		(Array.isArray(incoming.files) ? incoming.files : []).map((f) => [f.path, f]),
	);
	const allPaths = new Set([...existingByPath.keys(), ...incomingByPath.keys()]);
	const mergedFiles = [];
	const conflicts = [];

	for (const filePath of allPaths) {
		const ex = existingByPath.get(filePath);
		const inc = incomingByPath.get(filePath);

		if (ex && !inc) {
			// Preserve existing files unless baseUpdatedAt proves the sender already had
			// this file untouched at baseStamp and intentionally deleted it.
			const exStamp =
				typeof ex.updatedAt === "number" && Number.isFinite(ex.updatedAt) ? ex.updatedAt : 0;
			if (baseStamp <= 0 || exStamp > baseStamp) {
				mergedFiles.push(ex);
			}
			continue;
		}

		if (!ex && inc) {
			// If baseUpdatedAt is known and the incoming file predates/matches it without edits,
			// another teammate deleted the file concurrently — do not resurrect it.
			const incStamp =
				typeof inc.updatedAt === "number" && Number.isFinite(inc.updatedAt) ? inc.updatedAt : 0;
			if (baseStamp > 0 && incStamp > 0 && incStamp <= baseStamp) {
				continue;
			}
			mergedFiles.push(inc);
			continue;
		}

		if (ex && inc) {
			const exStamp =
				typeof ex.updatedAt === "number" && Number.isFinite(ex.updatedAt) ? ex.updatedAt : 0;
			const incStamp =
				typeof inc.updatedAt === "number" && Number.isFinite(inc.updatedAt) ? inc.updatedAt : 0;
			const sameContent =
				ex.content === inc.content && (ex.binaryDataUrl ?? "") === (inc.binaryDataUrl ?? "");
			if (sameContent) {
				mergedFiles.push(incStamp >= exStamp ? inc : ex);
				continue;
			}
			const existingTouchedSinceBase = baseStamp > 0 ? exStamp > baseStamp : true;
			const incomingTouchedSinceBase = baseStamp > 0 ? incStamp > baseStamp : true;

			if (existingTouchedSinceBase && !incomingTouchedSinceBase) {
				// Only the teammate edited this file — keep their version!
				mergedFiles.push(ex);
			} else if (!existingTouchedSinceBase && incomingTouchedSinceBase) {
				// Only the incoming user edited this file — keep incoming!
				mergedFiles.push(inc);
			} else {
				// Both edited this exact file concurrently: keep newer content and flag conflict for safety backup.
				conflicts.push(filePath);
				mergedFiles.push(incStamp >= exStamp ? inc : ex);
			}
		}
	}

	const { baseRevision: _dropRev, baseUpdatedAt: _dropTs, ...cleanIncoming } = incoming;
	const mergedProject = {
		...existing,
		...cleanIncoming,
		files: mergedFiles,
		revision: existingRev + 1,
		updatedAt: serverNow,
	};

	return {
		project: mergedProject,
		merged: true,
		conflicts,
	};
}
