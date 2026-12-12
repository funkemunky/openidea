import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import clsx from "clsx";
import {
  HighlightedText,
  Icon,
  IconButton,
  List,
  MenuList,
  Popup,
  Spinner,
  SymbolBadge,
  firstSelectable,
  fuzzyMatch,
  T,
} from "@/ui";
import { closePopup, useLspPopup, type ListPopupItem, type ListPreview, type LspPopup } from "./popupStore";
import { useFileColors } from "@/workbench/fileColors";
import { tx } from "@/platform/i18n";
import { useRowHeight } from "@/ui/density";
import styles from "./Popups.module.css";
export function BulbIcon({ fix }: { fix?: boolean }) {
  return <Icon name={fix ? "bulb-fix" : "bulb"} size={16} className={styles.bulb} />;
}

function ItemIcon({ item }: { item: ListPopupItem }) {
  if (item.symbol) return <SymbolBadge kind={item.symbol} />;
  if (item.icon === "bulb" || item.icon === "bulb-fix") return <BulbIcon fix={item.icon === "bulb-fix"} />;
  if (item.icon) return <Icon name={item.icon} size={14} className={styles.itemIcon} />;
  return <span className={styles.iconSpacer} />;
}

function ListPreviewPanel({
  preview,
  themeClasses,
}: {
  preview: ListPreview | null | "loading";
  themeClasses?: string;
}) {
  if (preview === "loading") return <div className={styles.previewPanel} aria-busy="true" />;
  if (!preview) return null;
  return (
    <div className={clsx(styles.previewPanel, themeClasses)} role="region" aria-label={tx("Preview")}>
      {preview.kind === "text" ? (
        <div className={styles.previewText}>{preview.text}</div>
      ) : (
        <pre className={styles.diff}>
          {preview.lines.map((l, i) => (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- diff lines repeat; position is the identity
              key={i}
              className={clsx(styles.diffLine, styles[`diff-${l.kind}`])}
            >
              {l.kind === "gap" ? "⋯" : l.text || " "}
            </div>
          ))}
          {preview.note && <div className={styles.previewText}>{preview.note}</div>}
        </pre>
      )}
    </div>
  );
}

const LIST_PREVIEW_WIDTH = 420;
const MIN_SIDE_BY_SIDE_WIDTH = 660;

type ListPopupRow =
  | { kind: "action"; item: ListPopupItem; match: number[] | null }
  | { kind: "section"; key: string; label?: string };

const isListSection = (row: ListPopupRow) => row.kind === "section";
const dividerHeight = (row: ListPopupRow) => (row.kind === "section" && !row.label ? 9 : undefined);

function listPopupRows(items: ListPopupItem[], query: string): ListPopupRow[] {
  const rows: ListPopupRow[] = [];
  let previous: string | undefined;
  for (const item of items) {
    const match = query ? fuzzyMatch(item.label, query) : null;
    if (query && match === null) continue;
    const { section } = item;
    if (section?.id !== previous && (section?.label || rows.length)) {
      rows.push({ kind: "section", key: `section:${rows.length}`, label: section?.label });
    }
    rows.push({ kind: "action", item, match });
    previous = section?.id;
  }
  return rows;
}

