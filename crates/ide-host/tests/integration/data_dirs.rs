use crate::common;

use ide_host::{Host, HostConfig};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn split_storage_keeps_project_caches_in_local_data() {
    let tmp = tempfile::tempdir().unwrap();
    let base = dunce::canonicalize(tmp.path()).unwrap();
    let data = base.join("roaming");
    let local = base.join("local");
    let root = base.join("project");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("notes.txt"), "hello\n").unwrap();
    let host =
        Host::new(HostConfig { data_dir: data.clone(), local_data_dir: local.clone(), ..common::host_config(&base) });
    let project = host.open_project("main", &root).unwrap();
    assert!(project.cache_dir.starts_with(&local));
    assert!(!data.join("index").exists());
    assert!(!data.join("tools").exists());
    host.shutdown().await;
}
