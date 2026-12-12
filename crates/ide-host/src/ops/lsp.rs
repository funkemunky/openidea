use super::blocking;
use crate::Host;
use ide_command::command;
use ide_core::{IdeResult, WorkspaceEdit};
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VirtualDocument {
    pub uri: String,
    pub text: String,
    pub language_id: ide_core::LanguageId,
    pub title: String,
    pub description: Option<String>,
    pub decompiled: bool,
    pub encoding: String,
    pub has_bom: bool,
    pub can_reload_encoding: bool,
}

#[command(trust = always)]
pub async fn lsp_virtual_document(host: &Host, window: &str, uri: String) -> IdeResult<VirtualDocument> {
    crate::ops::vcs::revision_virtual_document(host, window, &uri, None).await
}

#[command(trust = always)]
pub async fn apply_workspace_edit(host: &Host, window: &str, edit: WorkspaceEdit) -> IdeResult<()> {
    let project = host.project(window)?;
    blocking(move || project.documents.apply_workspace_edit(&edit)).await
}

#[command(trust = always)]
pub async fn prepare_workspace_edit(host: &Host, window: &str, mut edit: WorkspaceEdit) -> IdeResult<WorkspaceEdit> {
    let project = host.project(window)?;
    blocking(move || {
        project.documents.prepare_workspace_edit(&mut edit)?;
        Ok(edit)
    })
    .await
}

#[command(trust = always)]
pub async fn undo_workspace_edit(host: &Host, window: &str, id: u32) -> IdeResult<()> {
    let project = host.project(window)?;
    blocking(move || project.documents.undo_workspace_edit(id)).await
}

#[command(trust = always)]
pub async fn redo_workspace_edit(host: &Host, window: &str, id: u32) -> IdeResult<()> {
    let project = host.project(window)?;
    blocking(move || project.documents.redo_workspace_edit(id)).await
}

ide_command::domain!(lsp: apply_workspace_edit, lsp_virtual_document, prepare_workspace_edit, redo_workspace_edit, undo_workspace_edit);
