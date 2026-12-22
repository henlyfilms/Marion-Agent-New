export interface EditorDraftSlot<Draft> {
  read: () => Draft | null;
  write: (draft: Draft) => void;
  clear: () => void;
}

export interface EditorDrafts<Draft> {
  kept: (serverId: string, ownerId: string) => boolean;
  slot: (serverId: string, ownerId: string) => EditorDraftSlot<Draft>;
}

function draftKey(serverId: string, ownerId: string): string {
  return `${serverId}\n${ownerId}`;
}

export function createEditorDrafts<Draft>(): EditorDrafts<Draft> {
  const drafts = new Map<string, Draft>();
  return {
    kept: (serverId, ownerId) => drafts.has(draftKey(serverId, ownerId)),
    slot: (serverId, ownerId) => {
      const key = draftKey(serverId, ownerId);
      return {
        read: () => drafts.get(key) ?? null,
        write: (draft) => {
          drafts.set(key, draft);
        },
        clear: () => {
          drafts.delete(key);
        },
      };
    },
  };
}
