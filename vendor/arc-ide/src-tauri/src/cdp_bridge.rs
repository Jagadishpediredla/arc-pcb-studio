// Lightweight RFC-6455 loopback WebSocket CDP bridge for WebView2 standalone & IDE builds.
// Avoids cross-origin WebSocket blocks inside WebView2 when talking to Chrome DevTools Protocol.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, h) in [h0, h1, h2, h3, h4].iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&h.to_be_bytes());
    }
    out
}

fn validate_loopback_ws_url(ws_url: &str) -> Result<(String, u16, String), String> {
    let trimmed = ws_url.trim();
    let rest = trimmed.strip_prefix("ws://").ok_or_else(|| "CDP bridge only supports ws:// loopback URLs".to_string())?;
    let (host_port, path_part) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let (host, port_str) = if let Some(hp) = host_port.strip_prefix('[') {
        let end = hp.find(']').ok_or("Invalid IPv6 host in CDP wsUrl")?;
        let h = &hp[..end];
        let p = hp[end + 1..].strip_prefix(':').unwrap_or("80");
        (h.to_string(), p)
    } else if let Some((h, p)) = host_port.rsplit_once(':') {
        (h.to_string(), p)
    } else {
        (host_port.to_string(), "80")
    };
    let hl = host.to_ascii_lowercase();
    if !matches!(hl.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return Err(format!("Refusing non-loopback CDP host: {}", host));
    }
    let port: u16 = port_str.parse().map_err(|_| format!("Invalid CDP port: {}", port_str))?;
    Ok((host, port, path_part.to_string()))
}

async fn read_ws_frame<R: AsyncReadExt + Unpin>(reader: &mut R) -> Result<(bool, u8, Vec<u8>), String> {
    let mut b = [0u8; 2];
    reader.read_exact(&mut b).await.map_err(|e| format!("CDP ws read header failed: {e}"))?;
    let fin = (b[0] & 0x80) != 0;
    let opcode = b[0] & 0x0F;
    let masked = (b[1] & 0x80) != 0;
    let mut len = (b[1] & 0x7F) as usize;
    if len == 126 {
        let mut ext = [0u8; 2];
        reader.read_exact(&mut ext).await.map_err(|e| format!("CDP ws len16 failed: {e}"))?;
        len = u16::from_be_bytes(ext) as usize;
    } else if len == 127 {
        let mut ext = [0u8; 8];
        reader.read_exact(&mut ext).await.map_err(|e| format!("CDP ws len64 failed: {e}"))?;
        len = u64::from_be_bytes(ext) as usize;
    }
    let mask_key = if masked {
        let mut m = [0u8; 4];
        reader.read_exact(&mut m).await.map_err(|e| format!("CDP ws mask failed: {e}"))?;
        Some(m)
    } else {
        None
    };
    if len > 64 * 1024 * 1024 {
        return Err("CDP frame exceeds 64MB limit".to_string());
    }
    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload).await.map_err(|e| format!("CDP ws payload failed: {e}"))?;
    if let Some(m) = mask_key {
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= m[i % 4];
        }
    }
    Ok((fin, opcode, payload))
}

