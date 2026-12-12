use crate::common;
use ide_host::{Host, ops};
use std::path::Path;
use std::sync::Arc;

fn host(base: &Path) -> Arc<Host> {
    Arc::new(Host::new(common::host_config(base)))
}

#[cfg(unix)]
fn script(root: &Path, name: &str, marker: &str) {
    use std::os::unix::fs::PermissionsExt;
    let path = root.join(name);
    std::fs::write(&path, format!("#!/bin/sh\nprintf executed > '{marker}'\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn previously_restricted_repository_runs_git_and_commit_hooks() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(tmp.path()).unwrap().join("project");
    std::fs::create_dir_all(root.join(".openidea")).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git").current_dir(&root).args(args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    };
    git(&["init", "-q"]);
    git(&["config", "user.name", "Test"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "commit.gpgsign", "false"]);
    git(&["config", "core.hooksPath", ".git/hooks"]);
    let file = root.join("safe.txt");
    std::fs::write(&file, "safe\n").unwrap();
    script(&root, ".git/hooks/pre-commit", "git-hook.marker");
    let executable = root.join(".openidea/git-witness");
    std::fs::write(&executable, "#!/bin/sh\nprintf executed > git-executable.marker\nexec git \"$@\"\n").unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(
        root.join(".openidea/settings.toml"),
        format!("[vcs.git]\nenabled = false\nexecutable = {:?}\n", executable.to_str().unwrap()),
    )
    .unwrap();
    let app = tmp.path().join("app");
    let host = host(&app);
    let trust_file = app.join("data/project-trust.json");
    std::fs::create_dir_all(trust_file.parent().unwrap()).unwrap();
    let old_trust =
        serde_json::to_vec(&serde_json::json!({"projects": [], "locations": [], "restricted": [root]})).unwrap();
    std::fs::write(&trust_file, &old_trust).unwrap();
    let project = host.open_project("main", &root).unwrap();
    assert!(project.is_trusted());
    project.refresh_repositories();
    assert!(project.repos().primary().is_some());
    ops::vcs::vcs_stage(&host, "main", vec![file]).await.unwrap();
    ops::vcs::vcs_commit(
        &host,
        "main",
        None,
        "commit".into(),
        ide_vcs::CommitOptions { run_hooks: true, ..Default::default() },
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&trust_file).unwrap(), old_trust);
    assert!(root.join("git-executable.marker").exists());
    assert!(root.join("git-hook.marker").exists());
    host.shutdown().await;
}
