# FlashShare — peer-to-peer file transfer

FlashShare is a small web app for transferring files between two browsers using WebRTC DataChannels. The Node.js server only brokers room codes and WebRTC signaling. File bytes are not uploaded to Express or stored on the server.

## Requirements

- Node.js 18+
- A modern browser with WebRTC support
- HTTPS in production (required by browsers for many secure APIs; localhost is treated as secure)

## Run locally

```bash
npm install
npm start
```

Open http://localhost:3000 in two browser windows/devices.

1. On device A, choose files and click **Create a 6-digit transfer code**.
2. On device B, scan the QR code or open the same site and enter the code under **Receive files**.
3. Once connected, click **Send selected files** on device A.
4. On device B, click each generated download link to save the received file.

## Deploy on a free Node host

Deploy this repository to a Node.js host that supports long-running HTTP services and WebSockets (for example, a free web-service tier if currently offered by your provider):

- Build/install command: `npm install`
- Start command: `npm start`
- Node version: 18 or newer
- Set `ALLOWED_ORIGIN` to your public site origin if you want to restrict Socket.IO CORS, e.g. `https://your-domain.example`. Leave unset for the default permissive setting.
- The host must support WebSocket upgrades. Use the public HTTPS URL.

Free hosting plans may sleep, impose bandwidth/runtime limits, or change availability. A sleeping signaling server can prevent new peers from connecting until it wakes.

## Network connectivity and TURN

The app configures public STUN servers. STUN is enough for many networks, but some restrictive NATs/firewalls require a TURN relay. If a direct peer connection cannot be established, add a TURN service and its credentials to `rtcConfig.iceServers` in `public/app.js`. TURN relays encrypted WebRTC traffic but does not persist files. A genuinely storage-free setup should avoid adding upload endpoints or object-storage services.

## Privacy and practical limits

- File contents are sent over an encrypted WebRTC DataChannel between browsers. The signaling server receives room codes and SDP/ICE connection metadata, not file bytes.
- The server keeps temporary room membership in memory only and expires abandoned rooms after 30 minutes.
- The receiver builds a Blob in browser memory and offers a download link. Very large files can exhaust device memory; this starter is best for moderate-sized transfers. For very large files, implement streaming-to-disk with the File System Access API where supported, plus a fallback strategy.
- If the connection uses TURN, encrypted file traffic passes through the TURN relay temporarily, but is not written to disk by this app.
- Do not describe this as anonymous or perfectly private: the hosting provider can see connection metadata and IP/network information. Use a trusted host and add rate limiting, abuse controls, and stricter origin validation before public launch.
- The app currently allows one sender and one receiver per room. Room codes are temporary and should only be shared with the intended recipient.

## Project structure

```text
flashshare/
  server.js
  package.json
  public/
    index.html
    styles.css
    app.js
  README.md
```
