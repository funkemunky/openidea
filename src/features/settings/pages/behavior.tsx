/**
 * Appearance & Behavior pages, laid out like IntelliJ IDEA / PyCharm:
 * Appearance, System Settings (+ Language and Region, Date Formats, HTTP Proxy) and
 * Notifications. Every option is wired (see `appearanceRuntime`, workbench
 * theme / tool windows / notifications, app title / windows, `platform/dateFormat`).
 */

import { FontPicker } from "../components/FontPicker";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { shortcutLabel } from "@/platform/keymap";
import { usePlatform } from "@/platform/platformInfo";
import { call, commands, isTauri } from "@/platform/ipc";
import type { LocalDataInfo } from "@/bindings";
import { notifications } from "@/workbench/contributions";
import { ZOOM_LIMITS } from "@/platform/zoom";
import { customSchemes } from "@/platform/colorScheme";
import { formatTimestamp } from "@/platform/dateFormat";
import { Button, Checkbox, IconButton, Input, List, Popup, type SelectOption, T } from "@/ui";
import { NOTIFICATION_GROUPS } from "@/workbench/notificationStore";
import { ColorSwatches, FormGroup, NumberInput, Row, SearchLabel, Select, Toggle } from "../components/Form";
import { useLabelMatch, useSearchQuery, useSetting } from "../components/context";
import {
  PROJECT_COLOR_STRENGTH,
  type BackgroundImageAnchor,
  type BackgroundImageFill,
  type BackgroundImageValid,
  type ConcreteTheme,
  DEFAULT_APPEARANCE_EXTRAS,
  type DateFormatValid,
  type NotificationDisplay,
  type NotificationGroupValid,
  type OpenProjectIn,
} from "../model/behaviorSchema";
import { labelMatches } from "../model/pages";
import { ACCENT_PRESETS, LIMITS, type ThemeId } from "../model/schema";
import type { PageSpec } from "./spec";
import styles from "./Behavior.module.css";
import { LOCALES, SUPPORTED_LOCALES, tx, txPart, useT, useTx } from "@/platform/i18n";
import { BUILTIN_THEMES, useContributedSchemes } from "@/platform/themes";
import {
  currentThemeChoice,
  previewTheme,
  schemeSelectOptions,
  themeSelectOptions,
  useThemeChoices,
} from "@/workbench/theme";
import { themePreview } from "@/workbench/quickSwitch";

const BUILTIN_THEME_LABELS = BUILTIN_THEMES.map((t) => t.label);

export const APPEARANCE_GROUP = "Appearance & Behavior";

/** Checkbox bound to a key, optionally disabled. */
function BoundToggle({ k, label, hint, disabled }: { k: string; label: string; hint?: ReactNode; disabled?: boolean }) {
  const [value, set] = useSetting<boolean>(k);
  return <Toggle label={label} checked={!!value} onChange={set} hint={hint} disabled={disabled} />;
}

function Indented({ children }: { children: ReactNode }) {
  return <FormGroup indented>{children}</FormGroup>;
}

// ---------------------------------------------------------------------------
// Appearance

/** Shows the theme picked in Settings in this window until Apply, or the selected one again. */
const showPicked = (id: ConcreteTheme) => previewTheme(id !== currentThemeChoice() ? id : null);

