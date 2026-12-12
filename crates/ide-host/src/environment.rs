//! Runs user-requested Git worktree setup commands.
use ide_core::CancellationToken;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub(crate) fn run_command(
    mut command: Command,
    root: &Path,
    cancel: &CancellationToken,
    timeout: Option<Duration>,
    mut on_line: impl FnMut(String),
) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("cancelled".into());
    }
    let program = command.get_program().to_string_lossy().into_owned();
    command
        .current_dir(root)
        .envs(ide_core::process::shell_env())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = ide_core::process::prepare(ide_core::process::own_group(&mut command))
        .spawn()
        .map_err(|e| format!("cannot start {program}: {e}"))?;
    let started = Instant::now();
    let (tx, rx) = std::sync::mpsc::sync_channel::<String>(64);
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [
        child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
        child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
    ];
    for pipe in pipes.into_iter().flatten() {
        let tx = tx.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).split(b'\n').map_while(Result::ok) {
                let line = ide_core::output_encoding::decode_tool_output(&line).trim_end_matches('\r').to_owned();
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
    }
    drop(tx);
    let status = loop {
        if cancel.is_cancelled() {
            ide_core::process::kill_tree(&mut child);
            return Err("cancelled".into());
        }
        if timeout.is_some_and(|duration| started.elapsed() >= duration) {
            ide_core::process::kill_tree(&mut child);
            return Err("timed out".into());
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => on_line(line),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => std::thread::sleep(Duration::from_millis(50)),
        }
        // A process it started in the background may keep the pipes open: the command is done.
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            // Read what it wrote until the pipes close, for at most a second: a busy machine may
            // deliver its last lines (often the error) well after the exit.
            let deadline = Instant::now() + Duration::from_secs(1);
            while let Ok(line) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                on_line(line);
            }
            break status;
        }
    };
    match status.code() {
        Some(0) => Ok(()),
        Some(code) => Err(format!("exited with code {code}")),
        None => Err("terminated by a signal".into()),
    }
}
