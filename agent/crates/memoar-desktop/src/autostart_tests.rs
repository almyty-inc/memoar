use super::*;

#[test]
fn a_bundled_app_is_opened_as_an_app_on_macos() {
    let command = launch_command(Path::new("/Applications/Memoar.app/Contents/MacOS/memoar"));
    if cfg!(target_os = "macos") {
        assert_eq!(
            command,
            [
                "/usr/bin/open",
                "-g",
                "-a",
                "/Applications/Memoar.app",
                "--args",
                "--background"
            ]
        );
    } else {
        assert_eq!(command, ["/Applications/Memoar.app/Contents/MacOS/memoar"]);
    }
    let unbundled = launch_command(Path::new("/opt/memoar/memoar-desktop"));
    if cfg!(target_os = "macos") {
        assert_eq!(unbundled, ["/opt/memoar/memoar-desktop", "--background"]);
    } else {
        assert_eq!(unbundled, ["/opt/memoar/memoar-desktop"]);
    }
}

#[test]
fn the_launch_agent_runs_the_command_once_at_login() {
    let plist = launch_agent(&[
        "/usr/bin/open".to_owned(),
        "-a".to_owned(),
        "/A & B.app".to_owned(),
    ]);

    assert!(plist.contains("<string>dev.memoar.desktop</string>"));
    assert!(plist.contains("<string>/usr/bin/open</string>\n    <string>-a</string>"));
    assert!(plist.contains("<string>/A &amp; B.app</string>"), "{plist}");
    assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
    assert!(!plist.contains("KeepAlive"), "quitting must stay quit");
}

#[test]
fn the_desktop_entry_quotes_the_program() {
    let entry = desktop_entry(&["/home/a b/$bin/memoar".to_owned()]);

    assert!(entry.starts_with("[Desktop Entry]\nType=Application\n"));
    assert!(
        entry.contains("Exec=\"/home/a b/\\$bin/memoar\"\n"),
        "{entry}"
    );
    assert!(entry.contains("X-GNOME-Autostart-enabled=true"));
}
