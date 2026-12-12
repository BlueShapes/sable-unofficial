//! Desktop shell state Electron used to own: the tray icon, tray unreads and
//! closing the window into the tray. macOS has no tray, so closing hides the
//! app in the dock there instead, matching the old behaviour.

use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, Manager, State,
    image::Image,
    ipc::Channel,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
};

use tokio::io::{AsyncReadExt, AsyncWriteExt};

const TRAY_ICON: &[u8] = include_bytes!("../icons/icon.png");
const SHOW_ID: &str = "tray-show";
const QUIT_ID: &str = "tray-quit";

/// The tray only exists where the OS has one. macOS gets its badge from the
/// window instead and has no tray to hide into.
#[cfg(any(target_os = "windows", target_os = "linux"))]
const TRAY_AVAILABLE: bool = true;
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
const TRAY_AVAILABLE: bool = false;

struct Inner {
    tray: Option<TrayIcon<tauri::Wry>>,
    unread: bool,
    close_to_tray: bool,
    show_tray: bool,
    base: Image<'static>,
}

pub(crate) struct TrayState(Mutex<Inner>);

pub(crate) struct AuthLoopback(Mutex<Option<tauri::async_runtime::JoinHandle<()>>>);

impl TrayState {
    fn get(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn image_with_dot(base: &Image<'_>) -> Image<'static> {
    let (width, height) = (base.width(), base.height());
    let mut rgba = base.rgba().to_vec();
    // The Electron tray stamped the same dot in BGRA bitmap terms; the red is
    // [224, 45, 45] here and the dot sits in the lower right corner.
    let radius = (width.min(height) as f64 * 0.2).max(1.0);
    let cx = width as f64 - radius - width as f64 * 0.04;
    let cy = height as f64 - radius - height as f64 * 0.04;
    for y in 0..height as usize {
        for x in 0..width as usize {
            let dx = x as f64 + 0.5 - cx;
            let dy = y as f64 + 0.5 - cy;
            if dx * dx + dy * dy <= radius * radius {
                let index = (y * width as usize + x) * 4;
                if index + 3 < rgba.len() {
                    rgba[index] = 224;
                    rgba[index + 1] = 45;
                    rgba[index + 2] = 45;
                    rgba[index + 3] = 255;
                }
            }
        }
    }
    Image::new_owned(rgba, width, height)
}

fn current_image(inner: &Inner) -> Image<'static> {
    if inner.unread {
        image_with_dot(&inner.base)
    } else {
        inner.base.clone()
    }
}

pub(crate) fn init(app: &mut tauri::App<tauri::Wry>) -> Result<(), Box<dyn std::error::Error>> {
    let decoded = image::load_from_memory(TRAY_ICON)?;
    let (width, height) = (decoded.width(), decoded.height());
    let base = Image::new_owned(decoded.to_rgba8().into_raw(), width, height);
    app.manage(TrayState(Mutex::new(Inner {
        tray: None,
        unread: false,
        close_to_tray: false,
        show_tray: true,
        base,
    })));
    app.manage(AuthLoopback(Mutex::new(None)));
    if TRAY_AVAILABLE {
        let show = MenuItem::with_id(app, SHOW_ID, "Show Sable", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, QUIT_ID, "Quit Sable", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&show, &quit])?;
        let (base, unread) = {
            let state = app.state::<TrayState>();
            let inner = state.get();
            (inner.base.clone(), inner.unread)
        };
        let icon = TrayIconBuilder::new()
            .icon(if unread {
                image_with_dot(&base)
            } else {
                base
            })
            .tooltip("Sable")
            .menu(&menu)
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main_window(tray.app_handle());
                }
            })
            .build(app)?;
        icon.set_visible(true)?;
        app.state::<TrayState>().get().tray = Some(icon);
    }
    Ok(())
}

