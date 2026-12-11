//! Create / rename / delete / copy.

use ide_core::error::ErrorKind;
use ide_core::{IdeError, IdeResult};
use std::fs;
use std::path::Path;

fn already_exists(path: &Path) -> IdeError {
    IdeError::new(ErrorKind::AlreadyExists, format!("{} already exists", path.display()))
}

fn not_found(path: &Path) -> IdeError {
    IdeError::not_found(format!("{} does not exist", path.display()))
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn validate_destination(path: &Path) -> IdeResult<()> {
    #[cfg(windows)]
    {
        use std::path::Component;

        if matches!(path.components().next(), Some(Component::Prefix(prefix)) if prefix.kind().is_verbatim()) {
            return Ok(());
        }
        // Win32 can silently strip trailing periods and spaces when resolving a path.
        for component in path.components() {
            if let Component::Normal(name) = component
                && matches!(name.as_encoded_bytes().last(), Some(b'.' | b' '))
            {
                return Err(IdeError::invalid(format!(
                    "Windows file and folder names cannot end with a period or space ({:?})",
                    name,
                )));
            }
        }
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

fn ensure_parent(path: &Path) -> IdeResult<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

pub(crate) fn create_file(path: &Path) -> IdeResult<()> {
    create_file_bytes(path, &[])
}

pub(crate) fn create_file_bytes(path: &Path, data: &[u8]) -> IdeResult<()> {
    use std::io::Write;
    validate_destination(path)?;
    if exists(path) {
        return Err(already_exists(path));
    }
    ensure_parent(path)?;
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(data)?;
    Ok(())
}

/// IDEA's "Toggle Read-only Attribute": read-only clears every write bit,
/// writable adds the owner's.
pub(crate) fn set_writable(path: &Path, writable: bool) -> IdeResult<()> {
    let meta = fs::metadata(path).map_err(|_| not_found(path))?;
    let mut perms = meta.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = perms.mode();
        perms.set_mode(if writable { mode | 0o200 } else { mode & !0o222 });
    }
    #[cfg(not(unix))]
    perms.set_readonly(!writable);
    fs::set_permissions(path, perms)?;
    Ok(())
}

pub(crate) fn create_dir(path: &Path) -> IdeResult<()> {
    validate_destination(path)?;
    if exists(path) {
        return Err(already_exists(path));
    }
    fs::create_dir_all(path)?;
    Ok(())
}

#[cfg(unix)]
fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
        (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

/// Unlike [`same_file`], follows links: a link and its target are the same file.
pub(crate) fn reach_same_file(a: &Path, b: &Path) -> IdeResult<bool> {
    Ok(same_file(&fs::canonicalize(a)?, &fs::canonicalize(b)?))
}

pub(crate) fn validate_rename(from: &Path, to: &Path) -> IdeResult<()> {
    if !exists(from) {
        return Err(not_found(from));
    }
    if from == to {
        return Ok(());
    }
    validate_destination(to)?;
    // A case-only rename on a case-insensitive file system sees `to` as existing.
    if exists(to) && !same_file(from, to) {
        return Err(already_exists(to));
    }
    Ok(())
}

pub(crate) fn rename(from: &Path, to: &Path) -> IdeResult<()> {
    validate_rename(from, to)?;
    if from == to {
        return Ok(());
    }
    ensure_parent(to)?;
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            copy_recursive(from, to)?;
            remove_permanently(from)
        }
        Err(e) => Err(e.into()),
    }
}

pub(crate) fn remove_permanently(path: &Path) -> IdeResult<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub(crate) fn delete(path: &Path, use_trash: bool) -> IdeResult<()> {
    if !exists(path) {
        return Err(not_found(path));
    }
    if use_trash {
        #[cfg(target_os = "linux")]
        if ide_core::platform::is_flatpak() {
            match trash_via_portal(path) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    tracing::warn!("cannot move {} to trash via portal ({e}); deleting permanently", path.display())
                }
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = ();
        #[cfg(target_os = "linux")]
        let skip_local_trash = ide_core::platform::is_flatpak();
        #[cfg(not(target_os = "linux"))]
        let skip_local_trash = false;
        if !skip_local_trash {
            #[allow(unused_mut)]
            let mut ctx = trash::TrashContext::default();
            #[cfg(target_os = "macos")]
            {
                use trash::macos::{DeleteMethod, TrashContextExtMacos};
                // No Finder scripting: no permission prompt, no sound.
                ctx.set_delete_method(DeleteMethod::NsFileManager);
            }
            match ctx.delete(path) {
                Ok(()) => return Ok(()),
                Err(e) => tracing::warn!("cannot move {} to trash ({e}); deleting permanently", path.display()),
            }
        }
    }
    remove_permanently(path)
}

#[cfg(target_os = "linux")]
fn block_on_portal<F, T>(future: F) -> T
where
    F: std::future::Future<Output = T> + Send,
    T: Send,
{
    static RT: std::sync::LazyLock<tokio::runtime::Runtime> = std::sync::LazyLock::new(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("openidea-vfs-portal")
            .enable_all()
            .build()
            .expect("vfs portal tokio runtime")
    });
    if tokio::runtime::Handle::try_current().is_ok() {
        std::thread::scope(|s| s.spawn(|| RT.block_on(future)).join().expect("vfs portal thread"))
    } else {
        RT.block_on(future)
    }
}

