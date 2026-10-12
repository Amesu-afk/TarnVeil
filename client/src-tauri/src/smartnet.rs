use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tarnveil_smartnet_native::{NativeWorker, MAX_PACKET};
use tauri::{Manager, WebviewWindow};

pub struct NativeState {
    root: PathBuf,
    workers: Mutex<HashMap<String, Arc<NativeWorker>>>,
}
impl NativeState {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            workers: Mutex::new(HashMap::new()),
        }
    }
    pub fn close_all(&self) {
        if let Ok(mut workers) = self.workers.lock() {
            workers.clear();
        }
    }
}

fn trusted(window: &WebviewWindow) -> bool {
    window.label() == "main"
        && window
            .url()
            .is_ok_and(|url| allowed_origin(&url.origin().ascii_serialization()))
}
fn allowed_origin(origin: &str) -> bool {
    origin == "http://tauri.localhost"
        || origin == "tauri://localhost"
        || cfg!(debug_assertions) && origin == "http://127.0.0.1:5173"
}

#[tauri::command]
pub fn smartnet_native_open(
    window: WebviewWindow,
    state: tauri::State<'_, NativeState>,
) -> Result<String, String> {
    if !cfg!(all(windows, target_arch = "x86_64")) || !trusted(&window) {
        return Err("Native backend unavailable".into());
    }
    if !["onnxruntime.dll", "smartnet-v54-psa.onnx"]
        .iter()
        .all(|f| state.root.join(f).is_file())
    {
        return Err("Native assets unavailable".into());
    }
    let mut workers = state
        .workers
        .lock()
        .map_err(|_| "Native backend unavailable")?;
    if workers.len() >= 2 {
        return Err("Native session limit".into());
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    workers.insert(
        token.clone(),
        Arc::new(NativeWorker::spawn(state.root.clone())?),
    );
    Ok(format!("http://smartnet.localhost/session/{token}"))
}

#[tauri::command]
pub fn smartnet_native_close(
    window: WebviewWindow,
    token: String,
    state: tauri::State<'_, NativeState>,
) -> Result<(), String> {
    if !trusted(&window) {
        return Err("Native backend unavailable".into());
    }
    state
        .workers
        .lock()
        .map_err(|_| "Native backend unavailable")?
        .remove(&token);
    Ok(())
}

pub fn protocol(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let origin = request
        .headers()
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let response = |status, body: Vec<u8>| {
        tauri::http::Response::builder()
            .status(status)
            .header("Access-Control-Allow-Origin", &origin)
            .header("Access-Control-Allow-Methods", "POST, OPTIONS")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .header("Access-Control-Max-Age", "3600")
            .header("Content-Type", "application/octet-stream")
            .header("Cache-Control", "no-store")
            .body(body)
            .unwrap()
    };
    if context.webview_label() != "main" || !allowed_origin(&origin) {
        responder.respond(response(403, Vec::new()));
        return;
    }
    if request.method() == tauri::http::Method::OPTIONS {
        responder.respond(response(204, Vec::new()));
        return;
    }
    if request.method() != tauri::http::Method::POST || request.body().len() > MAX_PACKET {
        responder.respond(response(400, Vec::new()));
        return;
    }
    let Some(token) = request
        .uri()
        .path()
        .strip_prefix("/session/")
        .filter(|t| t.len() == 32 && t.bytes().all(|b| b.is_ascii_hexdigit()))
    else {
        responder.respond(response(404, Vec::new()));
        return;
    };
    let state = context.app_handle().state::<NativeState>();
    let worker = state
        .workers
        .lock()
        .ok()
        .and_then(|w| w.get(token).cloned());
    let Some(worker) = worker else {
        responder.respond(response(404, Vec::new()));
        return;
    };
    let packet = request.into_body();
    tauri::async_runtime::spawn_blocking(move || {
        let (status, body) = match worker.request(packet) {
            Ok(body) => (200, body),
            Err(_) => (503, Vec::new()),
        };
        responder.respond(
            tauri::http::Response::builder()
                .status(status)
                .header("Access-Control-Allow-Origin", origin)
                .header("Content-Type", "application/octet-stream")
                .header("Cache-Control", "no-store")
                .body(body)
                .unwrap(),
        );
    });
}