function ThemeRow() {
  const [theme, setTheme] = useSetting<ThemeId>("appearance.theme");
  const [sync, setSync] = useSetting<boolean>("appearance.syncWithOs");
  const [light, setLight] = useSetting<ConcreteTheme>("appearance.preferredLightTheme");
  const [dark, setDark] = useSetting<ConcreteTheme>("appearance.preferredDarkTheme");
  const [open, setOpen] = useState(false);
  const gear = useRef<HTMLButtonElement>(null);
  const matched = useLabelMatch("Sync with OS");
  const choices = useThemeChoices();
  const shown: ConcreteTheme = theme === "system" ? "light" : theme;
  // The theme under the pointer shows as in Quick Switch; the one picked here shows until Apply or Cancel.
  const picker = useMemo(() => themePreview(), []);
  const previewed = useRef(false);
  useEffect(
    () => () => {
      if (previewed.current) previewTheme(null);
    },
    [],
  );
  // The staged theme can also change without the list, e.g. by Reset.
  useEffect(() => {
    if (previewed.current) showPicked(shown);
  }, [shown]);
  const preview = (id: ConcreteTheme | null) => {
    previewed.current = true;
    if (id !== null) return picker.preview(id);
    // The picker takes back only its own hover preview, not a theme picked here earlier.
    picker.restore();
    showPicked(shown);
  };
  return (
    <Row label="Theme">
      <Select<ConcreteTheme>
        value={shown}
        options={themeSelectOptions(choices, shown)}
        onChange={setTheme}
        onPreview={preview}
        aria-label="Theme"
        className={styles.themeSelect}
        disabled={sync}
      />
      <span className={clsx(styles.themeSync, matched && styles.matched)}>
        <Checkbox
          checked={sync}
          onChange={(on) => {
            setSync(on);
            // Legacy "system" theme: make the explicit choice concrete.
            if (!on && theme === "system") setTheme("light");
          }}
          label={<SearchLabel text="Sync with OS" />}
        />
        <IconButton
          ref={gear}
          icon="settings"
          size="small"
          title="Preferred themes for light and dark OS mode"
          aria-label="Preferred themes"
          disabled={!sync}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        />
      </span>
      <Popup
        open={open}
        onClose={() => setOpen(false)}
        anchor={gear}
        placement="bottom-start"
        offset={4}
        aria-label="Preferred themes"
      >
        <FormGroup className={styles.preferredThemes}>
          <Row label="Preferred theme for light OS mode">
            <Select<ConcreteTheme>
              value={light}
              options={themeSelectOptions(choices, light)}
              onChange={setLight}
              aria-label="Preferred light theme"
            />
          </Row>
          <Row label="Preferred theme for dark OS mode">
            <Select<ConcreteTheme>
              value={dark}
              options={themeSelectOptions(choices, dark)}
              onChange={setDark}
              aria-label="Preferred dark theme"
            />
          </Row>
        </FormGroup>
      </Popup>
    </Row>
  );
}

function ColorSchemeRow() {
  const [scheme, setScheme] = useSetting<string>("editor.colorScheme");
  const [customs] = useSetting<unknown>("editor.customSchemes", "global");
  // Theme plugins contribute schemes too; subscribe so they appear as soon as their plugin loads.
  const contributed = useContributedSchemes((s) => s.schemes);
  const options = schemeSelectOptions(customSchemes(customs), scheme, contributed);
  return (
    <Indented>
      <Row label="Editor color scheme">
        <Select value={scheme} options={options} onChange={setScheme} aria-label="Editor color scheme" />
      </Row>
    </Indented>
  );
}

function AccentRow() {
  const [accent, setAccent] = useSetting<string>("appearance.accent");
  return (
    <Indented>
      <Row label="Accent color">
        <ColorSwatches
          value={accent}
          presets={ACCENT_PRESETS}
          onChange={setAccent}
          aria-label="Accent color"
          useColorPicker
        />
      </Row>
    </Indented>
  );
}

function ToolWindowBackgroundRow() {
  return (
    <Indented>
      <BoundToggle
        k="appearance.differentToolWindowBackground"
        label="Different tool window background"
        hint="Use lighter color in the dark theme and darker color in the light theme as a background"
      />
    </Indented>
  );
}

const ZOOMS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300].filter(
  (z) => z >= ZOOM_LIMITS.min && z <= ZOOM_LIMITS.max,
);

function ZoomRow() {
  const [zoom, setZoom] = useSetting<number>("appearance.zoom");
  const options = (ZOOMS.includes(zoom) ? ZOOMS : [...ZOOMS, zoom].sort((a, b) => a - b)).map((z) => ({
    value: String(z),
    label: `${z}%`,
  }));
  const t = useT();
  const key = (id: string, fallback: string) => shortcutLabel(id) ?? fallback;
  return (
    <Row label="Zoom">
      <Select value={String(zoom)} options={options} onChange={(v) => setZoom(Number(v))} aria-label="Zoom" />
      <span className={styles.note}>
        {t("settings.zoom.hint", {
          zoomIn: key("view.zoomIn", "⌃⌥="),
          zoomOut: key("view.zoomOut", "⌃⌥-"),
          reset: key("view.resetZoom", "⌃⌥0"),
        })}
      </span>
    </Row>
  );
}