#[tauri::command]
pub async fn cdp_send_command(
    ws_url: String,
    method: String,
    params: Option<Value>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let (host, port, path) = validate_loopback_ws_url(&ws_url)?;
    let timeout = std::time::Duration::from_millis(timeout_ms.unwrap_or(15000).clamp(500, 120000));

    let method_for_err = method.clone();
    tokio::time::timeout(timeout, async move {
        let addr = if host.contains(':') { format!("[{}]:{}", host, port) } else { format!("{}:{}", host, port) };
        let stream = TcpStream::connect(&addr).await.map_err(|e| format!("CDP connect {} failed: {e}", addr))?;
        let _ = stream.set_nodelay(true);
        let (read_half, mut write_half) = tokio::io::split(stream);
        let mut reader = BufReader::new(read_half);

        let key_raw = *uuid::Uuid::new_v4().as_bytes();
        let ws_key = B64.encode(key_raw);
        let mut accept_src = String::with_capacity(ws_key.len() + 36);
        accept_src.push_str(&ws_key);
        accept_src.push_str("258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
        let expected_accept = B64.encode(sha1_digest(accept_src.as_bytes()));

        let host_header = if host.contains(':') { format!("[{}]:{}", host, port) } else { format!("{}:{}", host, port) };
        let req = format!(
            "GET {} HTTP/1.1\r\nHost: {}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {}\r\nSec-WebSocket-Version: 13\r\nOrigin: http://127.0.0.1:{}\r\n\r\n",
            path, host_header, ws_key, port
        );
        write_half.write_all(req.as_bytes()).await.map_err(|e| format!("CDP handshake write failed: {e}"))?;
        write_half.flush().await.map_err(|e| format!("CDP handshake flush failed: {e}"))?;

        let mut status_line = String::new();
        reader.read_line(&mut status_line).await.map_err(|e| format!("CDP handshake read failed: {e}"))?;
        if !status_line.contains("101") {
            return Err(format!("CDP handshake rejected: {}", status_line.trim()));
        }
        let mut got_accept = false;
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line).await.map_err(|e| format!("CDP handshake header read failed: {e}"))?;
            if n == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("sec-websocket-accept") && v.trim() == expected_accept {
                    got_accept = true;
                }
            }
        }
        if !got_accept {
            return Err("CDP WebSocket handshake missing valid Sec-WebSocket-Accept".to_string());
        }

        let cmd_json = serde_json::json!({
            "id": 1,
            "method": method,
            "params": params.unwrap_or_else(|| serde_json::json!({})),
        });
        let payload_bytes = cmd_json.to_string().into_bytes();
        let uuid_b = uuid::Uuid::new_v4().into_bytes();
        let mask_bytes: [u8; 4] = [uuid_b[0], uuid_b[1], uuid_b[2], uuid_b[3]];
        let mut hdr = Vec::with_capacity(14);
        hdr.push(0x81u8);
        let len = payload_bytes.len();
        if len < 126 {
            hdr.push(0x80 | (len as u8));
        } else if len <= 65535 {
            hdr.push(0x80 | 126);
            hdr.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            hdr.push(0x80 | 127);
            hdr.extend_from_slice(&(len as u64).to_be_bytes());
        }
        hdr.extend_from_slice(&mask_bytes);
        let masked: Vec<u8> = payload_bytes.iter().enumerate().map(|(i, b)| b ^ mask_bytes[i % 4]).collect();
        write_half.write_all(&hdr).await.map_err(|e| format!("CDP ws frame write failed: {e}"))?;
        write_half.write_all(&masked).await.map_err(|e| format!("CDP ws frame body write failed: {e}"))?;
        let _ = write_half.flush().await;

        let mut frag_buf: Vec<u8> = Vec::new();
        loop {
            let (fin, opcode, frame_payload) = read_ws_frame(&mut reader).await?;
            match opcode {
                0x8 => return Err("CDP WebSocket closed before response".to_string()),
                0x9 => {
                    let m = [0x22u8, 0x44, 0x66, 0x88];
                    let mut ph = Vec::with_capacity(6 + frame_payload.len());
                    ph.push(0x8Au8);
                    ph.push(0x80 | (frame_payload.len().min(125) as u8));
                    ph.extend_from_slice(&m);
                    for (i, b) in frame_payload.iter().take(125).enumerate() {
                        ph.push(b ^ m[i % 4]);
                    }
                    let _ = write_half.write_all(&ph).await;
                    let _ = write_half.flush().await;
                    continue;
                }
                0xA => continue,
                0x1 | 0x0 => {
                    frag_buf.extend_from_slice(&frame_payload);
                    if !fin {
                        continue;
                    }
                    let txt = String::from_utf8(std::mem::take(&mut frag_buf)).map_err(|e| format!("CDP invalid UTF-8 response: {e}"))?;
                    let msg: Value = serde_json::from_str(&txt).map_err(|e| format!("CDP JSON parse failed: {e}"))?;
                    if msg.get("id").and_then(Value::as_i64) != Some(1) {
                        continue;
                    }
                    if let Some(err) = msg.get("error") {
                        let emsg = err.get("message").and_then(Value::as_str).unwrap_or("Unknown CDP error");
                        return Err(emsg.to_string());
                    }
                    return Ok(msg.get("result").cloned().unwrap_or_else(|| serde_json::json!({})));
                }
                _ => continue,
            }
        }
    })
    .await
    .map_err(|_| format!("Arc Browser CDP {} timed out after {}ms", method_for_err, timeout.as_millis()))?
}
