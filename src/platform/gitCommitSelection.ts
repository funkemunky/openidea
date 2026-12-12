import type { CommitOptions } from "@/bindings";

/** The commit currently planned for each repository. */
export interface CommitSelection {
  revision: number;
  message: string;
  amend: boolean;
  repositories: Array<{ root: string; options: CommitOptions }>;
}
