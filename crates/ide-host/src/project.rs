//! One open project folder: documents, index, language servers, repositories,
//! watchers and the per-project services, opened by [`crate::Host::open_project`].

use crate::Host;
use ide_core::workflow_settings::VcsMappings;
use ide_core::{CancellationToken, IdeError, IdeEvent, IdeResult, LanguageId, SharedSink};
use ide_language::{FileTypes, LanguageRegistry, SyntaxCache};
use ide_text::ByteEdit;
use ide_vcs::{Backend, BackendProvider, FileStatus, Repo, Repos};
use ide_vfs::Watcher;
use ide_workspace::documents::DocumentObserver;
use ide_workspace::{DocumentInfo, Documents, FileMoves, LocalHistory, ProjectRoots, SettingsStore, SourceFolder};
use parking_lot::{Mutex, RwLock};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

type VcsStatusFlight = crate::singleflight::Singleflight<crate::ops::vcs::VcsStatusKey, IdeResult<Vec<FileStatus>>>;

/// Everything bound to one open project folder.
pub struct Project {
    pub(crate) trusted: Arc<AtomicBool>,
    pub(crate) files_events_active: Arc<AtomicBool>,
    /// Cancelled synchronously when this project incarnation begins closing.
    pub(crate) closed: CancellationToken,
    pub root: PathBuf,
    /// The project's event sink: every window it is open in ([`Self::views`]), recording
    /// diagnostics once.
    pub sink: SharedSink,
    /// The windows the project is open in.
    pub views: Arc<crate::ProjectViews>,
    /// The app's language definitions with this project's File Types applied.
    pub languages: Arc<LanguageRegistry>,
    pub settings: Arc<SettingsStore>,
    pub documents: Arc<Documents>,
    pub history: Arc<LocalHistory>,
    /// Undo stack of file move / rename refactorings.
    pub moves: FileMoves,
    /// Git repositories: the one containing the project root and those nested below it.
    pub repos: Arc<RwLock<Repos>>,
    /// Working copies of the other version control systems ([`Host::with_vcs_provider`]) holding
    /// the project root or a content root. Found in a trusted project only: answering may run
    /// the system's client, and a `P4CONFIG` can name a program as its server.
    pub backends: Arc<RwLock<Vec<Arc<dyn Backend>>>>,
    pub(crate) vcs_providers: Arc<[Arc<dyn BackendProvider>]>,
    /// Held for a whole scan of `backends`, so overlapping scans (project open, trust change)
    /// finish in turn and the last one reads the current trust.
    backend_scan: Arc<Mutex<()>>,
    /// Folders with a working-copy marker that a scan did not make roots (svn missing, a format
    /// it cannot read), with the marker's time then: saving files there does not scan again
    /// until the marker or the svn settings change.
    unresolved_markers: Arc<Mutex<HashMap<PathBuf, Option<std::time::SystemTime>>>>,
    /// Explicitly opened external logs remain read-only and outside project indexing.
    pub(crate) external_log_repos: RwLock<Vec<Arc<Repo>>>,
    /// Incrementally maintained syntax trees of the open documents.
    pub syntax: Arc<SyntaxCache>,
    /// Roots auto-detected from build files; see [`Project::roots`].
    pub detected_roots: Arc<RwLock<Vec<SourceFolder>>>,
    /// Roots detected in the Maven modules outside the project (linked POMs, `../` reactor
    /// modules); see [`external_maven_roots`].
    external_roots: Arc<RwLock<Vec<SourceFolder>>>,
    /// The excluded folders of the workspace's other projects; see [`member_excludes`].
    pub(crate) member_excludes: MemberExcludes,
    /// Per-project cache directory (build tool sync results…).
    pub cache_dir: PathBuf,
    pub(crate) watcher: Arc<Watcher>,
    /// Watchers of the Project Structure content roots outside the project folder.
    pub(crate) content_watchers: Mutex<Vec<(PathBuf, Watcher)>>,
    /// Git metadata of repositories whose git directory lies outside the project folder.
    pub(crate) git_metadata: Option<Arc<ide_vcs::MetadataWatch>>,
    /// Coalesces overlapping full `vcs_status` walks for this project.
    pub(crate) vcs_status_flight: Arc<VcsStatusFlight>,
    /// Compatibility flag for persisted window state.
    pub light: bool,
}

impl Host {
    /// The project of folder `root` when a window has it open (not LightEdit, not the MCP
    /// server's background project, which a window takes over instead).
    fn open_elsewhere(&self, root: &Path) -> Option<Arc<Project>> {
        self.projects.read().iter().find(|(_, p)| p.root == root && !p.light).map(|(_, p)| p.clone())
    }

    /// The windows of a project `window` opens, and its sink.
    fn project_sink(&self, window: &str) -> (Arc<crate::ProjectViews>, SharedSink) {
        let views = Arc::new(crate::ProjectViews::new(window, (self.window_sink_for)(window)));
        let sink: SharedSink = views.clone();
        (views, sink)
    }

    pub fn open_project(&self, window: &str, root: &Path) -> IdeResult<Arc<Project>> {
        let started = std::time::Instant::now();
        let mut lap = started;
        let mut laps: Vec<(&str, u128)> = Vec::new();
        let mut mark = |name: &'static str| {
            laps.push((name, lap.elapsed().as_millis()));
            lap = std::time::Instant::now();
        };
        let root = dunce::canonicalize(root)?;
        let opening = self.opening(window);
        let _opening = opening.lock();
        // Untitled buffers belong to the window, not a project: they follow it
        // into the project's fresh document registry.
        let carried = self.project(window).ok().map(|prev| prev.documents.untitled_buffers()).unwrap_or_default();
        // Reject a damaged manifest before replacing the currently open project.
        ide_workspace::workspace::Workspace::load(&root)?;
        // The window reloaded (or asked again) for the project it already has: keep
        // it, with its warm index, language servers and unsaved documents.
        if let Ok(current) = self.project(window)
            && current.root == root
            && !current.light
        {
            return Ok(current);
        }
        // One open of a folder at a time, whichever windows ask: the second joins the first.
        let opening_root = self.opening(&format!("root:{}", root.display()));
        let _opening_root = opening_root.lock();
        // A project whose last window is leaving meanwhile takes no new one: this opens anew.
        if let Some(shared) = self.open_elsewhere(&root)
            && {
                self.close_project_detached(window);
                shared.views.attach(window, (self.window_sink_for)(window))
            }
        {
            self.insert_project(window, shared.clone());
            for (key, text, dirty) in &carried {
                let _ = shared.documents.restore_untitled_buffer(key, text, *dirty);
            }
            tracing::info!(window, root = %root.display(), windows = ?shared.views.windows(), "joined an open project");
            return Ok(shared);
        }
        self.close_project_detached(window);
        self.wait_detached_closes_for(&root);
        let (views, sink) = self.project_sink(window);
        let trusted = Arc::new(AtomicBool::new(true));
        let settings = Arc::new(SettingsStore::load(&self.config_dir, Some(&root)));
        let detected_roots = Arc::new(RwLock::new(Vec::new()));
        let member_excludes: MemberExcludes = Arc::new(RwLock::new(member_excludes(&settings, &root)));
        let build_cache = self.local_data_dir.join("cache").join(project_key(&root)).join("build");
        let external_roots = Arc::new(RwLock::new(Vec::new()));
        let excludes = exclude_globs(
            &root,
            &settings.effective(),
            &with_external(&detected_roots.read(), &external_roots.read()),
            &member_excludes.read(),
        );
        let extra_roots: Vec<PathBuf> = Vec::new();
        mark("roots");

        // The project's own registry: File Types associations may be project-scoped.
        let languages = Arc::new(self.languages.fork());
        languages.set_file_types(FileTypes::from_settings(&settings.effective().files, Some(&root)));
        let documents = documents(&sink, &languages, Some(&root));
        documents.set_file_defaults(ide_workspace::FileDefaults::from_settings(&settings.effective(), Some(&root)));
        let history = Arc::new(LocalHistory::inert(&self.data_dir.join("history"), &root));
        let project_key = project_key(&root);
        let syntax = Arc::new(SyntaxCache::new(self.syntax()));
        documents.add_observer(Arc::new(SyntaxObserver(syntax.clone())));

