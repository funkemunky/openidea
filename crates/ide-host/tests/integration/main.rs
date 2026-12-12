#[path = "../common/mod.rs"]
mod common;

#[cfg(unix)]
mod close_project;
mod data_dirs;
mod external_log;
#[cfg(windows)]
mod network_images;
mod open_project;
mod shared_project;
#[cfg(any(unix, windows))]
mod terminal_images;
#[cfg(unix)]
mod trust;
mod vcs_blame_watch;
mod vcs_delete_added;
mod vcs_documents;
mod vcs_encoding;
mod vcs_flow;
mod vcs_roots;
mod vcs_shelf_roots;
mod vcs_watcher_moved_repository;
mod vcs_worktrees;
mod workspace_edits;
