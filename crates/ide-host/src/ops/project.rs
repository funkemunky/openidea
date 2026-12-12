use crate::{Host, Project};
use ide_command::command;
use ide_core::settings::Settings;
use ide_core::{IdeEvent, IdeResult, RequestId, TaskId};
use ide_workspace::settings::SettingsScope;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub trusted: bool,
    pub root: ide_core::IpcPath,
    pub name: String,
    #[serde(default)]
    pub display_name: String,
    pub is_git: bool,
    pub settings: Settings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<ide_workspace::workspace::Workspace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unity: Option<ide_workspace::unity::UnityProjectInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unreal: Option<ide_workspace::unreal::UnrealProjectInfo>,
}

/// The name File › Rename Project… stored in the settings of the project at `root`, read from its
/// own settings file alone (no merge or validation: this runs for window titles).
fn own_name(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(ide_core::project_dir::path(root, "settings.toml")).ok()?;
    let value: toml::Value = toml::from_str(&text).ok()?;
    let name = value.get("general")?.get("projectName")?.as_str()?.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

pub fn info(project: &Project) -> ProjectInfo {
    let settings = project.settings.effective();
    let custom = settings.general.project_name.trim();
    let primary = if custom.is_empty() {
        project.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
    } else {
        custom.to_owned()
    };
    let workspace = ide_workspace::workspace::Workspace::load(&project.root).ok().flatten();
    ProjectInfo {
        trusted: project.is_trusted(),
        display_name: workspace
            .as_ref()
            .map(|w| w.display_name(&project.root, &primary, own_name))
            .unwrap_or_else(|| primary.clone()),
        name: workspace.as_ref().filter(|w| w.is_container(&project.root)).map(|w| w.name.clone()).unwrap_or(primary),
        is_git: !project.repos.read().is_empty(),
        settings,
        root: project.root.clone().into(),
        workspace,
        unity: ide_workspace::unity::detect(&project.root),
        unreal: ide_workspace::unreal::detect(&project.root),
    }
}

/// Opens `path` in `window` (off the async workers: it touches the disk).
pub async fn open(host: &Arc<Host>, window: &str, path: &Path) -> IdeResult<Arc<Project>> {
    let (h, window, path) = (host.clone(), window.to_owned(), path.to_path_buf());
    host.blocking(move || h.open_project(&window, &path)).await
}

#[command(trust = always, desktop_body = async)]
pub async fn open_project(host: &Arc<Host>, window: &str, path: PathBuf) -> IdeResult<ProjectInfo> {
    let project = open(host, window, &path).await?;
    Ok(info(&project))
}

/// The project open in this window (a settings window: its parent's), if any.
#[command(trust = always, desktop_body = sync)]
pub fn project_current(host: &Host, window: &str) -> Option<ProjectInfo> {
    host.project(window).ok().filter(|p| !p.light).map(|p| info(&p))
}

#[command(trust = always, desktop_body = spawn)]
pub fn close_project(host: &Host, window: &str) {
    host.close_project(window);
}

/// Effective settings for the window's project, or global settings without one.
#[command(trust = always, desktop_body = sync)]
pub fn settings_get(host: &Host, window: &str) -> Settings {
    host.with_proxy_password(match host.project(window) {
        Ok(p) => p.settings.effective(),
        Err(_) => host.global_settings.effective(),
    })
}

/// Defaults plus the global layer, without any project's values: what new
/// projects (and projects without their own value) get.
#[command(trust = always)]
pub fn settings_get_global(host: &Host) -> Settings {
    host.with_proxy_password(host.global_settings.effective())
}

/// Read the same host-wide value for the close dialog and the idle timer: another project's
/// daemon may have edited the file since this host loaded its settings.
#[command(trust = always)]
pub async fn remote_idle_timeout_minutes(host: &Arc<Host>) -> IdeResult<u16> {
    let h = host.clone();
    host.blocking(move || Ok(h.global_settings.layer(SettingsScope::Global).remote_development.idle_timeout_minutes))
        .await
}

/// The removed built-in theme id a settings file of this window still names, if any:
/// `settings_get` reports the built-in that stands in for it, so the notice about
/// a theme that moved to a plugin can address the installs it concerns.
#[command(trust = always, desktop_body = sync)]
pub fn settings_removed_theme(host: &Host, window: &str) -> Option<String> {
    match host.project(window) {
        Ok(p) => p.settings.named_removed_theme().or_else(|| host.global_settings.named_removed_theme()),
        Err(_) => host.global_settings.named_removed_theme(),
    }
}

/// What a changed setting `key` starts or stops right away. Both `settings_set` commands (this
/// crate's and the desktop's) call it after writing the value.
pub fn apply_setting(host: &Arc<Host>, window: &str, key: &str) {
    if key == "terminal" || key.starts_with("terminal.") {
        super::term::apply_output_rate(host, window);
    }
}

/// `value` is JSON text, e.g. `14` or `"dark"`. Every window (for a project
/// value: that project's windows) is told (`IdeEvent::SettingsChanged`) so it
/// re-reads its effective settings.
#[command(trust = always, desktop_body = sync)]
pub fn settings_set(
    host: &Arc<Host>,
    window: &str,
    scope: SettingsScope,
    key: String,
    value: String,
) -> IdeResult<Settings> {
    let applied = set_settings(host, window, scope, &key, &value)?;
    apply_setting(host, window, &key);
    let sink = host.window_sink(window);
    sink.emit(IdeEvent::SettingsChanged { key });
    if let Some(root) = applied.roots_changed {
        sink.emit(IdeEvent::ProjectRootsChanged { root });
    }
    Ok(applied.settings)
}

/// Effective source / test / resource / excluded roots of the window's project:
/// auto-detected from build files, overridden by Settings › Project Structure.
/// Off the UI thread: Gradle source roots may walk the project for builds, slow on a share.
#[command(trust = always, desktop_body = spawn)]
pub fn project_roots(host: &Host, window: &str) -> IdeResult<ide_workspace::ProjectRoots> {
    Ok(host.project(window)?.roots())
}

/// A project attached to the window's project, with its own Project Structure.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMember {
    pub root: ide_core::IpcPath,
    /// Its project settings' Project Structure (not merged with the user settings).
    pub structure: ide_core::settings::ProjectStructureSettings,
    /// Roots detected from its build files.
    pub detected: Vec<ide_workspace::SourceFolder>,
    /// The name File › Rename Project… gave it, if any (else its folder name is shown).
    pub name: Option<String>,
}