        let repos = Arc::new(RwLock::new(Repos::enclosing(&root)?));
        let backends: Arc<RwLock<Vec<Arc<dyn Backend>>>> = Arc::default();
        // The desktop application manages Git repositories only.
        let vcs_providers: Arc<[Arc<dyn BackendProvider>]> = Arc::from([]);
        let backend_scan: Arc<Mutex<()>> = Arc::default();
        let unresolved_markers: Arc<Mutex<HashMap<PathBuf, Option<std::time::SystemTime>>>> = Arc::default();
        for repo in repos.read().all() {
            repo.set_execution_allowed(trusted.load(Ordering::Acquire));
        }
        let git_metadata = git_metadata_watch(&root, &sink, &repos);
        if let Some(watch) = &git_metadata {
            watch.set_repos(repos.read().all(), &root);
        }
        // Shared handle: `unwatched_reason` is a live query on the watcher,
        // filled after `start` returns so the on-change callback can reach it.
        let watcher_weak = Arc::new(std::sync::OnceLock::<std::sync::Weak<Watcher>>::new());
        // One-shot latch for the post-start watch-limit warning (#1915): the
        // synchronous startup walk and a later batch can both observe it.
        let notify_watch_exhausted = Arc::new(AtomicBool::new(false));
        let files_events_active = Arc::new(AtomicBool::new(true));
        let vcs_status_flight: Arc<VcsStatusFlight> = Arc::default();
        let watcher = {
            let vcs_status_flight = vcs_status_flight.clone();
            let repos = repos.clone();
            let git_metadata = git_metadata.clone();
            let settings = settings.clone();
            let documents = documents.clone();
            let languages = languages.clone();
            let sink = sink.clone();
            let root = root.clone();
            let trusted = trusted.clone();
            let build_cache = build_cache.clone();
            let notify_watch_exhausted = notify_watch_exhausted.clone();
            let watcher_weak = watcher_weak.clone();
            let (backends, vcs_providers, backend_scan, unresolved_markers) =
                (backends.clone(), vcs_providers.clone(), backend_scan.clone(), unresolved_markers.clone());
            let markers: Vec<String> = vcs_providers.iter().filter_map(|p| p.marker().map(str::to_owned)).collect();
            Watcher::start(
                &root.clone(),
                excludes.clone(),
                sink.clone(),
                Box::new(move |batch| {
                    let changed: Vec<PathBuf> = batch.created.iter().chain(&batch.modified).cloned().collect();
                    if !changed.is_empty()
                        || !batch.removed.is_empty()
                        || !batch.vcs.is_empty()
                        || !batch.ignore_rules.is_empty()
                        || !batch.excluded_dirs.is_empty()
                    {
                        vcs_status_flight.invalidate();
                    }
                    let (ignored, _) = ignored_changes(batch);
                    // Atomic saves by external tools surface as `created`.
                    documents.on_disk_changed(&[&changed[..], &ignored].concat());
                    // A framework's root marker (`angular.json`) created or deleted: its
                    // templates gain or lose their mode. Markers in `node_modules` only
                    // count here when the folder isn't excluded (it is by default).
                    // Dependency files count when edited in place too.
                    if batch.created.iter().chain(&batch.removed).any(|p| languages.is_framework_marker(p))
                        || batch.modified.iter().any(|p| languages.is_content_marker(p))
                    {
                        documents.redetect_languages();
                    }
                    // A repository was cloned / initialised / removed below the project:
                    // its `.git/HEAD` appeared or went. A linked worktree's `.git` is a
                    // plain gitfile, and that file is the only marker written inside the
                    // worktree itself, so the `.git` path counts too.
                    let known = repos.read().roots();
                    let mut git_dirs = changed.iter().chain(&batch.removed).chain(&batch.vcs).any(|p| {
                        let dir = if p.ends_with(".git/HEAD") {
                            p.parent().and_then(Path::parent)
                        } else if p.ends_with(".git") {
                            p.parent()
                        } else {
                            None
                        };
                        let Some(dir) = dir else { return false };
                        known.iter().any(|r| r == dir) != p.exists()
                    });
                    // A linked worktree was registered or unregistered in the main
                    // gitdir: `git worktree add` / `remove` creates or deletes
                    // `.git/worktrees/<name>`. Its own gitfile is written before the
                    // watcher can watch the new directory, so this entry is what
                    // Linux per-directory watchers see.
                    git_dirs |= batch.vcs.iter().any(|p| {
                        let rest: Vec<_> = p
                            .components()
                            .skip_while(|c| c.as_os_str() != ".git")
                            .skip(1) // the `.git` component itself
                            .map(|c| c.as_os_str().to_string_lossy().into_owned())
                            .collect();
                        matches!(rest.as_slice(), [first, ..] if first == "worktrees" && rest.len() <= 2)
                    });
                    // `git worktree add` writes the worktree's gitfile before its gitdir's
                    // `HEAD`: a rescan in between finds no repository there yet, so that `HEAD`
                    // rescans too while its worktree is unknown and one a rescan would find.
                    git_dirs |= batch.vcs.iter().any(|p| {
                        let Some(gitdir) = p.parent().filter(|_| p.ends_with("HEAD")) else { return false };
                        if !gitdir.parent().is_some_and(|d| d.ends_with(".git/worktrees")) {
                            return false;
                        }
                        // `gitdir` may be relative to itself (`git worktree add --relative-paths`).
                        let worktree = std::fs::read_to_string(gitdir.join("gitdir"))
                            .and_then(|gitfile| dunce::canonicalize(gitdir.join(gitfile.trim())));
                        worktree.ok().as_deref().and_then(Path::parent).is_some_and(|dir| {
                            !known.iter().any(|r| r == dir) && repository_searched(&root, dir, &settings.effective())
                        })
                    });
                    // A repository folder moved or restored into the project: no `.git` event is
                    // written inside it before the watcher sees the new directory, its creation is
                    // the signal. A `git clone` / `git init` inside the project already arrives
                    // through the `.git` paths above; this covers the whole tree being brought in.
                    git_dirs |= batch.created.iter().any(|p| p.join(".git").exists());
                    if git_dirs {
                        scan_repositories(
                            &root,
                            &repos,
                            git_metadata.as_deref(),
                            &settings,
                            &sink,
                            &build_cache,
                            trusted.load(Ordering::Acquire),
                        );
                    }
                    let vcs: Vec<PathBuf> = batch.vcs.iter().filter(|p| vcs_path_changed(p)).cloned().collect();
                    forget_blames(repos.read().all(), &[&changed[..], &batch.removed, &batch.ignored, &vcs].concat());
                    if git_dirs {
                        sink.emit(IdeEvent::VcsChanged { root: root.clone().into() });
                    } else if !vcs.is_empty() {
                        emit_vcs_changed(&sink, &root, repos.read().all(), &vcs);
                    }
                    // A working copy appeared below the project (a checkout made inside it, a
                    // folder moved in) or one went: its marker is the signal, as `.git` is above.
                    // The marker itself may be an ignored name, so the folders of created paths
                    // are checked for it. The scan asks providers, so it runs off this thread.
                    if !markers.is_empty() {
                        let known: Vec<PathBuf> = backends.read().iter().map(|b| b.root().to_path_buf()).collect();
                        let mut folders: HashSet<&Path> = HashSet::new();
                        for p in &batch.created {
                            let is_marker = p.file_name().is_some_and(|n| markers.iter().any(|m| n == m.as_str()));
                            folders.extend(if !is_marker && p.is_dir() { Some(p.as_path()) } else { p.parent() });
                        }
                        let fresh: Vec<PathBuf> = folders
                            .iter()
                            .filter(|d| !known.iter().any(|r| r == *d) && markers.iter().any(|m| d.join(m).exists()))
                            .filter(|d| unresolved_markers.lock().get(**d) != Some(&marker_time(d, &markers)))
                            .map(|d| d.to_path_buf())
                            .collect();
                        let gone = batch.removed.iter().any(|p| known.iter().any(|r| r.starts_with(p)));
                        if !fresh.is_empty() || gone {
                            let (backends, providers, lock, trust) =
                                (backends.clone(), vcs_providers.clone(), backend_scan.clone(), trusted.clone());
                            let (unresolved, markers) = (unresolved_markers.clone(), markers.clone());
                            let (root, settings, sink, cache) =
                                (root.clone(), settings.clone(), sink.clone(), build_cache.clone());
                            let rescan = move || {
                                let scan = BackendScan {
                                    backends: &backends,
                                    providers: &providers,
                                    lock: &lock,
                                    trusted: &trust,
                                };
                                scan.run(&root, &settings, &sink, &cache);
                                // Still no root there: not asked again until its marker changes.
                                let known: Vec<PathBuf> =
                                    backends.read().iter().map(|b| b.root().to_path_buf()).collect();
                                let mut unresolved = unresolved.lock();
                                for d in fresh.into_iter().filter(|d| !known.contains(d)) {
                                    let time = marker_time(&d, &markers);
                                    unresolved.insert(d, time);
                                }
                            };
                            if let Err(e) = std::thread::Builder::new().name("openidea-vcs-roots".into()).spawn(rescan)
                            {
                                tracing::warn!("looking for working copies again: {e}");
                            }
                        }
                    }
                    // A watch limit hit after startup (per-directory mode, Linux):
                    // folders past the limit never sync — surface it once, like
                    // the polling fallback below (#1915). The check itself is
                    // deferred to here, on a batch that already had events.
                    if !notify_watch_exhausted.load(Ordering::Relaxed)
                        && let Some(msg) =
                            watcher_weak.get().and_then(std::sync::Weak::upgrade).and_then(|w| w.unwatched_reason())
                    {
                        sink.emit(IdeEvent::Notify {
                            level: ide_core::event::NotifyLevel::Warning,
                            title: "External file changes sync may be slow".into(),
                            body: Some(msg),
                        });
                        notify_watch_exhausted.store(true, Ordering::Relaxed);
                    }
                }),
            )?
        };
        let watcher = Arc::new(watcher);
        let _ = watcher_weak.set(Arc::downgrade(&watcher));
        if let Some(reason) = watcher.polling() {
            sink.emit(IdeEvent::Notify {
                level: ide_core::event::NotifyLevel::Warning,
                title: "External file changes sync may be slow".into(),
                body: Some(reason.into()),
            });
        }
        // A watch can also be refused part-way through the synchronous startup
        // walk (large tree, SYNC_WATCH_BUDGET) — after start() returns, before
        // any batch. Emit the same warning so the limit isn't silent there either.
        if let Some(reason) = watcher.unwatched_reason() {
            sink.emit(IdeEvent::Notify {
                level: ide_core::event::NotifyLevel::Warning,
                title: "External file changes sync may be slow".into(),
                body: Some(reason),
            });
            notify_watch_exhausted.store(true, Ordering::Relaxed);
        }
        let content_watchers = extra_roots
            .iter()
            .filter_map(|r| {
                let globs = root_globs(&settings.effective(), &member_excludes.read(), r);
                let w = content_root_watcher(r, globs.as_deref().unwrap_or(&excludes), &sink, &documents, &repos)?;
                Some((r.clone(), w))
            })
            .collect();
        mark("watcher");
        {
            let (root, repos, settings, sink) = (root.clone(), repos.clone(), settings.clone(), sink.clone());
            let (build_cache, git_metadata) = (build_cache.clone(), git_metadata.clone());
            let (backends, providers, trust) = (backends.clone(), vcs_providers.clone(), trusted.clone());
            let scan = backend_scan.clone();
            let trusted = trusted.load(Ordering::Acquire);
            std::thread::Builder::new().name("openidea-vcs-roots".into()).spawn(move || {
                scan_repositories(&root, &repos, git_metadata.as_deref(), &settings, &sink, &build_cache, trusted);
                let backend_scan =
                    BackendScan { backends: &backends, providers: &providers, lock: &scan, trusted: &trust };
                backend_scan.run(&root, &settings, &sink, &build_cache);
            })?;
        }
        mark("git");
        tracing::info!("opened {} in window {window} in {} ms {laps:?}", root.display(), started.elapsed().as_millis());

