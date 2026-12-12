//! Interactive GitHub authentication.
use super::Channel;
use crate::Host;
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AgentLoginEvent {
    Output { data: String },
    Exited { code: Option<i32> },
}

struct LoginLaunch {
    program: std::path::PathBuf,
    args: Vec<String>,
    env: std::collections::BTreeMap<String, String>,
}
use ide_command::command;
use ide_core::IdeResult;

fn spawn_login_pty(
    host: &Host,
    window: &str,
    cwd: std::path::PathBuf,
    launch: LoginLaunch,
    cols: u16,
    rows: u16,
    on_event: Channel<AgentLoginEvent>,
) -> IdeResult<ide_terminal::TerminalInfo> {
    crate::ops::term::apply_output_rate(host, window);
    let cwd = if cwd.is_dir() { cwd } else { dirs::home_dir().unwrap_or_else(std::env::temp_dir) };
    let options = ide_terminal::TerminalOptions {
        cwd: cwd.into(),
        shell: Some(launch.program.to_string_lossy().into_owned()),
        args: launch.args,
        env: launch.env,
        cols: if cols == 0 { 80 } else { cols },
        rows: if rows == 0 { 20 } else { rows },
        shell_integration: false,
    };
    let exit_channel = on_event.clone();
    host.terminals.spawn_program(
        options,
        (format!("agent-login:{window}"), host.owner_window(window).to_owned()),
        host.window_sink(window),
        Box::new(move |data| {
            let _ = on_event.send(AgentLoginEvent::Output { data });
        }),
        Some(std::sync::Arc::new(move |code| {
            let _ = exit_channel.send(AgentLoginEvent::Exited { code });
        })),
    )
}

#[command(trust = outside_restricted)]
pub async fn agent_gh_login_spawn(
    host: &Host,
    window: &str,
    cols: u16,
    rows: u16,
    on_event: Channel<AgentLoginEvent>,
) -> IdeResult<ide_terminal::TerminalInfo> {
    let cwd = host
        .project(window)
        .map(|p| p.root.clone())
        .unwrap_or_else(|_| dirs::home_dir().unwrap_or_else(std::env::temp_dir));
    let program = ide_core::tool_path::find_gh_executable()
        .ok_or_else(|| ide_core::IdeError::unavailable("GitHub CLI (`gh`) is not installed"))?;
    let mut launch = LoginLaunch {
        program,
        args: vec!["auth".into(), "login".into(), "--hostname".into(), "github.com".into()],
        env: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]
            .into_iter()
            .map(|key| (key.to_owned(), String::new()))
            .collect(),
    };
    launch.env.insert("GLAMOUR_STYLE".into(), "notty".into());
    spawn_login_pty(host, window, cwd, launch, cols, rows, on_event)
}

ide_command::domain!(agent: agent_gh_login_spawn);