function CustomFontRow() {
  const [on, setOn] = useSetting<boolean>("appearance.useCustomFont");
  const [family, setFamily] = useSetting<string>("appearance.uiFontFamily");
  const [fallback, setFallback] = useSetting<string>("appearance.uiFontFallback");
  const [size, setSize] = useSetting<number>("appearance.uiFontSize");
  const id = useId();
  const matched = useLabelMatch("Use custom font");
  return (
    <div className={clsx(styles.customFontRow, matched && styles.matched)}>
      <span className={styles.fontCheck}>
        <Checkbox checked={on} onChange={setOn} label={<SearchLabel text="Use custom font:" />} />
      </span>
      <FontPicker
        label="UI font"
        disabled={!on}
        value={family}
        onChange={setFamily}
        defaultFamily={DEFAULT_APPEARANCE_EXTRAS.uiFontFamily}
      />
      <div className={clsx(styles.fontSize, !on && styles.disabled)}>
        <label htmlFor={`${id}-size`}>
          <SearchLabel text="Size:" />
        </label>
        <NumberInput
          id={`${id}-size`}
          value={size}
          onChange={setSize}
          {...LIMITS.uiFontSize}
          integer
          disabled={!on}
          aria-label="UI font size"
        />
      </div>
      <label className={clsx(styles.fontLabel, !on && styles.disabled)} htmlFor={`${id}-fallback`}>
        <SearchLabel text="Fallback font:" />
      </label>
      <FontPicker
        id={`${id}-fallback`}
        label="UI fallback font"
        disabled={!on}
        value={fallback}
        onChange={setFallback}
        allowEmpty
      />
    </div>
  );
}

/** Two-column checkbox grid (IDEA "UI Options"). */
function Grid({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className={styles.grid}>
      <div className={styles.column}>{left}</div>
      <div className={styles.column}>{right}</div>
    </div>
  );
}

function MainMenuStyleRow() {
  const frameless = usePlatform((s) => s.framelessTitleBar);
  const [mainMenuStyle, setMainMenuStyle] = useSetting<"hamburger" | "merged" | "toolbar">("appearance.mainMenuStyle");
  if (!frameless) return null;
  return (
    <Row label="Main menu">
      <Select
        value={mainMenuStyle ?? "hamburger"}
        options={[
          { value: "hamburger", label: "Hamburger button" },
          { value: "merged", label: "Merged with main toolbar" },
          { value: "toolbar", label: "Separate toolbar" },
        ]}
        onChange={setMainMenuStyle}
        aria-label="Main menu"
      />
    </Row>
  );
}

function ProjectColorsOption() {
  const [on, setOn] = useSetting<boolean>("appearance.projectColorsInToolbar");
  const [strength, setStrength] = useSetting<number>("appearance.projectColorStrength");
  const id = useId();
  return (
    <>
      <Toggle
        label="Use project colors in main toolbar"
        hint="Distinguish projects with different colors in the main toolbar"
        checked={on}
        onChange={setOn}
      />
      <Indented>
        <Row label="Project color strength" htmlFor={id} disabled={!on}>
          <input
            id={id}
            type="range"
            className={styles.strengthSlider}
            min={PROJECT_COLOR_STRENGTH.min}
            max={PROJECT_COLOR_STRENGTH.max}
            step={1}
            value={strength}
            disabled={!on}
            onChange={(e) => setStrength(Number(e.target.value))}
          />
          <NumberInput
            value={strength}
            min={PROJECT_COLOR_STRENGTH.min}
            max={PROJECT_COLOR_STRENGTH.max}
            integer
            unit="%"
            disabled={!on}
            aria-label="Project color strength"
            onChange={setStrength}
          />
        </Row>
      </Indented>
    </>
  );
}

/** The project window switchers side by side: the top tab row and the left sidebar rail. */
function ProjectWindowToggles() {
  return (
    <Grid
      left={<BoundToggle k="appearance.showProjectTabs" label="Show project window tabs" />}
      right={<BoundToggle k="appearance.showProjectWindowRail" label="Show open project windows in the sidebar" />}
    />
  );
}

