/** Summaries of workspace edits for rename / refactoring previews, and the intention preview diff. */

export interface WorkspaceEditFileSummary {
  path: string;
  /** Text edits in this file. */
  edits: number;
  /** Non-text operations (create/rename/delete) touching this path. */
  operation?: "create" | "rename" | "delete";
  /** Rename target, for `operation: "rename"`. */
  to?: string;
}

export interface WorkspaceEditSummary {
  /** Distinct files touched (text edits or operations). */
  files: number;
  /** Total text edits. */
  occurrences: number;
  /** Whether the edit creates, renames or deletes files. */
  hasFileOperations: boolean;
  entries: WorkspaceEditFileSummary[];
}
