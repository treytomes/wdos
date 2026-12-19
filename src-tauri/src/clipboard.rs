//! Text-only explicit app access. Never open/read the OS clipboard on startup.
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, State};

const LIMIT: usize = 65536;
#[derive(Debug, Serialize)]
pub struct Failure { kind: &'static str, message: String }
impl Failure {
    fn new(kind: &'static str) -> Self { Self { kind, message: format!("clipboard: {kind}") } }
}
fn validate(text: &str) -> Result<(), Failure> {
    if text.len()>LIMIT { return Err(Failure::new("limit")); }
    if text.contains('\0') { return Err(Failure::new("invalid")); }
    Ok(())
}
trait Service: Send {
    fn read(&mut self) -> Result<Option<String>, Failure>;
    fn write(&mut self, text: String) -> Result<(), Failure>;
}
struct Native(arboard::Clipboard);
fn failure(error: arboard::Error) -> Failure {
    match error {
        arboard::Error::ClipboardOccupied => Failure::new("busy"),
        arboard::Error::ClipboardNotSupported => Failure::new("unavailable"),
        _ => Failure::new("refused"),
    }
}
impl Service for Native {
    fn read(&mut self) -> Result<Option<String>, Failure> {
        match self.0.get_text() {
            Ok(text) => { validate(&text)?; Ok(Some(text)) },
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(error) => Err(failure(error)),
        }
    }
    fn write(&mut self,text:String) -> Result<(),Failure> { self.0.set_text(text).map_err(failure) }
}
/// One lazy, retained service (X11 selection ownership needs its lifetime).
/// try_lock refuses concurrent/late jobs rather than an unbounded work queue.
#[derive(Default)]
pub struct Bridge { service:Mutex<Option<Box<dyn Service>>>, active:AtomicBool }
struct Job(Arc<Bridge>);
impl Drop for Job { fn drop(&mut self) { self.0.active.store(false,Ordering::Release); } }
impl Bridge {
    fn admit(self:&Arc<Self>)->Result<Job,Failure> {
        if self.active.swap(true,Ordering::AcqRel) { return Err(Failure::new("busy")); }
        Ok(Job(self.clone()))
    }
    fn access<T>(&self, f:impl FnOnce(&mut dyn Service)->Result<T,Failure>) -> Result<T,Failure> {
        let mut service=self.service.try_lock().map_err(|_|Failure::new("busy"))?;
        if service.is_none() {
            *service=Some(Box::new(Native(arboard::Clipboard::new().map_err(failure)?)));
        }
        f(service.as_mut().unwrap().as_mut())
    }
}
fn trusted_url(label:&str,url:&tauri::Url,dev_url:Option<&tauri::Url>) -> Result<(),Failure> {
    // url::Url treats custom tauri: origins as opaque. Never compare "null":
    // explicitly attest its scheme/host instead of accepting any opaque origin.
    let local=url.port().is_none() && (
        (url.scheme()=="tauri" && url.host_str()==Some("localhost")) ||
        (matches!(url.scheme(),"http"|"https") && url.host_str()==Some("tauri.localhost")));
    let dev=matches!(url.scheme(),"http"|"https") &&
        dev_url.is_some_and(|u|u.origin()==url.origin());
    if label!="main" || !matches!(url.path(),"/"|"/index.html") || !(local||dev) {
        return Err(Failure::new("refused"));
    }
    Ok(())
}
fn trusted(window:&tauri::WebviewWindow) -> Result<(),Failure> {
    let url=window.url().map_err(|_|Failure::new("refused"))?;
    trusted_url(window.label(),&url,window.app_handle().config().build.dev_url.as_ref())
}
#[tauri::command]
pub async fn clipboard_read_text(window:tauri::WebviewWindow, bridge:State<'_,Arc<Bridge>>) -> Result<Option<String>,Failure> {
    trusted(&window)?;
    let bridge=bridge.inner().clone();
    let job=bridge.admit()?;
    tauri::async_runtime::spawn_blocking(move || { let _job=job; bridge.access(|s|s.read()) })
        .await.map_err(|_|Failure::new("refused"))?
}
#[tauri::command]
pub async fn clipboard_write_text(window:tauri::WebviewWindow, bridge:State<'_,Arc<Bridge>>, text:String) -> Result<(),Failure> {
    trusted(&window)?; validate(&text)?;
    let bridge=bridge.inner().clone();
    let job=bridge.admit()?;
    tauri::async_runtime::spawn_blocking(move || { let _job=job; bridge.access(|s|s.write(text)) })
        .await.map_err(|_|Failure::new("refused"))?
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Fake(Option<String>,usize);
    impl Service for Fake {
        fn read(&mut self)->Result<Option<String>,Failure> { Ok(self.0.clone()) }
        fn write(&mut self,text:String)->Result<(),Failure> { self.0=Some(text); self.1+=1; Ok(()) }
    }
    #[test]
    fn injected_only_unicode_empty_and_busy() {
        let bridge=Bridge {service:Mutex::new(Some(Box::new(Fake(None,0)))),active:AtomicBool::new(false)};
        assert_eq!(bridge.access(|s|s.read()).unwrap(),None);
        let text="a\r\n🦊e\u{301}".to_string();
        bridge.access(|s|s.write(text.clone())).unwrap();
        assert_eq!(bridge.access(|s|s.read()).unwrap(),Some(text));
        bridge.access(|s|s.write(String::new())).unwrap();
        assert_eq!(bridge.access(|s|s.read()).unwrap(),Some(String::new()));
        let _lock=bridge.service.lock().unwrap();
        assert_eq!(bridge.access(|s|s.read()).unwrap_err().kind,"busy");
    }
    #[test]
    fn complete_preflight_and_lazy_construction() {
        let bridge=Bridge::default();
        assert!(bridge.service.lock().unwrap().is_none());
        assert!(validate(&"x".repeat(LIMIT)).is_ok());
        assert_eq!(validate(&"x".repeat(LIMIT+1)).unwrap_err().kind,"limit");
        assert_eq!(validate("a\0b").unwrap_err().kind,"invalid");
        let bridge=Arc::new(bridge);
        let job=bridge.admit().unwrap();
        assert!(bridge.admit().is_err());drop(job);
        assert!(bridge.admit().is_ok());
    }
    #[test]
    fn main_asset_and_configured_dev_origins_only() {
        for url in ["tauri://localhost/","http://tauri.localhost/index.html","https://tauri.localhost/"] {
            assert!(trusted_url("main",&url.parse().unwrap(),None).is_ok());
            assert!(trusted_url("manual",&url.parse().unwrap(),None).is_err());
        }
        for url in ["evil://localhost/","tauri://evil/","https://example.com/","http://localhost:3001/","tauri://localhost/docs/manual/index.html"] {
            assert!(trusted_url("main",&url.parse().unwrap(),None).is_err());
        }
        let dev="http://127.0.0.1:34567/".parse().unwrap();
        assert!(trusted_url("main",&dev,Some(&dev)).is_ok());
        assert!(trusted_url("main",&"http://127.0.0.1:34568/".parse().unwrap(),Some(&dev)).is_err());
    }
}
