//! Application state shared across all web server handlers.

use std::future::Future;
use std::sync::{Arc, PoisonError, RwLock};

use axum::extract::ws::Utf8Bytes;
use tokio::sync::{Mutex, MutexGuard, broadcast};
use tokio::task::JoinHandle;

use libstealthtech_core::ble::scanner::{DiscoveredDevice, Scanner};
use libstealthtech_core::device::{SharedDeviceState, StealthTechDevice};

/// Shared application state for the web server.
///
/// Wrapped in `Arc` via axum's `State` extractor so all handlers
/// can access the same device connection and notification channel.
#[derive(Clone)]
pub struct AppState {
    /// The session with the connected device, if any. Only [`SessionGuard`]
    /// writes to it and to `view`.
    session: Arc<Mutex<Option<Session>>>,
    /// What a reader sees of the connected device. It is `Some` exactly
    /// while `session` is `Some`.
    view: Arc<RwLock<Option<DeviceView>>>,
    /// BLE scanner for device discovery.
    pub scanner: Arc<Mutex<Scanner>>,
    /// Cached scan results so `connect` can reuse the same peripheral handles.
    pub scanned_devices: Arc<Mutex<Vec<DiscoveredDevice>>>,
    /// Broadcast channel for forwarding BLE notifications to WebSocket clients.
    /// Each client gets the same buffer of one serialized message.
    pub notifications_tx: broadcast::Sender<Utf8Bytes>,
}

impl AppState {
    /// Create a new `AppState` with an initialized BLE scanner and broadcast channel.
    pub async fn new() -> anyhow::Result<Self> {
        let scanner = Scanner::new().await?;
        let (notifications_tx, _) = broadcast::channel(256);

        Ok(Self {
            session: Arc::new(Mutex::new(None)),
            view: Arc::new(RwLock::new(None)),
            scanner: Arc::new(Mutex::new(scanner)),
            scanned_devices: Arc::new(Mutex::new(Vec::new())),
            notifications_tx,
        })
    }

    /// Wait for exclusive use of the device session.
    pub async fn session(&self) -> SessionGuard<'_> {
        SessionGuard {
            session: self.session.lock().await,
            view: &self.view,
        }
    }

    /// The connected device as a reader sees it, if there is one.
    ///
    /// This does not wait for a BLE operation or for a connect.
    pub fn view(&self) -> Option<DeviceView> {
        self.view
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

/// The name, the address, and the state of the connected device.
///
/// The state is the one that the device and its notification task write to,
/// so a holder reads the current values with no wait for a BLE operation.
#[derive(Clone)]
pub struct DeviceView {
    pub name: Option<String>,
    pub address: String,
    pub state: SharedDeviceState,
}

impl DeviceView {
    pub fn of(device: &StealthTechDevice) -> Self {
        Self {
            name: device.name().map(String::from),
            address: device.address().to_string(),
            state: device.shared_state(),
        }
    }
}

/// A connected device and the task that forwards its notifications.
struct Session {
    device: StealthTechDevice,
    /// `None` when the notifications did not start.
    forwarder: Option<JoinHandle<()>>,
}

/// Exclusive use of the device session.
///
/// A handler holds it for one BLE operation, or for a full connect or
/// disconnect sequence, so that these do not run at the same time.
pub struct SessionGuard<'a> {
    session: MutexGuard<'a, Option<Session>>,
    view: &'a RwLock<Option<DeviceView>>,
}

impl SessionGuard<'_> {
    /// The connected device, if there is one.
    pub fn device(&mut self) -> Option<&mut StealthTechDevice> {
        self.session.as_mut().map(|session| &mut session.device)
    }

    /// Make `device` the connected device, after the end of an earlier session.
    ///
    /// `forwarder` reads the notification stream of the device. It runs as
    /// a task that lives exactly as long as the session.
    pub async fn start<F>(&mut self, device: StealthTechDevice, forwarder: Option<F>)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        self.end().await;
        // No await from here, so a dropped request cannot leave a part of a session.
        self.set_view(Some(DeviceView::of(&device)));
        *self.session = Some(Session {
            device,
            forwarder: forwarder.map(tokio::spawn),
        });
    }

    /// End the session, if there is one: stop the notification task, then
    /// disconnect the device.
    ///
    /// The result tells whether there was a session.
    pub async fn end(&mut self) -> bool {
        let Some(Session {
            mut device,
            forwarder,
        }) = self.session.take()
        else {
            return false;
        };
        self.set_view(None);
        if let Some(forwarder) = forwarder {
            forwarder.abort();
            // Wait until the task is gone, so that it sends no notification
            // after this point. The result is the cancellation.
            let _ = forwarder.await;
        }
        if let Err(e) = device.disconnect().await {
            tracing::warn!(error = %e, "Error during disconnect");
        }
        true
    }

    fn set_view(&self, view: Option<DeviceView>) {
        *self.view.write().unwrap_or_else(PoisonError::into_inner) = view;
    }
}
