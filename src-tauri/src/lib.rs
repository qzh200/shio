pub mod audio;
pub mod domain;
pub mod paths;
pub mod pipeline;
pub mod providers;
pub mod storage;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}
