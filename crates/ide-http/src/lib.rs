//! Shared HTTP networking, TLS and system proxy support for Git manager integrations.
pub mod client;
#[cfg(target_os = "macos")]
mod pac;
#[cfg(target_os = "macos")]
pub use pac::system_pac_route;
