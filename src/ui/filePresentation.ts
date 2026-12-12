import { useMemo } from "react";
import { basename } from "@/platform/project";
import { fileIconName, useFileIconRevision } from "./icons";

/** Present files by their name and extension without inspecting their contents. */
export function useFilePresentation(path: string, _mtime?: number | null) {
  useFileIconRevision();
  return { icon: fileIconName(basename(path), path), runnable: false, deprecated: false };
}

/** Resolve the file icons used by editor tabs. */
export function useFilePresentations(paths: readonly string[]) {
  const key = JSON.stringify(paths);
  const iconRevision = useFileIconRevision();
  return useMemo(
    () =>
      new Map(
        (JSON.parse(key) as string[]).map((path) => [
          path,
          {
            icon: fileIconName(basename(path), path),
            deprecated: false,
          },
        ]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- iconRevision changes with the file icon theme
    [key, iconRevision],
  );
}
