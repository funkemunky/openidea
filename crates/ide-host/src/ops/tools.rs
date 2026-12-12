//! Optional GitHub CLI installer.
use super::{Channel, blocking, blocking_value};
use crate::Host;
use ide_command::command;
use ide_core::{IdeError, IdeResult, RequestId};
use ide_tools::{InstallEvent, ToolInfo, Tools};

fn tools(host: &Host) -> Tools {
    let mut found = std::collections::BTreeMap::new();
    if let Some(gh) = ide_core::tool_path::find_gh_outside_search_path() {
        found.insert("gh".to_owned(), gh);
    }
    Tools::new(&host.local_data_dir)
        .with_downloads(host.global_settings.effective().tool_downloads)
        .with_found_paths(found)
}

#[command(trust = always)]
pub async fn tools_list(host: &Host, window: &str) -> IdeResult<Vec<ToolInfo>> {
    let _ = window;
    let tools = tools(host);
    blocking_value(move || tools.list(&[]).into_iter().filter(|tool| tool.name == "gh").collect()).await
}

#[command(trust = always)]
pub async fn tools_install(
    host: &Host,
    window: &str,
    name: String,
    request: RequestId,
    on_event: Channel<InstallEvent>,
) -> IdeResult<ToolInfo> {
    if name != "gh" {
        return Err(IdeError::invalid("Only GitHub CLI installation is supported"));
    }
    let _ = window;
    let tools = tools(host);
    let cancel = host.begin_request(request);
    let result = blocking(move || {
        tools.install(&name, &[], &cancel, &|event| {
            let _ = on_event.send(event);
        })
    })
    .await;
    host.end_request(request);
    result
}

ide_command::domain!(tools: tools_list, tools_install);
