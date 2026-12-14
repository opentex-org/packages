export const MAX_DOC_LENGTH: number;
export const MAX_CLIENT_ID_LENGTH: number;

export interface CollabRoomMeta {
	ownerUserId: string;
	workspaceId: string;
	projectId: string;
	filePath: string;
}

export interface PersistFilePayload extends CollabRoomMeta {
	content: string;
}

export interface CollabAuthorityOptions {
	onPersistFile?: (payload: PersistFilePayload) => Promise<void> | void;
	maxRooms?: number;
	maxHistoryBytes?: number;
	maxPersistRetries?: number;
	persistDebounceMs?: number;
}

export interface CollabUpdateInput {
	changes: unknown;
}

export interface CollabStep {
	version: number;
	clientId: string;
	userId?: string;
	userName?: string;
	color?: string;
	changes: unknown;
	insertedRanges: Array<[number, number]>;
	timestamp: number;
}

export interface CollabSnapshot {
	version: number;
	content: string;
}

export type CollabStepsSinceResult =
	| {
			resync: true;
			version: number;
			content: string;
			steps: CollabStep[];
	  }
	| {
			resync: false;
			version: number;
			steps: CollabStep[];
	  };

export interface SubmitStepsInput {
	version: number;
	clientId: string;
	userId?: string;
	userName?: string;
	color?: string;
	updates: ReadonlyArray<CollabUpdateInput>;
}

export type SubmitStepsResult =
	| {
			ok: true;
			status: 200;
			fromVersion: number;
			version: number;
			steps: CollabStep[];
	  }
	| {
			ok: false;
			status: 400 | 413;
			error: string;
	  }
	| {
			ok: false;
			status: 409;
			resync: true;
			version: number;
			content: string;
			missingSteps: CollabStep[];
	  }
	| {
			ok: false;
			status: 409;
			conflict: true;
			version: number;
			missingSteps: CollabStep[];
	  };

export interface ExternalSyncActor {
	userId?: string;
	userName?: string;
	color?: string;
}

export interface ExternalSyncResult {
	fromVersion: number;
	version: number;
	steps: CollabStep[];
}

export interface CollabAuthority {
	getSnapshot(meta: CollabRoomMeta, initialContent?: string): CollabSnapshot;
	getStepsSince(
		meta: CollabRoomMeta,
		initialContent: string,
		sinceVersion: number,
	): CollabStepsSinceResult;
	submitSteps(
		meta: CollabRoomMeta,
		initialContent: string,
		input: SubmitStepsInput,
	): SubmitStepsResult;
	syncExternalContent(
		meta: CollabRoomMeta,
		nextContent: string,
		actor: ExternalSyncActor,
	): ExternalSyncResult | null;
	evictProject(ownerUserId: string, projectId: string): void;
	evictWorkspace(ownerUserId: string, workspaceId: string): void;
	evictOwner(ownerUserId: string): void;
	flushProject(ownerUserId: string, projectId: string): Promise<void>;
	getLiveProjectContents(ownerUserId: string, projectId: string): Map<string, string>;
	getRoomCount(): number;
	flushAll(): Promise<void>;
	closeAll(): Promise<void>;
}

export function createCollabAuthority(options?: CollabAuthorityOptions): CollabAuthority;
