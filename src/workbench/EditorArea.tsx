import { executeAction, useActions } from "@/platform/actions";
import { shortcutLabel } from "@/platform/keymap";
import { useFormFactor } from "@/platform/formFactor";
import { T } from "@/ui";
import { useWorkbenchSlots } from "./contributions";
import { ErrorBoundary, Slot } from "./ErrorBoundary";
import styles from "./EditorArea.module.css";

/** Shortcuts to the repository views when no diff is open. */
export function EmptyEditor() {
  const actions = useActions((s) => s.actions);
  const touch = useFormFactor((s) => s.touch);
  const hints = [
    { label: "Commit", action: "toolwindow.commit" },
    { label: "Git", action: "toolwindow.git" },
  ];
  return (
    <div className={styles.empty}>
      <dl className={styles.hints}>
        {hints
          .filter((hint) => actions.has(hint.action))
          .map((hint) => (
            <div key={hint.action} className={styles.hint}>
              <dt>
                <button type="button" className={styles.hintButton} onClick={() => void executeAction(hint.action)}>
                  <T>{hint.label}</T>
                </button>
              </dt>
              {!touch && <dd className={styles.keys}>{shortcutLabel(hint.action)}</dd>}
            </div>
          ))}
      </dl>
    </div>
  );
}

export function EditorArea() {
  const Provided = useWorkbenchSlots((s) => s.editorArea);
  return (
    <div className={styles.area} data-editor-area="" tabIndex={-1}>
      {Provided ? (
        <ErrorBoundary name="editor area" fallback={<EmptyEditor />}>
          <Slot component={Provided} />
        </ErrorBoundary>
      ) : (
        <EmptyEditor />
      )}
    </div>
  );
}
