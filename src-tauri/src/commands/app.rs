use tauri::AppHandle;

#[tauri::command]
pub fn notify_user(app: AppHandle, title: String, body: String) {
    crate::notifications::notify(&app, &title, &body);
}