function UiOptionsGrid() {
  return (
    <Grid
      left={
        <>
          <BoundToggle k="appearance.compactMode" label="Compact mode" hint="UI elements take up less screen space" />
          <BoundToggle k="appearance.fullPathInTitle" label="Always show full path in window header" />
          <BoundToggle
            k="appearance.projectTabsFitNames"
            label="Size project tabs to their names"
            hint="Project tabs of a window group no longer share the row equally"
          />
          <ProjectColorsOption />
        </>
      }
      right={
        <>
          <BoundToggle
            k="appearance.dndWithAltOnly"
            label="Drag-and-drop with Alt pressed only"
            hint="Applies to editor tabs and tool window buttons"
          />
          <BoundToggle
            k="appearance.smallTreeIndents"
            label="Use smaller indents in trees"
            hint="Project, Structure, Commit and other tool window trees indent less per level"
          />
          <BoundToggle k="appearance.menuIcons" label="Display icons in menu items" />
          <BoundToggle
            k="appearance.mainMenuAlt"
            label="Open main menu with a lone Alt press"
            hint="When off, Alt key combinations still work but pressing Alt alone does not focus the main menu"
          />
        </>
      }
    />
  );
}

/** Linux (with desktop) only: WebKitGTK's wheel animation */
function SmoothScrollingRow() {
  const linux = usePlatform((s) => s.os === "linux");
  if (!isTauri() || !linux) return null;
  return (
    <BoundToggle
      k="appearance.smoothScrolling"
      label="Smooth scrolling"
      hint="Animates each mouse wheel step. Turn it off if scrolling stutters"
    />
  );
}

/** Desktop only: the browser build always shows Settings in the page. */
function SettingsWindowRow() {
  if (!isTauri()) return null;
  return (
    <BoundToggle
      k="appearance.settingsInSeparateWindow"
      label="Open Settings in a separate window"
      hint="When off, Settings opens as a dialog in the project window, which is faster"
    />
  );
}

const FILL_OPTIONS: SelectOption<BackgroundImageFill>[] = [
  { value: "scale", label: "Scale" },
  { value: "plain", label: "Original size" },
  { value: "tile", label: "Tile" },
];

const ANCHOR_OPTIONS: SelectOption<BackgroundImageAnchor>[] = [
  { value: "center", label: "Center" },
  { value: "top-left", label: "Top left" },
  { value: "top", label: "Top" },
  { value: "top-right", label: "Top right" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "bottom-left", label: "Bottom left" },
  { value: "bottom", label: "Bottom" },
  { value: "bottom-right", label: "Bottom right" },
];

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

