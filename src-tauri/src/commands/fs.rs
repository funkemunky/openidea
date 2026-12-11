use crate::state::AppState;
use ide_command::desktop_command;
use ide_core::{IdeError, IdeResult};
use ide_host::ops::fs;
use std::path::PathBuf;
use tauri::{State, Window};

/// Opens a project file with its default application (Office, PDF readers). The checks run here,
/// in the backend, instead of widening the webview's opener permissions: the window must be a
/// trusted local project and the file must lie inside it.
#[desktop_command(trust = always)]
#[tauri::command]
#[specta::specta]
pub async fn fs_open_with_system(window: Window, state: State<'_, AppState>, path: PathBuf) -> IdeResult<()> {
    if state.remote_dev.get(window.label()).is_some() {
        return Err(IdeError::unavailable("files of a remote window open on their own machine"));
    }
    let target = fs::system_open_target(&state.host, window.label(), path)?;
    #[cfg(target_os = "linux")]
    if ide_core::platform::is_flatpak() {
        use std::os::fd::AsFd;
        let file = state.host.blocking(move || std::fs::File::open(&target).map_err(IdeError::from)).await?;
        let request = ashpd::desktop::open_uri::OpenFileRequest::default()
            .send_file(&file.as_fd())
            .await
            .map_err(|e| IdeError::internal(format!("cannot open with the system application: {e}")))?;
        match request.response() {
            Ok(()) => return Ok(()),
            Err(ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled)) => {
                return Err(IdeError::cancelled());
            }
            Err(e) => return Err(IdeError::internal(format!("cannot open with the system application: {e}"))),
        }
    }
    state
        .host
        .blocking(move || {
            tauri_plugin_opener::open_path(&target, None::<&str>)
                .map_err(|e| IdeError::internal(format!("cannot open with the system application: {e}")))
        })
        .await
}

/// Reveals `paths` in the system file manager.
///
/// Inside Flatpak (and as a fallback on Linux sessions without `org.freedesktop.FileManager1`),
/// passes an `O_PATH` file descriptor to `org.freedesktop.portal.OpenURI.OpenDirectory`
/// instead of talking directly to `org.freedesktop.FileManager1`.
#[desktop_command(trust = always)]
#[tauri::command]
#[specta::specta]
pub async fn fs_reveal_in_file_manager(paths: Vec<PathBuf>) -> IdeResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        if ide_core::platform::is_flatpak() {
            return reveal_via_open_uri_portal(&paths).await;
        }
        let cloned = paths.clone();
        let opener_result =
            tauri::async_runtime::spawn_blocking(move || tauri_plugin_opener::reveal_items_in_dir(&cloned))
                .await
                .map_err(|e| IdeError::internal(e.to_string()))?;
        if opener_result.is_ok() {
            return Ok(());
        }
        return reveal_via_open_uri_portal(&paths).await;
    }
    #[cfg(not(target_os = "linux"))]
    {
        tauri::async_runtime::spawn_blocking(move || tauri_plugin_opener::reveal_items_in_dir(&paths))
            .await
            .map_err(|e| IdeError::internal(e.to_string()))?
            .map_err(|e| IdeError::internal(format!("cannot reveal in file manager: {e}")))
    }
}

/// Keeps at most one representative path per parent folder (while preserving exact files when a
/// folder is shown for a single selection) so revealing multi-selections opens one file-manager
/// window per folder.
#[cfg(any(target_os = "linux", test))]
fn dedupe_reveal_targets(paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut seen_parents: Vec<PathBuf> = Vec::new();
    let mut out = Vec::new();
    for path in paths {
        let key = path.parent().map(std::path::Path::to_path_buf).unwrap_or_else(|| path.clone());
        if !seen_parents.contains(&key) {
            seen_parents.push(key);
            out.push(path.clone());
        }
    }
    out
}

#[cfg(target_os = "linux")]
async fn reveal_via_open_uri_portal(paths: &[PathBuf]) -> IdeResult<()> {
    use rustix::fs::{Mode, OFlags, open};
    use std::os::fd::AsFd;
    let targets = dedupe_reveal_targets(paths);
    let fds = tauri::async_runtime::spawn_blocking(move || -> IdeResult<Vec<std::os::fd::OwnedFd>> {
        let mut out = Vec::with_capacity(targets.len());
        for path in targets {
            let canonical = std::fs::canonicalize(&path)?;
            let fd = open(&canonical, OFlags::PATH | OFlags::CLOEXEC, Mode::empty())
                .map_err(|e| IdeError::from(std::io::Error::from(e)))?;
            out.push(fd);
        }
        Ok(out)
    })
    .await
    .map_err(|e| IdeError::internal(e.to_string()))??;
    for fd in fds {
        let request = ashpd::desktop::open_uri::OpenDirectoryRequest::default()
            .send(&fd.as_fd())
            .await
            .map_err(|e| IdeError::internal(format!("cannot open directory via portal: {e}")))?;
        match request.response() {
            Ok(()) => {}
            Err(ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled)) => {
                return Err(IdeError::cancelled());
            }
            Err(e) => return Err(IdeError::internal(format!("cannot open directory via portal: {e}"))),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::dedupe_reveal_targets;
    use std::path::PathBuf;

    #[test]
    fn dedupes_multiple_items_in_the_same_parent_directory() {
        let paths = vec![
            PathBuf::from("/workspace/src/a.rs"),
            PathBuf::from("/workspace/src/b.rs"),
            PathBuf::from("/workspace/tests/c.rs"),
        ];
        assert_eq!(
            dedupe_reveal_targets(&paths),
            vec![PathBuf::from("/workspace/src/a.rs"), PathBuf::from("/workspace/tests/c.rs")]
        );
    }
}

ide_command::desktop_domain!(fs_open_with_system, fs_reveal_in_file_manager);
