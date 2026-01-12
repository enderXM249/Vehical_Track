// app.js
import dotenv from "dotenv";
import mqtt from "mqtt";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer } from "ws";

dotenv.config();

/* ================= BASIC SETUP ================= */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;

/* ================= EXPRESS ================= */

const app = express();
app.use(express.static(path.join(__dirname, "/ui")));

const server = app.listen(PORT, () => {
  console.log(`HTTP server running on http://localhost:${PORT}`);
});

/* ================= STATE ================= */

let latestTelemetry = null;

let phoneSocket = null;
let viewerSocket = null;

/* ================= MQTT ================= */

const mqttClient = mqtt.connect(process.env.MQTT_BROKER, {
  username: process.env.MQTT_USERNAME,
  password: process.env.MQTT_PASSWORD,
  keepalive: 30,
  reconnectPeriod: 2000,
  clientId: "telemetry-relay-single"
});

mqttClient.on("connect", () => {
  console.log("MQTT connected");
  mqttClient.subscribe("owntracks/#");
});

mqttClient.on("message", (_, payload) => {
  try {
    const msg = JSON.parse(payload.toString());
    if (msg._type !== "location") return;

    latestTelemetry = {
      lat: msg.lat,
      lon: msg.lon,
      alt: msg.alt ?? 0,
      heading: msg.cog ?? 0,
      timestamp: msg.tst
    };
  } catch {
    console.error("Invalid MQTT message");
  }
});

/* ================= WEBSOCKET ================= */

const wss = new WebSocketServer({ server });

wss.on("connection", ws => {
  ws.role = null;

  ws.on("message", raw => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    /* ----- ROLE REGISTRATION ----- */
    if (msg.role === "phone") {
      if (phoneSocket) phoneSocket.close();
      phoneSocket = ws;
      ws.role = "phone";
      return;
    }

    if (msg.role === "viewer") {
      if (viewerSocket) viewerSocket.close();
      viewerSocket = ws;
      ws.role = "viewer";
      return;
    }

    /* ----- SIGNALING ----- */
    if (msg.type === "offer" && ws.role === "phone" && viewerSocket) {
      viewerSocket.send(JSON.stringify(msg));
      return;
    }

    if (msg.type === "answer" && ws.role === "viewer" && phoneSocket) {
      phoneSocket.send(JSON.stringify(msg));
      return;
    }

    if (msg.type === "ice") {
      if (msg.to === "viewer" && viewerSocket) {
        viewerSocket.send(JSON.stringify(msg));
      }
      if (msg.to === "phone" && phoneSocket) {
        phoneSocket.send(JSON.stringify(msg));
      }
    }
  });

  ws.on("close", () => {
    if (ws === phoneSocket) phoneSocket = null;
    if (ws === viewerSocket) viewerSocket = null;
  });
});

/* ================= TELEMETRY PUSH ================= */

setInterval(() => {
  if (viewerSocket && latestTelemetry) {
    viewerSocket.send(JSON.stringify(latestTelemetry));
  }
}, 200);

console.log("WebSocket + WebRTC signaling ready");
