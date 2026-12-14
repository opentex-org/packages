# @opentex/collab

In-memory Operational Transformation (OT) document authority built on CodeMirror 6 `ChangeSet` and `Text` primitives, plus conflict-safe per-file project merging.

## Install

```sh
pnpm add @opentex/collab
```

## Usage

```ts
import { ChangeSet } from "@codemirror/state";
import { createCollabAuthority, mergeProjectsForTeam } from "@opentex/collab";

const authority = createCollabAuthority({
  async onPersistFile({ projectId, filePath, content }) {
    await saveToDatabase(projectId, filePath, content);
  },
});

const roomMeta = {
  ownerUserId: "user-1",
  workspaceId: "ws-1",
  projectId: "proj-1",
  filePath: "main.tex",
};

const snap = authority.getSnapshot(roomMeta, "Hello world");
const cs = ChangeSet.of({ from: 5, to: 11, insert: " OpenTeX" }, snap.content.length);

const result = authority.submitSteps(roomMeta, snap.content, {
  version: snap.version,
  clientId: "client-a",
  userId: "user-1",
  userName: "Ada",
  color: "#2563eb",
  updates: [{ changes: cs.toJSON() }],
});
```

## Features

- Strict `ChangeSet` validation and dry-run before room mutation
- Bounded history ring buffer with byte caps and automatic `resync` fallback
- Automatic room LRU eviction, idle pruning, debounced persistence with exponential backoff, and clean shutdown (`closeAll`)
- External content diffing via minimal `ChangeSet` (`syncExternalContent`)
- Per-file revision merge with conflict detection (`mergeProjectsForTeam`)

## License

MIT
