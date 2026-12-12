//! A folder open in two windows shares documents and events.

use crate::common;

use ide_core::{ChangeSet, IdeEvent, SharedSink, TextChange};
use ide_host::{Host, HostConfig, ops};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;

const DESKTOP: &str = "main";
const SECOND_WINDOW: &str = "second-window";

type Seen = Arc<Mutex<HashMap<String, Vec<IdeEvent>>>>;

/// A host whose window sinks record what each window was sent.
fn host(base: &std::path::Path) -> (Arc<Host>, Seen) {
    let seen: Seen = Arc::default();
    let record = seen.clone();
    let config = HostConfig {
        sink_for: Box::new(move |window| {
            let (record, window) = (record.clone(), window.to_owned());
            let sink: SharedSink = Arc::new(move |event: IdeEvent| {
                record.lock().entry(window.clone()).or_default().push(event);
            });
            sink
        }),
        ..common::host_config(base)
    };
    (Arc::new(Host::new(config)), seen)
}

fn received(seen: &Seen, window: &str, matches: impl Fn(&IdeEvent) -> bool) -> bool {
    seen.lock().get(window).is_some_and(|events| events.iter().any(matches))
}

fn project_root(tmp: &tempfile::TempDir) -> std::path::PathBuf {
    let root = dunce::canonicalize(tmp.path()).unwrap().join("project");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.txt"), "hello\n").unwrap();
    root
}

#[test]
fn a_second_window_on_the_same_folder_joins_its_project() {
    let tmp = tempfile::tempdir().unwrap();
    let root = project_root(&tmp);
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    runtime.block_on(async {
        let (host, seen) = host(tmp.path());
        let desktop = host.open_project(DESKTOP, &root).unwrap();
        let second = host.open_project(SECOND_WINDOW, &root).unwrap();
        assert!(Arc::ptr_eq(&desktop, &second), "one project for both windows");
        assert_eq!(host.projects().len(), 1);
        assert_eq!(desktop.views.windows(), [DESKTOP, SECOND_WINDOW]);

        // Project events reach both windows.
        desktop.sink.emit(IdeEvent::VcsChanged { root: root.clone().into() });
        for window in [DESKTOP, SECOND_WINDOW] {
            assert!(received(&seen, window, |e| matches!(e, IdeEvent::VcsChanged { .. })), "{window}");
        }

        // An edit on the second window is the desktop's unsaved edit too, sent to it as a patch.
        let doc = ops::doc::doc_open(&host, SECOND_WINDOW, root.join("a.txt")).await.unwrap();
        let edit = ChangeSet { changes: vec![TextChange { from: 0, to: 0, insert: "second: ".into() }] };
        let version = ops::doc::doc_edit(&host, SECOND_WINDOW, doc.id, doc.version, edit).await.unwrap();
        let on_desktop = ops::doc::doc_open(&host, DESKTOP, root.join("a.txt")).await.unwrap();
        assert_eq!((on_desktop.id, on_desktop.text.as_str(), on_desktop.dirty), (doc.id, "second: hello\n", true));
        let patched = |e: &IdeEvent| matches!(e, IdeEvent::DocPatched { version: v, .. } if *v == version);
        assert!(received(&seen, DESKTOP, patched));
        assert!(!received(&seen, SECOND_WINDOW, patched), "the second window already shows its own edit");

        // The phone leaving keeps the project open for the desktop.
        host.close_project(SECOND_WINDOW);
        assert!(host.project(SECOND_WINDOW).is_err());
        let still = host.project(DESKTOP).unwrap();
        assert!(Arc::ptr_eq(&still, &desktop));
        assert_eq!(still.views.windows(), [DESKTOP]);
        assert!(still.documents.by_path(&root.join("a.txt")).is_some(), "unsaved edit kept");
        seen.lock().clear();
        still.sink.emit(IdeEvent::VcsChanged { root: root.clone().into() });
        assert!(!received(&seen, SECOND_WINDOW, |_| true), "a window that left gets no more events");

        // Back on the second window: the same project again.
        let again = host.open_project(SECOND_WINDOW, &root).unwrap();
        assert!(Arc::ptr_eq(&again, &desktop));
        host.close_project(DESKTOP);
        host.close_project(SECOND_WINDOW);
        assert!(host.projects().is_empty());
    });
}
