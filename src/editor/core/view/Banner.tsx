import { useMemo, type ReactNode } from "react";
import { Icon, T } from "@/ui";
import { useEditorBanners, type EditorBanner, type EditorBannerContribution } from "@/workbench/contributions";
import { useDocMeta } from "../model/document";
import styles from "./EditorArea.module.css";
import { gitRevisionOf } from "@/platform/virtualDocs";

const TEXT = {
  binary: "This file appears to be binary and is shown read-only.",
  tooLarge: "The file is too large: editing and code insight are disabled.",
  codeInsightDisabled: "Code insight is disabled for this file because of its size.",
  readOnly: "The file is read-only.",
} as const;

/** Notice above read-only / binary / too-large documents. */
export const documentBanner: EditorBannerContribution = {
  id: "editor.document",
  order: -10,
  useBanner: (path) => {
    const banner = useDocMeta((s) => s[path]?.banner ?? null);
    return banner ? { text: TEXT[banner], icon: banner === "readOnly" ? "lock" : "info" } : null;
  },
};

/** Read-only notice for a file at a Git revision. */
export function VirtualBanner({
  description,
  path,
}: {
  decompiled: boolean;
  description: string | null;
  path: string;
}) {
  if (!gitRevisionOf(path)) return null;
  return (
    <Banner icon="lock" level="warning">
      <span>
        <T>File at a Git revision (read-only).</T>
      </span>
      {description && (
        <>
          {" "}
          <span className={styles.bannerDetail} title={description}>
            {description}
          </span>
        </>
      )}
    </Banner>
  );
}

function Banner({ icon, level, actions, children }: Omit<EditorBanner, "text"> & { children: ReactNode }) {
  const warning = level === "warning";
  return (
    <div className={`${styles.banner} ${warning ? styles.warningBanner : ""}`} role="status">
      <span className={styles.bannerMessage}>
        <Icon name={icon ?? (warning ? "warning" : "info")} size={16} className={styles.bannerIcon} />
        <span className={styles.bannerText}>{children}</span>
      </span>
      {!!actions?.length && (
        <div className={styles.bannerActions}>
          {actions.map(({ label, run }) => (
            <button key={label} type="button" className={styles.bannerLink} onClick={run}>
              <T>{label}</T>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ContributedBanner({ banner, path }: { banner: EditorBannerContribution; path: string }) {
  const notice = banner.useBanner(path);
  return notice ? (
    <Banner icon={notice.icon} level={notice.level} actions={notice.actions}>
      <T>{notice.text}</T>
    </Banner>
  ) : null;
}

/** Banners features contribute for `path` (`registerEditorBanner`), in order. */
export function EditorBanners({ path }: { path: string }) {
  const map = useEditorBanners((s) => s.banners);
  const banners = useMemo(
    () => [...map.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id)),
    [map],
  );
  return (
    <>
      {banners.map((b) => (
        <ContributedBanner key={b.id} banner={b} path={path} />
      ))}
    </>
  );
}
