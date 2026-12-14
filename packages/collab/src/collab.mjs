import { ChangeSet, Text } from "@codemirror/state";

export const MAX_DOC_LENGTH = 5 * 1024 * 1024; // 5 MiB

const MAX_HISTORY_STEPS = 600;
const DEFAULT_MAX_HISTORY_BYTES = 4 * 1024 * 1024; // 4 MiB per room
const DEFAULT_MAX_ROOMS = 500;
const DEFAULT_PERSIST_DEBOUNCE_MS = 550;
const DEFAULT_MAX_PERSIST_RETRIES = 5;
const MAX_RETRY_BACKOFF_MS = 15_000;
const ROOM_IDLE_TTL_MS = 1000 * 60 * 30;
export const MAX_CLIENT_ID_LENGTH = 120;

function extractInsertedRanges(changeSet) {
	const ranges = [];
	changeSet.iterChanges((_fromA, _toA, fromB, toB, inserted) => {
		if (toB > fromB && inserted.length > 0) {
			ranges.push([fromB, toB]);
		}
	});
	return ranges;
}

function changeSetContainsNul(changeSet) {
	let found = false;
	changeSet.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
		if (found) return;
		if (inserted.length > 0 && inserted.toString().includes("\u0000")) {
			found = true;
		}
	});
	return found;
}

function estimateUpdateBytes(entry) {
	try {
		return Buffer.byteLength(JSON.stringify(entry.changes), "utf8") + 128;
	} catch {
		return 1024;
	}
}

function isNonTransientPgError(err) {
	const code = typeof err?.code === "string" ? err.code : "";
	return code === "22P05" || code === "22021" || code === "22P02";
}

function buildMinimalChangeSet(oldDoc, nextContent) {
	const prevText = oldDoc.toString();
	if (prevText === nextContent) return null;

	let start = 0;
	const minLen = Math.min(prevText.length, nextContent.length);
	while (start < minLen && prevText.charCodeAt(start) === nextContent.charCodeAt(start)) {
		start++;
	}

	let prevEnd = prevText.length;
	let nextEnd = nextContent.length;
	while (
		prevEnd > start &&
		nextEnd > start &&
		prevText.charCodeAt(prevEnd - 1) === nextContent.charCodeAt(nextEnd - 1)
	) {
		prevEnd--;
		nextEnd--;
	}

	return ChangeSet.of(
		{
			from: start,
			to: prevEnd,
			insert: nextContent.slice(start, nextEnd),
		},
		prevText.length,
	);
}

/**
 * In-memory Operational Transformation (OT) document authority powered by
 * CodeMirror 6's ChangeSet & Text primitives.
 *
 * Guarantees exact convergence across concurrent keystroke edits without
 * clobbering teammates or losing cursor/selection state.
 */
