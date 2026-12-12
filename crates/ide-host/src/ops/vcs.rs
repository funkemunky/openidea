use crate::Host;
use ide_command::command;
use ide_core::IdeResult;
use ide_vcs::FileStatus;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

type FileStamp = Option<(SystemTime, u64)>;

/// State fingerprint for coalescing concurrent full `vcs_status` scans.
/// Captures the per-project invalidation epoch plus each repository's `index`,
/// `HEAD`, and `packed-refs` stamps so mutations (including external `git` writes
/// before FSEvents debounces) never join an older in-flight walk.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct VcsStatusKey {
    epoch: u64,
    repos: Vec<(PathBuf, FileStamp, FileStamp, FileStamp)>,
}

fn file_stamp(path: &Path) -> FileStamp {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn vcs_status_key(project: &crate::Project, epoch: u64) -> VcsStatusKey {
    let repos = project
        .repos()
        .all()
        .iter()
        .map(|repo| {
            let (index, head, packed) = match repo.metadata_dirs() {
                Ok([git_dir, common_dir]) => (
                    file_stamp(&git_dir.join("index")),
                    file_stamp(&git_dir.join("HEAD")),
                    file_stamp(&common_dir.join("packed-refs")),
                ),
                Err(_) => (None, None, None),
            };
            (repo.root().to_path_buf(), index, head, packed)
        })
        .collect();
    VcsStatusKey { epoch, repos }
}

fn coalesced_full_status(project: &crate::Project) -> IdeResult<Vec<FileStatus>> {
    project.vcs_status_flight.run(|epoch| vcs_status_key(project, epoch), || merged_status(project, None))
}

/// Changes of every repository of the project.
#[command(trust = always)]
pub async fn vcs_status(host: &Host, window: &str) -> IdeResult<Vec<FileStatus>> {
    let project = host.project(window)?;
    host.blocking(move || coalesced_full_status(&project)).await
}

#[command(trust = always)]
pub async fn vcs_ignored_files(host: &Host, window: &str) -> IdeResult<Vec<FileStatus>> {
    let project = host.project(window)?;
    host.blocking(move || {
        let settings = project.settings.effective();
        let repos = project.repos();
        let ignored = settings.ignored_names();
        for repo in repos.all() {
            repo.set_ignored_names(ignored.clone());
        }
        repos.ignored_files()
    })
    .await
}

/// Changes of `paths` only: the dirty-scope refresh after a watcher batch.
#[command(trust = always)]
pub async fn vcs_status_paths(host: &Host, window: &str, paths: Vec<std::path::PathBuf>) -> IdeResult<Vec<FileStatus>> {
    // `paths` that belong to no repository are ignored, and an empty list is the full status.
    let project = host.project(window)?;
    host.blocking(move || {
        if paths.is_empty() { coalesced_full_status(&project) } else { merged_status(&project, Some(&paths)) }
    })
    .await
}

fn merged_status(project: &crate::Project, paths: Option<&[std::path::PathBuf]>) -> IdeResult<Vec<FileStatus>> {
    let settings = project.settings.effective();
    let repos = project.repos();
    if repos.is_empty() {
        return Err(ide_core::IdeError::unavailable("project is not a git repository"));
    }
    for repo in repos.all() {
        repo.set_ignored_names(settings.ignored_names());
        repo.set_cli_status(settings.vcs.git.cli_status);
    }
    match paths {
        Some(paths) => repos.status_paths(paths),
        None => repos.status(),
    }
}

pub mod commands;
mod rebase_editor;
mod worktree_setup;
pub use commands::*;
pub(crate) use rebase_editor::RebaseEditors;

/// Refuses (with `refusal`) to remove or move the worktree that holds the open project.
fn check_worktree_away_from_project(
    project_root: &std::path::Path,
    path: &std::path::Path,
    refusal: &str,
) -> IdeResult<()> {
    fn canonical_path(path: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
        let mut existing = path.to_path_buf();
        let mut tail = Vec::new();
        let mut real = loop {
            match dunce::canonicalize(&existing) {
                Ok(real) => break real,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    let Some(part) = existing.components().next_back() else { return Err(e) };
                    tail.push(part.as_os_str().to_owned());
                    if !existing.pop() {
                        return Err(e);
                    }
                }
                Err(e) => return Err(e),
            }
        };
        // The project or worktree may already be gone; resolve its missing tail too.
        for part in tail.into_iter().rev() {
            if part == ".." {
                real.pop();
            } else if part != "." {
                real.push(part);
            }
        }
        Ok(real)
    }

    if canonical_path(project_root)?.starts_with(canonical_path(path)?) {
        return Err(ide_core::IdeError::invalid(refusal));
    }
    Ok(())
}

ide_command::domain!(vcs: vcs_status, vcs_status_paths, vcs_ignored_files);

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::Arc;

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn vcs_status_key_tracks_git_index_and_concurrent_status_succeeds() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("repo");
        std::fs::create_dir_all(&root).unwrap();
        assert!(Command::new("git").args(["init", "-q"]).current_dir(&root).status().unwrap().success());
        std::fs::write(root.join("a.txt"), "hello\n").unwrap();

        let host = Arc::new(crate::Host::new(crate::HostConfig::for_test(&tmp.path().join("host"))));
        let project = host.open_project("main", &root).unwrap();

        let key_before = vcs_status_key(&project, project.vcs_status_flight.epoch());
        let (r1, r2) = tokio::join!(vcs_status(&host, "main"), vcs_status(&host, "main"));
        let s1 = r1.unwrap();
        let s2 = r2.unwrap();
        assert_eq!(s1.len(), 1);
        assert_eq!(s1[0].rel_path, "a.txt");
        assert_eq!(s2.len(), 1);
        assert_eq!(s2[0].rel_path, "a.txt");

        // Staging modifies `.git/index`, changing `vcs_status_key` immediately without waiting for FSEvents.
        assert!(Command::new("git").args(["add", "a.txt"]).current_dir(&root).status().unwrap().success());
        let key_after = vcs_status_key(&project, project.vcs_status_flight.epoch());
        assert_ne!(key_before, key_after);

        let staged = vcs_status(&host, "main").await.unwrap();
        assert_eq!(staged.len(), 1);
        assert_eq!(staged[0].staged, Some(ide_vcs::ChangeKind::Added));

        host.close_project("main");
        host.wait_detached_closes();
    }
}
