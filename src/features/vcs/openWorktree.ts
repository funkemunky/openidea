import { executeAction } from "@/platform/actions";

/** Open a local worktree using the normal project window policy. */
export async function openWorktree(path: string, newWindow = false): Promise<void> {
  await executeAction("file.openProjectPath", newWindow ? { path, newWindow } : path);
}
