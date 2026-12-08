const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.ALLOWED_ORIGIN || "*" },
  maxHttpBufferSize: 1e6
});

const PORT = process.env.PORT || 3000;
const ROOM_TTL_MS = 30 * 60 * 1000;
const rooms = new Map(); // room code -> { peers: Set(socketId), touchedAt }

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

function makeCode() {
  // Avoid ambiguous characters. Six digits are easy to read and type.
  return String(crypto.randomInt(100000, 1000000));
}
function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = { peers: new Set(), touchedAt: Date.now() };
    rooms.set(code, room);
  }
  room.touchedAt = Date.now();
  return room;
}
function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  if (room) {
    room.peers.delete(socket.id);
    room.touchedAt = Date.now();
    socket.to(code).emit("peer-left");
    if (room.peers.size === 0) rooms.delete(code);
  }
  socket.leave(code);
  socket.data.roomCode = null;
}

io.on("connection", (socket) => {
  socket.on("create-room", (callback) => {
    // Each room supports exactly two peers.
    let code;
    do { code = makeCode(); } while (rooms.has(code));
    const room = getRoom(code);
    room.peers.add(socket.id);
    socket.join(code);
    socket.data.roomCode = code;
    if (typeof callback === "function") callback({ ok: true, code });
  });

  socket.on("join-room", (rawCode, callback) => {
    const code = String(rawCode || "").replace(/\D/g, "").slice(0, 6);
    const room = rooms.get(code);
    if (!/^\d{6}$/.test(code) || !room) {
      if (typeof callback === "function") callback({ ok: false, error: "Room not found. Ask the sender to create a new room." });
      return;
    }
    if (room.peers.size >= 2 || room.peers.has(socket.id)) {
      if (typeof callback === "function") callback({ ok: false, error: "This room is already full." });
      return;
    }
    leaveCurrentRoom(socket);
    room.peers.add(socket.id);
    room.touchedAt = Date.now();
    socket.join(code);
    socket.data.roomCode = code;
    socket.to(code).emit("peer-joined");
    if (typeof callback === "function") callback({ ok: true, code });
  });

  socket.on("signal", (payload) => {
    const code = socket.data.roomCode;
    if (!code || !payload || typeof payload !== "object") return;
    // Only forward signaling to the other participant in this socket's room.
    socket.to(code).emit("signal", payload);
  });

  socket.on("leave-room", () => leaveCurrentRoom(socket));
  socket.on("disconnect", () => leaveCurrentRoom(socket));
});

// Expire abandoned rooms; room metadata only, never file contents.
setInterval(() => {
  const cutoff = Date.now() - ROOM_TTL_MS;
  for (const [code, room] of rooms) {
    if (room.touchedAt < cutoff) {
      for (const socketId of room.peers) {
        const peer = io.sockets.sockets.get(socketId);
        if (peer) {
          peer.leave(code);
          peer.data.roomCode = null;
          peer.emit("room-expired");
        }
      }
      rooms.delete(code);
    }
  }
}, 60_000).unref();

server.listen(PORT, () => console.log(`FlashShare listening on ${PORT}`));
