//! Git repository and document services shared by desktop windows.

pub mod catalogue;
pub(crate) mod clone;
pub mod data_dirs;
mod environment;
pub mod github_auth;
pub mod menu;
pub mod ops;
mod project;
mod proxy;
mod requests;
pub mod shell_env;
pub(crate) mod singleflight;
mod views;

pub use project::{Project, history_retention};
pub use views::ProjectViews;

use ide_core::{CancellationToken, IdeError, IdeResult, RequestId, SharedSink};
use ide_language::{LanguageRegistry, Syntax};
use ide_terminal::TerminalManager;
use ide_workspace::SettingsStore;
use parking_lot::{Mutex, RwLock};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

/// Event sink for one window (by label).
pub type SinkFactory = Box<dyn Fn(&str) -> SharedSink + Send + Sync>;

pub struct HostConfig {
    pub config_dir: PathBuf,
    /// Persistent user state, including credentials and recovery history.
    pub data_dir: PathBuf,
    /// Machine-local tools and rebuildable caches.
    pub local_data_dir: PathBuf,
    pub languages: Arc<LanguageRegistry>,
    /// Grammars, possibly still being built on another thread.
    pub syntax: Arc<OnceLock<Arc<Syntax>>>,
    pub sink_for: SinkFactory,
    /// The window that owns what `window` starts (e.g. a settings window's parent).
    pub owner: fn(&str) -> &str,
    pub runtime: tokio::runtime::Handle,
}

#[cfg(test)]
impl HostConfig {
    /// A host under `base` for unit tests: `config`, `data` and `data` again for the machine-local
    /// directory, built-in languages, no grammars, a sink that drops events, the window as its own
    /// owner, the current tokio runtime and no project environment. Override fields with
    /// `HostConfig { sink_for: .., ..HostConfig::for_test(base) }`. Call it inside a runtime.
    pub(crate) fn for_test(base: &Path) -> Self {
        Self {
            config_dir: base.join("config"),
            data_dir: base.join("data"),
            local_data_dir: base.join("data"),
            languages: Arc::new(LanguageRegistry::load(None).unwrap()),
            syntax: Arc::default(),
            sink_for: Box::new(|_| Arc::new(ide_core::NullSink)),
            owner: |w| w,
            runtime: tokio::runtime::Handle::current(),
        }
    }
}

pub struct Host {
    pub config_dir: PathBuf,
    /// Persistent user state, including credentials and recovery history.
    pub data_dir: PathBuf,
    /// Machine-local tools and rebuildable caches.
    pub local_data_dir: PathBuf,
    pub languages: Arc<LanguageRegistry>,
    syntax: Arc<OnceLock<Arc<Syntax>>>,
    pub global_settings: SettingsStore,
    pub terminals: TerminalManager,
    pub(crate) rebase_editors: Arc<ops::vcs::RebaseEditors>,
    /// The HTTP proxy's saved password (see `proxy.rs`).
    proxy_password: ide_ssh::secrets::SecretFile,
    /// The proxy password when it could not be saved (no credential store).
    proxy_session_password: Mutex<Option<String>>,
    pub(crate) sink_for: SinkFactory,
    /// A window's own sink, without the diagnostics recording [`Self::sink_for`] adds: a project
    /// records once for all its windows ([`ProjectViews`]).
    window_sink_for: Arc<dyn Fn(&str) -> SharedSink + Send + Sync>,
    owner: fn(&str) -> &str,
    pub runtime: tokio::runtime::Handle,
    /// The project of each window, keyed by window label. Windows that opened the same folder
    /// share one project ([`Project::views`]).
    projects: RwLock<HashMap<String, Arc<Project>>>,
    pub(crate) external_logs: RwLock<HashMap<String, Vec<Arc<ide_vcs::Repo>>>>,
    pub(crate) requests: Arc<requests::Requests>,
    pub(crate) clone_tasks: Arc<clone::CloneTasks>,
    project_requests: RwLock<HashMap<String, Vec<RequestId>>>,
    /// Shutdowns of projects closed with [`Host::close_project_detached`].
    closing: parking_lot::Mutex<Vec<DetachedClose>>,
    /// One open at a time per window (see [`Host::opening`]).
    open_locks: parking_lot::Mutex<HashMap<String, Arc<parking_lot::Mutex<()>>>>,
}

