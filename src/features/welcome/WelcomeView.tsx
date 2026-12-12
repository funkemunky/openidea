/** IntelliJ-style welcome window: brand + navigation on the left, the selected page on the right. */
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { executeAction } from "@/platform/actions";
import { useT, useTx } from "@/platform/i18n";
import { isTauri } from "@/platform/ipc";
import { useProject } from "@/platform/project";
import { Icon, IconButton, Menu, Spinner, type MenuItem, Button, T } from "@/ui";
import { useSettingsPages } from "@/workbench/contributions";
import { ErrorBoundary, Slot } from "@/workbench/ErrorBoundary";
import logo from "@/assets/openidea-logo.svg";
import { CustomizePage } from "./CustomizePage";
import { ProjectsPage } from "./ProjectsPage";
import { loadRecent, useRecent } from "./recent";
import { cancelReopen, useSession } from "./session";
import styles from "./Welcome.module.css";

export type WelcomePage = "projects" | "customize" | "plugins";

/** Settings page id contributed by the plugins feature (embedded as Welcome › Plugins). */
const PLUGINS_PAGE = "plugins";

const PAGE_LABELS = { projects: "Projects", customize: "Customize", plugins: "Plugins" } as const;

export const GEAR_MENU: MenuItem[] = [
  { kind: "action", action: "file.settings" },
  { kind: "action", action: "settings.keymap" },
  { kind: "separator" },
  { kind: "action", action: "help.keymapReference" },
  { kind: "action", action: "help.showLog" },
  { kind: "separator" },
  { kind: "action", action: "app.about" },
];

function GearButton() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <IconButton
        ref={ref}
        icon="settings"
        title="Manage"
        aria-haspopup="menu"
        aria-expanded={open}
        iconSize={18}
        className={styles.gear}
        onClick={() => setOpen((v) => !v)}
      />
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        anchor={ref}
        items={GEAR_MENU}
        placement="top-start"
        aria-label="Manage"
      />
    </>
  );
}

function NavItem({ id, page, onSelect }: { id: WelcomePage; page: WelcomePage; onSelect: (p: WelcomePage) => void }) {
  const tx = useTx();
  return (
    <button
      type="button"
      className={styles.navItem}
      aria-current={page === id ? "page" : undefined}
      onClick={() => onSelect(id)}
    >
      {tx(PAGE_LABELS[id])}
    </button>
  );
}

/**
 * Paths dropped from the OS (Tauri drag-drop events carry real paths): a folder opens
 * as a repository.
 */
function useFolderDrop(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview()
        .onDragDropEvent((event) => {
          const p = event.payload;
          if (p.type === "enter" || p.type === "over") return setOver(true);
          setOver(false);
          const { project, lightEdit } = useProject.getState();
          if (p.type === "drop" && p.paths.length && !project && !lightEdit)
            void executeAction("file.openProjectPath", p.paths[0]);
        })
        .then((u) => {
          if (disposed) u();
          else unlisten = u;
        }),
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  return over;
}

/** A project opening at startup or in a new window; a remote one shows how far connecting is. */
function Reopening({ location }: { location: string }) {
  const tx = useTx();
  const name = location.slice(location.lastIndexOf("/") + 1);
  return (
    <div className={styles.reopening} role="status">
      <div className={styles.reopeningTitle}>
        <Spinner size={16} />
        <span>{tx`Opening ${name}…`}</span>
      </div>
      <Button size="small" onClick={cancelReopen}>
        <T>Cancel</T>
      </Button>
    </div>
  );
}

export function WelcomeView() {
  const t = useT();
  const tx = useTx();
  const version = useRecent((s) => s.version);
  const reopening = useSession((s) => s.reopening);
  const opening = useProject((s) => s.opening);
  const Plugins = useSettingsPages((s) => s.pages.get(PLUGINS_PAGE)?.component);
  const [page, setPage] = useState<WelcomePage>("projects");
  const dropping = useFolderDrop();
  const shown = page === "plugins" && !Plugins ? "projects" : page;

  useEffect(() => {
    void loadRecent();
  }, []);

  if (reopening) return <Reopening location={reopening} />;

  return (
    <div className={styles.welcome}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <img className={styles.logo} src={logo} alt="" draggable={false} />
          <span className={styles.brandText}>
            <span className={styles.appName}>
              <T>OpenIDEA</T>
            </span>
            {version && <span className={styles.version}>{version}</span>}
          </span>
        </div>
        <p className={styles.tagline}>{t("app.about.tagline")}</p>
        <nav className={styles.nav} aria-label={tx("Welcome")}>
          <NavItem id="projects" page={shown} onSelect={setPage} />
          <NavItem id="customize" page={shown} onSelect={setPage} />
          {Plugins && <NavItem id="plugins" page={shown} onSelect={setPage} />}
        </nav>
        <div className={styles.sidebarSpacer} />
        <div className={styles.sidebarFooter}>
          <GearButton />
        </div>
      </aside>
      <section
        className={clsx(styles.content, shown === "plugins" && styles.contentPlugins)}
        aria-label={tx(PAGE_LABELS[shown])}
        aria-busy={opening || undefined}
      >
        {shown === "projects" && <ProjectsPage />}
        {shown === "customize" && <CustomizePage />}
        {shown === "plugins" && Plugins && (
          <ErrorBoundary name="welcome plugins page">
            <Slot component={Plugins} />
          </ErrorBoundary>
        )}
        {dropping && (
          <div className={styles.dropOverlay} aria-hidden>
            <Icon name="folder-open" size={20} />
            <T>You can also drop a folder onto this window.</T>
          </div>
        )}
      </section>
    </div>
  );
}
