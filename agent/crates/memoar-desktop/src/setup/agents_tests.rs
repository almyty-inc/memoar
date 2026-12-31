use serde_json::json;

use super::*;

fn listed() -> Value {
    json!({
        "agents": [
            {
                "agent": "codex", "name": "Codex CLI", "detected": false,
                "mcp": { "path": "/h/.codex/config.toml", "status": "missing" },
                "skill": { "path": "/h/.agents/skills/memoar-memory", "status": "missing" }
            },
            {
                "agent": "claude-code", "name": "Claude Code", "detected": true,
                "mcp": { "path": "/h/.claude.json", "status": "current" },
                "skill": { "path": "/h/.claude/skills/memoar-memory", "status": "current" }
            },
            {
                "agent": "cursor", "name": "Cursor", "detected": true,
                "mcp": { "path": "/h/.cursor/mcp.json", "status": "different" },
                "skill": null
            },
            {
                "agent": "goose", "name": "Goose", "detected": true,
                "mcp": { "path": "/h/.config/goose/config.yaml", "status": "missing" },
                "skill": null
            }
        ]
    })
}

#[test]
fn each_agent_says_whether_it_is_connected() {
    let rows = rows(&listed());
    let of = |id: &str| rows.iter().find(|row| row.id == id).unwrap().clone();

    assert_eq!(of("claude-code").link, Link::Connected);
    assert_eq!(of("claude-code").words(), "Connected");
    assert_eq!(of("claude-code").config, "/h/.claude.json");
    assert_eq!(of("cursor").link, Link::Outdated);
    assert_eq!(of("goose").words(), "Not connected");
    assert_eq!(of("codex").words(), "Not found on this computer");
}

#[test]
fn agents_on_this_computer_come_first() {
    let ids: Vec<String> = rows(&listed()).into_iter().map(|row| row.id).collect();
    assert_eq!(ids.last().map(String::as_str), Some("codex"));
}

#[test]
fn a_half_installed_agent_needs_an_update() {
    let item = json!({
        "mcp": { "status": "current" },
        "skill": { "status": "missing" }
    });
    assert_eq!(link_of(&item), Link::Outdated);
}

#[test]
fn a_plan_lists_each_file_once_and_says_what_happens_to_it() {
    let value = json!({
        "dryRun": true,
        "agents": [
            {
                "agent": "claude-code", "name": "Claude Code",
                "mcp": { "change": { "path": "/h/.claude.json", "action": "updated" } },
                "skill": { "files": [ { "path": "/h/.claude/skills/memoar-memory/SKILL.md", "action": "created" } ] }
            },
            {
                "agent": "goose", "name": "Goose",
                "mcp": { "change": { "path": "/h/.config/goose/config.yaml", "action": "created" } },
                "skill": { "supported": false },
                "note": "Restart Goose."
            }
        ]
    });

    let plan = plan_of(&value, true);

    assert_eq!(plan.heading(), "Connect Claude Code, Goose");
    assert_eq!(plan.ids, vec!["claude-code", "goose"]);
    assert_eq!(plan.files.len(), 3);
    assert_eq!(
        plan.files[0].action,
        "Changed, the old file is kept as a backup"
    );
    assert_eq!(plan.files[1].action, "Created");
    assert_eq!(plan.notes, vec!["Restart Goose."]);
    assert!(plan.changes_anything());
    assert!(plan.outcome().starts_with("Connected Claude Code, Goose."));
}

#[test]
fn a_plan_that_changes_nothing_says_so() {
    let value = json!({
        "agents": [ {
            "agent": "cursor", "name": "Cursor",
            "mcp": { "change": { "path": "/h/.cursor/mcp.json", "action": "absent" } }
        } ]
    });
    let plan = plan_of(&value, false);
    assert!(!plan.changes_anything());
    assert_eq!(plan.outcome(), "Disconnected Cursor.");
}

#[test]
fn the_cli_gets_the_directories_this_app_was_pointed_at() {
    let lookup = |name: &str| match name {
        "MEMOAR_CONFIG_DIR" => Some(OsString::from("/scratch/config")),
        "MEMOAR_DATA_DIR" => Some(OsString::new()),
        _ => None,
    };
    let built = cli(
        IntegrateArgs {
            agents: Vec::new(),
            dry_run: true,
            uninstall: false,
            mcp_only: false,
            skill_only: false,
            command: None,
        },
        &lookup,
    );
    assert_eq!(built.config_dir, Some("/scratch/config".into()));
    assert_eq!(built.data_dir, None, "an empty variable is no override");
}

#[test]
fn shared_skill_is_not_a_connection_or_an_update() {
    for skill in ["current", "different", "missing"] {
        assert_eq!(
            link_of(&json!({"mcp":{"status":"missing"},"skill":{"status":skill}})),
            Link::NotConnected
        );
    }
}
