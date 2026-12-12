/** Git commit author, sign-off, staging and hook options. */
import type { ReactNode, RefObject } from "react";
import { executeAction, useRunningActions } from "@/platform/actions";
import { useWorkflowSettings } from "@/platform/workflowSettings";
import { Checkbox, Popup, T } from "@/ui";
import { CommitAuthorFields } from "./CommitAuthorFields";
import { setCommitAuthor, useCommit } from "./commitStore";
import { useStagingArea } from "./staging";
import styles from "./CommitView.module.css";
import { useCommitTargetsGit } from "./commitSelection";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.optSection}>
      <h3 className={styles.optTitle}>
        <T>{title}</T>
      </h3>
      <div className={styles.optBody}>{children}</div>
    </section>
  );
}

export function CommitOptionsBody({
  afterRunChecks,
  focusAuthor,
}: {
  afterRunChecks?: () => void;
  focusAuthor?: boolean;
}) {
  const author = useCommit((s) => s.author);
  const authorDate = useCommit((s) => s.authorDate);
  const amend = useCommit((s) => s.amend);
  const signOff = useCommit((s) => s.signOff);
  const runHooks = useCommit((s) => s.runHooks);
  const busy = useCommit((s) => !!s.operation);
  const commitAll = useWorkflowSettings((s) => s.vcs.commit.commitAllWhenNothingStaged);
  const staging = useStagingArea();
  const git = useCommitTargetsGit();
  const savingCommitAll = useRunningActions((s) => s.running.has("vcs.toggleCommitAllWhenNothingStaged"));
  return (
    <>
      {git && (
        <Section title="Git">
          <CommitAuthorFields
            author={author}
            authorDate={authorDate}
            preserveOriginal={amend}
            focusAuthor={focusAuthor}
            onChange={setCommitAuthor}
          />
          <Checkbox checked={signOff} onChange={(v) => useCommit.setState({ signOff: v })} label="Sign-off commit" />
          <Checkbox checked={runHooks} onChange={(v) => useCommit.setState({ runHooks: v })} label="Run Git hooks" />
          {staging && (
            <Checkbox
              checked={commitAll}
              disabled={savingCommitAll}
              onChange={() => void executeAction("vcs.toggleCommitAllWhenNothingStaged")}
              label="Commit All when Nothing Is Staged"
            />
          )}
        </Section>
      )}
      <div>
        <button
          type="button"
          className={styles.optLink}
          disabled={busy}
          onClick={() => {
            afterRunChecks?.();
            void executeAction("vcs.runCommitChecks", "current");
          }}
        >
          <T>Run Commit Checks</T>
        </button>
      </div>
    </>
  );
}

export function CommitOptionsPopup({
  anchor,
  onClose,
  focusAuthor,
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  focusAuthor?: boolean;
}) {
  return (
    <Popup
      open
      anchor={anchor}
      placement="top-start"
      onClose={onClose}
      role="dialog"
      aria-label="Commit Options"
      className={styles.options}
    >
      {!focusAuthor && <div tabIndex={-1} data-autofocus className={styles.optFocus} />}
      <CommitOptionsBody afterRunChecks={onClose} focusAuthor={focusAuthor} />
    </Popup>
  );
}