struct DetachedClose {
    root: Option<std::path::PathBuf>,
    handle: std::thread::JoinHandle<()>,
}

/// `projects` without the repeats of a project shown in several windows.
pub(crate) fn unique(projects: impl Iterator<Item = Arc<Project>>) -> Vec<Arc<Project>> {
    let mut out: Vec<Arc<Project>> = Vec::new();
    for project in projects {
        if !out.iter().any(|p| Arc::ptr_eq(p, &project)) {
            out.push(project);
        }
    }
    out
}

fn roots_overlap(a: &std::path::Path, b: &std::path::Path) -> bool {
    a == b || a.starts_with(b) || b.starts_with(a)
}

/// How long exit waits for project shutdown before giving up.
const EXIT_SHUTDOWN_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

impl Host {
    /// Windows whose current project has this root. A project served without a window
    /// has none.
    pub(crate) fn windows_for_root(&self, root: &std::path::Path) -> Vec<String> {
        let mut windows: Vec<_> =
            self.projects.read().iter().filter(|(_, p)| p.root == root).map(|(w, _)| w.clone()).collect();
        windows.sort();
        windows
    }

    /// Sets the global event sink used for app-wide background task updates.
    pub fn with_global_sink(self, sink: SharedSink) -> Self {
        self.clone_tasks.set_sink(sink);
        self
    }

    /// Snapshot of currently running host-level background tasks (clone / checkout).
    pub fn active_tasks(&self) -> Vec<clone::ActiveTask> {
        self.clone_tasks.active_tasks()
    }

    pub fn new(config: HostConfig) -> Self {
        let HostConfig { config_dir, data_dir, local_data_dir, languages, syntax, sink_for, owner, runtime } = config;
        let window_sink_for: Arc<dyn Fn(&str) -> SharedSink + Send + Sync> = Arc::from(sink_for);
        let sink_for: SinkFactory = {
            let window_sink_for = window_sink_for.clone();
            Box::new(move |window| window_sink_for(window))
        };
        let global_settings = SettingsStore::load(&config_dir, None);
        let global_sink = (sink_for)("main");
        let host = Self {
            proxy_password: ide_ssh::secrets::SecretFile::new(data_dir.join("proxy-password.json")),
            proxy_session_password: Mutex::default(),
            global_settings,
            terminals: TerminalManager::new(),
            rebase_editors: Default::default(),
            languages,
            syntax,
            config_dir,
            data_dir,
            local_data_dir,
            sink_for,
            window_sink_for,
            owner,
            runtime,
            projects: RwLock::default(),
            external_logs: RwLock::default(),
            requests: Arc::default(),
            clone_tasks: Arc::new(clone::CloneTasks::new(global_sink)),
            project_requests: RwLock::default(),
            closing: Default::default(),
            open_locks: Default::default(),
        };
        host.apply_proxy();
        host.apply_git_executable();
        host
    }

    /// The tree-sitter grammars (blocks only if start-up warm-up is still running).
    pub fn syntax(&self) -> Arc<Syntax> {
        self.syntax.get_or_init(|| Arc::new(Syntax::new())).clone()
    }

    pub fn projects(&self) -> Vec<Arc<Project>> {
        unique(self.projects.read().values().cloned())
    }

    /// The project of `window` (or of the window owning it).
    /// The windows that have a project open.
    pub fn windows(&self) -> Vec<String> {
        self.projects.read().keys().cloned().collect()
    }

    pub fn project(&self, window: &str) -> IdeResult<Arc<Project>> {
        self.projects
            .read()
            .get((self.owner)(window))
            .cloned()
            .ok_or_else(|| IdeError::not_found("no project is open in this window"))
    }

