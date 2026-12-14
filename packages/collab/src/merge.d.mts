export interface MergeableFile {
	path: string;
	content: string;
	updatedAt?: number;
	binaryDataUrl?: string;
	[key: string]: unknown;
}

export interface MergeableProject<F extends MergeableFile = MergeableFile> {
	revision?: number;
	updatedAt?: number;
	files: F[];
	[key: string]: unknown;
}

export interface IncomingMergeProject<F extends MergeableFile = MergeableFile>
	extends MergeableProject<F> {
	baseRevision?: number;
	baseUpdatedAt?: number;
}

export interface MergeProjectsResult<P extends MergeableProject = MergeableProject> {
	project: P & { revision: number; updatedAt: number };
	merged: boolean;
	conflicts: string[];
}

export function mergeProjectsForTeam<P extends MergeableProject>(
	existing: P | null | undefined,
	incoming: P & { baseRevision?: number; baseUpdatedAt?: number },
): MergeProjectsResult<P>;
