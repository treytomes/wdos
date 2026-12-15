//! No power action is exposed. Only logind owns sleep; we own one delay FD.
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

const MAX_GENERATION: u64 = 9_007_199_254_740_991;
pub const EVENT: &str = "wdos://audio-sleep";

fn acknowledgement_delay(max_usec: u64) -> std::time::Duration {
    std::time::Duration::from_micros((max_usec / 2).min(750_000))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    generation: u64,
    sleeping: bool,
    status: &'static str,
}

struct Coordinator<F> {
    snapshot: Snapshot,
    inhibitor: Option<F>,
    pending: bool,
}

impl<F> Coordinator<F> {
    fn new() -> Self {
        Self {
            snapshot: Snapshot {
                generation: 0,
                sleeping: false,
                status: "initializing",
            },
            inhibitor: None,
            pending: false,
        }
    }
    fn transition(&mut self, sleeping: bool) -> bool {
        if sleeping == self.snapshot.sleeping {
            return false;
        }
        if self.snapshot.generation == MAX_GENERATION {
            self.fail();
            return false; // never reuse an acknowledgement token
        }
        self.snapshot.generation += 1;
        self.snapshot.sleeping = sleeping;
        self.pending = sleeping && self.inhibitor.is_some();
        if !sleeping {
            self.inhibitor.take();
        }
        true
    }
    fn ack(&mut self, generation: u64) -> bool {
        if !self.pending || generation != self.snapshot.generation {
            return false;
        }
        self.pending = false;
        self.inhibitor.take(); // close exactly our FD, never another inhibitor
        true
    }
    fn expire(&mut self, generation: u64) {
        if self.ack(generation) {
            self.snapshot.status = "ack-timeout";
        }
    }
    fn fail(&mut self) {
        self.inhibitor.take();
        self.pending = false;
        self.snapshot.status = "unavailable";
    }
}

#[cfg(target_os = "linux")]
type Inhibitor = zbus::zvariant::OwnedFd;
#[cfg(not(target_os = "linux"))]
type Inhibitor = ();

pub struct Bridge {
    state: Mutex<Coordinator<Inhibitor>>,
    initialized: tokio::sync::Notify,
    shutdown: tokio::sync::Notify,
}

impl Bridge {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(Coordinator::new()),
            initialized: tokio::sync::Notify::new(),
            shutdown: tokio::sync::Notify::new(),
        })
    }
    pub fn close(&self) {
        self.state.lock().unwrap().fail();
        self.shutdown.notify_one();
    }
    fn emit(&self, app: &tauri::AppHandle) {
        let snapshot = self.state.lock().unwrap().snapshot.clone();
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.emit(EVENT, snapshot);
        }
    }
}