/// The workspace projects outside the window's project folder, for Mark Directory as there.
/// Each member's `for_project().layer(Project)` re-parses both settings layers and validates the
/// merged tree against `Settings`; that stack-hungry work must not run on the IPC (main) thread,
/// whose 1 MiB stack overflows on project open (STATUS_STACK_OVERFLOW).
#[command(trust = always, desktop_body = spawn)]
pub fn project_workspace_members(host: &Host, window: &str) -> IdeResult<Vec<WorkspaceMember>> {
    let project = host.project(window)?;
    Ok(project
        .attached_roots()
        .into_iter()
        .map(|root| {
            let settings = project.settings.for_project(&root).layer(SettingsScope::Project);
            let name = settings.general.project_name.trim();
            WorkspaceMember {
                name: (!name.is_empty()).then(|| name.to_owned()),
                structure: settings.project_structure,
                detected: ide_workspace::roots::detect(&root),
                root: root.into(),
            }
        })
        .collect())
}

#[command(trust = always)]
pub fn cancel_request(host: &Host, id: RequestId) {
    host.cancel_request(id);
}

/// Stops a background task the backend reported with `cancellable` set; false when it
/// has ended or can't be cancelled.
#[command(trust = always)]
pub fn cancel_task(id: TaskId) -> bool {
    ide_core::task::cancel(id)
}

/// Snapshot of running host-level background tasks for newly opened windows.
#[command(trust = always)]
pub fn active_tasks(host: &Host) -> Vec<crate::clone::ActiveTask> {
    host.active_tasks()
}

