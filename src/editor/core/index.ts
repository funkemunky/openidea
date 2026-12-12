/**
 * editor/core: the text editor (CodeMirror 6), document sync with the Rust
 * backend, tabs and splits, find/replace, navigation history and the editor
 * status bar widgets. See editor/api.ts for the extension contract.
 */
import {
  provideEditorArea,
  provideEditorService,
  registerEditorBanner,
  registerOverlay,
  registerStatusItem,
} from "@/workbench/contributions";
import { _provideCodePreview, _provideCopyPathChooser, _provideDocumentAttacher } from "@/editor/api";
import { LspPopups } from "@/editor/lsp/Popups";
import { openCopyPathChooser } from "./copyPathChooser";
import { isUntitledUri } from "@/platform/virtualDocs";
import { editorController, useTabs } from "./controller";
import {
  canMaximizeInSplit,
  isMaximizedInSplit,
  maximizeInSplit,
  restoreSplitLayouts,
  snapshotSplitLayouts,
} from "./splitSizes";
import { previewExtensions } from "./cm/preview";
import { registerEditorActions } from "./actions";
import { installColorScheme } from "./colorSchemeRuntime";
import { documentBanner } from "./view/Banner";
import { EditorAreaView } from "./view/EditorArea";
import { GotoLineDialog } from "./view/GotoLineDialog";
import { PasteHistoryDialogHost, registerPasteHistoryActions } from "./view/PasteHistoryDialog";
import { installClipboardTracking } from "./clipboardHistory";
import { installEmbeddedDocumentHost } from "./embeddedDocuments";
import { CaretStatus } from "./view/StatusItems";

/** The workbench navigation bar (View › Appearance › Navigation Bar). */

export function activate(): void | (() => void) {
  const ctrl = editorController();
  ctrl.start();
  provideEditorService({
    openFile: (path, options) => ctrl.openFile(path, options),
    openInput: (input, options) => ctrl.openInput(input, options),
    openInWindow: (input) => ctrl.openInWindow(input),
    openUntitled: (options) => ctrl.openUntitled(options),
    activePath: () => ctrl.activePath(),
    activeCursor: () => ctrl.activeCursor(),
    saveAll: (opts) => ctrl.saveAll(opts),
    copyAs: (path, target) => ctrl.copyAs(path, target),
    dirtyDocumentIds: () => [...ctrl.manager.byId.values()].filter((m) => m.getMeta().dirty).map((m) => m.doc),
    untitledDirtyDocumentIds: () =>
      [...ctrl.manager.byId.values()].filter((m) => isUntitledUri(m.path) && m.getMeta().dirty).map((m) => m.doc),
    focus: () => ctrl.focus(),
    openPaths: () => ctrl.openPaths(),
    onOpenTabsChange: (fn) => useTabs.subscribe(fn),
    openTabs: () => ctrl.openTabs(),
    tabInput: (paneId, tabId) => ctrl.tabInput(paneId, tabId),
    activeInput: (options) => ctrl.activeInput(options),
    onActiveInputChange: (fn) => ctrl.onActiveInputChange(fn),
    closePath: (path) => ctrl.closePath(path),
    closeInput: (key) => ctrl.closeInput(key),
    reloadFromDisk: (paths) => ctrl.reloadFromDisk(paths),
    prepareClose: () => ctrl.prepareClose(),
    cancelClose: () => ctrl.cancelClose(),
    forgetSavedTabs: () => ctrl.forgetSavedTabs(),
    keepSavedTabs: () => ctrl.keepSavedTabs(),
    flushSession: () => ctrl.saveSession(),
    documentHistory: (command) => ctrl.documentHistory(command),
    snapshotSplitLayouts: () => snapshotSplitLayouts(useTabs.getState().layout),
    canMaximizeActiveSplit: () => {
      const { layout, activePane } = useTabs.getState();
      return canMaximizeInSplit(layout, activePane);
    },
    isActiveSplitMaximized: () => {
      const { layout, activePane } = useTabs.getState();
      return isMaximizedInSplit(layout, activePane);
    },
    maximizeActiveSplit: () => {
      const { layout, activePane } = useTabs.getState();
      return maximizeInSplit(layout, activePane);
    },
    restoreSplitLayouts: (saved) => restoreSplitLayouts(useTabs.getState().layout, saved),
  });
  _provideDocumentAttacher((path, options) => ctrl.attachDocument(path, options));
  _provideCopyPathChooser(openCopyPathChooser);
  _provideCodePreview((path, editable) =>
    previewExtensions(path, ctrl.manager.settings()?.editor, ctrl.manager.backend, editable),
  );
  const disposers = [
    installColorScheme(),
    provideEditorArea(EditorAreaView),
    registerEditorActions({ gitOnly: true }),
    registerPasteHistoryActions(),
    registerEditorBanner(documentBanner),
    registerOverlay({ id: "editor.popups", component: LspPopups }),
    registerOverlay({ id: "editor.gotoLine", component: GotoLineDialog }),
    registerOverlay({ id: "editor.pasteHistory", component: PasteHistoryDialogHost }),
    installClipboardTracking(),
    installEmbeddedDocumentHost((path, doc) => ctrl.adoptDocument(path, doc)),
    registerStatusItem({
      id: "editor.caret",
      align: "right",
      priority: 20,
      component: CaretStatus,
      title: "Line:Column Number",
      lightEdit: true,
    }),
  ];
  return () => {
    disposers.reverse().forEach((d) => d());
    _provideDocumentAttacher(null);
    _provideCodePreview(null);
    ctrl.stop();
  };
}