fn admit(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("audio sleep is console-only".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn audio_sleep_snapshot(
    window: tauri::WebviewWindow,
    bridge: State<'_, Arc<Bridge>>,
) -> Result<Snapshot, String> {
    admit(&window)?;
    // Listener is registered first. Store a notification permit, avoiding a
    // setup race; timeout never turns initialization into claimed coverage.
    if bridge.state.lock().unwrap().snapshot.status == "initializing" {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            bridge.initialized.notified(),
        )
        .await;
    }
    Ok(bridge.state.lock().unwrap().snapshot.clone())
}

#[tauri::command]
pub fn audio_sleep_ack(
    window: tauri::WebviewWindow,
    bridge: State<Arc<Bridge>>,
    generation: u64,
) -> Result<bool, String> {
    admit(&window)?;
    if generation == 0 || generation > MAX_GENERATION {
        return Err("invalid sleep generation".into());
    }
    Ok(bridge.state.lock().unwrap().ack(generation))
}

pub fn start(app: tauri::AppHandle, bridge: Arc<Bridge>) {
    #[cfg(not(target_os = "linux"))]
    {
        bridge.state.lock().unwrap().snapshot.status = "unsupported";
        bridge.initialized.notify_one();
        bridge.emit(&app);
    }
    #[cfg(target_os = "linux")]
    tauri::async_runtime::spawn(async move {
        let result = tokio::select! {
            result = linux(&app, &bridge) => result,
            _ = bridge.shutdown.notified() => return,
        };
        if let Err(error) = result {
            eprintln!("Linux audio sleep bridge unavailable: {error}");
            bridge.state.lock().unwrap().fail();
            bridge.initialized.notify_one();
            bridge.emit(&app);
        }
    });
}

#[cfg(target_os = "linux")]
async fn linux(app: &tauri::AppHandle, bridge: &Arc<Bridge>) -> Result<(), String> {
    use futures_util::StreamExt;
    use std::time::Duration;
    use tokio::time::{timeout, Instant};
    let setup = async {
        let connection = zbus::Connection::system().await?;
        let proxy: zbus::Proxy<'static> = zbus::proxy::Builder::new(&connection)
            .destination("org.freedesktop.login1")?
            .path("/org/freedesktop/login1")?
            .interface("org.freedesktop.login1.Manager")?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await?;
        Ok::<_, zbus::Error>(proxy)
    };
    let proxy = timeout(Duration::from_secs(2), setup)
        .await
        .map_err(|_| "system bus setup timeout".to_string())?
        .map_err(|e| e.to_string())?;
    // Subscribe BEFORE snapshot/arm: queued signals cover initialization races.
    let mut signals = timeout(
        Duration::from_secs(2),
        proxy.receive_signal("PrepareForSleep"),
    )
    .await
    .map_err(|_| "signal subscription timeout".to_string())?
    .map_err(|e| e.to_string())?;
    let mut owners = timeout(Duration::from_secs(2), proxy.receive_owner_changed())
        .await
        .map_err(|_| "owner subscription timeout".to_string())?
        .map_err(|e| e.to_string())?;
    let max: u64 = timeout(
        Duration::from_secs(2),
        proxy.get_property("InhibitDelayMaxUSec"),
    )
    .await
    .map_err(|_| "delay property timeout".to_string())?
    .map_err(|e| e.to_string())?;
    // Leave margin for logind; never wait longer than its advertised maximum.
    let delay = acknowledgement_delay(max);
    if delay.is_zero() {
        return Err("logind permits no delay".into());
    }
    let sleeping: bool = timeout(
        Duration::from_secs(2),
        proxy.get_property("PreparingForSleep"),
    )
    .await
    .map_err(|_| "sleep snapshot timeout".to_string())?
    .map_err(|e| e.to_string())?;
    let arm = || async {
        timeout(
            Duration::from_secs(2),
            proxy.call::<_, _, Inhibitor>(
                "Inhibit",
                &(
                    "sleep",
                    "wdos",
                    "Cancel finite Web Audio before system sleep",
                    "delay",
                ),
            ),
        )
        .await
        .map_err(|_| "inhibitor timeout".to_string())?
        .map_err(|e| e.to_string())
    };
    let fd = if sleeping { None } else { Some(arm().await?) };
    {
        let mut state = bridge.state.lock().unwrap();
        state.snapshot.status = "ready";
        state.inhibitor = fd;
        state.transition(sleeping);
    }
    bridge.initialized.notify_one();
    bridge.emit(app);
    let mut deadline = None;
    loop {
        let until = deadline
            .map(|(_, at)| at)
            .unwrap_or_else(|| Instant::now() + Duration::from_secs(86400));
        tokio::select! {
            _ = owners.next() => {
                // A logind restart invalidates our inhibitor authority. Do not
                // silently follow the replacement owner and claim coverage.
                return Err("logind owner changed or system bus closed".into());
            }
            signal = signals.next() => {
                let signal = signal.ok_or("logind signal stream closed")?;
                let (sleeping,): (bool,) = signal.body().deserialize().map_err(|e| e.to_string())?;
                let changed = bridge.state.lock().unwrap().transition(sleeping);
                if !changed {
                    if bridge.state.lock().unwrap().snapshot.status == "unavailable" {
                        return Err("sleep generation exhausted".into());
                    }
                    continue;
                }
                if sleeping {
                    let state = bridge.state.lock().unwrap();
                    deadline = Some((state.snapshot.generation, Instant::now() + delay));
                } else {
                    deadline = None;
                    // Failure keeps wake state honest and does not replay a source.
                    let fd = arm().await?;
                    let mut state = bridge.state.lock().unwrap();
                    state.inhibitor = Some(fd);
                    state.snapshot.status = "ready";
                }
                bridge.emit(app);
            }
            _ = tokio::time::sleep_until(until) => {
                if let Some((generation, _)) = deadline.take() {
                    bridge.state.lock().unwrap().expire(generation);
                    bridge.emit(app);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct FakeFd(Arc<AtomicUsize>);
    impl Drop for FakeFd {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }
    fn armed() -> (Coordinator<FakeFd>, Arc<AtomicUsize>) {
        let drops = Arc::new(AtomicUsize::new(0));
        let mut c = Coordinator::new();
        c.inhibitor = Some(FakeFd(drops.clone()));
        (c, drops)
    }
    #[test]
    fn exact_ack_closes_once() {
        let (mut c, d) = armed();
        assert!(c.transition(true));
        assert!(!c.transition(true));
        assert!(!c.ack(0));
        assert!(!c.ack(2));
        assert_eq!(d.load(Ordering::SeqCst), 0);
        assert!(c.ack(1));
        assert!(!c.ack(1));
        c.expire(1);
        assert_eq!(d.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn deadline_and_stale_timer_cannot_close_rearmed_fd() {
        let (mut c, d) = armed();
        c.transition(true);
        c.expire(1);
        assert_eq!(c.snapshot.status, "ack-timeout");
        assert_eq!(d.load(Ordering::SeqCst), 1);
        c.transition(false);
        c.inhibitor = Some(FakeFd(d.clone()));
        c.expire(1);
        assert_eq!(d.load(Ordering::SeqCst), 1);
        c.transition(true);
        assert!(!c.ack(1));
        c.expire(3);
        assert_eq!(d.load(Ordering::SeqCst), 2);
    }
    #[test]
    fn missing_page_failure_shutdown_and_initial_sleep() {
        let (mut c, d) = armed();
        c.transition(true);
        c.fail();
        assert!(!c.ack(1));
        assert_eq!(d.load(Ordering::SeqCst), 1);
        let mut initial = Coordinator::<FakeFd>::new();
        initial.transition(true);
        assert_eq!(initial.snapshot.generation, 1);
        assert!(!initial.pending);
        let (c, d) = armed();
        drop(c);
        assert_eq!(d.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn exhausted_tokens_never_wrap() {
        let (mut c, d) = armed();
        c.snapshot.generation = MAX_GENERATION;
        assert!(!c.transition(true));
        assert_eq!(c.snapshot.status, "unavailable");
        assert_eq!(d.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn advertised_logind_limit_bounds_ack_deadline() {
        assert!(acknowledgement_delay(0).is_zero());
        assert_eq!(acknowledgement_delay(1).as_micros(), 0);
        assert_eq!(acknowledgement_delay(100_000).as_micros(), 50_000);
        assert_eq!(acknowledgement_delay(5_000_000).as_micros(), 750_000);
        assert_eq!(acknowledgement_delay(u64::MAX).as_micros(), 750_000);
    }
    #[test]
    fn fake_logind_events_missing_page_timer_and_wake_rearm_order() {
        let (mut c, drops) = armed();
        let mut emitted = Vec::new();
        // Inject logind's sleep signal and native event sink. No page exists.
        for sleeping in [true, true] {
            if c.transition(sleeping) {
                emitted.push((c.snapshot.generation, c.snapshot.sleeping));
            }
        }
        assert_eq!(emitted, [(1, true)]);
        assert_eq!(drops.load(Ordering::SeqCst), 0);
        // Inject deadline firing: no JS or VM tick is needed to close the FD.
        c.expire(1);
        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert!(c.transition(false));
        assert!(!c.transition(false));
        c.inhibitor = Some(FakeFd(drops.clone())); // fake logind rearm receipt
        emitted.push((c.snapshot.generation, c.snapshot.sleeping));
        assert_eq!(emitted, [(1, true), (2, false)]);
        assert!(!c.ack(1));
        c.expire(1); // delayed timer cannot release the new running inhibitor
        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert!(c.transition(true));
        assert!(c.transition(false)); // wake wins before a late ACK
        assert!(!c.ack(3));
        assert_eq!(drops.load(Ordering::SeqCst), 2);
    }
}