#[cfg(target_os = "linux")]
fn open_for_trash(path: &Path) -> std::io::Result<std::os::fd::OwnedFd> {
    use rustix::fs::{Mode, OFlags, open};
    let meta = fs::symlink_metadata(path)?;
    let path_flags = OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    if meta.file_type().is_file() {
        open(path, OFlags::RDWR | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty())
            .or_else(|_| open(path, path_flags, Mode::empty()))
            .map_err(std::io::Error::from)
    } else {
        open(path, path_flags, Mode::empty()).map_err(std::io::Error::from)
    }
}

#[cfg(target_os = "linux")]
fn trash_via_portal(path: &Path) -> Result<(), String> {
    let fd = open_for_trash(path).map_err(|e| e.to_string())?;
    block_on_portal(async move { ashpd::desktop::trash::trash_file(&fd).await }).map_err(|e| e.to_string())
}

pub(crate) fn copy(from: &Path, to: &Path) -> IdeResult<()> {
    let meta = fs::symlink_metadata(from).map_err(|_| not_found(from))?;
    validate_destination(to)?;
    if exists(to) {
        return Err(already_exists(to));
    }
    if meta.is_dir() {
        let src = fs::canonicalize(from)?;
        let dst_parent = to.parent().map(|p| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()));
        if dst_parent.is_some_and(|p| p.starts_with(&src)) {
            return Err(IdeError::invalid(format!("cannot copy {} into itself", from.display())));
        }
    }
    ensure_parent(to)?;
    copy_recursive(from, to)
}

fn copy_recursive(from: &Path, to: &Path) -> IdeResult<()> {
    let meta = fs::symlink_metadata(from)?;
    let ft = meta.file_type();
    if ft.is_symlink() {
        copy_symlink(from, to)
    } else if ft.is_dir() {
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &to.join(entry.file_name()))?;
        }
        fs::set_permissions(to, meta.permissions())?;
        Ok(())
    } else {
        fs::copy(from, to)?;
        Ok(())
    }
}

#[cfg(unix)]
fn copy_symlink(from: &Path, to: &Path) -> IdeResult<()> {
    let target = fs::read_link(from)?;
    std::os::unix::fs::symlink(target, to)?;
    Ok(())
}

#[cfg(not(unix))]
fn copy_symlink(from: &Path, to: &Path) -> IdeResult<()> {
    if fs::metadata(from)?.is_dir() {
        copy_recursive(&fs::canonicalize(from)?, to)
    } else {
        fs::copy(from, to)?;
        Ok(())
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::open_for_trash;
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn opens_regular_readonly_dir_and_symlink_for_trash_portal() {
        let dir = tempfile::tempdir().unwrap();

        let regular = dir.path().join("regular.txt");
        fs::write(&regular, "hello").unwrap();
        assert!(open_for_trash(&regular).is_ok());

        let readonly = dir.path().join("readonly.txt");
        fs::write(&readonly, "locked").unwrap();
        fs::set_permissions(&readonly, fs::Permissions::from_mode(0o444)).unwrap();
        assert!(open_for_trash(&readonly).is_ok());
        fs::set_permissions(&readonly, fs::Permissions::from_mode(0o644)).unwrap();

        let folder = dir.path().join("folder");
        fs::create_dir(&folder).unwrap();
        assert!(open_for_trash(&folder).is_ok());

        let link = dir.path().join("link");
        symlink(&regular, &link).unwrap();
        assert!(open_for_trash(&link).is_ok());
    }
}