        let closed = CancellationToken::new();
        let project = Arc::new(Project {
            trusted,
            closed,
            root,
            sink,
            views,
            languages,
            settings,
            documents,
            history,
            moves: FileMoves::new(),
            repos,
            backends,
            vcs_providers,
            backend_scan,
            unresolved_markers,
            external_log_repos: RwLock::default(),
            syntax,
            detected_roots,
            external_roots,
            member_excludes,
            cache_dir: self.local_data_dir.join("cache").join(&project_key),
            watcher,
            content_watchers: Mutex::new(content_watchers),
            git_metadata,
            vcs_status_flight,
            files_events_active,
            light: false,
        });
        self.insert_project(window, project.clone());
        for (key, text, dirty) in &carried {
            let _ = project.documents.restore_untitled_buffer(key, text, *dirty);
        }
        let p = project.clone();
        self.runtime.spawn_blocking(move || {
            crate::github_auth::apply_to_project(&p);
        });
        Ok(project)
    }
}

impl Project {
    pub fn is_trusted(&self) -> bool {
        true
    }

    /// Bumps per-project scan singleflight epochs so subsequent calls do not join an older
    /// in-flight scan started before a settings, workspace, or repository change.
    pub(crate) fn invalidate_scans(&self) {
        self.vcs_status_flight.invalidate();
    }
}

/// The documents of a project whose languages and UI modes `languages` detects,
/// looking for frameworks' root markers up to `root` (anywhere for loose files).
fn documents(sink: &SharedSink, languages: &Arc<LanguageRegistry>, root: Option<&Path>) -> Arc<Documents> {
    let (detect, modes, root) = (languages.clone(), languages.clone(), root.map(Path::to_path_buf));
    Arc::new(
        Documents::new(sink.clone(), Box::new(move |p: &Path, first: Option<&str>| detect.detect(p, first)))
            .with_ui_mode_detection(Box::new(move |p: &Path, lang: &LanguageId| {
                modes.framework_ui_mode(lang, p, root.as_deref())
            })),
    )
}

/// Looks for repositories nested below the project (and the one containing it);
/// emits `VcsChanged` when the set of roots changed.
fn scan_repositories(
    root: &Path,
    repos: &RwLock<Repos>,
    git_metadata: Option<&ide_vcs::MetadataWatch>,
    settings: &SettingsStore,
    sink: &SharedSink,
    build_cache: &Path,
    trusted: bool,
) {
    match discover_repositories(root, settings, build_cache, trusted) {
        Ok(found) => {
            if found.roots() != repos.read().roots() {
                if let Some(watch) = git_metadata {
                    watch.set_repos(found.all(), root);
                }
                *repos.write() = found;
                sink.emit(IdeEvent::VcsChanged { root: root.to_path_buf().into() });
            }
        }
        Err(e) => tracing::warn!("looking for git repositories: {e}"),
    }
}

/// The repository containing `root` and those nested below it or below a content root,
/// with the project's Directory Mappings applied.
/// The project-open scan and the watcher's rescan share these skip rules.
fn discover_repositories(root: &Path, settings: &SettingsStore, build_cache: &Path, trusted: bool) -> IdeResult<Repos> {
    let settings = settings.effective();
    let found = detect_repositories(root, &settings, build_cache, trusted)?;
    let mappings = &settings.vcs.mappings;
    if mappings.is_empty() {
        return Ok(found);
    }
    let resolve = |list: &[String]| -> Vec<PathBuf> { list.iter().map(|p| VcsMappings::resolve(root, p)).collect() };
    Ok(found.mapped(&resolve(&mappings.excluded), &resolve(&mappings.added), root))
}

fn detect_repositories(
    root: &Path,
    settings: &ide_core::settings::Settings,
    build_cache: &Path,
    trusted: bool,
) -> IdeResult<Repos> {
    let _ = (build_cache, trusted);
    Repos::discover_roots(&[root.to_path_buf()], &repository_scan_skips(root, settings))
}

/// Folders the search for nested repositories leaves out, besides hidden and dependency ones:
/// the ignored names, Unity's generated folders and the folders marked Excluded in the project
/// at `root` (like IDEA's `VcsRootScanner`, which doesn't visit excluded folders).
fn repository_scan_skips(root: &Path, settings: &ide_core::settings::Settings) -> impl Fn(&Path) -> bool {
    let ignored = settings.ignored_names();
    let excluded: Vec<PathBuf> = ProjectRoots::compute(Vec::new(), &settings.project_structure)
        .roots
        .into_iter()
        .filter(|r| r.kind == ide_workspace::RootKind::Excluded && !r.path.is_empty())
        .map(|r| root.join(r.path))
        .collect();
    move |p: &Path| {
        excluded.iter().any(|e| e == p)
            || p.file_name().is_some_and(|n| {
                let name = n.to_string_lossy();
                ignored.is_ignored_name(&name)
                    || (ide_workspace::unity::GENERATED_DIRS.contains(&name.as_ref())
                        && p.parent().is_some_and(ide_workspace::unity::is_project))
            })
    }
}

/// Whether a scan of the project at `root` would look for a repository at `dir` and keep it.
fn repository_searched(root: &Path, dir: &Path, settings: &ide_core::settings::Settings) -> bool {
    !repository_excluded(root, dir, &settings.vcs.mappings)
        && Repos::searched(root, dir, &repository_scan_skips(root, settings))
}

fn repository_excluded(project_root: &Path, repo_root: &Path, mappings: &VcsMappings) -> bool {
    mappings.excluded.iter().any(|entry| {
        let excluded = VcsMappings::resolve(project_root, entry);
        excluded == repo_root || dunce::canonicalize(excluded).is_ok_and(|path| path == repo_root)
    })
}

/// When `dir`'s working-copy marker last changed.
fn marker_time(dir: &Path, markers: &[String]) -> Option<std::time::SystemTime> {
    markers.iter().find_map(|m| dir.join(m).metadata().and_then(|m| m.modified()).ok())
}

/// Asks `providers` in order about `folder`; the first to answer adds its working copy to
/// `found`, unless one with the same root is there already.
fn ask_providers<'a>(
    folder: &Path,
    providers: impl IntoIterator<Item = &'a Arc<dyn BackendProvider>>,
    found: &mut Vec<Arc<dyn Backend>>,
) {
    for provider in providers {
        match provider.discover(folder) {
            Ok(Some(backend)) => {
                if !found.iter().any(|b| b.root() == backend.root()) {
                    found.push(backend);
                }
                return;
            }
            Ok(None) => {}
            Err(e) => tracing::warn!("looking for a working copy in {}: {e}", folder.display()),
        }
    }
}

/// The working copy among `backends` that `path` belongs to ([`Project::backend_of`]): the
/// deepest one holding it, unless a Git repository at or below its root holds the path.
pub(crate) fn backend_for<'a>(
    backends: &'a [Arc<dyn Backend>],
    repos: &Repos,
    path: &Path,
) -> Option<&'a Arc<dyn Backend>> {
    let backend =
        backends.iter().filter(|b| path.starts_with(b.root())).max_by_key(|b| b.root().components().count())?;
    let nested_git = repos.for_path(path).is_some_and(|r| r.root().starts_with(backend.root()));
    (!nested_git).then_some(backend)
}

/// What a scan of the non-Git working copies works on: the list it replaces, the providers
/// asked, the lock that serialises scans and the project's trust, read under that lock.
struct BackendScan<'a> {
    backends: &'a RwLock<Vec<Arc<dyn Backend>>>,
    providers: &'a [Arc<dyn BackendProvider>],
    lock: &'a Mutex<()>,
    trusted: &'a AtomicBool,
}

