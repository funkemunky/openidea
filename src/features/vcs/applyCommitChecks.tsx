import type { CommitSelection } from "@/platform/gitCommitSelection";
import type { ApplyCommitOptions, ApplyCommitReview } from "@/bindings";
import { notifications } from "@/workbench/contributions";
import { ask } from "@/workbench/messages";
import { CommitCheckSummary } from "./CommitCheckSummary";
import { runCommitChecks } from "./commitChecks";
import { contributedCheckProblems, draftRevision } from "./commitSelection";
import { stripSlash } from "./model";
import { runOp } from "./ops";
import { useVcs } from "./store";

function stagedApplyFiles(review: ApplyCommitReview) {
  const paths = new Set(review.paths);
  return useVcs.getState().status.filter((file) => file.staged && paths.has(stripSlash(file.path)));
}

export async function checkReviewedApply(
  root: string,
  review: ApplyCommitReview,
  message: string,
  options: ApplyCommitOptions,
  isCurrent: () => boolean,
): Promise<boolean> {
  const staged = stagedApplyFiles(review).map((file) => ({ ...file, unstaged: null }));
  const selection: CommitSelection = {
    revision: draftRevision(),
    message: message.trim(),
    amend: false,
    repositories: [
      {
        root,
        options: {
          amend: false,
          author: options.author ?? null,
          authorDate: options.authorDate,
          runHooks: options.runHooks ?? true,
          signOff: options.signOff ?? false,
        },
      },
    ],
  };
  const result = await runOp(
    "Run Commit Checks",
    async () => {
      const checked = await runCommitChecks(staged, false, async () => selection, { root, status: staged });
      if (checked.blocked || !isCurrent()) return checked;
      const problems = await contributedCheckProblems(selection);
      return { problems: [...checked.problems, ...problems], blocked: problems.length > 0 };
    },
    { refresh: false, onError: (_message, error) => error instanceof DOMException && error.name === "AbortError" },
  );
  if (!result || !isCurrent()) return false;
  if (result.blocked) {
    const inspect = new AbortController();
    const choice = await ask({
      title: "Commit Checks",
      presentation: "form",
      width: 580,
      body: <CommitCheckSummary result={result} onInspect={() => inspect.abort()} />,
      signal: inspect.signal,
      buttons: [
        { id: "commit", label: "Commit Anyway" },
        { id: "cancel", label: "Cancel", primary: true },
      ],
    });
    return choice.button === "commit" && isCurrent();
  }
  if (result.problems.length)
    notifications().notify({
      group: "vcs",
      level: "warning",
      title: "Commit Checks",
      body: <CommitCheckSummary result={result} />,
    });
  return true;
}
