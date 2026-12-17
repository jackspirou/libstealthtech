//! WebSocket handler for real-time BLE notification forwarding.

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::IntoResponse;
use tokio::sync::broadcast::error::RecvError;

use super::state::AppState;

/// WebSocket upgrade handler at `/ws`.
///
/// On connect, subscribes to the broadcast channel and forwards all
/// BLE notifications as JSON messages to the WebSocket client.
pub async fn handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

/// Handle an established WebSocket connection.
///
/// One task does the two directions. It sends each notification message to
/// the client, and it reads the frames of the client, which answers a ping
/// and shows a close.
async fn handle_socket(mut socket: WebSocket, state: AppState) {
    let mut rx = state.notifications_tx.subscribe();

    loop {
        tokio::select! {
            message = rx.recv() => match message {
                Ok(text) => {
                    if socket.send(Message::Text(text)).await.is_err() {
                        break;
                    }
                }
                // The client was too slow and lost the oldest messages. Each
                // message has the full device state, so the stream continues.
                Err(RecvError::Lagged(skipped)) => {
                    tracing::warn!(skipped, "A WebSocket client lost notification messages");
                }
                Err(RecvError::Closed) => break,
            },
            frame = socket.recv() => match frame {
                // The page sends no data, so the content is not used.
                Some(Ok(_)) => {}
                _ => break,
            },
        }
    }
}