pub(crate) fn show_main_window(app: &AppHandle<tauri::Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub(crate) fn on_tray_menu(app: &AppHandle<tauri::Wry>, id: &str) {
    match id {
        SHOW_ID => show_main_window(app),
        QUIT_ID => app.exit(0),
        _ => {}
    }
}

pub(crate) fn should_hide_to_tray(app: &AppHandle<tauri::Wry>) -> bool {
    if !TRAY_AVAILABLE {
        return false;
    }
    app.try_state::<TrayState>()
        .is_some_and(|state| {
            let inner = state.get();
            inner.close_to_tray && inner.show_tray
        })
}

/// Minimising into the tray has no Tauri event behind it, so only closing
/// hides the window; the setting is accepted and ignored here.
#[tauri::command]
pub(crate) fn apply_window_settings(
    app: AppHandle<tauri::Wry>,
    close_to_tray: bool,
    show_system_tray_icon: bool,
) -> Result<(), String> {
    let Some(state) = app.try_state::<TrayState>() else {
        return Ok(());
    };
    let mut inner = state.get();
    inner.close_to_tray = close_to_tray;
    inner.show_tray = show_system_tray_icon;
    if let Some(tray) = &inner.tray {
        tray.set_visible(show_system_tray_icon)
            .map_err(|error| error.to_string())?;
    }
    if !show_system_tray_icon {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn set_tray_unread(app: AppHandle<tauri::Wry>, unread: bool) -> Result<(), String> {
    let Some(state) = app.try_state::<TrayState>() else {
        return Ok(());
    };
    let mut inner = state.get();
    if inner.unread == unread {
        return Ok(());
    }
    inner.unread = unread;
    if let Some(tray) = &inner.tray {
        tray.set_icon(Some(current_image(&inner)))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn set_badge_count(app: AppHandle<tauri::Wry>, count: i64) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        let badge = if count > 0 { Some(count) } else { None };
        window.set_badge_count(badge).map_err(|error| error.to_string())?;
    }
    set_tray_unread(app, count > 0)
}

#[tauri::command]
pub(crate) async fn start_auth_loopback(
    app: AppHandle<tauri::Wry>,
    state: State<'_, AuthLoopback>,
) -> Result<String, String> {
    stop_auth_loopback(&state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let handle = tauri::async_runtime::spawn(async move {
        loop {
            let (mut socket, _) = match listener.accept().await {
                Ok(accepted) => accepted,
                Err(_) => return,
            };
            let mut buffer = vec![0_u8; 8192];
            let read = socket.read(&mut buffer).await.unwrap_or(0);
            let request = String::from_utf8_lossy(&buffer[..read]);
            let path = request
                .split_whitespace()
                .nth(1)
                .unwrap_or_default()
                .to_owned();
            let valid = request.starts_with("GET ") && path.starts_with("/callback");
            let (status, body) = if valid {
                (
                    "200 OK",
                    "You can close this tab and return to Sable.",
                )
            } else {
                ("404 Not Found", "")
            };
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(response.as_bytes()).await;
            let _ = socket.shutdown().await;
            if valid {
                let _ = app.emit(
                    "auth-loopback-callback",
                    format!("http://127.0.0.1:{port}{path}"),
                );
                return;
            }
        }
    });
    *state
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(handle);
    Ok(format!("http://127.0.0.1:{port}/callback"))
}

#[tauri::command]
pub(crate) async fn close_auth_loopback(state: State<'_, AuthLoopback>) -> Result<(), String> {
    stop_auth_loopback(&state);
    Ok(())
}

#[tauri::command]
pub(crate) async fn screen_audio_apps() -> Result<Vec<String>, String> {
    let root_pid = std::process::id();
    tauri::async_runtime::spawn_blocking(move || {
        sable_loopback::audiofox::list_apps(root_pid)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn screen_audio_start(
    channel: Channel<Vec<u8>>,
    include: Vec<String>,
) -> Result<(), String> {
    let root_pid = std::process::id();
    tauri::async_runtime::spawn_blocking(move || {
        sable_loopback::audiofox::start(
            include,
            root_pid,
            Box::new(move |bytes| channel.send(bytes.to_vec()).is_ok()),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn screen_audio_stop() {
    sable_loopback::audiofox::stop();
}

fn stop_auth_loopback(state: &AuthLoopback) {
    let handle = state
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    if let Some(handle) = handle {
        handle.abort();
    }
}
