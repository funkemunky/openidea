import { useMemo, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import { Input, Popup, T } from "@/ui";
import {
  MNEMONICS,
  assignMnemonic,
  bookmarkAt,
  describeBookmark,
  updateBookmarks,
  useBookmarkPopups,
  useBookmarks,
} from "@/features/vcs/bookmarks/store";
import styles from "./BookmarkMnemonic.module.css";

export function BookmarkMnemonicOverlay() {
  const chooser = useBookmarkPopups((s) => s.chooser);
  return chooser ? <MnemonicChooser key={`${chooser.path}:${chooser.line}`} /> : null;
}

const DIGITS = MNEMONICS.filter((m) => /\d/.test(m));
const LETTERS = MNEMONICS.filter((m) => /[A-Z]/.test(m));

function MnemonicChooser() {
  const target = useBookmarkPopups((s) => s.chooser)!;
  const items = useBookmarks((s) => s.items);
  const current = bookmarkAt(items, target.path, target.line);
  const assigned = useMemo(
    () => new Set(items.filter((b) => b.mnemonic && b !== current).map((b) => b.mnemonic!)),
    [items, current],
  );
  const [description, setDescription] = useState(current?.description ?? "");
  const close = () => useBookmarkPopups.setState({ chooser: null });
  const choose = (mnemonic: string) => {
    updateBookmarks((list) => assignMnemonic(list, target.path, target.line, target.text, mnemonic, description));
    close();
  };
  const title = !current ? "Add Mnemonic Bookmark" : current.mnemonic ? "Change Mnemonic" : "Assign Mnemonic";

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const inInput = (e.target as HTMLElement).tagName === "INPUT";
    if (e.key === "Enter" && inInput) {
      e.preventDefault();
      if (current?.mnemonic) choose(current.mnemonic);
      else if (current) {
        updateBookmarks((list) => describeBookmark(list, target.path, target.line, description));
        close();
      }
      return;
    }
    if (inInput || e.key.length !== 1) return;
    const key = e.key.toUpperCase();
    if (!MNEMONICS.includes(key)) return;
    e.preventDefault();
    choose(key);
  };

  const button = (m: string) => (
    <button
      key={m}
      type="button"
      className={clsx(styles.key, m === current?.mnemonic && styles.keyCurrent, assigned.has(m) && styles.keyAssigned)}
      aria-pressed={m === current?.mnemonic}
      onClick={() => choose(m)}
    >
      {m}
    </button>
  );

  return (
    <Popup
      open
      anchor={target.at ?? { x: window.innerWidth / 2 - 160, y: window.innerHeight / 3 }}
      placement="bottom-start"
      onClose={close}
      trapFocus
      aria-label={title}
    >
      <div className={styles.chooser} onKeyDown={onKeyDown}>
        <div className={styles.chooserTitle}>
          <T>{title}</T>
        </div>
        <div className={styles.grids}>
          <div className={styles.digits} data-autofocus tabIndex={-1}>
            {DIGITS.map(button)}
          </div>
          <div className={styles.letters}>{LETTERS.map(button)}</div>
        </div>
        <Input
          className={styles.description}
          value={description}
          placeholder="Description"
          aria-label="Bookmark description"
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className={styles.legend}>
          <span className={clsx(styles.dot, styles.keyAssigned)} />
          <T>Assigned bookmark</T>
          <span className={styles.legendGap} />
          <span className={clsx(styles.dot, styles.keyCurrent)} />
          <T>Current bookmark</T>
        </div>
      </div>
    </Popup>
  );
}