impl BackendScan<'_> {
    /// Asks the providers for the working copies holding the project root and its content
    /// roots; emits `VcsChanged` when the set changed. An untrusted project gets none and runs
    /// nothing. Scans run one at a time, each reading the trust when it starts, so a scan
    /// started before a trust change can't overwrite the one after it. Providers are asked in
    /// registration order and the first to answer for a folder wins it.
    fn run(&self, root: &Path, settings: &SettingsStore, sink: &SharedSink, build_cache: &Path) {
        let _scan = self.lock.lock();
        let trusted = self.trusted.load(Ordering::Acquire);
        let mut found: Vec<Arc<dyn Backend>> = Vec::new();
        if trusted && !self.providers.is_empty() {
            let settings = settings.effective();
            let mut folders = vec![root.to_path_buf()];
            folders.extend(content_roots(&settings, root, build_cache, trusted));
            let markers: Vec<&str> = self.providers.iter().filter_map(|p| p.marker()).collect();
            let skip = repository_scan_skips(root, &settings);
            for folder in &folders {
                // The folder itself (its working copy may start above it): every provider.
                if !found.iter().any(|b| folder.starts_with(b.root())) {
                    let before = found.len();
                    ask_providers(folder, self.providers, &mut found);
                    // Found above the folder: the folder is not versioned in that checkout. A Git
                    // project there is the Git repository's alone, not the whole checkout's (whose
                    // other files would show as this project's changes).
                    let above = found.get(before).is_some_and(|b| b.root() != folder && folder.starts_with(b.root()));
                    if above
                        && (folder.join(".git").exists()
                            || !ide_vcs::marked_folders(folder, &[".git"], &skip).is_empty())
                    {
                        found.truncate(before);
                    }
                }
                // Working copies nested below it, like nested Git repositories: a separate
                // checkout or a directory external inside a working copy, or one inside a Git
                // repository. Only the providers whose marker the folder holds are asked.
                if markers.is_empty() {
                    continue;
                }
                for nested in ide_vcs::marked_folders(folder, &markers, &skip) {
                    if found.iter().any(|b| b.root() == nested) {
                        continue;
                    }
                    let marked = self.providers.iter().filter(|p| p.marker().is_some_and(|m| nested.join(m).exists()));
                    ask_providers(&nested, marked, &mut found);
                }
            }
            // Working copies the backends know of inside them (externals in `vendor/`, deeper
            // than the search goes), and those inside these in turn.
            let mut i = 0;
            while i < found.len() {
                for nested in found[i].nested_roots() {
                    if nested.starts_with(root) && !found.iter().any(|b| b.root() == nested) {
                        ask_providers(&nested, self.providers, &mut found);
                    }
                }
                i += 1;
            }
        }
        let roots =
            |list: &[Arc<dyn Backend>]| list.iter().map(|b| (b.kind(), b.root().to_path_buf())).collect::<Vec<_>>();
        if roots(&found) != roots(&self.backends.read()) {
            *self.backends.write() = found;
            sink.emit(IdeEvent::VcsChanged { root: root.to_path_buf().into() });
        }
    }
}

impl Project {
    /// The repository roots detection finds, before Directory Mappings exclude or add any.
    pub fn detected_repository_roots(&self) -> IdeResult<Vec<PathBuf>> {
        let settings = self.settings.effective();
        Ok(detect_repositories(&self.root, &settings, &self.build_cache_dir(), self.is_trusted())?.roots())
    }

    pub fn refresh_repositories(&self) {
        scan_repositories(
            &self.root,
            &self.repos,
            self.git_metadata.as_deref(),
            &self.settings,
            &self.sink,
            &self.build_cache_dir(),
            self.is_trusted(),
        );
        self.refresh_backends();
    }

    /// Looks for the non-Git working copies again: they are found in a trusted project only,
    /// so trusting it (or restricting it) changes the answer.
    pub fn refresh_backends(&self) {
        self.unresolved_markers.lock().clear();
        let scan = BackendScan {
            backends: &self.backends,
            providers: &self.vcs_providers,
            lock: &self.backend_scan,
            trusted: &self.trusted,
        };
        scan.run(&self.root, &self.settings, &self.sink, &self.build_cache_dir());
    }

    /// Tells the UI that what version control reports changed without a file event (a file
    /// was opened for edit).
    pub fn vcs_changed(&self) {
        self.sink.emit(IdeEvent::VcsChanged { root: self.root.clone().into() });
    }

    /// The project's non-Git working copies; none while it is in Restricted Mode. A working
    /// copy rooted where a Git repository is (a folder with both `.git` and `.svn`) is left to
    /// Git, so each root is reported once.
    pub fn backends(&self) -> Vec<Arc<dyn Backend>> {
        let repos = self.repos.read();
        self.backends.read().iter().filter(|b| repos.at_root(b.root()).is_none()).cloned().collect()
    }

    /// The non-Git working copy `path` belongs to: the deepest one holding it, unless a Git
    /// repository at or below that working copy's root holds the path (a Git checkout inside
    /// a Perforce workspace stays Git's).
    pub fn backend_of(&self, path: &Path) -> Option<Arc<dyn Backend>> {
        backend_for(&self.backends(), &self.repos.read(), path).cloned()
    }

    /// The non-Git working copy rooted at `at`; without `at`, the first one of a project that
    /// has no Git repository, where Git would use its primary repository.
    pub fn backend_at(&self, at: Option<&Path>) -> Option<Arc<dyn Backend>> {
        match at {
            Some(root) => self.backends().into_iter().find(|b| b.root() == root),
            None if self.repos.read().is_empty() => self.backends().into_iter().next(),
            None => None,
        }
    }

    /// Settings › Version Control › Git › Path to Git executable, this project's value (its own
    /// layer over the global one); `None` when it is empty or the project is not trusted.
    /// Every git started for the project runs it: the project's repositories carry it, and work
    /// that opens repositories of its own (agent worktrees, gh, plugins) passes it to
    /// [`ide_vcs::with_git_executable`].
    pub fn git_executable(&self) -> Option<PathBuf> {
        let git = self.settings.read_effective(|s| s.vcs.git.executable.trim().to_owned());
        (!git.is_empty()).then(|| PathBuf::from(git))
    }

    /// The project's git repositories.
    pub fn repos(&self) -> Repos {
        let repos = self.repos.read().clone();
        let git = self.git_executable();
        for repo in repos.all() {
            repo.set_execution_allowed(true);
            repo.set_git_executable(git.as_deref());
        }
        repos
    }

    /// Runs `f` with the repository whose root is `at`, the project's primary repository
    /// when `None`; fails when there is none (a repository-scoped command never falls back
    /// to another repository).
    pub fn with_repo_at<T>(&self, at: Option<&Path>, f: impl FnOnce(&Repo) -> IdeResult<T>) -> IdeResult<T> {
        let repos = self.repos();
        match at {
            Some(root) => match repos.at_root(root) {
                Some(repo) => self.run_in(repo, f),
                None => {
                    Err(IdeError::unavailable(format!("{} is not a git repository of the project", root.display())))
                }
            },
            None => match repos.primary() {
                Some(repo) => self.run_in(repo, f),
                None => Err(IdeError::unavailable("project is not a git repository")),
            },
        }
    }

    pub fn open_external_log(&self, path: &Path) -> IdeResult<PathBuf> {
        let root = dunce::canonicalize(path)?;
        let repo = Repo::discover(&root)?.ok_or_else(|| IdeError::unavailable("folder is not a Git worktree"))?;
        let root = repo.root().to_path_buf();
        repo.set_execution_allowed(true);
        let mut external = self.external_log_repos.write();
        if !external.iter().any(|r| r.root() == root) {
            external.push(Arc::new(repo));
        }
        Ok(root)
    }

    /// Log read operations may also use an explicitly opened external worktree.
    /// Mutations continue to use `with_repo_at` and cannot reach these repositories.
    pub fn with_log_repo_at<T>(&self, at: Option<&Path>, f: impl FnOnce(&Repo) -> IdeResult<T>) -> IdeResult<T> {
        if let Some(path) = at
            && self.repos().at_root(path).is_none()
        {
            let repo = self
                .external_log_repos
                .read()
                .iter()
                .find(|r| r.root() == path)
                .cloned()
                .ok_or_else(|| IdeError::unavailable("external Git log is not open"))?;
            return f(&repo);
        }
        self.with_repo_at(at, f)
    }

    pub fn with_log_repo_of<T>(&self, path: &Path, f: impl FnOnce(&Repo) -> IdeResult<T>) -> IdeResult<T> {
        if self.repos().for_path(path).is_some() {
            return self.with_repo_of(path, f);
        }
        let repo = self
            .external_log_repos
            .read()
            .iter()
            .filter(|r| path.starts_with(r.root()))
            .max_by_key(|r| r.root().components().count())
            .cloned()
            .ok_or_else(|| IdeError::unavailable("path is not in an open Git log"))?;
        f(&repo)
    }

    /// Runs `f` with the repository `path` (a file or folder) belongs to.
    pub fn with_repo_of<T>(&self, path: &Path, f: impl FnOnce(&Repo) -> IdeResult<T>) -> IdeResult<T> {
        match self.repos().for_path(path) {
            Some(repo) => self.run_in(repo, f),
            None => Err(IdeError::unavailable(format!("{} is not in a git repository", path.display()))),
        }
    }

