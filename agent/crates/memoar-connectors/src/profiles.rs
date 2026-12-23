//! Explicitly enabled local readers. Only canonical bundles leave the machine.
//! Native sources in sources.rs instead send their own format to the archive.
use crate::spec::{SourceSpec, Stability};

const LOCAL_FORMAT: &str = "Local → canonical bundle";
const fn local(
    id: &'static str,
    display_name: &'static str,
    common_paths: &'static [&'static str],
) -> SourceSpec {
    SourceSpec {
        id,
        display_name,
        tier: 3,
        format: LOCAL_FORMAT,
        stability: Stability::ReverseEngineered,
        common_paths,
        linux_paths: &[],
        macos_paths: &[],
        windows_paths: &[],
        environment_override: None,
        environment_roots: &[],
    }
}

pub const GEMINI: SourceSpec = local(
    "gemini-cli",
    "Gemini CLI",
    &[
        ".gemini/tmp/*/chats/session-*.jsonl",
        ".gemini/tmp/*/chats/session-*.json",
    ],
);
pub const GROK: SourceSpec = local(
    "grok-cli",
    "Grok CLI",
    &[".grok/sessions/*/*/chat_history.jsonl"],
);
pub const VIBE: SourceSpec = local(
    "mistral-vibe",
    "Mistral Vibe",
    &[".vibe/logs/session/unified/*/CURRENT"],
);
pub const QWEN: SourceSpec = local(
    "qwen-code",
    "Qwen Code",
    &[
        ".qwen/projects/*/chats/*.jsonl",
        ".qwen/projects/*/chats/archive/*.jsonl",
    ],
);
pub const KIMI: SourceSpec = local(
    "kimi-cli",
    "Kimi CLI",
    &[".kimi/sessions/*/*/context.jsonl"],
);
pub const QODER: SourceSpec = local(
    "qoder",
    "Qoder IDE",
    &[".qoder/projects/*/transcript/*.jsonl"],
);
pub const QODER_CLI: SourceSpec = local("qoder-cli", "Qoder CLI", &[".qoder/projects/*/*.jsonl"]);
pub const CODEBUDDY: SourceSpec = local(
    "codebuddy",
    "CodeBuddy Code",
    &[".codebuddy/projects/*/*.jsonl"],
);

pub const TRAE: SourceSpec = local(
    "trae",
    "TRAE IDE",
    &[
        "Library/Application Support/Trae/User/workspaceStorage/*/state.vscdb",
        ".config/Trae/User/workspaceStorage/*/state.vscdb",
        "AppData/Roaming/Trae/User/workspaceStorage/*/state.vscdb",
    ],
);
pub const KIMI_CODE: SourceSpec = local(
    "kimi-code",
    "Kimi Code",
    &[".kimi-code/sessions/*/*/agents/*/wire.jsonl"],
);
pub const DEEPSEEK: SourceSpec = SourceSpec {
    environment_override: Some("DSH_HOME"),
    environment_roots: &[".dsh"],
    ..local(
        "deepseek-harness",
        "DeepSeek Harness",
        &[
            ".dsh/sessions/*/*/session*.jsonl",
            ".dsh/sessions/*/*/session*.jsonl.zstd",
        ],
    )
};
#[must_use]
pub fn local_profile(id: &str) -> bool {
    crate::source(id).is_some_and(|spec| spec.format == LOCAL_FORMAT)
}

#[must_use]
pub fn wire_source(id: &str) -> &str {
    if local_profile(id) {
        "canonical-bundle"
    } else {
        id
    }
}

fn generation(path: &std::path::Path) -> Option<(u32, bool)> {
    let name = path.file_name()?.to_str()?;
    let compressed = name.ends_with(".zstd");
    let base = name
        .strip_suffix(".zstd")
        .unwrap_or(name)
        .strip_suffix(".jsonl")?;
    let version = if base == "session" {
        0
    } else {
        base.strip_prefix("session.v")?.parse().ok()?
    };
    Some((version, compressed))
}

/// Select a single physical generation per DeepSeek session.
pub(crate) fn latest(files: &mut Vec<std::path::PathBuf>) {
    let mut best = std::collections::BTreeMap::new();
    for path in files.drain(..) {
        if let Some(rank) = generation(&path) {
            let row = best
                .entry(path.parent().map(std::path::Path::to_path_buf))
                .or_insert_with(|| (rank, path.clone()));
            if rank > row.0 {
                *row = (rank, path);
            }
        }
    }
    files.extend(best.into_values().map(|(_, path)| path));
}
