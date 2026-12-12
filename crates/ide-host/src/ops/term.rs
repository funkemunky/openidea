//! PTY lifecycle for interactive GitHub authentication.
use crate::Host;
use ide_command::command;
use ide_core::{IdeResult, IpcBytes, TerminalId};
mod images;

const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

#[command(trust = always)]
pub async fn term_store_image(host: &Host, id: TerminalId, data: IpcBytes, mime: String) -> IdeResult<String> {
    if data.len() > MAX_IMAGE_BYTES {
        return Err(ide_core::IdeError::invalid("image is too large to paste (limit 20 MB)"));
    }
    if !host.terminals.contains(id) {
        return Err(ide_core::IdeError::invalid("terminal session not found"));
    }
    let data_dir = host.data_dir.clone();
    host.blocking(move || images::store(&data_dir, &data, &mime)).await
}

pub(crate) fn apply_output_rate(host: &Host, window: &str) {
    let terminal = match host.project(window) {
        Ok(project) => project.settings.effective().terminal,
        Err(_) => host.global_settings.effective().terminal,
    };
    ide_core::output_rate::set_max_fps(&terminal.max_fps);
}

#[command(trust = always)]
pub fn term_write(host: &Host, id: TerminalId, data: String) -> IdeResult<()> {
    host.terminals.write(id, &data)
}

#[command(trust = always)]
pub fn term_resize(host: &Host, id: TerminalId, cols: u16, rows: u16) -> IdeResult<()> {
    host.terminals.resize(id, cols, rows)
}

#[command(trust = always)]
pub fn term_kill(host: &Host, id: TerminalId) -> IdeResult<()> {
    host.terminals.kill(id)
}

ide_command::domain!(term: term_store_image, term_write, term_resize, term_kill);