    /// Runs `f` with the backend `path` belongs to: its non-Git working copy, else its Git
    /// repository.
    pub fn with_backend_of<T>(&self, path: &Path, f: impl FnOnce(&dyn Backend) -> IdeResult<T>) -> IdeResult<T> {
        if let Some(backend) = self.backend_of(path) {
            return f(backend.as_ref());
        }
        self.with_repo_of(path, |r| f(r as &dyn Backend))
    }

    /// Read-only editor commands can use the worktree reached through a project symlink
    /// without registering it for status, staging or other repository operations.
    pub(crate) fn with_editor_backend_of<T>(
        &self,
        path: &Path,
        f: impl FnOnce(&dyn Backend, &Path) -> IdeResult<T>,
    ) -> IdeResult<T> {
        let Some(target) = self.linked_file_target(path) else {
            return self.with_backend_of(path, |backend| f(backend, path));
        };
        let Some(repo) = self.linked_editor_repo(path, &target)? else {
            return self.with_backend_of(path, |backend| f(backend, path));
        };
        f(repo.as_ref(), &target)
    }

    pub(crate) fn linked_file_has_history(&self, path: &Path) -> IdeResult<bool> {
        let Some(target) = self.linked_file_target(path) else {
            return Ok(false);
        };
        let Some(repo) = self.linked_editor_repo(path, &target)? else {
            return Ok(false);
        };
        Ok(repo.file_mode_at(&target, None)?.is_some_and(|mode| mode.starts_with("100")))
    }

    fn linked_editor_repo(&self, path: &Path, target: &Path) -> IdeResult<Option<Arc<Repo>>> {
        let Some(repo) = Repo::discover(target)? else {
            return Ok(None);
        };
        let mappings = self.settings.read_effective(|settings| settings.vcs.mappings.clone());
        if repository_excluded(&self.root, repo.root(), &mappings) {
            return Err(IdeError::unavailable(format!("{} is not in a git repository", path.display())));
        }
        // An unregistered target may have its own Git filters and executable settings.
        // Use the restricted read policy even when the editor's project is trusted.
        Ok(Some(self.repos().at_root(repo.root()).cloned().unwrap_or_else(|| Arc::new(repo))))
    }

    /// Resolves a file reached through a symlink under one of the workspace project folders.
    pub(crate) fn linked_file_target(&self, path: &Path) -> Option<PathBuf> {
        let project_root = self.root_of(path);
        let relative = path.strip_prefix(&project_root).ok()?;
        if relative.components().any(|component| !matches!(component, std::path::Component::Normal(_))) {
            return None;
        }
        let target = dunce::canonicalize(path).ok()?;
        if target == path || !target.is_file() {
            return None;
        }
        // A different spelling of the same path is not by itself evidence of a symlink.
        path.ancestors()
            .take_while(|ancestor| *ancestor != project_root.as_path())
            .any(|ancestor| ancestor.symlink_metadata().is_ok_and(|metadata| metadata.is_symlink()))
            .then_some(target)
    }

    fn run_in<T>(&self, repo: &Repo, f: impl FnOnce(&Repo) -> IdeResult<T>) -> IdeResult<T> {
        let settings = self.settings.effective();
        repo.set_ignored_names(settings.ignored_names());
        repo.set_cli_status(settings.vcs.git.cli_status);
        repo.set_automatic_shelf(
            (settings.vcs.git.save_changes_policy == ide_core::workflow_settings::GitSaveChangesPolicy::Shelve)
                .then(|| ide_core::project_dir::path(&self.root, "shelf")),
            (!settings.vcs.git.staging_area).then(|| self.root.clone()),
        );
        f(repo)
    }

    /// `with_repo_at` through the backend-agnostic Changes-view surface; `at` may name a
    /// non-Git working copy ([`Self::backend_at`]).
    pub fn with_backend_at<T>(&self, at: Option<&Path>, f: impl FnOnce(&dyn Backend) -> IdeResult<T>) -> IdeResult<T> {
        if let Some(backend) = self.backend_at(at) {
            return f(backend.as_ref());
        }
        self.with_repo_at(at, |r| f(r as &dyn Backend))
    }

    /// `with_log_repo_at` through the backend-agnostic Changes-view surface.
    pub fn with_log_backend_at<T>(
        &self,
        at: Option<&Path>,
        f: impl FnOnce(&dyn Backend) -> IdeResult<T>,
    ) -> IdeResult<T> {
        if let Some(backend) = self.backend_at(at) {
            return f(backend.as_ref());
        }
        self.with_log_repo_at(at, |r| f(r as &dyn Backend))
    }

    /// `with_log_repo_of` through the backend-agnostic Changes-view surface.
    pub fn with_log_backend_of<T>(&self, path: &Path, f: impl FnOnce(&dyn Backend) -> IdeResult<T>) -> IdeResult<T> {
        if let Some(backend) = self.backend_of(path) {
            return f(backend.as_ref());
        }
        self.with_log_repo_of(path, |r| f(r as &dyn Backend))
    }

    /// `with_repo_recorded` through the backend-agnostic Changes-view surface: a non-Git
    /// working copy's operation (update, revert…) gets the same Local History labels and
    /// snapshots.
    pub fn with_backend_recorded<T>(
        &self,
        at: Option<&Path>,
        operation: Option<&str>,
        f: impl FnOnce(&dyn Backend) -> IdeResult<T>,
    ) -> IdeResult<T> {
        match self.backend_at(at) {
            Some(backend) => self.backend_recorded(backend.as_ref(), operation, f),
            None => self.with_repo_recorded(at, operation, |r| f(r as &dyn Backend)),
        }
    }

    /// [`Self::with_backend_recorded`] for a working copy already looked up.
    pub fn backend_recorded<T>(
        &self,
        backend: &dyn Backend,
        operation: Option<&str>,
        f: impl FnOnce(&dyn Backend) -> IdeResult<T>,
    ) -> IdeResult<T> {
        self.recorded(operation, || backend.status(), || f(backend))
    }

    /// Runs `f` with the project's primary git repository, or fails when the project is not under git.
    pub fn with_repo<T>(&self, f: impl FnOnce(&Repo) -> IdeResult<T>) -> IdeResult<T> {
        self.with_repo_at(None, f)
    }

    pub(crate) fn with_disk_sync<T>(&self, f: impl FnOnce() -> IdeResult<T>) -> IdeResult<T> {
        let result = f();
        // Failed operations can also leave changed files (for example merge conflicts).
        self.vcs_status_flight.invalidate();
        self.documents.sync_after_disk_change();
        result
    }

    /// Runs a VCS operation that rewrites the working tree and syncs open buffers.
    pub fn with_repo_recorded<T>(
        &self,
        at: Option<&Path>,
        operation: Option<&str>,
        f: impl FnOnce(&Repo) -> IdeResult<T>,
    ) -> IdeResult<T> {
        self.recorded(operation, || self.with_repo_at(at, Backend::status), || self.with_repo_at(at, f))
    }

    fn recorded<T>(
        &self,
        _operation: Option<&str>,
        _changed: impl FnOnce() -> IdeResult<Vec<FileStatus>>,
        run: impl FnOnce() -> IdeResult<T>,
    ) -> IdeResult<T> {
        self.with_disk_sync(run)
    }

    /// Local History snapshots of `paths` before a refactoring changes them.
    pub fn record_before_refactoring(&self, paths: &[&Path], name: &str) {
        let label = format!("Before refactoring: {name}");
        for path in paths {
            let result = match self.documents.text_of(path) {
                Some(text) => self.history.record_event(path, &text, &label),
                None => self.history.record_file(path, &label, true).map(|_| ()),
            };
            if let Err(e) = result {
                tracing::debug!("local history: {e}");
            }
        }
    }

    pub fn roots(&self) -> ProjectRoots {
        ProjectRoots::compute(Vec::new(), &self.settings.effective().project_structure)
    }

    /// Where the Maven / Gradle tool windows cache what the build tools reported.
    pub fn build_cache_dir(&self) -> PathBuf {
        self.cache_dir.join("build")
    }

    /// `files.exclude`, the ignored names and the effective excluded roots (user-marked and detected).
    pub fn exclude_globs(&self) -> Vec<String> {
        exclude_globs(
            &self.root,
            &self.settings.effective(),
            &with_external(&self.detected_roots.read(), &self.external_roots.read()),
            &self.member_excludes.read(),
        )
    }

    /// The exclude globs below `dir` (the project folder or a content root), relative to it: a
    /// project attached to this one has its own excluded folders, the other roots share these.
    pub fn exclude_globs_in(&self, dir: &Path) -> Vec<String> {
        let own = root_globs(&self.settings.effective(), &self.member_excludes.read(), dir);
        own.unwrap_or_else(|| self.exclude_globs())
    }

    /// The workspace projects outside this one's folder, which have exclusions of their own.
    pub fn attached_roots(&self) -> Vec<PathBuf> {
        self.member_excludes.read().keys().filter(|r| !r.starts_with(&self.root)).cloned().collect()
    }

    /// Where `path`'s exclusions are matched from: the workspace project outside this one holding
    /// it, else the project folder (whose globs cover the projects inside it, anchored there).
    pub fn root_of(&self, path: &Path) -> PathBuf {
        let members = self.member_excludes.read();
        let outside = members.keys().filter(|r| !r.starts_with(&self.root) && path.starts_with(r));
        let member = outside.max_by_key(|r| r.components().count());
        member.cloned().unwrap_or_else(|| self.root.clone())
    }

