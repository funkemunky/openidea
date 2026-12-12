//! The installable tools, keyed by the server / adapter `name` used in
//! `languages/*.toml`.

use crate::platform::{Arch, AssetRule, Os, rule};
use serde::Serialize;
use specta::Type;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ToolKind {
    LanguageServer,
    Debugger,
    /// Loaded into another tool's process, e.g. a jdtls agent.
    Plugin,
    Formatter,
    /// A command the IDE itself runs, e.g. the Dev Containers CLI.
    Cli,
}

/// Where release archives come from.
#[derive(Clone, Copy, Debug)]
pub enum ReleaseSource {
    /// One pinned archive, verified against its SHA-256 before extraction.
    Fixed { version: &'static str, url: &'static str, sha256: &'static str },
    /// Latest GitHub release of `owner/repo`; assets plus links in the release notes.
    GitHub { repo: &'static str },
    /// Assets from a specific GitHub release tag.
    GitHubTag { repo: &'static str, tag: &'static str },
    /// `api.releases.hashicorp.com` product.
    HashiCorp { product: &'static str },
    /// Latest Eclipse JDT LS milestone tarball from download.eclipse.org.
    EclipseJdtls,
    /// Latest version of a VS Code extension (`.vsix`) on open-vsx.org.
    OpenVsx { namespace: &'static str, extension: &'static str },
    /// Latest release of a Maven Central artifact (the `.jar` itself).
    MavenCentral { group: &'static str, artifact: &'static str },
}

#[derive(Clone, Copy, Debug)]
pub enum Method {
    /// An app-owned plugin jar, materialized without a network download.
    Bundled { filename: &'static str, version: &'static str, bytes: &'static [u8] },
    /// `rustup component add <component>`.
    Rustup { component: &'static str },
    /// npm / pnpm packages installed into `<tools>/node_modules`; the first is the primary one.
    Npm { packages: &'static [&'static str] },
    /// `go install <module>` with `GOBIN=<tools>/<name>/bin`.
    Go { module: &'static str },
    /// A private virtualenv at `<tools>/<name>/venv` (uv when available).
    PipVenv { package: &'static str },
    /// `python3 -m pip install --user <package>`; detected by importing `module`.
    PipUser { package: &'static str, module: &'static str },
    /// A pure-Python package unpacked into `<tools>/<name>/lib` (`pip install --target`,
    /// universal wheel), put on `PYTHONPATH` of whichever interpreter runs it.
    PipTarget { package: &'static str, module: &'static str },
    /// `gem install` into `<tools>/<name>/gems`, launched through `GEM_HOME` wrappers in `bin/`.
    Gem { gem: &'static str },
    /// `gem install <gem>` into the active Ruby (the project's, installed from a project window),
    /// launched through that Ruby's own executables. For tools that re-launch themselves under
    /// Bundler (ruby-lsp), which breaks in a gem home under a path with spaces
    /// (`~/Library/Application Support`: Bundler `exec`s a lone path string, and Ruby splits it).
    GemActive { gem: &'static str },
    /// `dotnet tool install --tool-path <tools>/<name>/tool <package>`, launched
    /// through `DOTNET_ROOT` wrappers in `bin/`. `prerelease` installs the newest version,
    /// prerelease or not, for packages that publish no stable one; `min_sdk` is the lowest
    /// .NET SDK major that can install the package (0: any).
    DotnetTool { package: &'static str, prerelease: bool, min_sdk: u32 },
    /// Platform archive download into `<tools>/<name>/`.
    Release { source: ReleaseSource, assets: &'static [AssetRule], locate: &'static [&'static str] },
}

impl Method {
    pub fn label(&self) -> &'static str {
        match self {
            Method::Bundled { .. } => "Bundled",
            Method::Rustup { .. } => "rustup",
            Method::Npm { .. } => "npm",
            Method::Go { .. } => "go install",
            Method::Gem { .. } => "gem",
            Method::GemActive { .. } => "gem (project Ruby)",
            Method::DotnetTool { .. } => "dotnet tool",
            Method::PipVenv { .. } => "pip (virtualenv)",
            Method::PipUser { .. } => "pip --user",
            Method::PipTarget { .. } => "pip (private copy)",
            Method::Release { source: ReleaseSource::HashiCorp { .. }, .. } => "HashiCorp release",
            Method::Release { source: ReleaseSource::EclipseJdtls, .. } => "Eclipse download",
            Method::Release { source: ReleaseSource::OpenVsx { .. }, .. } => "Open VSX",
            Method::Release { source: ReleaseSource::MavenCentral { .. }, .. } => "Maven Central",
            Method::Release { source: ReleaseSource::Fixed { .. }, .. } => "Verified download",
            Method::Release { .. } => "GitHub release",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ToolSpec {
    pub name: &'static str,
    pub display: &'static str,
    pub kind: ToolKind,
    /// Executables provided; the first is the one launched by the IDE. A `.jar`
    /// is a plugin bundle loaded by another tool (copied to `bin/` under this name).
    pub commands: &'static [&'static str],
    pub method: Method,
    /// Used when the primary installer is unavailable.
    pub fallback: Option<Method>,
    /// Version query: a command (looked up next to the main binary first) and its args.
    pub version: Option<(&'static str, &'static [&'static str])>,
    pub homepage: &'static str,
    /// Runtimes the tool runs on, found on `PATH`: command and why it is needed.
    pub needs: &'static [(&'static str, &'static str)],
}

impl ToolSpec {
    pub fn asset_rules(&self) -> &'static [AssetRule] {
        match self.method {
            Method::Release { assets, .. } => assets,
            _ => &[],
        }
    }
}

use Arch::{Arm64, X64};
use Os::{Linux, Mac, Windows};
use ToolKind::Cli;

const fn ver(cmd: &'static str) -> Option<(&'static str, &'static [&'static str])> {
    Some((cmd, &["--version"]))
}

pub static TOOLS: &[ToolSpec] = &[ToolSpec {
    name: "gh",
    display: "GitHub CLI",
    kind: Cli,
    commands: &["gh"],
    method: Method::Release {
        source: ReleaseSource::GitHub { repo: "cli/cli" },
        assets: &[
            rule(Mac, Arm64, "gh_*_macOS_arm64.zip"),
            rule(Mac, X64, "gh_*_macOS_amd64.zip"),
            rule(Linux, Arm64, "gh_*_linux_arm64.tar.gz"),
            rule(Linux, X64, "gh_*_linux_amd64.tar.gz"),
            rule(Windows, Arm64, "gh_*_windows_arm64.zip"),
            rule(Windows, X64, "gh_*_windows_amd64.zip"),
        ],
        locate: &["gh"],
    },
    fallback: None,
    version: ver("gh"),
    needs: &[],
    homepage: "https://cli.github.com",
}];

pub const PLUGIN_HOSTS: &[(&str, &str)] = &[];
pub const LANGUAGE_CLIS: &[(&str, &str)] = &[];

pub fn find(name: &str) -> Option<&'static ToolSpec> {
    TOOLS.iter().find(|t| t.name == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_contains_only_github_cli() {
        assert_eq!(TOOLS.iter().map(|tool| tool.name).collect::<Vec<_>>(), ["gh"]);
        assert!(find("gh").is_some());
        assert!(find("jdtls").is_none());
    }
}
