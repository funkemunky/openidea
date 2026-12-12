//! Opening the project a window is already opening reuses it: racing opens (a double
//! click, a launch path and a restore) must share one project.

use crate::common;

use ide_host::Host;
use std::sync::{Arc, Barrier};

#[test]
fn racing_opens_of_one_window_share_one_project() {
    let tmp = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(tmp.path()).unwrap().join("project");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/Main.java"), "class Main {}\n").unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let _guard = runtime.enter();
    let host = Arc::new(Host::new(common::host_config(tmp.path())));

    let start = Arc::new(Barrier::new(4));
    let opens: Vec<_> = (0..4)
        .map(|_| {
            let (host, root, start) = (host.clone(), root.clone(), start.clone());
            std::thread::spawn(move || {
                start.wait();
                host.open_project("main", &root).unwrap()
            })
        })
        .collect();
    let projects: Vec<_> = opens.into_iter().map(|t| t.join().unwrap()).collect();

    let current = host.project("main").unwrap();
    for project in &projects {
        assert!(Arc::ptr_eq(project, &current), "every open returns the window's one project");
    }
    host.close_project("main");
}

#[test]
fn opening_a_repository_does_not_create_project_files_for_default_changelist() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("repo");
    std::fs::create_dir_all(&root).unwrap();
    assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).status().unwrap().success());
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let _guard = runtime.enter();
    let host = Host::new(common::host_config(tmp.path()));
    host.open_project("main", &root).unwrap();

    let mut state = ide_vcs::ChangelistState::initial();
    state.files.insert("changed.txt".into(), state.active.clone());
    ide_host::ops::vcs::vcs_changelists_save(&host, "main", state).unwrap();
    assert!(!root.join(".openidea").exists());
    host.close_project("main");
}