    /// Project Structure content roots besides the project folder (existing directories).
    pub fn content_roots(&self) -> Vec<PathBuf> {
        content_roots(&self.settings.effective(), &self.root, &self.build_cache_dir(), self.is_trusted())
    }

    /// Applies Settings › File Types; open documents whose language changed are
    /// re-detected (language servers and syntax trees follow) and the index
    /// re-parses the files whose language changed.
    pub fn apply_file_types(&self, settings: &ide_core::settings::Settings) {
        if self.languages.set_file_types(FileTypes::from_settings(&settings.files, Some(&self.root))) {
            self.documents.redetect_languages();
        }
    }

    /// Refreshes repositories after worktrees change.
    pub fn refresh_detected_roots(&self) {
        if !self.light {
            self.refresh_repositories();
        }
    }

    /// Applies changed content roots and exclude settings to the file watchers.
    pub fn refresh_index_scope(&self) {
        if self.light {
            return;
        }
        *self.member_excludes.write() = member_excludes(&self.settings, &self.root);
        let (roots, excludes) = (self.content_roots(), self.exclude_globs());
        self.watcher.set_excludes(&excludes);
        let mut watchers = self.content_watchers.lock();
        watchers.retain(|(p, _)| roots.contains(p));
        for (p, w) in watchers.iter() {
            w.set_excludes(&self.exclude_globs_in(p));
        }
        for r in roots {
            if watchers.iter().any(|(p, _)| *p == r) {
                continue;
            }
            if let Some(w) =
                content_root_watcher(&r, &self.exclude_globs_in(&r), &self.sink, &self.documents, &self.repos)
            {
                watchers.push((r, w));
            }
        }
    }

    /// Use the open document's selected encoding, or the same detection/settings as opening it.
    pub fn vcs_encoding(&self, path: &Path, rev: Option<&str>) -> IdeResult<ide_vcs::TextEncoding> {
        let charset = self.file_encoding(path, rev)?;
        Ok(self.vcs_text_encoding(path, charset))
    }

    pub fn staged_file_encoding(&self, path: &Path, bytes: &[u8]) -> ide_vcs::TextEncoding {
        let charset = self.documents.detect_encoding(path, bytes);
        self.vcs_text_encoding(path, charset)
    }

    fn vcs_text_encoding(&self, path: &Path, charset: &'static encoding_rs::Encoding) -> ide_vcs::TextEncoding {
        let encoding = ide_vcs::TextEncoding::from(charset);
        if self.documents.native_to_ascii_for(path) {
            encoding.with_ascii_conversion(ide_vfs::decode_properties_escapes, ide_vfs::encode_properties_ascii)
        } else {
            encoding
        }
    }

    fn file_encoding(&self, path: &Path, rev: Option<&str>) -> IdeResult<&'static encoding_rs::Encoding> {
        if let Some(id) = self.documents.by_path(path) {
            let info = self.documents.snapshot(id)?;
            return encoding_rs::Encoding::for_label(info.encoding.as_bytes())
                .ok_or_else(|| ide_core::IdeError::invalid("unknown document encoding"));
        }
        // The working file only when it is a regular file: a path that is a directory there
        // (a committed symlink to a folder, a file replaced by a folder) has only its blob.
        if path.is_file() {
            let loaded = self.documents.load_file(path)?;
            return encoding_rs::Encoding::for_label(loaded.encoding.as_bytes())
                .ok_or_else(|| ide_core::IdeError::invalid("unknown file encoding"));
        }
        let bytes = self.with_log_backend_of(path, |b| b.file_bytes_at(path, rev))?.unwrap_or_default();
        Ok(self.documents.detect_encoding(path, &bytes))
    }

    /// Current text of `path`: the open buffer when available, else the file on disk.
    pub fn text_of(&self, path: &Path) -> IdeResult<String> {
        match self.documents.text_of(path) {
            Some(text) => Ok(text),
            None => Ok(ide_text::normalize_line_endings(&self.documents.load_file(path)?.text).into_owned()),
        }
    }
}

/// The batch's ignored files, split into those still on disk and those removed.
fn ignored_changes(batch: &ide_vfs::FsBatch) -> (Vec<PathBuf>, Vec<PathBuf>) {
    batch.ignored.iter().cloned().partition(|p| p.symlink_metadata().is_ok())
}

pub fn history_retention(settings: &ide_core::settings::Settings) -> ide_workspace::Retention {
    ide_workspace::Retention {
        working_days: settings.files.local_history_days,
        max_bytes: u64::from(settings.files.local_history_max_mb.max(1)) * 1024 * 1024,
    }
}

/// Excluded folders (as `/`-anchored globs) by workspace project.
type MemberExcludes = Arc<RwLock<BTreeMap<PathBuf, Vec<String>>>>;

/// The excluded folders of the workspace's projects besides `root`, each from its own Project
/// Structure settings and build files (as when it is opened alone), relative to its folder.
fn member_excludes(settings: &SettingsStore, root: &Path) -> BTreeMap<PathBuf, Vec<String>> {
    let Ok(Some(workspace)) = ide_workspace::workspace::Workspace::load(root) else { return BTreeMap::new() };
    // A workspace folder is no project of its own: its excluded folders apply in every member.
    let shared = match workspace.is_container(root) {
        true => linked_roots(root, &settings.effective(), &[]).excluded_globs(),
        false => Vec::new(),
    };
    workspace
        .projects
        .into_iter()
        .filter(|p| p != root && p.is_dir())
        .map(|p| {
            let own = settings.for_project(&p).effective();
            let mut globs = shared.clone();
            globs.extend(linked_roots(&p, &own, &ide_workspace::roots::detect(&p)).excluded_globs());
            (p, globs)
        })
        .collect()
}

/// The exclude globs below the workspace project `dir`: the ignored names and "Exclude files"
/// patterns apply everywhere, excluded folders only in the project that marked them.
fn root_globs(
    settings: &ide_core::settings::Settings,
    members: &BTreeMap<PathBuf, Vec<String>>,
    dir: &Path,
) -> Option<Vec<String>> {
    let own = members.get(dir)?;
    let mut globs = settings.file_excludes();
    globs.extend(agent_worktree_globs());
    globs.extend(own.iter().cloned());
    Some(globs)
}

/// The excluded folders of the workspace projects inside `root` (those its walk covers),
/// anchored at `root`.
fn nested_member_globs(root: &Path, members: &BTreeMap<PathBuf, Vec<String>>) -> Vec<String> {
    let mut out = Vec::new();
    for (dir, own) in members {
        if let Ok(rel) = dir.strip_prefix(root) {
            let rel = rel.to_string_lossy().replace('\\', "/");
            out.extend(own.iter().map(|g| format!("/{rel}{g}")));
        }
    }
    out
}

/// Workspace members in manifest order, or the attached projects outside the project and
/// those inside it that its walk skips as ignored (a git worktree under an ignored folder),
/// extra Project Structure directories, Gradle project folders outside the project, and
/// directories of Maven POMs linked from outside it and, when `trusted`, of the Maven reactor's
/// modules there (`build_cache` holds the Gradle and Maven sync results).
fn content_roots(
    settings: &ide_core::settings::Settings,
    root: &Path,
    build_cache: &Path,
    trusted: bool,
) -> Vec<PathBuf> {
    if let Ok(Some(workspace)) = ide_workspace::workspace::Workspace::load(root) {
        if workspace.is_container(root) {
            return workspace.projects;
        }
        let mut roots = workspace.projects.into_iter().filter(|p| !p.starts_with(root)).collect::<Vec<_>>();
        for path in extra_content_roots(settings, root, build_cache, trusted) {
            if !roots.contains(&path) {
                roots.push(path);
            }
        }
        return roots;
    }
    extra_content_roots(settings, root, build_cache, trusted)
}

