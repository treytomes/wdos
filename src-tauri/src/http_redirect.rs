//! Opt-in non-following client. The ordinary shared HTTP client is unchanged.
use super::HttpError;

pub(crate) struct NoRedirectClient(pub(crate) reqwest::Client);

impl NoRedirectClient {
    pub(crate) fn new() -> Result<Self, reqwest::Error> {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map(Self)
    }
}

pub(crate) fn check_status(
    status: reqwest::StatusCode,
    reject_redirects: bool,
) -> Result<(), HttpError> {
    if reject_redirects && matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
        // No URL or Location is reflected into the failure.
        Err(HttpError::refused("HTTP redirect refused".to_string()))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{http_request_with, http_stream_with, HttpRequest, Streams};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};
    use tauri::ipc::{Channel, InvokeResponseBody};

    struct Fixture {
        base: String,
        targets: Arc<AtomicUsize>,
        sources: Arc<AtomicUsize>,
        stop: Arc<AtomicBool>,
        worker: Option<thread::JoinHandle<()>>,
    }

    impl Fixture {
        fn new() -> Self {
            Self::with_target(None)
        }

        fn with_target(target: Option<String>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let targets = Arc::new(AtomicUsize::new(0));
            let sources = Arc::new(AtomicUsize::new(0));
            let stop = Arc::new(AtomicBool::new(false));
            let (t, s, done, origin) =
                (targets.clone(), sources.clone(), stop.clone(), target.unwrap_or_else(|| base.clone()));
            let worker = thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(30);
                while !done.load(Ordering::SeqCst) && Instant::now() < deadline {
                    let (mut socket, _) = match listener.accept() {
                        Ok(pair) => pair,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(2));
                            continue;
                        }
                        Err(e) => panic!("fixture accept: {e}"),
                    };
                    // Windows may inherit the listener’s nonblocking mode. Bound blocking reads below.
                    socket.set_nonblocking(false).unwrap();
                    socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                    let mut bytes = Vec::new();
                    while !bytes.windows(4).any(|w| w == b"\r\n\r\n") {
                        let mut part = [0; 1024];
                        let n = socket.read(&mut part).unwrap();
                        assert!(n > 0 && bytes.len() + n <= 8192, "bounded HTTP head");
                        bytes.extend_from_slice(&part[..n]);
                    }
                    let request = String::from_utf8_lossy(&bytes);
                    let path = request.split_whitespace().nth(1).unwrap();
                    let response = if path.starts_with("/redirect/") {
                        s.fetch_add(1, Ordering::SeqCst);
                        let code = path.split('/').nth(2).unwrap().split('?').next().unwrap();
                        format!("HTTP/1.1 {code} Redirect\r\nLocation: {origin}/target\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    } else {
                        t.fetch_add(1, Ordering::SeqCst);
                        "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string()
                    };
                    socket.write_all(response.as_bytes()).unwrap();
                }
            });
            Self { base, targets, sources, stop, worker: Some(worker) }
        }

        fn request(&self, code: u16) -> HttpRequest {
            serde_json::from_value(serde_json::json!({
                "url": format!("{}/redirect/{}?api_key=dummy-key", self.base, code),
                "timeout_ms": 2000, "idle_ms": 2000
            })).unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            self.worker.take().unwrap().join().unwrap();
        }
    }

    #[tokio::test]
    async fn opt_in_request_refuses_all_redirect_statuses_without_contacting_target() {
        let fixture = Fixture::new();
        let client = NoRedirectClient::new().unwrap();
        for code in [301, 302, 303, 307, 308] {
            let error = http_request_with(&client.0, fixture.request(code), true).await.err().unwrap();
            assert!(!error.timed_out);
            assert_eq!(error.message, "HTTP redirect refused");
        }
        assert_eq!(fixture.sources.load(Ordering::SeqCst), 5);
        assert_eq!(fixture.targets.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn ordinary_request_still_follows_and_opt_in_accepts_direct_success() {
        let fixture = Fixture::new();
        let ordinary = reqwest::Client::new();
        let response = http_request_with(&ordinary, fixture.request(302), false).await.ok().unwrap();
        assert_eq!(response.status, 200);
        assert_eq!(response.body, "ok");
        let client = NoRedirectClient::new().unwrap();
        let direct: HttpRequest = serde_json::from_value(serde_json::json!({
            "url": format!("{}/target", fixture.base), "timeout_ms": 2000
        })).unwrap();
        assert_eq!(http_request_with(&client.0, direct, true).await.ok().unwrap().body, "ok");
        assert_eq!(fixture.targets.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn opt_in_stream_emits_only_failure_and_releases_cancel_registration() {
        let fixture = Fixture::new();
        let client = NoRedirectClient::new().unwrap();
        let streams = Streams::default();
        for code in [301, 302, 303, 307, 308] {
            let events = Arc::new(Mutex::new(Vec::new()));
            let saved = events.clone();
            let channel = Channel::new(move |event| {
                saved.lock().unwrap().push(event);
                Ok(())
            });
            http_stream_with(&client.0, &streams, format!("redirect-{code}"),
                fixture.request(code), channel, true).await.ok().unwrap();
            let events = events.lock().unwrap();
            assert_eq!(events.len(), 1);
            match &events[0] {
                InvokeResponseBody::Json(text) => {
                    let event: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert_eq!(event["event"], "failed");
                    assert_eq!(event["message"], "HTTP redirect refused");
                    assert_eq!(event["timed_out"], false);
                    assert!(!text.contains("dummy-key"));
                }
                _ => panic!("redirect must not deliver body bytes"),
            }
            assert!(streams.cancels.lock().unwrap().is_empty());
        }
        assert_eq!(fixture.sources.load(Ordering::SeqCst), 5);
        assert_eq!(fixture.targets.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn cross_origin_redirects_never_contact_target_for_request_or_stream() {
        let target = Fixture::new();
        let source = Fixture::with_target(Some(target.base.clone()));
        let client = NoRedirectClient::new().unwrap();
        let streams = Streams::default();
        for code in [301, 302, 303, 307, 308] {
            assert!(http_request_with(&client.0, source.request(code), true).await.is_err());
            let channel = Channel::new(|_| Ok(()));
            http_stream_with(&client.0, &streams, format!("cross-{code}"),
                source.request(code), channel, true).await.ok().unwrap();
        }
        assert_eq!(source.sources.load(Ordering::SeqCst), 10);
        assert_eq!(target.targets.load(Ordering::SeqCst), 0);
        assert!(streams.cancels.lock().unwrap().is_empty());
        let ordinary = reqwest::Client::new();
        assert_eq!(http_request_with(&ordinary, source.request(302), false).await.ok().unwrap().body, "ok");
        assert_eq!(target.targets.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn non_redirect_statuses_preserve_the_existing_http_status_contract() {
        for code in [200, 204, 300, 304, 400, 404, 500] {
            assert!(check_status(reqwest::StatusCode::from_u16(code).unwrap(), true).is_ok());
        }
        assert!(check_status(reqwest::StatusCode::FOUND, false).is_ok());
    }

    #[test]
    fn generated_permissions_allow_no_redirect_only_for_the_local_main_window() {
        // Resolves the actual generated app ACL without launching a webview.
        // Client-only HTTP tests cannot catch a missing manifest/capability grant.
        let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        let authority = context.runtime_authority_mut();
        let remote = tauri::ipc::Origin::Remote {
            url: "https://untrusted.invalid/".parse().unwrap(),
        };
        for command in ["http_request_no_redirect", "http_stream_no_redirect"] {
            assert!(authority
                .resolve_access(command, "main", "main", &tauri::ipc::Origin::Local)
                .is_some());
            assert!(authority
                .resolve_access(command, "other", "other", &tauri::ipc::Origin::Local)
                .is_none());
            assert!(authority
                .resolve_access(command, "main", "main", &remote)
                .is_none());
        }
    }

    #[tokio::test]
    async fn native_body_idle_timeout_is_typed_failure_not_end_and_closes_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/body", listener.local_addr().unwrap());
        let closed = Arc::new(AtomicBool::new(false));
        let observed = closed.clone();
        let worker = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut socket = loop {
                match listener.accept() {
                    Ok((socket, _)) => break socket,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    other => panic!("body fixture accept: {other:?}"),
                }
            };
            // Windows can inherit nonblocking mode from the polling listener.
            socket.set_nonblocking(false).unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut head = Vec::new();
            while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                let mut part = [0; 1024];
                let n = socket.read(&mut part).unwrap();
                assert!(n > 0 && head.len() + n <= 8192);
                head.extend_from_slice(&part[..n]);
            }
            // Two body bytes are deliberately withheld until the client closes.
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"value\":").unwrap();
            let mut byte = [0; 1];
            let ended = match socket.read(&mut byte) {
                Ok(0) => true,
                Err(e) => matches!(e.kind(), std::io::ErrorKind::ConnectionReset
                    | std::io::ErrorKind::ConnectionAborted | std::io::ErrorKind::BrokenPipe),
                _ => false,
            };
            observed.store(ended, Ordering::SeqCst);
        });
        let request: HttpRequest = serde_json::from_value(serde_json::json!({
            "url": url, "timeout_ms": 2000, "idle_ms": 150
        })).unwrap();
        let client = NoRedirectClient::new().unwrap();
        let streams = Streams::default();
        let events = Arc::new(Mutex::new(Vec::new()));
        let saved = events.clone();
        let channel = Channel::new(move |event| { saved.lock().unwrap().push(event); Ok(()) });
        http_stream_with(&client.0, &streams, "body-idle".to_string(), request, channel, true)
            .await.ok().unwrap();
        // Let reqwest's asynchronous connection cleanup run; synchronously
        // joining here would block this current-thread Tokio test runtime.
        tokio::task::spawn_blocking(move || worker.join().unwrap()).await.unwrap();
        assert!(closed.load(Ordering::SeqCst));
        assert!(streams.cancels.lock().unwrap().is_empty());
        let mut kinds = Vec::new();
        let mut bytes = Vec::new();
        for event in events.lock().unwrap().iter() {
            match event {
                InvokeResponseBody::Json(text) => {
                    let json: serde_json::Value = serde_json::from_str(text).unwrap();
                    kinds.push(json["event"].as_str().unwrap().to_string());
                    if json["event"] == "failed" { assert_eq!(json["timed_out"], true); }
                }
                InvokeResponseBody::Raw(part) => bytes.extend_from_slice(part),
            }
        }
        assert_eq!(kinds, ["start", "failed"]);
        assert_eq!(bytes, b"{\"value\":");
    }
}
