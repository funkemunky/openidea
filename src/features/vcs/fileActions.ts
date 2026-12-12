import { registerActions } from "@/platform/actions";
import {
  fileManagerName,
  openWithSystemApp,
  revealInFileManager,
  revealInFileManagerLabel,
} from "@/platform/fileManager";
import { tx, txPart } from "@/platform/i18n";
import { basename } from "@/platform/project";
import { notifications } from "@/workbench/contributions";

function pathsFrom(arg: unknown): string[] {
  if (typeof arg === "string") return arg ? [arg] : [];
  return Array.isArray(arg) ? arg.filter((path): path is string => typeof path === "string" && !!path) : [];
}

export function registerFileActions(): () => void {
  return registerActions([
    {
      id: "project.revealInFinder",
      title: revealInFileManagerLabel(),
      category: "Git",
      icon: "external-link",
      when: "projectOpen",
      run: async ({ arg }) => {
        const paths = pathsFrom(arg);
        if (!paths.length) return;
        const fileManager = txPart(fileManagerName());
        try {
          if (!(await revealInFileManager(paths)))
            notifications().notify({
              level: "warning",
              title: tx`Remote project files cannot be shown in ${fileManager}`,
            });
        } catch (error) {
          notifications().notify({ level: "error", title: tx`Cannot reveal in ${fileManager}`, body: String(error) });
        }
      },
    },
    {
      id: "project.openWithAssociatedApp",
      title: "Open in Associated Application",
      category: "Git",
      icon: "external-link",
      when: "projectOpen",
      run: async ({ arg }) => {
        for (const path of pathsFrom(arg)) {
          // Open in selection order and stop when the OS refuses a file.
          // oxlint-disable-next-line no-await-in-loop
          if (!(await openWithSystemApp(path))) {
            notifications().notify({ level: "error", title: tx`Cannot open ${basename(path)} with its application` });
            return;
          }
        }
      },
    },
  ]);
}
