const COMMANDS: &[&str] = &[
    "configure_tab_bar",
    "set_tab_bar_selected",
    "set_tab_bar_visible",
    "set_tab_bar_badge",
    "set_appearance",
    "haptic",
    "request_notification_permission",
    "sync_notifications",
    "set_app_badge",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .ios_path("ios")
        .build();
}