function ListPopup({ popup }: { popup: Extract<LspPopup, { kind: "list" }> }) {
  const copyPath = popup.layout === "copyPath";
  const [query, setQuery] = useState("");
  const rows = useMemo(() => listPopupRows(popup.items, query), [popup.items, query]);
  const firstEnabled = rows.findIndex((row) => row.kind === "action" && !row.item.disabled);
  const [activeId, setActiveId] = useState<string | null>(null);
  const selected = rows.findIndex((row) => row.kind === "action" && row.item.id === activeId);
  const activeIndex =
    selected >= 0 ? selected : firstEnabled >= 0 ? firstEnabled : firstSelectable(rows, isListSection);
  const activeRow = rows[activeIndex];
  const activeItem = activeRow?.kind === "action" ? activeRow.item : undefined;
  const showIcons = !popup.compact || popup.items.some((item) => item.icon || item.symbol);
  const hasTargets = popup.items.some((item) => item.target);
  const fileColors = useFileColors("navigation");

  // Choosers highlight what the selected row would act on.
  useEffect(() => activeItem?.onActive?.(), [activeItem]);

  const [preview, setPreview] = useState<{ id: string; data: ListPreview | null } | null>(null);
  const fetchPreview = popup.preview;
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    if (!fetchPreview) return;
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [fetchPreview]);
  useEffect(() => {
    if (!fetchPreview || !activeItem || activeItem.disabled) return;
    const ctrl = new AbortController();
    // Moving quickly through the list must not queue a resolve per row.
    const timer = setTimeout(() => {
      fetchPreview(activeItem, ctrl.signal).then(
        (data) => !ctrl.signal.aborted && setPreview({ id: activeItem.id, data }),
        () => !ctrl.signal.aborted && setPreview({ id: activeItem.id, data: null }),
      );
    }, 120);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [activeItem, fetchPreview]);

  const activate = (item: ListPopupItem) => {
    if (item.disabled) return;
    closePopup();
    void item.run();
  };

  // IDEA's right-arrow menu of a row (inspection options of a fix).
  const bodyRef = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<{ item: ListPopupItem; anchor: Element } | null>(null);
  const openSub = (item: ListPopupItem, row?: Element | null) => {
    if (!item.submenu?.length || item.disabled || !bodyRef.current) return;
    const anchor = row ?? bodyRef.current.querySelector('[role="option"][aria-selected="true"]') ?? bodyRef.current;
    setSub({ item, anchor });
  };
  const closeSub = () => {
    setSub(null);
    bodyRef.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowRight" && activeItem?.submenu?.length) {
      e.preventDefault();
      openSub(activeItem);
    } else if (popup.numbered && !query && /^[1-9]$/.test(e.key)) {
      const item = popup.items[Number(e.key) - 1];
      e.preventDefault();
      if (item) activate(item);
    } else if (e.key === "Backspace" && query) {
      setQuery(query.slice(0, -1));
      setActiveId(null);
      e.preventDefault();
    } else if (e.key.length === 1 && !(e.key === " " && !query)) {
      setQuery(query + e.key);
      setActiveId(null);
      e.preventDefault();
    }
  };

  const rowHeight = useRowHeight();
  const height = Math.min(
    12 * rowHeight,
    rows.reduce((sum, row) => sum + (dividerHeight(row) ?? rowHeight), 0) || rowHeight,
  );
  // Rows are virtualized (absolutely positioned), so size the popup from the content.
  const width = useMemo(() => {
    const chars = Math.max(
      popup.title.length + (popup.pin ? 4 : 0),
      ...popup.items.map(
        (i) =>
          i.label.length +
          (i.leadingDetail?.length ?? 0) +
          (i.preview?.length ?? 0) +
          (i.detail?.length ?? 0) +
          (i.target ? i.target.path.length + (i.target.container?.length ?? 0) + 3 : 0) +
          (i.shortcut?.length ?? 0),
      ),
    );
    const padding = popup.compact ? 44 + (showIcons ? 20 : 0) : 90;
    return Math.min(720, Math.max(popup.compact ? 272 : 320, chars * 7 + padding + (popup.numbered ? 16 : 0)));
  }, [popup, showIcons]);
  const shownPreview = popup.preview
    ? preview && preview.id === activeItem?.id
      ? preview.data
      : activeItem && !activeItem.disabled
        ? ("loading" as const)
        : null
    : null;
  const hasPreview = shownPreview !== null;
  const point = popup.anchor === "center" ? null : popup.anchor;
  const previewBelow = hasPreview && viewportWidth <= MIN_SIDE_BY_SIDE_WIDTH;
  const previewLeft =
    point &&
    hasPreview &&
    !previewBelow &&
    point.x + width + LIST_PREVIEW_WIDTH > viewportWidth - 6 &&
    point.x >= LIST_PREVIEW_WIDTH + 6;
  const anchor = useMemo(() => {
    if (!point || !fetchPreview) return popup.anchor;
    const x = point.x - (previewLeft ? LIST_PREVIEW_WIDTH : 0);
    return {
      getBoundingClientRect: () =>
        new DOMRect(
          Math.max(0, Math.min(x, window.innerWidth)),
          Math.max(0, Math.min(point.y, window.innerHeight)),
          0,
          0,
        ),
    };
  }, [fetchPreview, point, popup.anchor, previewLeft]);
  const leadingDetailChars = Math.max(0, ...popup.items.map((item) => item.leadingDetail?.length ?? 0));
  const popupSize = {
    ...(!copyPath && { width: hasPreview ? width + LIST_PREVIEW_WIDTH : width }),
    "--list-preview-width": `${LIST_PREVIEW_WIDTH}px`,
    "--list-leading-detail-width": `${leadingDetailChars + 1}ch`,
  } as CSSProperties;
  const indexOf = (item: ListPopupItem) => popup.items.indexOf(item);
  return (
    <Popup
      open
      anchor={anchor}
      onClose={closePopup}
      aria-label={popup.title}
      resizable={copyPath ? "both" : undefined}
      className={clsx(
        styles.listPopup,
        hasTargets && styles.targetPopup,
        copyPath && styles.copyPathPopup,
        popup.compact && styles.compactListPopup,
        hasPreview && styles.withPreview,
        previewBelow && styles.previewBelow,
        previewLeft && styles.previewLeft,
        popup.anchor === "center" && styles.centeredList,
      )}
      style={popupSize}
    >
      <div className={styles.listMain} data-testid="list-popup" aria-busy={popup.busy || undefined}>
        <div className={styles.listHeader}>
          <span className={styles.listTitle}>{popup.title}</span>
          {popup.busy && <Spinner size={12} />}
          {query && <span className={styles.query}>{query}</span>}
          {popup.pin && (
            <IconButton
              icon="pin"
              size="small"
              title={popup.pin.label}
              onClick={() => {
                const run = popup.pin!.run;
                closePopup();
                run();
              }}
            />
          )}
        </div>
        <div ref={bodyRef} onKeyDown={onKeyDown} className={styles.listBody} style={{ height }}>
          <List
            items={rows}
            getKey={(row) => (row.kind === "section" ? row.key : row.item.id)}
            isSection={isListSection}
            sectionHeightOf={dividerHeight}
            renderSection={(row) =>
              row.kind === "section" && row.label ? <T>{row.label}</T> : <span className={styles.listDivider} />
            }
            activeIndex={activeIndex}
            onActiveChange={(index) => {
              const row = rows[index];
              setActiveId(row?.kind === "action" ? row.item.id : null);
            }}
            hoverSelects
            autoFocus
            aria-label={popup.title}
            rowTint={(row) =>
              fileColors && row.kind === "action" && row.item.location ? fileColors(row.item.location.path) : undefined
            }
            onActivate={(row) => row.kind === "action" && activate(row.item)}
            empty={
              popup.busy ? (
                <span className={styles.empty}>
                  <T>Computing…</T>
                </span>
              ) : (
                <span className={styles.empty}>
                  <T>Nothing matches</T>
                </span>
              )
            }
            renderItem={(row) => {
              if (row.kind !== "action") return null;
              const { item, match } = row;
              const n = popup.numbered && !query ? indexOf(item) + 1 : 0;
              const name = <HighlightedText className={styles.label} text={item.label} indices={match} tone="accent" />;
              const shortcut = item.shortcut && <span className={styles.shortcut}>{item.shortcut}</span>;
              return (
                <div
                  className={clsx(styles.item, item.disabled && styles.disabled, item.emphasis && styles.emphasis)}
                  title={item.disabled ?? undefined}
                  data-testid="list-popup-item"
                  data-path={item.location?.path}
                  data-line={item.location?.line}
                >
                  {leadingDetailChars > 0 && (
                    <span className={styles.leadingDetail} title={item.leadingDetail}>
                      {item.leadingDetail}
                    </span>
                  )}
                  {popup.numbered && <span className={styles.mnemonic}>{n > 0 && n <= 9 ? n : ""}</span>}
                  {showIcons && <ItemIcon item={item} />}
                  {item.target ? (
                    <span className={styles.targetIdentity}>
                      {name}
                      {item.target.container && (
                        <span className={styles.targetContainer} title={item.target.container}>
                          ({item.target.container})
                        </span>
                      )}
                    </span>
                  ) : (
                    name
                  )}
                  {copyPath && shortcut}
                  {item.preview && (
                    <span className={styles.preview} title={item.preview}>
                      {copyPath ? <bdi>{item.preview}</bdi> : item.preview}
                    </span>
                  )}
                  {!item.target && !copyPath && <span className={styles.spacer} />}
                  {item.target && (
                    <span className={styles.targetPath} title={item.target.path}>
                      <bdi>{item.target.path}</bdi>
                    </span>
                  )}
                  {item.detail && <span className={styles.detail}>{item.detail}</span>}
                  {!copyPath && shortcut}
                  {item.submenu?.length ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      className={styles.subArrow}
                      aria-label={`${item.label} options`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        openSub(item, e.currentTarget.closest('[role="option"]'));
                      }}
                    >
                      <Icon name="chevron-right" size={14} />
                    </button>
                  ) : null}
                </div>
              );
            }}
          />
        </div>
      </div>
      {popup.preview && <ListPreviewPanel preview={shownPreview} themeClasses={popup.themeClasses} />}
      {sub?.item.submenu && (
        <Popup
          open
          anchor={sub.anchor}
          placement="right-start"
          offset={2}
          role="presentation"
          autoFocus={false}
          onClose={closeSub}
          className={styles.subMenu}
        >
          <MenuList items={sub.item.submenu} aria-label={sub.item.label} onDone={closePopup} onCloseLevel={closeSub} />
        </Popup>
      )}
    </Popup>
  );
}

export function LspPopups() {
  const popup = useLspPopup((s) => s.popup);
  const seq = useLspPopup((s) => s.seq);
  return popup?.kind === "list" ? <ListPopup key={seq} popup={popup} /> : null;
}