/** Appearance › Background Image: an image shown through the project window. */
function BackgroundImageRows() {
  const [bg, setBg] = useSetting<BackgroundImageValid>("appearance.backgroundImage");
  const set = (patch: Partial<BackgroundImageValid>) => setBg({ ...bg, ...patch });
  const id = useId();
  const tr = useTx();
  const [preview, setPreview] = useState<{ path: string; url?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!bg.path || !isTauri()) return;
    let live = true;
    call(commands.fsReadImage(bg.path)).then(
      (url) => live && setPreview({ path: bg.path, url }),
      (e: unknown) => live && setPreview({ path: bg.path, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [bg.path]);
  const shown = preview?.path === bg.path ? preview : null;
  const browse = async () => {
    const { open } = await import("@/platform/dialog");
    const picked = await open({
      multiple: false,
      title: tr("Background Image"),
      defaultPath: bg.path || undefined,
      filters: [{ name: tr("Image files"), extensions: IMAGE_EXTENSIONS }],
    });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (path) set({ path });
  };
  const off = !bg.path;
  return (
    <>
      <Row label="Image" htmlFor={id} hint={shown?.error ? tr`Cannot load the image: ${shown.error}` : undefined}>
        <Input
          id={id}
          className={styles.pathInput}
          value={bg.path}
          placeholder={tr("None")}
          onChange={(e) => set({ path: e.target.value })}
        />
        <IconButton
          icon="folder-open"
          size="small"
          title="Browse…"
          aria-label="Browse"
          disabled={!isTauri()}
          onClick={() => void browse()}
        />
        {shown?.url && <img className={styles.backgroundPreview} src={shown.url} alt="" />}
      </Row>
      <Indented>
        <Row label="Opacity">
          <NumberInput
            value={bg.opacity}
            min={0}
            max={100}
            integer
            unit="%"
            disabled={off}
            aria-label="Opacity"
            onChange={(opacity) => set({ opacity })}
          />
        </Row>
        <Row label="Fill">
          <Select
            value={bg.fill}
            options={FILL_OPTIONS}
            disabled={off}
            onChange={(fill) => set({ fill })}
            aria-label="Fill"
          />
        </Row>
        <Row label="Anchor">
          <Select
            value={bg.anchor}
            options={ANCHOR_OPTIONS}
            disabled={off}
            onChange={(anchor) => set({ anchor })}
            aria-label="Anchor"
          />
        </Row>
      </Indented>
    </>
  );
}

function ToolWindowsGrid() {
  return (
    <Grid
      left={
        <>
          <BoundToggle k="appearance.showToolWindowBars" label="Show tool window bars" />
          <BoundToggle k="appearance.showToolWindowNames" label="Show tool window names" />
          <BoundToggle
            k="appearance.showToolWindowBadges"
            label="Show tool window badges"
            hint="Counts on the stripe icons, e.g. changed files"
          />
        </>
      }
      right={
        <>
          <BoundToggle
            k="appearance.widescreenToolWindows"
            label="Widescreen tool window layout"
            hint="Side tool windows take the full height; the bottom ones fit between them"
          />
          <BoundToggle
            k="appearance.rememberToolWindowSizes"
            label="Remember size for each tool window"
            hint="Off, the tool windows of one side share its size"
          />
          <BoundToggle
            k="appearance.toggleToolWindowsOnShortcut"
            label="Hide open tool windows on shortcut"
            hint="Off, a shortcut focuses an unfocused tool window before hiding it"
          />
        </>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// System Settings

const OPEN_IN: Array<{ value: OpenProjectIn; label: string }> = [
  { value: "new", label: "New window" },
  { value: "same", label: "Current window" },
  { value: "tab", label: "New tab in current window" },
  { value: "ask", label: "Ask" },
];

function OpenProjectInRow() {
  const [value, set] = useSetting<OpenProjectIn>("general.openProjectIn");
  const name = useId();
  return (
    <Row label="Open project in">
      <div className={styles.radios} role="radiogroup" aria-label={tx("Open project in")}>
        {OPEN_IN.map((o) => (
          <label key={o.value} className={styles.radio}>
            <input type="radio" name={name} checked={value === o.value} onChange={() => set(o.value)} />
            <SearchLabel text={o.label} />
          </label>
        ))}
      </div>
    </Row>
  );
}

function DefaultDirectoryRow() {
  const [dir, setDir] = useSetting<string>("general.defaultProjectDirectory");
  const id = useId();
  const browse = async () => {
    const { open } = await import("@/platform/dialog");
    const picked = await open({
      directory: true,
      multiple: false,
      title: "Default Directory",
      defaultPath: dir || undefined,
    });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (path) setDir(path);
  };
  return (
    <Row
      label="Default directory"
      htmlFor={id}
      hint={'This directory is preselected in "Open…" and "New Window" dialogs.'}
    >
      <div className={styles.directoryBrowse}>
        <Input
          id={id}
          className={styles.pathInput}
          value={dir}
          placeholder="System default"
          onChange={(e) => setDir(e.target.value)}
        />
        <IconButton
          icon="folder-open"
          size="small"
          title="Browse…"
          aria-label="Browse"
          disabled={!isTauri()}
          onClick={() => void browse()}
        />
      </div>
    </Row>
  );
}

/**
 * Settings › System Settings › Caches: where tools, language servers, indexes
 * and caches live (the C: problem of #1722). A custom directory takes effect
 * after a restart; the previous tree moves along when asked.
 */
function LocalDataDirRow() {
  const [info, setInfo] = useState<LocalDataInfo | null>(null);
  const [root, setRoot] = useState("");
  const [move, setMove] = useState(true);
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    void call(commands.cachesLocalDataInfo()).then(
      (v) => {
        if (!live) return;
        setInfo(v);
        setRoot(v.customRoot ?? "");
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const browse = async () => {
    const { open } = await import("@/platform/dialog");
    const picked = await open({
      directory: true,
      multiple: false,
      title: "Local data directory",
      defaultPath: root || undefined,
    });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (path) setRoot(path);
  };
  const apply = async (next: string | null) => {
    setBusy(true);
    try {
      await call(commands.cachesSetLocalDataDir(next, move));
      await commands.appRestart();
    } catch (e) {
      notifications().notify({
        level: "error",
        title: "Could not change the local data directory",
        body: e instanceof Error ? e.message : String(e),
        key: "app.localDataDir",
      });
    } finally {
      setBusy(false);
    }
  };
  if (!isTauri()) {
    return (
      <p className={styles.note}>
        <T>Restart is only available in the desktop app</T>
      </p>
    );
  }
  const locked = busy || info?.envOverride === true;
  return (
    <>
      <Row label="Current location">
        <Input className={styles.pathInput} value={info?.current ?? ""} readOnly />
      </Row>
      <Row label="Custom directory" htmlFor={id}>
        <Input
          id={id}
          className={styles.pathInput}
          value={root}
          placeholder="System default"
          disabled={locked}
          onChange={(e) => setRoot(e.target.value)}
        />
        <IconButton
          icon="folder-open"
          size="small"
          title="Browse…"
          aria-label="Browse"
          disabled={locked}
          onClick={() => void browse()}
        />
      </Row>
      {info?.envOverride === true && (
        <p role="note" className={styles.note}>
          <T>The OPENIDEA_LOCAL_DATA_DIR environment variable is set and takes precedence.</T>
        </p>
      )}
      <div className={styles.fontRow}>
        <Button
          variant="primary"
          size="small"
          disabled={locked}
          onClick={() => void apply(root.trim() ? root.trim() : null)}
        >
          Apply and Restart
        </Button>
        <Button
          size="small"
          disabled={locked || (!root && !info?.customRoot)}
          onClick={() => {
            setRoot("");
            void apply(null);
          }}
        >
          Reset to default
        </Button>
        <Checkbox label="Move existing data to the new location" checked={move} onChange={setMove} disabled={locked} />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Date Formats

function DateFormatRows() {
  const [f, setF] = useSetting<DateFormatValid>("general.dateFormat");
  const set = (patch: Partial<DateFormatValid>) => setF({ ...f, ...patch });
  const id = useId();
  const [now] = useState(() => Date.now());
  return (
    <>
      <Toggle
        label="Override system date and time format"
        checked={f.overrideSystem}
        onChange={(v) => set({ overrideSystem: v })}
      />
      <Indented>
        <Row label="Date format" htmlFor={id} disabled={!f.overrideSystem}>
          <Input
            id={id}
            className={styles.patternInput}
            aria-describedby={`${id}-help`}
            mono
            disabled={!f.overrideSystem}
            value={f.pattern}
            onChange={(e) => e.target.value.trim() && set({ pattern: e.target.value })}
          />
          <span id={`${id}-help`} className={styles.patternHint}>
            <T>Placeholders: yyyy, yy, MMMM, MMM, MM, M, dd, d</T>
          </span>
        </Row>
        <Toggle
          label="Use 24-hour time format"
          checked={f.use24Hour}
          disabled={!f.overrideSystem}
          onChange={(v) => set({ use24Hour: v })}
        />
        <Row label="Preview" htmlFor={`${id}-preview`}>
          <output id={`${id}-preview`} className={styles.preview}>
            {formatTimestamp(now - 2 * 3_600_000, now, f)} · {formatTimestamp(now - 3 * 86_400_000, now, f)}
          </output>
        </Row>
      </Indented>
      <Toggle
        label="Use pretty formatting"
        hint={'Show "Today", "Yesterday" and "N min ago" for recent dates'}
        checked={f.pretty}
        onChange={(v) => set({ pretty: v })}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Notifications

const DISPLAY_OPTIONS: SelectOption<NotificationDisplay>[] = [
  { value: "balloon", label: "Balloon" },
  { value: "sticky", label: "Sticky balloon" },
  { value: "none", label: "No popup" },
];

function NotificationGroups() {
  const [groups, setGroups] = useSetting<Record<string, NotificationGroupValid>>("notifications.groups");
  const query = useSearchQuery();
  const [selection, setSelection] = useState({ query: "", index: 0 });
  const matched = NOTIFICATION_GROUPS.findIndex((group) => labelMatches(group.title, query));
  const index = matched >= 0 && query !== selection.query ? matched : selection.index;
  const { id, title } = NOTIFICATION_GROUPS[index]!;
  const value = groups[id] ?? { display: "balloon", log: true };
  const update = (patch: Partial<NotificationGroupValid>) => {
    const next = { ...value, ...patch };
    const all = { ...groups };
    if (next.display === "balloon" && next.log) delete all[id];
    else all[id] = next;
    setGroups(all);
  };

  return (
    <div className={styles.notificationGroups}>
      <List
        className={styles.notificationList}
        aria-label={tx("Notification groups")}
        items={NOTIFICATION_GROUPS}
        getKey={(group) => group.id}
        activeIndex={index}
        onActiveChange={(index) => setSelection({ query, index })}
        renderItem={(group) => (
          <span title={tx(group.title)} className={styles.notificationGroupLabel}>
            <SearchLabel text={group.title} />
          </span>
        )}
      />
      <section className={styles.notificationDetails} aria-label={tx(title)}>
        <h3 className={styles.notificationTitle}>
          <SearchLabel text={title} />
        </h3>
        <Row label="Popup type" className={styles.notificationPopupRow}>
          <Select<NotificationDisplay>
            value={value.display}
            options={DISPLAY_OPTIONS}
            onChange={(display) => update({ display })}
            aria-label={tx`${txPart(title)} popup type`}
          />
        </Row>
        <Checkbox
          checked={value.log}
          onChange={(log) => update({ log })}
          label={<SearchLabel text="Show in tool window" />}
          aria-label={tx`Show ${txPart(title)} in tool window`}
        />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------

export const BEHAVIOR_PAGES: PageSpec[] = [
  {
    id: "appearance",
    title: "Appearance",
    group: APPEARANCE_GROUP,
    order: 0,
    keywords: ["theme", "colour", "color", "dark", "light", "zoom", "font", "compact"],
    sections: [
      {
        options: [
          {
            kind: "custom",
            label: "Theme",
            keywords: ["Sync with OS", ...BUILTIN_THEME_LABELS, "preferred theme"],
            component: ThemeRow,
          },
          {
            kind: "custom",
            label: "Editor color scheme",
            keywords: ["Theme default", "scheme"],
            component: ColorSchemeRow,
          },
          { kind: "custom", label: "Accent color", keywords: ["accent colour", "highlight"], component: AccentRow },
          { kind: "custom", label: "Different tool window background", component: ToolWindowBackgroundRow },
          {
            kind: "custom",
            label: "Use custom font",
            keywords: ["UI font size", "Size", "font family", "fallback font"],
            component: CustomFontRow,
          },
        ],
      },
      {
        title: "Background Image",
        options: [
          {
            kind: "custom",
            label: "Image",
            keywords: ["Background image", "wallpaper", "Opacity", "Fill", "Anchor", "Scale", "Tile"],
            component: BackgroundImageRows,
          },
        ],
      },
      {
        title: "Accessibility",
        options: [
          { kind: "custom", label: "Zoom", keywords: ["scale", "zoom ide"], component: ZoomRow },
          { kind: "toggle", key: "appearance.contrastScrollbars", label: "Use contrast scrollbars" },
          {
            kind: "toggle",
            key: "appearance.redGreenVision",
            label: "Adjust colors for red-green vision deficiency",
            hint: "For protanopia and deuteranopia.",
          },
          {
            kind: "toggle",
            key: "appearance.reduceMotion",
            label: "Reduce motion",
            hint: "Turns off animations and transitions, such as spinners and popup fades. Always on when the system asks for reduced motion.",
          },
        ],
      },
      {
        title: "UI Options",
        options: [
          { kind: "toggle", key: "appearance.showMainToolbar", label: "Show main toolbar" },
          { kind: "toggle", key: "appearance.showStatusBar", label: "Show status bar" },
          {
            kind: "custom",
            label: "Show project window tabs",
            keywords: ["Show open project windows in the sidebar"],
            component: ProjectWindowToggles,
          },

          {
            kind: "custom",
            label: "Main menu",
            keywords: ["Hamburger button", "Merged with main toolbar"],
            component: MainMenuStyleRow,
          },
          {
            kind: "custom",
            label: "Compact mode",
            keywords: [
              "Always show full path in window header",
              "Use project colors in main toolbar",
              "Project color strength",
              "Drag-and-drop with Alt pressed only",
              "Display icons in menu items",
              "Use smaller indents in trees",
              "tree indent",
            ],
            component: UiOptionsGrid,
          },
          {
            kind: "custom",
            label: "Smooth scrolling",
            keywords: ["mouse wheel", "scroll animation"],
            component: SmoothScrollingRow,
          },
          {
            kind: "custom",
            label: "Open Settings in a separate window",
            keywords: ["settings window", "settings dialog"],
            component: SettingsWindowRow,
          },
        ],
      },

      {
        title: "Tool Windows",
        options: [
          {
            kind: "custom",
            label: "Show tool window bars",
            keywords: [
              "Show tool window names",
              "Widescreen tool window layout",
              "Remember size for each tool window",
              "Hide open tool windows on shortcut",
              "stripes",
            ],
            component: ToolWindowsGrid,
          },
        ],
      },
    ],
  },

  {
    id: "general",
    title: "System Settings",
    group: APPEARANCE_GROUP,
    order: 1,
    keywords: ["general", "startup", "exit", "quit", "save", "welcome"],
    sections: [
      {
        title: "Project",
        options: [
          { kind: "toggle", key: "general.reopenLastProject", label: "Reopen projects on startup" },
          {
            kind: "custom",
            label: "Open project in",
            keywords: ["New window", "Current window", "Ask"],
            component: OpenProjectInRow,
          },
          { kind: "custom", label: "Default directory", component: DefaultDirectoryRow },
        ],
      },

      {
        title: "Caches",
        options: [
          {
            kind: "custom",
            label: "Local data directory",
            keywords: ["cache", "local data", "data directory", "C盘", "缓存", "目录"],
            component: LocalDataDirRow,
          },
        ],
      },
    ],
  },
  {
    id: "general.language",
    title: "Language and Region",
    order: 0,
    keywords: ["locale", "translation", ...SUPPORTED_LOCALES.map((locale) => LOCALES[locale].name)],
    sections: [
      {
        options: [
          {
            kind: "select",
            key: "appearance.locale",
            label: "Language",
            hint: "Language of menus and dialogs; untranslated text stays in English.",
            options: SUPPORTED_LOCALES.map((locale) => ({ value: locale, label: LOCALES[locale].name })),
          },
        ],
      },
    ],
  },
  {
    id: "general.dateFormats",
    title: "Date Formats",
    order: 1,
    keywords: ["date", "time", "pretty", "24-hour"],
    sections: [
      {
        options: [
          {
            kind: "custom",
            label: "Override system date and time format",
            keywords: ["Date format", "Use 24-hour time format", "Use pretty formatting"],
            component: DateFormatRows,
          },
        ],
      },
    ],
  },
  {
    id: "notifications",
    title: "Notifications",
    group: APPEARANCE_GROUP,
    order: 2,
    keywords: ["balloon", "popup", "sound", "alerts", "system", "os"],
    sections: [
      {
        options: [
          { kind: "toggle", key: "notifications.balloons", label: "Display balloon notifications" },
          { kind: "toggle", key: "notifications.sound", label: "Play sound" },
          {
            kind: "toggle",
            key: "notifications.systemNotifications",
            label: "Enable system notifications",
          },
        ],
      },
      {
        title: "Groups",
        options: [
          {
            kind: "custom",
            label: "Popup type",
            keywords: [...NOTIFICATION_GROUPS.map((g) => g.title), "Sticky balloon", "No popup", "Show in tool window"],
            component: NotificationGroups,
          },
        ],
      },
    ],
  },
];
