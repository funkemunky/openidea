//! Tauri runs a sync command on the main thread, so disk I/O or a large diff there freezes the
//! window (input, painting, every other IPC call).

use ide_host::catalogue::Mode;

/// Retained repository operations that access disk or compute diffs must run off the main thread.
const OFF_MAIN_THREAD: &[&str] = &[
    "project_workspace_members",
    "vcs_diff_hunks",
    "vcs_shelves",
    "vcs_shelf_delete",
    "vcs_shelf_rename",
    "vcs_shelf_patch",
    "vcs_changelists_load",
];

#[test]
fn disk_and_diff_commands_stay_off_the_main_thread() {
    let declarations = openidea_lib::declarations();
    let on_main: Vec<_> = OFF_MAIN_THREAD
        .iter()
        .filter(|name| {
            let declared = declarations.iter().find(|c| c.name == **name);
            declared.unwrap_or_else(|| panic!("no command {name}")).mode == Mode::Sync
        })
        .collect();
    assert!(on_main.is_empty(), "synchronous commands run on the main thread: {on_main:?}");
}