export function createCollabAuthority({
	onPersistFile,
	maxRooms = DEFAULT_MAX_ROOMS,
	maxHistoryBytes = DEFAULT_MAX_HISTORY_BYTES,
	maxPersistRetries = DEFAULT_MAX_PERSIST_RETRIES,
	persistDebounceMs = DEFAULT_PERSIST_DEBOUNCE_MS,
} = {}) {
	const rooms = new Map();
	let closing = false;

	function makeKey({ ownerUserId, workspaceId, projectId, filePath }) {
		return JSON.stringify([ownerUserId, workspaceId, projectId, filePath]);
	}

	function evictRoomEntry(key, room) {
		if (room.persistTimer) {
			clearTimeout(room.persistTimer);
			room.persistTimer = null;
		}
		rooms.delete(key);
	}

	function evictOldestRoomIfNeeded() {
		if (rooms.size < maxRooms) return;
		pruneIdleRooms();
		if (rooms.size < maxRooms) return;
		// Prefer evicting the oldest non-dirty room first.
		for (const [key, room] of rooms.entries()) {
			if (!room.dirty) {
				evictRoomEntry(key, room);
				if (rooms.size < maxRooms) return;
			}
		}
		// If all rooms are dirty, flush and evict the oldest room(s) to enforce the hard cap.
		while (rooms.size >= maxRooms) {
			const oldest = rooms.entries().next().value;
			if (!oldest) break;
			const [oldKey, oldRoom] = oldest;
			void flushRoom(oldRoom);
			evictRoomEntry(oldKey, oldRoom);
		}
	}

	function touchRoomLru(key, room) {
		room.lastTouchedAt = Date.now();
		rooms.delete(key);
		rooms.set(key, room);
	}

	function ensureRoom(meta, initialContent = "") {
		const key = makeKey(meta);
		let room = rooms.get(key);
		if (!room) {
			const normalizedInitial = String(initialContent ?? "");
			if (
				normalizedInitial.length > MAX_DOC_LENGTH ||
				Buffer.byteLength(normalizedInitial, "utf8") > MAX_DOC_LENGTH
			) {
				const err = new Error("Document exceeds maximum collaborative size");
				err.status = 413;
				throw err;
			}
			evictOldestRoomIfNeeded();
			room = {
				key,
				ownerUserId: meta.ownerUserId,
				workspaceId: meta.workspaceId,
				projectId: meta.projectId,
				filePath: meta.filePath,
				doc: Text.of(normalizedInitial.split(/\r\n|\r|\n/)),
				version: 0,
				baseVersion: 0,
				updates: [],
				updateBytes: [],
				historyBytes: 0,
				dirty: false,
				consecutivePersistFailures: 0,
				persistTimer: null,
				flushPromise: null,
				lastTouchedAt: Date.now(),
			};
			rooms.set(key, room);
		} else {
			touchRoomLru(key, room);
		}
		return room;
	}

	async function flushRoom(room) {
		if (room.persistTimer) {
			clearTimeout(room.persistTimer);
			room.persistTimer = null;
		}
		if (room.flushPromise) {
			await room.flushPromise;
			if (!room.dirty) return;
		}
		if (!room.dirty) return;
		const flushVersion = room.version;
		const content = room.doc.toString();
		const run = (async () => {
			if (typeof onPersistFile === "function") {
				try {
					await onPersistFile({
						ownerUserId: room.ownerUserId,
						workspaceId: room.workspaceId,
						projectId: room.projectId,
						filePath: room.filePath,
						content,
					});
					room.consecutivePersistFailures = 0;
					if (room.version === flushVersion) {
						room.dirty = false;
					}
				} catch (err) {
					room.consecutivePersistFailures += 1;
					console.error("[opentex-collab] Failed to persist room:", room.key, err);
					if (
						closing ||
						isNonTransientPgError(err) ||
						room.consecutivePersistFailures >= maxPersistRetries
					) {
						room.dirty = false;
						return;
					}
					if (!room.persistTimer) {
						const delayMs = Math.min(
							MAX_RETRY_BACKOFF_MS,
							persistDebounceMs * 2 ** (room.consecutivePersistFailures - 1),
						);
						schedulePersist(room, delayMs);
					}
				}
			} else if (room.version === flushVersion) {
				room.dirty = false;
			}
		})();
		room.flushPromise = run;
		try {
			await run;
		} finally {
			if (room.flushPromise === run) {
				room.flushPromise = null;
			}
		}
	}

	function schedulePersist(room, delayMs = persistDebounceMs) {
		room.dirty = true;
		if (room.persistTimer) clearTimeout(room.persistTimer);
		room.persistTimer = setTimeout(() => {
			room.persistTimer = null;
			void flushRoom(room);
		}, delayMs);
		room.persistTimer.unref?.();
	}

	function trimHistory(room) {
		let trimmed = false;
		while (
			room.updates.length > MAX_HISTORY_STEPS ||
			(room.historyBytes > maxHistoryBytes && room.updates.length > 0)
		) {
			room.updates.shift();
			const droppedBytes = room.updateBytes.shift() ?? 0;
			room.historyBytes = Math.max(0, room.historyBytes - droppedBytes);
			trimmed = true;
		}
		if (trimmed) {
			room.baseVersion = room.updates[0] ? room.updates[0].version - 1 : room.version;
		}
	}

	function getSnapshot(meta, initialContent = "") {
		const room = ensureRoom(meta, initialContent);
		return {
			version: room.version,
			content: room.doc.toString(),
		};
	}

	function getStepsSince(meta, initialContent, sinceVersion) {
		const room = ensureRoom(meta, initialContent);
		const safeSince =
			typeof sinceVersion === "number" && Number.isFinite(sinceVersion)
				? Math.trunc(sinceVersion)
				: -1;
		if (safeSince < room.baseVersion || safeSince > room.version) {
			return {
				resync: true,
				version: room.version,
				content: room.doc.toString(),
				steps: [],
			};
		}
		return {
			resync: false,
			version: room.version,
			steps: room.updates.filter((u) => u.version > safeSince),
		};
	}

	function submitSteps(
		meta,
		initialContent,
		{ version, clientId, userId, userName, color, updates },
	) {
		const room = ensureRoom(meta, initialContent);
		if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
			return { ok: false, status: 400, error: "Invalid document version" };
		}
		if (!Array.isArray(updates) || updates.length === 0 || updates.length > 100) {
			return { ok: false, status: 400, error: "Updates must be a non-empty array" };
		}
		if (
			typeof clientId !== "string" ||
			!clientId.trim() ||
			clientId.length > MAX_CLIENT_ID_LENGTH
		) {
			return { ok: false, status: 400, error: "Valid clientId is required" };
		}

		// Out-of-date client: return missing steps so client can rebase cleanly without losing keystrokes.
		if (version !== room.version) {
			if (version < room.baseVersion || version > room.version) {
				return {
					ok: false,
					status: 409,
					resync: true,
					version: room.version,
					content: room.doc.toString(),
					missingSteps: [],
				};
			}
			return {
				ok: false,
				status: 409,
				conflict: true,
				version: room.version,
				missingSteps: room.updates.filter((u) => u.version > version),
			};
		}

		// Validate & dry-run every ChangeSet before mutating authoritative room state.
		let nextDoc = room.doc;
		const parsedSteps = [];
		try {
			for (const u of updates) {
				if (!u || u.changes === undefined) {
					return { ok: false, status: 400, error: "Update is missing changes payload" };
				}
				const cs = ChangeSet.fromJSON(u.changes);
				if (cs.length !== nextDoc.length) {
					return {
						ok: false,
						status: 409,
						resync: true,
						version: room.version,
						content: room.doc.toString(),
						missingSteps: [],
					};
				}
				if (changeSetContainsNul(cs)) {
					return { ok: false, status: 400, error: "Document text must not contain NUL bytes" };
				}
				nextDoc = cs.apply(nextDoc);
				if (
					nextDoc.length > MAX_DOC_LENGTH ||
					Buffer.byteLength(nextDoc.toString(), "utf8") > MAX_DOC_LENGTH
				) {
					return { ok: false, status: 413, error: "Document exceeds maximum collaborative size" };
				}
				parsedSteps.push({
					changesJSON: cs.toJSON(),
					insertedRanges: extractInsertedRanges(cs),
				});
			}
		} catch {
			return { ok: false, status: 400, error: "Malformed ChangeSet payload" };
		}

		const fromVersion = room.version;
		const now = Date.now();
		const accepted = [];
		for (const step of parsedSteps) {
			room.version += 1;
			const entry = {
				version: room.version,
				clientId,
				userId,
				userName,
				color,
				changes: step.changesJSON,
				insertedRanges: step.insertedRanges,
				timestamp: now,
			};
			const entryBytes = estimateUpdateBytes(entry);
			room.updates.push(entry);
			room.updateBytes.push(entryBytes);
			room.historyBytes += entryBytes;
			accepted.push(entry);
		}
		room.doc = nextDoc;
		room.consecutivePersistFailures = 0;
		touchRoomLru(room.key, room);
		trimHistory(room);
		schedulePersist(room);

		return {
			ok: true,
			status: 200,
			fromVersion,
			version: room.version,
			steps: accepted,
		};
	}

	function syncExternalContent(meta, nextContent, { userId, userName, color }) {
		const key = makeKey(meta);
		const room = rooms.get(key);
		if (!room) return null;
		const normalized = String(nextContent ?? "");
		if (
			normalized.includes("\u0000") ||
			normalized.length > MAX_DOC_LENGTH ||
			Buffer.byteLength(normalized, "utf8") > MAX_DOC_LENGTH
		) {
			return null;
		}
		if (room.doc.toString() === normalized) {
			if (room.persistTimer) {
				clearTimeout(room.persistTimer);
				room.persistTimer = null;
			}
			room.dirty = false;
			room.consecutivePersistFailures = 0;
			return null;
		}
		const cs = buildMinimalChangeSet(room.doc, normalized);
		if (!cs) return null;

		if (room.persistTimer) {
			clearTimeout(room.persistTimer);
			room.persistTimer = null;
		}
		room.dirty = false;
		room.consecutivePersistFailures = 0;
		const fromVersion = room.version;
		room.doc = cs.apply(room.doc);
		room.version += 1;
		const now = Date.now();
		const entry = {
			version: room.version,
			clientId: `external-${now.toString(36)}`,
			userId,
			userName,
			color,
			changes: cs.toJSON(),
			insertedRanges: extractInsertedRanges(cs),
			timestamp: now,
		};
		const entryBytes = estimateUpdateBytes(entry);
		room.updates.push(entry);
		room.updateBytes.push(entryBytes);
		room.historyBytes += entryBytes;
		touchRoomLru(key, room);
		trimHistory(room);
		return {
			fromVersion,
			version: room.version,
			steps: [entry],
		};
	}

	function evictProject(ownerUserId, projectId) {
		for (const [key, room] of Array.from(rooms.entries())) {
			if (room.ownerUserId === ownerUserId && room.projectId === projectId) {
				evictRoomEntry(key, room);
			}
		}
	}

	function evictWorkspace(ownerUserId, workspaceId) {
		for (const [key, room] of Array.from(rooms.entries())) {
			if (room.ownerUserId === ownerUserId && room.workspaceId === workspaceId) {
				evictRoomEntry(key, room);
			}
		}
	}

	function evictOwner(ownerUserId) {
		for (const [key, room] of Array.from(rooms.entries())) {
			if (room.ownerUserId === ownerUserId) {
				evictRoomEntry(key, room);
			}
		}
	}

	async function flushProject(ownerUserId, projectId) {
		const pending = [];
		for (const room of Array.from(rooms.values())) {
			if (
				room.ownerUserId === ownerUserId &&
				room.projectId === projectId &&
				(room.dirty || room.flushPromise)
			) {
				pending.push(flushRoom(room));
			}
		}
		if (pending.length > 0) {
			await Promise.all(pending);
		}
	}

	function getLiveProjectContents(ownerUserId, projectId) {
		const result = new Map();
		for (const room of rooms.values()) {
			if (room.ownerUserId === ownerUserId && room.projectId === projectId) {
				result.set(room.filePath, room.doc.toString());
			}
		}
		return result;
	}

	function pruneIdleRooms() {
		const cutoff = Date.now() - ROOM_IDLE_TTL_MS;
		for (const [key, room] of Array.from(rooms.entries())) {
			if (room.lastTouchedAt < cutoff && !room.dirty) {
				evictRoomEntry(key, room);
			}
		}
	}

	function getRoomCount() {
		return rooms.size;
	}

	async function flushAll() {
		const pending = [];
		for (const room of rooms.values()) {
			pending.push(flushRoom(room));
		}
		await Promise.all(pending);
	}

	async function closeAll() {
		closing = true;
		clearInterval(pruneTimer);
		for (const room of rooms.values()) {
			if (room.persistTimer) {
				clearTimeout(room.persistTimer);
				room.persistTimer = null;
			}
		}
		await flushAll();
		rooms.clear();
	}

	const pruneTimer = setInterval(pruneIdleRooms, 1000 * 60 * 5);
	pruneTimer.unref?.();

	return {
		getSnapshot,
		getStepsSince,
		submitSteps,
		syncExternalContent,
		evictProject,
		evictWorkspace,
		evictOwner,
		flushProject,
		getLiveProjectContents,
		getRoomCount,
		flushAll,
		closeAll,
	};
}
