import { ChangeSet } from "@codemirror/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CollabAuthority, createCollabAuthority, mergeProjectsForTeam } from "../src/index.js";

describe("@opentex/collab authority", () => {
	let authority: CollabAuthority | null = null;

	afterEach(async () => {
		if (authority) {
			await authority.closeAll();
			authority = null;
		}
	});

	const meta = {
		ownerUserId: "user-1",
		workspaceId: "ws-1",
		projectId: "proj-1",
		filePath: "main.tex",
	};

	it("applies sequential ChangeSet steps, reports missing steps on conflict, and persists cleanly", async () => {
		const persisted: Array<{ filePath: string; content: string }> = [];
		authority = createCollabAuthority({
			persistDebounceMs: 10,
			onPersistFile: async (payload) => {
				persisted.push({ filePath: payload.filePath, content: payload.content });
			},
		});

		const snap = authority.getSnapshot(meta, "Hello world");
		expect(snap).toEqual({ version: 0, content: "Hello world" });

		const cs1 = ChangeSet.of({ from: 5, to: 11, insert: " OpenTeX" }, snap.content.length);
		const res1 = authority.submitSteps(meta, snap.content, {
			version: 0,
			clientId: "client-a",
			userId: "u1",
			userName: "Ada",
			color: "#2563eb",
			updates: [{ changes: cs1.toJSON() }],
		});
		expect(res1.ok).toBe(true);
		if (res1.ok) {
			expect(res1.version).toBe(1);
			expect(res1.steps).toHaveLength(1);
		}
		expect(authority.getSnapshot(meta).content).toBe("Hello OpenTeX");

		// Stale client at version 0 receives missing step 1 for clean OT rebase.
		const staleCs = ChangeSet.of({ from: 0, to: 0, insert: "% " }, snap.content.length);
		const conflict = authority.submitSteps(meta, snap.content, {
			version: 0,
			clientId: "client-b",
			updates: [{ changes: staleCs.toJSON() }],
		});
		expect(conflict.ok).toBe(false);
		expect(conflict.status).toBe(409);
		if (!conflict.ok && "conflict" in conflict) {
			expect(conflict.conflict).toBe(true);
			expect(conflict.version).toBe(1);
			expect(conflict.missingSteps).toHaveLength(1);
		}

		await authority.flushProject(meta.ownerUserId, meta.projectId);
		expect(persisted).toEqual([{ filePath: "main.tex", content: "Hello OpenTeX" }]);
	});

	it("rejects NUL bytes, invalid payloads, and supports minimal-diff external sync", () => {
		authority = createCollabAuthority();
		authority.getSnapshot(meta, "alpha beta gamma");

		const nulCs = ChangeSet.of({ from: 0, to: 0, insert: "bad\u0000text" }, 16);
		const nulRes = authority.submitSteps(meta, "alpha beta gamma", {
			version: 0,
			clientId: "client-a",
			updates: [{ changes: nulCs.toJSON() }],
		});
		expect(nulRes.ok).toBe(false);
		expect(nulRes.status).toBe(400);

		const ext = authority.syncExternalContent(meta, "alpha DELTA gamma", {
			userId: "u2",
			userName: "Grace",
			color: "#0f766e",
		});
		expect(ext).not.toBeNull();
		expect(ext!.version).toBe(1);
		expect(authority.getSnapshot(meta).content).toBe("alpha DELTA gamma");

		const since = authority.getStepsSince(meta, "", 0);
		expect(since.resync).toBe(false);
		expect(since.steps).toHaveLength(1);
	});

	it("enforces room cap via LRU eviction and returns resync when history is trimmed", () => {
		authority = createCollabAuthority({ maxRooms: 2, maxHistoryBytes: 256 });
		authority.getSnapshot({ ...meta, filePath: "a.tex" }, "aaa");
		authority.getSnapshot({ ...meta, filePath: "b.tex" }, "bbb");
		authority.getSnapshot({ ...meta, filePath: "c.tex" }, "ccc");
		expect(authority.getRoomCount()).toBe(2);

		const longInsert = "x".repeat(400);
		const rMeta = { ...meta, filePath: "c.tex" };
		const cs = ChangeSet.of({ from: 3, to: 3, insert: longInsert }, 3);
		authority.submitSteps(rMeta, "ccc", {
			version: 0,
			clientId: "client-a",
			updates: [{ changes: cs.toJSON() }],
		});
		const resync = authority.getStepsSince(rMeta, "ccc", 0);
		expect(resync.resync).toBe(true);
		if (resync.resync) {
			expect(resync.content).toBe(`ccc${longInsert}`);
		}
	});
});

describe("@opentex/collab mergeProjectsForTeam", () => {
	it("merges concurrent edits to disjoint files without conflict and flags same-file collisions", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

		const existing = {
			id: "p1",
			revision: 5,
			updatedAt: 2000,
			files: [
				{ path: "intro.tex", content: "Teammate edited intro", updatedAt: 2000 },
				{ path: "method.tex", content: "Original method", updatedAt: 1000 },
			],
		};

		const incoming = {
			id: "p1",
			baseRevision: 4,
			baseUpdatedAt: 1000,
			files: [
				{ path: "intro.tex", content: "Original intro", updatedAt: 1000 },
				{ path: "method.tex", content: "My edited method", updatedAt: 2500 },
			],
		};

		const disjoint = mergeProjectsForTeam(existing, incoming);
		expect(disjoint.merged).toBe(true);
		expect(disjoint.conflicts).toEqual([]);
		expect(disjoint.project.revision).toBe(6);
		expect(disjoint.project.files.find((f) => f.path === "intro.tex")?.content).toBe(
			"Teammate edited intro",
		);
		expect(disjoint.project.files.find((f) => f.path === "method.tex")?.content).toBe(
			"My edited method",
		);

		const colliding = mergeProjectsForTeam(existing, {
			id: "p1",
			baseRevision: 4,
			baseUpdatedAt: 1000,
			files: [
				{ path: "intro.tex", content: "My conflicting intro", updatedAt: 3000 },
				{ path: "method.tex", content: "Original method", updatedAt: 1000 },
			],
		});
		expect(colliding.merged).toBe(true);
		expect(colliding.conflicts).toEqual(["intro.tex"]);
		expect(colliding.project.files.find((f) => f.path === "intro.tex")?.content).toBe(
			"My conflicting intro",
		);

		vi.useRealTimers();
	});
});