fn extra_content_roots(
    settings: &ide_core::settings::Settings,
    root: &Path,
    _build_cache: &Path,
    _trusted: bool,
) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let user = settings
        .project_structure
        .content_roots
        .iter()
        .chain(settings.project_structure.dependencies.iter())
        .map(|r| PathBuf::from(r.trim()));
    for p in user {
        if p.is_absolute() && p.is_dir() && !p.starts_with(root) && !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn content_root_watcher(
    dir: &Path,
    excludes: &[String],
    sink: &SharedSink,
    documents: &Arc<Documents>,
    repos: &Arc<RwLock<Repos>>,
) -> Option<Watcher> {
    let repos = Arc::downgrade(repos);
    let documents = documents.clone();
    let (root, events) = (dir.to_path_buf(), sink.clone());
    Watcher::start(
        dir,
        excludes.to_vec(),
        sink.clone(),
        Box::new(move |batch| {
            let changed: Vec<PathBuf> = batch.created.iter().chain(&batch.modified).cloned().collect();
            let (ignored, _) = ignored_changes(batch);
            documents.on_disk_changed(&[&changed[..], &ignored].concat());
            let vcs: Vec<PathBuf> = batch.vcs.iter().filter(|p| vcs_path_changed(p)).cloned().collect();
            if let Some(repos) = repos.upgrade() {
                forget_blames(repos.read().all(), &[&changed[..], &batch.removed, &batch.ignored, &vcs].concat());
            }
            // A member outside the project folder: its repository changes (commit, checkout,
            // fetch, pull) reach the UI only through this watcher.
            if !vcs.is_empty() {
                events.emit(IdeEvent::VcsChanged { root: root.clone().into() });
            }
        }),
    )
    .map_err(|e| tracing::warn!("content root watcher {}: {e}", dir.display()))
    .ok()
}

/// `detected` followed by the external roots it doesn't already have.
fn with_external(detected: &[SourceFolder], external: &[SourceFolder]) -> Vec<SourceFolder> {
    let mut out = detected.to_vec();
    out.extend(external.iter().filter(|e| !detected.iter().any(|d| d.path == e.path)).cloned());
    out
}

fn linked_roots(_root: &Path, settings: &ide_core::settings::Settings, detected: &[SourceFolder]) -> ProjectRoots {
    ProjectRoots::compute(detected.to_vec(), &settings.project_structure)
}

/// Folders below a project or content root where agents put their git worktrees: copies of
/// the project, excluded so search, indexing and navigation don't return them twice.
const AGENT_WORKTREE_DIRS: &[&str] = &[".worktrees", ".claude/worktrees"];

fn agent_worktree_globs() -> impl Iterator<Item = String> {
    AGENT_WORKTREE_DIRS.iter().map(|dir| format!("/{dir}"))
}

fn exclude_globs(
    root: &Path,
    settings: &ide_core::settings::Settings,
    detected: &[SourceFolder],
    members: &BTreeMap<PathBuf, Vec<String>>,
) -> Vec<String> {
    let mut globs = settings.file_excludes();
    globs.extend(agent_worktree_globs());
    globs.extend(linked_roots(root, settings, detected).excluded_globs());
    globs.extend(nested_member_globs(root, members));
    globs
}

pub(crate) fn project_key(root: &Path) -> String {
    // Stable FNV-1a directory name per project for caches.
    let s = root.to_string_lossy();
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

struct SyntaxObserver(Arc<SyntaxCache>);

impl DocumentObserver for SyntaxObserver {
    fn opened(&self, info: &DocumentInfo) {
        if !info.large {
            self.0.open(info.id, &info.language, info.version);
        }
    }
    fn edited(&self, doc: ide_core::DocId, version: u32, edits: &[ByteEdit]) {
        self.0.edit(doc, version, edits);
    }
    fn closed(&self, doc: ide_core::DocId, _path: &Path) {
        self.0.close(doc);
    }
}

/// Commits, checkouts and resets made outside the IDE in a git directory the project
/// watcher doesn't see (the project is a subfolder of its repository, or a linked worktree).
fn git_metadata_watch(
    root: &Path,
    sink: &SharedSink,
    repos: &Arc<RwLock<Repos>>,
) -> Option<Arc<ide_vcs::MetadataWatch>> {
    let (root, sink, repos) = (root.to_path_buf(), sink.clone(), Arc::downgrade(repos));
    ide_vcs::MetadataWatch::new(move |paths| {
        let changed: Vec<PathBuf> = paths.iter().filter(|p| vcs_path_changed(p)).cloned().collect();
        if changed.is_empty() {
            return;
        }
        if let Some(repos) = repos.upgrade() {
            let guard = repos.read();
            forget_blames(guard.all(), &changed);
            emit_vcs_changed(&sink, &root, guard.all(), &changed);
        } else {
            sink.emit(IdeEvent::VcsChanged { root: root.clone().into() });
        }
    })
    .map(Arc::new)
    .map_err(|e| tracing::warn!("{}", e.message))
    .ok()
}

/// Emits one `VcsChanged` per repository affected by `paths`, falling back to `project_root`
/// when a changed path cannot be attributed to a known repository.
fn emit_vcs_changed(sink: &SharedSink, project_root: &Path, repos: &[Arc<Repo>], paths: &[PathBuf]) {
    match affected_repo_roots(repos, paths) {
        Some(roots) if !roots.is_empty() => {
            for repo_root in roots {
                sink.emit(IdeEvent::VcsChanged { root: repo_root.into() });
            }
        }
        _ => sink.emit(IdeEvent::VcsChanged { root: project_root.to_path_buf().into() }),
    }
}

/// Resolves VCS metadata paths to the affected repository root(s). A path inside a linked
/// worktree's own `git_dir` (e.g. `.git/worktrees/<id>/index`) attributes only to that worktree,
/// whereas a path in a shared `common_dir` (e.g. `refs/`, `packed-refs`) attributes to every
/// repository sharing that `common_dir`. Returns `None` if any path matches no known repository.
fn affected_repo_roots(repos: &[Arc<Repo>], paths: &[PathBuf]) -> Option<Vec<PathBuf>> {
    if repos.is_empty() || paths.is_empty() {
        return None;
    }
    let meta: Vec<(&Path, Option<[PathBuf; 2]>)> = repos.iter().map(|r| (r.root(), r.metadata_dirs().ok())).collect();
    let mut matched: Vec<PathBuf> = Vec::new();
    let mut push_unique = |root: &Path| {
        if !matched.iter().any(|r| r == root) {
            matched.push(root.to_path_buf());
        }
    };
    for path in paths {
        // Prefer the most specific `git_dir` match first so `.git/worktrees/<id>/...` maps only
        // to that linked worktree rather than the main repository whose `git_dir` is `.git`.
        let best_git_dir = meta
            .iter()
            .filter_map(|(root, dirs)| {
                let git_dir = &dirs.as_ref()?[0];
                path.starts_with(git_dir).then_some((*root, git_dir.as_os_str().len()))
            })
            .max_by_key(|(_, len)| *len);
        // Check whether `path` sits inside any repository's shared `common_dir` outside another
        // worktree's private `git_dir` (e.g. `refs/heads/*`, `packed-refs`, `config`).
        let specific_worktree = meta.iter().any(|(_, dirs)| {
            let Some([git_dir, common_dir]) = dirs else { return false };
            git_dir != common_dir && path.starts_with(git_dir)
        });
        let mut hit = false;
        if specific_worktree {
            if let Some((root, _)) = best_git_dir {
                push_unique(root);
                hit = true;
            }
        } else {
            // Check shared `common_dir` matches first (e.g. refs updated for main + linked worktrees).
            let common_len = meta
                .iter()
                .filter_map(|(_, dirs)| {
                    let common_dir = &dirs.as_ref()?[1];
                    path.starts_with(common_dir).then_some(common_dir.as_os_str().len())
                })
                .max();
            if let Some(best_len) = common_len {
                // Only treat as shared common_dir when it is at least as specific as best_git_dir
                // and not a repo-local file (like main's own `index` or `HEAD`).
                let local_only = matches!(
                    path.file_name().and_then(|n| n.to_str()),
                    Some(
                        "index"
                            | "HEAD"
                            | "MERGE_HEAD"
                            | "CHERRY_PICK_HEAD"
                            | "REVERT_HEAD"
                            | "ORIG_HEAD"
                            | "FETCH_HEAD"
                    )
                );
                if local_only {
                    if let Some((root, _)) = best_git_dir {
                        push_unique(root);
                        hit = true;
                    }
                } else {
                    for (root, dirs) in &meta {
                        if let Some([_, common_dir]) = dirs
                            && common_dir.as_os_str().len() == best_len
                            && path.starts_with(common_dir)
                        {
                            push_unique(root);
                            hit = true;
                        }
                    }
                }
            } else if let Some((root, _)) = best_git_dir {
                push_unique(root);
                hit = true;
            }
        }
        if !hit {
            let innermost =
                repos.iter().map(|r| r.root()).filter(|r| path.starts_with(r)).max_by_key(|r| r.as_os_str().len());
            push_unique(innermost?);
        }
    }
    Some(matched)
}

/// Drops the kept revision blames (Annotate, inline blame) that `changed` makes stale; the IDE's
/// own index refreshes are left out, as for `VcsChanged`.
fn forget_blames(repos: &[Arc<Repo>], changed: &[PathBuf]) {
    if changed.is_empty() {
        return;
    }
    for repo in repos {
        repo.forget_blames_on_change(changed);
    }
}

/// Whether a VCS metadata path changed for a reason other than our own status run
/// refreshing an index: the main repository's `.git/index` or a linked worktree's
/// `.git/worktrees/<id>/index`.
fn vcs_path_changed(path: &Path) -> bool {
    path.file_name().is_none_or(|n| n != "index") || !ide_vcs::is_own_index_write(path)
}

#[cfg(test)]
mod index_event_tests {
    use super::vcs_path_changed;

    #[test]
    fn status_write_is_suppressed_but_external_index_and_refs_refresh() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git").current_dir(dir).args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        };
        git(&["init", "-q"]);
        let file = dir.join("file.txt");
        std::fs::write(&file, "original\n").unwrap();
        git(&["add", "file.txt"]);
        // Same contents, different stat data: status must refresh the index.
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1))
            .unwrap();
        let index = dir.join(".git/index");
        let before = std::fs::read(&index).unwrap();
        let repo = ide_vcs::Repo::discover(dir).unwrap().unwrap();
        repo.status().unwrap();
        assert_ne!(before, std::fs::read(&index).unwrap(), "status must actually write the index");
        assert!(!vcs_path_changed(&index));
        assert!(!vcs_path_changed(&index), "duplicate notifications for the same identity");
        for path in [".git/HEAD", ".git/refs/heads/main", ".git/packed-refs"] {
            assert!(vcs_path_changed(&dir.join(path)));
        }
        std::fs::write(&file, "external staged change\n").unwrap();
        git(&["add", "file.txt"]);
        assert!(vcs_path_changed(&index));
        assert!(vcs_path_changed(&index));
        std::fs::remove_file(&index).unwrap();
        assert!(vcs_path_changed(&index));
    }

    #[test]
    fn status_write_in_a_linked_worktree_is_suppressed() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("main");
        std::fs::create_dir(&main).unwrap();
        let git = |dir: &std::path::Path, args: &[&str]| {
            let output = std::process::Command::new("git")
                .current_dir(dir)
                .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        };
        git(&main, &["init", "-q"]);
        std::fs::write(main.join("file.txt"), "original\n").unwrap();
        git(&main, &["add", "file.txt"]);
        git(&main, &["commit", "-qm", "init"]);
        let linked = tmp.path().join("linked");
        git(&main, &["worktree", "add", "-q", linked.to_str().unwrap()]);
        std::fs::File::options()
            .write(true)
            .open(linked.join("file.txt"))
            .unwrap()
            .set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1))
            .unwrap();
        let index = main.join(".git/worktrees/linked/index");
        let before = std::fs::read(&index).unwrap();
        ide_vcs::Repo::discover(&linked).unwrap().unwrap().status().unwrap();
        assert_ne!(before, std::fs::read(&index).unwrap(), "status must actually write the index");
        assert!(!vcs_path_changed(&index));
        assert!(vcs_path_changed(&main.join(".git/worktrees/linked/HEAD")));
    }
}