pub fn save_workspace(host: &Host, window: &str, name: &str, paths: Vec<std::path::PathBuf>) -> IdeResult<ProjectInfo> {
    let project = host.project(window)?;
    let previous = ide_workspace::workspace::Workspace::load(&project.root)?
        .ok_or_else(|| ide_core::IdeError::invalid("This folder is not a workspace"))?;
    if !previous.is_container(&project.root) && paths.first() != Some(&project.root) {
        return Err(ide_core::IdeError::invalid("The primary project cannot be detached"));
    }
    if !previous.is_container(&project.root) && paths == [project.root.clone()] {
        std::fs::remove_file(project.root.join(ide_workspace::workspace::FILE))?;
    } else {
        let workspace = ide_workspace::workspace::Workspace::save(&project.root, name, paths, false)?;
        keep_attachment_private(&project.root, &workspace)?;
    }
    project.invalidate_scans();
    refresh_workspace(&project);
    Ok(info(&project))
}

fn keep_attachment_private(root: &Path, workspace: &ide_workspace::workspace::Workspace) -> IdeResult<()> {
    if !workspace.is_container(root) {
        ide_vcs::changelists::ensure_ignored(&root.join(".openidea"), &["/workspace.json"])?;
    }
    Ok(())
}

fn refresh_workspace(project: &Project) {
    project.settings.reload();
    project.refresh_index_scope();
    project.refresh_repositories();
    project.sink.emit(ide_core::IdeEvent::ProjectRootsChanged { root: project.root.clone().into() });
}

/// Records `project` in `recent` (its branch, unless attached to a workspace, and display name).
pub fn record_recent(recent: &ide_workspace::RecentProjects, project: &Project) -> IdeResult<()> {
    let info = info(project);
    let attached = info.workspace.as_ref().is_some_and(|w| !w.is_container(&project.root));
    let branch = if attached {
        None
    } else {
        project.repos.read().primary().and_then(|r| r.branch_info().ok()).and_then(|b| b.head)
    };
    recent.touch(&project.root, branch)?;
    recent.rename(&project.root, Some(&info.display_name))?;
    Ok(())
}

/// File › Rename Project…: the display name of `window`'s project; an empty `name` restores the
/// folder name. A workspace container renames the workspace, else it is stored in project settings.
pub fn rename(host: &Host, window: &str, name: &str) -> IdeResult<Arc<Project>> {
    let project = host.project(window)?;
    let name = name.trim();
    if let Some(workspace) = ide_workspace::workspace::Workspace::load(&project.root)?
        && workspace.is_container(&project.root)
    {
        save_workspace(host, window, name, workspace.projects)?;
    } else {
        let value = if name.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(name.to_owned()) };
        project.settings.set(SettingsScope::Project, "general.projectName", value)?;
    }
    Ok(project)
}

/// What [`set_settings`] changed; the caller tells the windows.
pub struct SettingsApplied {
    pub settings: Settings,
    /// A project value (else a global one).
    pub project_scope: bool,
    /// The project's root, when its content roots changed.
    pub roots_changed: Option<ide_core::IpcPath>,
}

