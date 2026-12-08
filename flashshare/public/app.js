(() => {
  const socket = io();
  const $ = (id) => document.getElementById(id);
  const CHUNK_SIZE = 64 * 1024;
  const HIGH_WATER_MARK = 1024 * 1024;
  let peer = null, channel = null, roomCode = null, role = null;
  let selectedFiles = [], receivedParts = [], currentIncoming = null;
  let receivedBytes = 0, expectedBytes = 0, fileQueue = [], sending = false;
  let pendingCandidates = [];

  const show = (id) => $(id).classList.remove("hidden");
  const hide = (id) => $(id).classList.add("hidden");
  function toast(message) {
    $("toast").textContent = message;
    $("toast").classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => $("toast").classList.remove("show"), 3200);
  }
  function setStatus(id, message) { $(id).textContent = message; }
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let n = bytes / 1024, i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 100 ? 0 : 1)} ${units[i]}`;
  }
  function safeName(name) { return String(name).replace(/[\\/\0]/g, "_").slice(0, 240) || "download"; }
  function resetPeer() {
    if (channel) { try { channel.close(); } catch (_) {} }
    if (peer) { try { peer.close(); } catch (_) {} }
    channel = null; peer = null; pendingCandidates = [];
    receivedParts = []; currentIncoming = null; receivedBytes = 0; expectedBytes = 0;
    $("progressBar").style.width = "0%";
    $("progressText").textContent = "";
    hide("incoming"); hide("downloads");
    $("downloads").innerHTML = "";
  }
  function leaveRoom() {
    socket.emit("leave-room");
    resetPeer();
    roomCode = null; role = null; selectedFiles = [];
    $("fileInput").value = "";
    hide("sendRoom"); show("sendStart");
    hide("receiveRoom"); show("receiveStart");
    $("selectedFiles").innerHTML = "";
    $("sendFilesBtn").disabled = true;
  }

  function switchTab(tab) {
    const sendingTab = tab === "send";
    $("sendTab").classList.toggle("active", sendingTab);
    $("receiveTab").classList.toggle("active", !sendingTab);
    $("sendTab").setAttribute("aria-selected", String(sendingTab));
    $("receiveTab").setAttribute("aria-selected", String(!sendingTab));
    $("sendPanel").classList.toggle("hidden", !sendingTab);
    $("receivePanel").classList.toggle("hidden", sendingTab);
  }
  $("sendTab").addEventListener("click", () => switchTab("send"));
  $("receiveTab").addEventListener("click", () => switchTab("receive"));

  function renderSelectedFiles() {
    $("selectedFiles").innerHTML = "";
    selectedFiles.forEach(file => {
      const row = document.createElement("div"); row.className = "file-row";
      const name = document.createElement("strong"); name.textContent = file.name;
      const size = document.createElement("span"); size.textContent = formatBytes(file.size);
      row.append(name, size); $("selectedFiles").append(row);
    });
    $("sendFilesBtn").disabled = selectedFiles.length === 0 || !channel || channel.readyState !== "open";
  }
  function addFiles(files) {
    selectedFiles = [...selectedFiles, ...Array.from(files)];
    renderSelectedFiles();
  }
  $("fileInput").addEventListener("change", e => addFiles(e.target.files));
  $("dropzone").addEventListener("dragover", e => { e.preventDefault(); $("dropzone").style.borderColor = "#8bbaff"; });
  $("dropzone").addEventListener("dragleave", () => $("dropzone").style.borderColor = "");
  $("dropzone").addEventListener("drop", e => {
    e.preventDefault(); $("dropzone").style.borderColor = ""; addFiles(e.dataTransfer.files);
  });

  $("createRoomBtn").addEventListener("click", () => {
    if (roomCode) return;
    socket.emit("create-room", result => {
      if (!result?.ok) return toast("Could not create a room. Please try again.");
      roomCode = result.code; role = "sender";
      $("roomCode").textContent = roomCode;
      const joinUrl = `${location.origin}${location.pathname}?room=${roomCode}`;
      if (window.QRCode) QRCode.toCanvas($("qrCanvas"), joinUrl, { width: 180, margin: 1, color: { dark: "#102039", light: "#ffffff" } });
      hide("sendStart"); show("sendRoom");
      setStatus("sendStatus", "Waiting for receiver to join…");
      if (selectedFiles.length) renderSelectedFiles();
    });
  });
  $("copyCodeBtn").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(roomCode); toast("Transfer code copied."); }
    catch (_) { toast(`Your transfer code is ${roomCode}`); }
  });

  $("joinForm").addEventListener("submit", e => {
    e.preventDefault();
    const code = $("codeInput").value.replace(/\D/g, "");
    if (!/^\d{6}$/.test(code)) return toast("Enter the 6-digit code.");
    joinRoom(code);
  });
  function joinRoom(code) {
    socket.emit("join-room", code, result => {
      if (!result?.ok) return toast(result?.error || "Unable to join room.");
      roomCode = code; role = "receiver";
      hide("receiveStart"); show("receiveRoom");
      setStatus("receiveStatus", "Connected to room. Establishing secure peer connection…");
      createPeer();
    });
  }

  const rtcConfig = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" }
    ]
  };
  function createPeer() {
    if (peer) return;
    peer = new RTCPeerConnection(rtcConfig);
    peer.onicecandidate = e => {
      if (e.candidate) socket.emit("signal", { candidate: e.candidate });
    };
    peer.onconnectionstatechange = () => {
      if (!peer) return;
      if (peer.connectionState === "connected") {
        setStatus(role === "sender" ? "sendStatus" : "receiveStatus", "Device connected securely.");
        if (role === "sender") renderSelectedFiles();
      } else if (["failed", "disconnected"].includes(peer.connectionState)) {
        setStatus(role === "sender" ? "sendStatus" : "receiveStatus", "Connection interrupted. Try reconnecting.");
      }
    };
    if (role === "sender") {
      channel = peer.createDataChannel("file-transfer", { ordered: true });
      setupDataChannel();
      peer.createOffer().then(offer => peer.setLocalDescription(offer)).then(() => {
        socket.emit("signal", { description: peer.localDescription });
      }).catch(err => toast(`Connection error: ${err.message}`));
    } else {
      peer.ondatachannel = e => { channel = e.channel; setupDataChannel(); };
    }
  }

  async function handleSignal(payload) {
    if (!payload) return;
    if (payload.description) {
      if (!peer) createPeer();
      await peer.setRemoteDescription(payload.description);
      if (payload.description.type === "offer") {
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        socket.emit("signal", { description: peer.localDescription });
      }
      for (const candidate of pendingCandidates) await peer.addIceCandidate(candidate);
      pendingCandidates = [];
    } else if (payload.candidate) {
      if (!peer || !peer.remoteDescription) pendingCandidates.push(payload.candidate);
      else await peer.addIceCandidate(payload.candidate);
    }
  }
  socket.on("signal", payload => handleSignal(payload).catch(err => toast(`Connection setup failed: ${err.message}`)));
  socket.on("peer-joined", () => {
    if (role !== "sender") return;
    setStatus("sendStatus", "Receiver joined. Creating secure connection…");
    createPeer();
  });
  socket.on("peer-left", () => {
    setStatus(role === "sender" ? "sendStatus" : "receiveStatus", "The other device left the room.");
    resetPeer();
  });
  socket.on("room-expired", () => { toast("This transfer room expired. Create a new one."); leaveRoom(); });

  function setupDataChannel() {
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = 256 * 1024;
    channel.onopen = () => {
      if (role === "sender") {
        setStatus("sendStatus", "Receiver connected. Ready to send.");
        renderSelectedFiles();
      } else {
        setStatus("receiveStatus", "Connected. Waiting for files…");
      }
    };
    channel.onclose = () => setStatus(role === "sender" ? "sendStatus" : "receiveStatus", "Transfer connection closed.");
    channel.onerror = () => toast("The transfer connection encountered an error.");
    channel.onmessage = handleDataMessage;
  }

  function sendControl(data) {
    if (channel?.readyState === "open") channel.send(JSON.stringify(data));
  }
  function waitForBuffer() {
    if (channel.bufferedAmount <= HIGH_WATER_MARK) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { channel.removeEventListener("bufferedamountlow", done); resolve(); };
      channel.addEventListener("bufferedamountlow", done, { once: true });
    });
  }
  async function sendFiles() {
    if (!channel || channel.readyState !== "open" || !selectedFiles.length || sending) return;
    sending = true; $("sendFilesBtn").disabled = true;
    try {
      for (const file of selectedFiles) {
        sendControl({ type: "file-start", name: safeName(file.name), size: file.size, mime: file.type || "application/octet-stream" });
        for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
          await waitForBuffer();
          const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
          if (!channel || channel.readyState !== "open") throw new Error("Connection closed");
          channel.send(chunk);
          setStatus("sendStatus", `Sending ${safeName(file.name)} · ${Math.min(100, Math.round(((offset + chunk.byteLength) / file.size) * 100))}%`);
        }
        sendControl({ type: "file-end" });
      }
      sendControl({ type: "all-done" });
      setStatus("sendStatus", "All files sent. You can send more or end the transfer.");
      toast("Transfer completed.");
    } catch (err) {
      toast(`Could not complete transfer: ${err.message}`);
      setStatus("sendStatus", "Transfer stopped. Check the connection and retry.");
    } finally {
      sending = false; $("sendFilesBtn").disabled = !(channel?.readyState === "open" && selectedFiles.length);
    }
  }
  $("sendFilesBtn").addEventListener("click", sendFiles);

  function handleDataMessage(event) {
    if (typeof event.data !== "string") {
      if (!currentIncoming) return;
      receivedParts.push(event.data);
      receivedBytes += event.data.byteLength;
      const percent = expectedBytes ? Math.round(receivedBytes / expectedBytes * 100) : 100;
      $("progressBar").style.width = `${Math.min(100, percent)}%`;
      $("progressText").textContent = `${formatBytes(receivedBytes)} of ${formatBytes(expectedBytes)} received`;
      return;
    }
    let msg;
    try { msg = JSON.parse(event.data); } catch (_) { return; }
    if (msg.type === "file-start") {
      currentIncoming = { name: safeName(msg.name), size: Number(msg.size) || 0, mime: msg.mime || "application/octet-stream" };
      receivedParts = []; receivedBytes = 0; expectedBytes = currentIncoming.size;
      $("incomingName").textContent = currentIncoming.name;
      $("incomingMeta").textContent = formatBytes(currentIncoming.size);
      show("incoming");
      $("progressBar").style.width = "0%";
      $("progressText").textContent = `0 B of ${formatBytes(expectedBytes)} received`;
      setStatus("receiveStatus", "Receiving file…");
    } else if (msg.type === "file-end" && currentIncoming) {
      const blob = new Blob(receivedParts, { type: currentIncoming.mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = currentIncoming.name; a.className = "file-row";
      const label = document.createElement("strong"); label.textContent = `↓ Download ${currentIncoming.name}`;
      const size = document.createElement("span"); size.textContent = formatBytes(blob.size);
      a.append(label, size); $("downloads").append(a); show("downloads");
      $("progressBar").style.width = "100%";
      $("progressText").textContent = "File received. Save it to your device.";
      setStatus("receiveStatus", "File received successfully.");
      receivedParts = []; currentIncoming = null;
      // Keep the object URL alive until the page is closed so the download link remains usable.
    } else if (msg.type === "all-done") {
      setStatus("receiveStatus", "All files received.");
      toast("All files received. Download each file below.");
    }
  }

  $("cancelSendBtn").addEventListener("click", leaveRoom);
  $("cancelReceiveBtn").addEventListener("click", leaveRoom);

  // A QR code opens this page with ?room=123456; auto-switch and join.
  const requestedRoom = new URLSearchParams(location.search).get("room");
  if (requestedRoom && /^\d{6}$/.test(requestedRoom)) {
    switchTab("receive");
    $("codeInput").value = requestedRoom;
    joinRoom(requestedRoom);
  }

  window.addEventListener("beforeunload", () => {
    try { socket.emit("leave-room"); } catch (_) {}
    if (peer) peer.close();
  });
})();