#[cfg(all(test, unix))]
mod workspace_edit_tests {
    use super::*;
    use ide_core::{FileEdit, LanguageId, Pos, Range, TextEdit, WorkspaceEdit};

    #[test]
    fn rename_via_symlink_updates_the_open_document_once() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("main.cpp");
        let alias = dir.path().join("alias.cpp");
        std::fs::write(&real, "add();\n").unwrap();
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        let documents = Documents::new(Arc::new(|_: IdeEvent| {}), Box::new(|_, _| LanguageId::new("cpp")));
        let doc = documents.open(&alias).unwrap();
        let changes = |path: PathBuf| FileEdit::Edit {
            path: path.into(),
            version: None,
            edits: vec![TextEdit { range: Range::new(Pos::new(0, 0), Pos::new(0, 3)), new_text: "sum_values".into() }],
        };
        documents
            .apply_workspace_edit(&WorkspaceEdit {
                files: vec![changes(real.clone()), changes(alias)],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(std::fs::read_to_string(real).unwrap(), "sum_values();\n");
        assert_eq!(documents.snapshot(doc.id).unwrap().text, "sum_values();\n");
    }
}

#[cfg(test)]
mod external_git_metadata_tests {
    use crate::{Host, HostConfig};
    use ide_core::{IdeEvent, SharedSink};
    use parking_lot::Mutex;
    use std::path::Path;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .current_dir(dir)
            .args(["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false"])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    /// A commit made in a terminal refreshes the project's VCS state when the project folder
    /// is the repository root, a subfolder of it, or a linked worktree, and for a submodule.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn external_commits_refresh_vcs_wherever_the_git_dir_lives() {
        let temp = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(temp.path()).unwrap();
        let main = base.join("main");
        std::fs::create_dir_all(main.join("sub")).unwrap();
        git(&main, &["init", "-q", "-b", "main"]);
        git(&main, &["commit", "-q", "--allow-empty", "-m", "init"]);
        git(&main, &["worktree", "add", "-q", "-b", "topic", base.join("wt").to_str().unwrap()]);
        let lib = base.join("lib");
        std::fs::create_dir(&lib).unwrap();
        git(&lib, &["init", "-q", "-b", "main"]);
        git(&lib, &["commit", "-q", "--allow-empty", "-m", "init"]);
        let sup = base.join("super");
        std::fs::create_dir(&sup).unwrap();
        git(&sup, &["init", "-q", "-b", "main"]);
        git(&sup, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib.to_str().unwrap(), "lib"]);
        git(&sup, &["commit", "-q", "-m", "submodule"]);
        let seen = Arc::new(Mutex::new(0usize));
        let counted = seen.clone();
        let sink: SharedSink = Arc::new(move |e: IdeEvent| {
            if matches!(e, IdeEvent::VcsChanged { .. }) {
                *counted.lock() += 1;
            }
        });
        let host = Host::new(HostConfig {
            sink_for: Box::new(move |_| sink.clone()),
            local_data_dir: base.join("local"),
            ..HostConfig::for_test(&base)
        });
        let cases = [
            (main.clone(), main.clone()),
            (main.join("sub"), main.join("sub")),
            (base.join("wt"), base.join("wt")),
            (sup.clone(), sup.join("lib")),
        ];
        for (project, repo) in cases {
            host.open_project("main", &project).unwrap();
            std::thread::sleep(Duration::from_millis(1500));
            *seen.lock() = 0;
            std::fs::write(repo.join("a.txt"), repo.to_string_lossy().as_bytes()).unwrap();
            git(&repo, &["add", "a.txt"]);
            git(&repo, &["commit", "-q", "-m", "change"]);
            let deadline = Instant::now() + Duration::from_secs(10);
            while *seen.lock() == 0 && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(*seen.lock() > 0, "no VcsChanged for a commit in {}", repo.display());
            host.close_project("main");
        }
    }

    #[test]
    fn affected_repo_roots_scopes_multi_repo_and_worktree_metadata_changes() {
        let temp = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(temp.path()).unwrap();
        let repo_a = base.join("repo-a");
        let repo_b = base.join("repo-b");
        let wt_a = base.join("wt-a");
        for dir in [&repo_a, &repo_b] {
            std::fs::create_dir_all(dir).unwrap();
            git(dir, &["init", "-q", "-b", "main"]);
            git(dir, &["commit", "-q", "--allow-empty", "-m", "init"]);
        }
        git(&repo_a, &["worktree", "add", "-q", "-b", "topic", wt_a.to_str().unwrap()]);

        let repos: Vec<Arc<ide_vcs::Repo>> = [&repo_a, &repo_b, &wt_a]
            .into_iter()
            .map(|p| Arc::new(ide_vcs::Repo::discover(p).unwrap().unwrap()))
            .collect();
        let [a_git, a_common] = repos[0].metadata_dirs().unwrap();
        let [b_git, _] = repos[1].metadata_dirs().unwrap();
        let [wt_git, _] = repos[2].metadata_dirs().unwrap();

        // A change in repo-b's index attributes only to repo-b.
        assert_eq!(super::affected_repo_roots(&repos, &[b_git.join("index")]), Some(vec![repo_b.clone()]));
        // A change in wt-a's own git_dir attributes only to wt-a, not repo-a.
        assert_eq!(super::affected_repo_roots(&repos, &[wt_git.join("index")]), Some(vec![wt_a.clone()]));
        // A change in repo-a's own HEAD attributes only to repo-a, not wt-a.
        assert_eq!(super::affected_repo_roots(&repos, &[a_git.join("HEAD")]), Some(vec![repo_a.clone()]));
        // A shared ref update in common_dir attributes to both repo-a and wt-a, not repo-b.
        let mut shared = super::affected_repo_roots(&repos, &[a_common.join("refs/heads/main")]).unwrap();
        shared.sort();
        let mut expected = vec![repo_a.clone(), wt_a.clone()];
        expected.sort();
        assert_eq!(shared, expected);
        // An unmatched path falls back to None (project-wide refresh).
        assert_eq!(super::affected_repo_roots(&repos, &[base.join("unrelated/.git/index")]), None);
    }
}

#[cfg(test)]
mod repository_scan_tests {
    use super::{detect_repositories, repository_searched};
    use ide_core::settings::Settings;
    use std::path::Path;

    fn git(dir: &Path, args: &[&str]) {
        let output = std::process::Command::new("git").current_dir(dir).args(args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }

    fn init(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]);
        git(
            dir,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "init",
            ],
        );
    }

    #[test]
    fn folders_marked_excluded_are_not_searched_for_repositories() {
        let tmp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(tmp.path()).unwrap().join("project");
        let (clone, sibling, lib) =
            (root.join("research/clones/x"), root.join("research/notes"), root.join("research/clones/lib"));
        init(&root);
        init(&clone);
        init(&sibling);
        // A submodule the project declares stays a root inside an excluded folder.
        init(&lib);
        git(
            &root,
            &["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib.to_str().unwrap(), "vendored/lib"],
        );
        let submodule = root.join("vendored/lib");
        let mut settings = Settings::default();
        settings.project_structure.excluded = vec!["research/clones/".into(), "vendored".into()];

        let found = detect_repositories(&root, &settings, &tmp.path().join("cache"), true).unwrap().roots();
        assert!(found.contains(&root) && found.contains(&sibling), "{found:?}");
        assert!(found.contains(&submodule), "declared submodule: {found:?}");
        assert!(!found.contains(&clone) && !found.contains(&lib), "repositories in an excluded folder: {found:?}");
        assert!(!repository_searched(&root, &clone, &settings), "the watcher's rescan looks in excluded folders");
        assert!(repository_searched(&root, &sibling, &settings));
    }
}