    /// The window that owns what `window` starts.
    pub fn owner_window<'a>(&self, window: &'a str) -> &'a str {
        (self.owner)(window)
    }

    /// What `window`'s terminals are filed under: its project, which its other windows list
    /// too, or the window itself without one.
    pub fn terminal_key(&self, window: &str) -> String {
        match self.project(window) {
            Ok(p) => p.views.key().to_owned(),
            Err(_) => self.owner_window(window).to_owned(),
        }
    }

    /// Event sink for things `window` starts (debug sessions, runs, terminals): its
    /// project's window-scoped sink, or a sink for that window when no project is open.
    pub fn window_sink(&self, window: &str) -> SharedSink {
        match self.project(window) {
            Ok(p) => p.sink.clone(),
            Err(_) => (self.sink_for)((self.owner)(window)),
        }
    }

    /// Closes a window's project and waits for its watcher and terminal cleanup.
    pub fn close_project(&self, window: &str) {
        if let Some(shutdown) = self.begin_close(window) {
            self.wait_blocking(shutdown.handle);
        }
    }

    /// Detaches the project without blocking the event-loop thread.
    pub fn close_project_detached(&self, window: &str) {
        if let Some(shutdown) = self.begin_close(window) {
            let mut closing = self.closing.lock();
            closing.retain(|entry| !entry.handle.is_finished());
            closing.push(shutdown);
        }
    }

    fn begin_close(&self, window: &str) -> Option<DetachedClose> {
        self.external_logs.write().remove(self.owner_window(window));
        let owner = self.owner_window(window);
        let (project, requests) = {
            let mut project_requests = self.project_requests.write();
            let mut projects = self.projects.write();
            (projects.remove(window), project_requests.remove(owner).unwrap_or_default())
        };
        for request in requests {
            self.cancel_request(request);
        }
        let project = project?;
        if project.views.detach(window) {
            self.terminals.drop_viewer(window);
            let own = self.terminals.detach_key(window);
            if !own.is_empty() {
                std::thread::spawn(move || own.terminate());
            }
            return None;
        }
        project.closed.cancel();
        project.files_events_active.store(false, std::sync::atomic::Ordering::Release);
        if !project.light && self.windows_for_root(&project.root).is_empty() {
            crate::github_auth::clear_project_env(&project);
        }
        project.documents.clear_workspace_edit_history();
        let mut terminals = self.terminals.detach_key(project.views.key());
        terminals.extend(self.terminals.detach_key(owner));
        let root = (!project.light).then(|| project.root.clone());
        let handle = std::thread::spawn(move || {
            terminals.terminate();
            drop(project);
            ide_core::memory::release_free_pages_soon();
        });
        Some(DetachedClose { root, handle })
    }

    /// Waits for every detached close to finish.
    #[cfg(test)]
    pub(crate) fn wait_detached_closes(&self) {
        let pending: Vec<_> = self.closing.lock().drain(..).collect();
        for shutdown in pending {
            self.wait_blocking(shutdown.handle);
        }
    }

    /// Waits only for detached closes whose root overlaps `root`, so opening an unrelated project
    /// never blocks on another project's background shutdown.
    pub(crate) fn wait_detached_closes_for(&self, root: &std::path::Path) {
        let matching = {
            let mut closing = self.closing.lock();
            closing.retain(|entry| !entry.handle.is_finished());
            let mut wait = Vec::new();
            let mut keep = Vec::new();
            for entry in closing.drain(..) {
                if entry.root.as_deref().is_some_and(|other| roots_overlap(other, root)) {
                    wait.push(entry.handle);
                } else {
                    keep.push(entry);
                }
            }
            *closing = keep;
            wait
        };
        for handle in matching {
            self.wait_blocking(handle);
        }
    }

    fn wait_blocking(&self, shutdown: std::thread::JoinHandle<()>) {
        Self::in_place(move || {
            if let Err(error) = shutdown.join() {
                tracing::error!("project shutdown thread failed: {error:?}");
            }
        });
    }

    /// Runs blocking work on this thread. On a worker of a multi-thread runtime the
    /// runtime is told first, so the worker's other tasks move to another thread.
    pub(crate) fn in_place<T>(work: impl FnOnce() -> T) -> T {
        if tokio::runtime::Handle::try_current()
            .is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
        {
            tokio::task::block_in_place(work)
        } else {
            work()
        }
    }

    /// Waits for project cleanup and stops remaining sign-in terminals on exit.
    pub fn shutdown_on_exit(&self) {
        self.terminals.kill_all();
        let pending: Vec<_> = self.closing.lock().drain(..).map(|entry| entry.handle).collect();
        let deadline = std::time::Instant::now() + EXIT_SHUTDOWN_WAIT;
        while pending.iter().any(|handle| !handle.is_finished()) {
            if std::time::Instant::now() >= deadline {
                tracing::warn!("project shutdown did not finish within {EXIT_SHUTDOWN_WAIT:?}; exiting anyway");
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        for handle in pending {
            if let Err(error) = handle.join() {
                tracing::error!("project shutdown thread failed: {error:?}");
            }
        }
    }

    /// Called before desktop exit, which may bypass document destructors.
    pub fn clear_workspace_edit_history_on_exit(&self) {
        for project in self.projects() {
            project.documents.clear_workspace_edit_history();
        }
    }

    pub async fn shutdown(&self) {
        self.terminals.kill_all();
        for project in unique(self.projects.write().drain().map(|(_, project)| project)) {
            project.closed.cancel();
            project.documents.clear_workspace_edit_history();
        }
    }

    // ---- cancellable requests: the UI allocates ids, `cancel_request` cancels ----

    pub fn begin_request(&self, id: RequestId) -> CancellationToken {
        self.requests.begin(id)
    }

    /// Settings › Tools › Download Mirrors › Use only the configured package registries: nothing
    /// is fetched from public package registries the user's tools weren't pointed at.
    pub fn configured_registries_only(&self) -> bool {
        self.global_settings.effective().tool_downloads.configured_registries_only
    }

    /// Tools › Download sources.
    pub fn tool_downloads(&self) -> ide_core::settings::ToolDownloadSettings {
        self.global_settings.effective().tool_downloads.clone()
    }

    pub fn begin_project_request(&self, window: &str, id: RequestId) -> CancellationToken {
        self.begin_project_read_request(window, id)
    }

    /// Work remains cancellable and is disposed with its window.
    pub fn begin_project_read_request(&self, window: &str, id: RequestId) -> CancellationToken {
        let token = self.begin_request(id);
        self.project_requests.write().entry(self.owner_window(window).to_owned()).or_default().push(id);
        token
    }

    pub fn end_request(&self, id: RequestId) {
        for ids in self.project_requests.write().values_mut() {
            ids.retain(|entry| *entry != id);
        }
        self.requests.end(id);
    }

    /// Cancels request `id`, also when it has not begun yet (it then starts out cancelled).
    pub fn cancel_request(&self, id: RequestId) {
        self.requests.cancel(id);
    }

    /// The lock an open of `window` holds from its check for the current project to its
    /// insert: two opens racing (a double click, a launch path and a restore) would each start
    /// an index, language servers and watchers, and the second would replace the first unclosed.
    pub(crate) fn opening(&self, window: &str) -> Arc<parking_lot::Mutex<()>> {
        self.open_locks.lock().entry(window.to_owned()).or_default().clone()
    }

    pub(crate) fn insert_project(&self, window: &str, project: Arc<Project>) {
        self.projects.write().insert(window.to_owned(), project);
    }
}

impl Host {
    /// Global Settings › Version Control › Git › Path to Git executable, for git started outside
    /// a project's repositories (clone, init, agents, gh, plugins). A project's own value stays
    /// with its repositories ([`Project::repos`]).
    pub fn apply_git_executable(&self) {
        let exe = self.global_settings.read_effective(|s| s.vcs.git.executable.trim().to_owned());
        ide_vcs::set_default_git_executable((!exe.is_empty()).then(|| Path::new(&exe)));
    }
}