/// Sets `key` to `value` (JSON text, e.g. `14` or `"dark"`) for the window's
/// project or globally, and applies it to the open projects: file defaults,
/// file types, language servers, index scope, SSH configurations and the HTTP proxy
/// (whose password goes to the saved passwords, not the settings file).
pub fn set_settings(
    host: &Host,
    window: &str,
    scope: SettingsScope,
    key: &str,
    value: &str,
) -> IdeResult<SettingsApplied> {
    let value: serde_json::Value =
        serde_json::from_str(value).map_err(|e| ide_core::IdeError::invalid(e.to_string()))?;
    let current = host.project(window).ok();
    // A LightEdit window has no project layer: its values are global.
    let project_scope = matches!(scope, SettingsScope::Project) && current.as_ref().is_some_and(|p| !p.light);
    let is_proxy = key == "proxy" || key.starts_with("proxy.");
    let Some(value) = host.take_proxy_password(key, value)? else {
        host.apply_proxy();
        return Ok(SettingsApplied { settings: settings_get(host, window), project_scope, roots_changed: None });
    };
    let settings = match &current {
        Some(p) if project_scope => p.settings.set(scope, key, value)?,
        Some(p) => {
            host.global_settings.set(SettingsScope::Global, key, value)?;
            p.settings.reload()
        }
        None => host.global_settings.set(SettingsScope::Global, key, value)?,
    };
    if let Some(p) = &current {
        p.documents.set_settings_defaults(ide_workspace::FileDefaults::from_settings(&settings, Some(&p.root)));
    }
    // A global value reaches every other open project too.
    if !project_scope {
        for project in host.projects() {
            if current.as_ref().is_some_and(|c| Arc::ptr_eq(c, &project)) {
                continue;
            }
            let effective = project.settings.reload();
            project
                .documents
                .set_settings_defaults(ide_workspace::FileDefaults::from_settings(&effective, Some(&project.root)));
        }
    }
    let affected = || if project_scope { current.iter().cloned().collect() } else { host.projects() };
    for project in affected() {
        project.invalidate_scans();
    }
    if key == "editor" || key == "editor.encodings" || key == "editor.encodings.nativeToAscii" {
        let affected = affected();
        host.runtime.spawn_blocking(move || {
            for project in affected {
                project.documents.reload_properties();
            }
        });
    }
    // File type associations re-detect open documents (off the command thread).
    if key == "files" || key.starts_with("files.fileType") {
        let affected = affected();
        host.runtime.spawn_blocking(move || {
            for project in affected {
                project.apply_file_types(&project.settings.effective());
            }
        });
    }
    // Directory Mappings and Enable Git integration change which repositories the project has.
    if key == "vcs"
        || key == "vcs.mappings"
        || key.starts_with("vcs.mappings.")
        || key == "vcs.git"
        || key == "vcs.git.enabled"
    {
        let affected = affected();
        host.runtime.spawn_blocking(move || {
            for project in affected {
                project.refresh_repositories();
            }
        });
    }
    if key == "vcs" || key == "vcs.git" || key == "vcs.git.executable" {
        host.apply_git_executable();
    }
    if key == "vcs" || key == "vcs.github" || key.starts_with("vcs.github.") {
        let affected = affected();
        host.runtime.spawn_blocking(move || {
            for project in affected {
                crate::github_auth::apply_to_project(&project);
            }
        });
    }
    if is_proxy {
        host.apply_proxy();
    }
    let roots_changed = None;
    Ok(SettingsApplied { settings: host.with_proxy_password(settings), project_scope, roots_changed })
}

/// Reads the GitHub CLI (`gh`) keyring accounts and which account applies to `window`'s project.
#[command(trust = outside_restricted)]
pub async fn gh_project_account_status(
    host: &Arc<Host>,
    window: &str,
) -> IdeResult<crate::github_auth::GhProjectAccountStatus> {
    let current = host.project(window).ok().filter(|p| !p.light);
    let global_account = host.global_settings.effective().vcs.github.account;
    host.blocking(move || match current {
        Some(project) => Ok(crate::github_auth::project_status(&project)),
        None => Ok(crate::github_auth::global_status(global_account)),
    })
    .await
}

/// Sets `vcs.github.account` for `window`'s project (or globally when no project is open),
/// updates the project's `GH_TOKEN` environment immediately, and returns the updated status.
#[command(trust = outside_restricted)]
pub async fn gh_set_project_account(
    host: &Arc<Host>,
    window: &str,
    account: String,
) -> IdeResult<crate::github_auth::GhProjectAccountStatus> {
    let trimmed = account.trim().to_owned();
    if !trimmed.is_empty() && !crate::github_auth::is_valid_github_login(&trimmed) {
        return Err(ide_core::IdeError::invalid(format!("invalid GitHub account login: {trimmed}")));
    }
    let current = host.project(window).ok().filter(|p| !p.light);
    let scope = if current.is_some() { SettingsScope::Project } else { SettingsScope::Global };
    let json = serde_json::to_string(&trimmed).map_err(|e| ide_core::IdeError::internal(e.to_string()))?;
    set_settings(host, window, scope, "vcs.github.account", &json)?;
    let sink = host.window_sink(window);
    sink.emit(IdeEvent::SettingsChanged { key: "vcs.github.account".into() });
    let global_account = host.global_settings.effective().vcs.github.account;
    host.blocking(move || match current {
        Some(project) => Ok(crate::github_auth::project_status(&project)),
        None => Ok(crate::github_auth::global_status(global_account)),
    })
    .await
}

ide_command::domain!(
    project:
    active_tasks,
    cancel_request,
    cancel_task,
    close_project,
    gh_project_account_status,
    gh_set_project_account,
    open_project,
    project_current,
    project_roots,
    project_workspace_members,
    remote_idle_timeout_minutes,
    settings_get,
    settings_get_global,
    settings_removed_theme,
    settings_set,
);
