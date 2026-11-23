//! URI aliasing for `go-template-lsp` (`github.com/toba/go-template-lsp`).
//!
//! `go-template-lsp` ignores any document whose URI does not end in one of its
//! built-in `TargetFileExtensions` (`go.html`, `go.tmpl`, `go.txt`, `gohtml`,
//! `gotmpl`, `tmpl`, `tpl`, `html`). Go-templated `.yaml` / `.yml` files (such
//! as Docker stacks) and files manually overridden to `go-template` therefore
//! receive zero diagnostics, hover or navigation unless presented with a
//! `.gotmpl` suffix. Because the server reads open documents from the client's
//! `didOpen` / `didChange` text rather than from disk, aliasing their URI in
//! JSON-RPC messages and stripping the suffix on incoming URIs makes every
//! feature work without creating files on disk or colliding with real `.gotmpl`
//! files.

use ide_core::{FileEdit, Location, WorkspaceEdit};
use lsp_types as lsp;
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::str::FromStr;

pub const SERVER: &str = "go-template-lsp";

const ALIAS_SUFFIX: &str = ".openidea-go-template.gotmpl";

/// Extensions accepted directly by `toba/go-template-lsp`'s `HasFileExtension`
/// (case-sensitive suffix match in upstream).
const ACCEPTED_EXTENSIONS: &[&str] = &["go.html", "go.tmpl", "go.txt", "gohtml", "gotmpl", "tmpl", "tpl", "html"];

/// Whether `uri` needs a `.gotmpl` alias when sent to `go-template-lsp`.
pub fn needs_alias(server: &str, uri: &lsp::Uri) -> bool {
    if server != SERVER {
        return false;
    }
    let s = uri.as_str();
    if !s.starts_with("file://") || s.ends_with(ALIAS_SUFFIX) {
        return false;
    }
    !ACCEPTED_EXTENSIONS.iter().any(|ext| s.ends_with(&format!(".{ext}")))
}

/// URI to send to `server` for `uri`.
pub fn uri_for_server<'a>(server: &str, uri: &'a lsp::Uri) -> Cow<'a, lsp::Uri> {
    if !needs_alias(server, uri) {
        return Cow::Borrowed(uri);
    }
    match lsp::Uri::from_str(&format!("{}{ALIAS_SUFFIX}", uri.as_str())) {
        Ok(aliased) => Cow::Owned(aliased),
        Err(_) => Cow::Borrowed(uri),
    }
}

/// Strips the synthetic alias suffix from a path returned by `go-template-lsp`.
pub fn unalias_path(path: PathBuf) -> PathBuf {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return path };
    let Some(orig) = name.strip_suffix(ALIAS_SUFFIX) else { return path };
    if orig.is_empty() {
        return path;
    }
    path.with_file_name(orig)
}

/// Whether `path` is a synthetic `go-template-lsp` alias path.
pub fn is_aliased_path(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(ALIAS_SUFFIX) && n.len() > ALIAS_SUFFIX.len())
}

/// Unaliases a location returned by `go-template-lsp`.
pub fn unalias_location(mut loc: Location) -> Location {
    if loc.uri.is_none() && is_aliased_path(loc.path.as_ref()) {
        loc.path = unalias_path(loc.path.into_path_buf()).into();
    }
    loc
}

/// Unaliases any file paths in a workspace edit returned by `go-template-lsp`.
pub fn unalias_edit(edit: &mut WorkspaceEdit) {
    for file in &mut edit.files {
        match file {
            FileEdit::Edit { path, .. } | FileEdit::Create { path, .. } | FileEdit::Delete { path, .. } => {
                if is_aliased_path(path.as_ref()) {
                    *path = unalias_path(path.as_ref().to_path_buf()).into();
                }
            }
            FileEdit::Rename { from, to } => {
                if is_aliased_path(from.as_ref()) {
                    *from = unalias_path(from.as_ref().to_path_buf()).into();
                }
                if is_aliased_path(to.as_ref()) {
                    *to = unalias_path(to.as_ref().to_path_buf()).into();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::uri::path_to_uri;

    #[test]
    fn aliases_non_template_extensions_only_for_go_template_lsp() {
        let yaml = path_to_uri(Path::new("/work/docker-stack.yaml"));
        let yml = path_to_uri(Path::new("/work/compose.yml"));
        let gotmpl = path_to_uri(Path::new("/work/docker-stack.yaml.gotmpl"));
        let tmpl = path_to_uri(Path::new("/work/docker-stack.yaml.tmpl"));
        let gohtml = path_to_uri(Path::new("/work/index.gohtml"));

        assert_eq!(
            uri_for_server(SERVER, &yaml).as_str(),
            "file:///work/docker-stack.yaml.openidea-go-template.gotmpl"
        );
        assert_eq!(uri_for_server(SERVER, &yml).as_str(), "file:///work/compose.yml.openidea-go-template.gotmpl");
        assert_eq!(uri_for_server(SERVER, &gotmpl).as_str(), gotmpl.as_str());
        assert_eq!(uri_for_server(SERVER, &tmpl).as_str(), tmpl.as_str());
        assert_eq!(uri_for_server(SERVER, &gohtml).as_str(), gohtml.as_str());

        // Other servers always receive the real URI.
        assert_eq!(uri_for_server("helm-ls", &yaml).as_str(), yaml.as_str());
        assert_eq!(uri_for_server("yaml-language-server", &yaml).as_str(), yaml.as_str());
    }

    #[test]
    fn unaliases_synthetic_suffix_without_touching_real_gotmpl_files() {
        assert_eq!(
            unalias_path(PathBuf::from("/work/docker-stack.yaml.openidea-go-template.gotmpl")),
            PathBuf::from("/work/docker-stack.yaml")
        );
        assert_eq!(
            unalias_path(PathBuf::from("/work/docker-stack.yaml.gotmpl")),
            PathBuf::from("/work/docker-stack.yaml.gotmpl")
        );
    }
}
