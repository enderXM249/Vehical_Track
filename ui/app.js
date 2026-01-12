/* ================= HELPER: SAME-ORIGIN WS ================= */
// /ui/app.js

const WS_URL =
  location.protocol === "https:"
    ? `wss://${location.host}`
    : `ws://${location.host}`;

/* ================= CESIUM ================= */

Cesium.Ion.defaultAccessToken =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJqdGkiOiI1OTg0ZTY4MS04YmE1LTQ2ZTYtOWQxYi1hZGY3NDg2ODczM2MiLCJpZCI6Mzc3MzU0LCJpYXQiOjE3NjgxNTcwMzR9.MNRIgAXC8pyPhP0Q89SDO3Kq8bmayztd0TMqDCr6H6c";

const viewer = new Cesium.Viewer("cesiumContainer", {
  timeline: false,
  animation: false,
  infoBox: false,
  selectionIndicator: false
});

const hud = document.getElementById("hud");
const video = document.getElementById("video");

/* ================= DRONE STATE ================= */

const current = { lat: 0, lon: 0, alt: 0, heading: 0 };
const target = { ...current };

const trail = [];
const TRAIL_LENGTH = 50;

let lastTelemetry = null;
let lastTime = null;
let speed = 0;
let climbRate = 0;

/* ================= UTILS ================= */

function normalizeHeading(d) {
  return (d % 360 + 360) % 360;
}

function headingDelta(a, b) {
  return ((b - a + 540) % 360) - 180;
}

function smooth(prev, next, alpha = 0.2) {
  return prev + (next - prev) * alpha;
}

/* ================= DRONE ENTITY ================= */

const drone = viewer.entities.add({
  position: new Cesium.CallbackProperty(
    () =>
      Cesium.Cartesian3.fromDegrees(
        current.lon,
        current.lat,
        current.alt
      ),
    false
  ),

  orientation: new Cesium.CallbackProperty(
    () =>
      Cesium.Transforms.headingPitchRollQuaternion(
        Cesium.Cartesian3.fromDegrees(
          current.lon,
          current.lat,
          current.alt
        ),
        new Cesium.HeadingPitchRoll(
          Cesium.Math.toRadians(current.heading),
          0,
          0
        )
      ),
    false
  ),

  point: {
    pixelSize: 10,
    color: Cesium.Color.RED
  }
});

viewer.trackedEntity = drone;

/* ================= TRAIL ================= */

viewer.entities.add({
  polyline: {
    positions: new Cesium.CallbackProperty(() => trail, false),
    width: 1,
    material: Cesium.Color.YELLOW.withAlpha(0.6)
  }
});

/* ================= ANIMATION LOOP ================= */

function animate() {
  const SMOOTH = 0.1;

  current.lat += (target.lat - current.lat) * SMOOTH;
  current.lon += (target.lon - current.lon) * SMOOTH;
  current.alt += (target.alt - current.alt) * SMOOTH;

  const dh = headingDelta(current.heading, target.heading);
  current.heading = normalizeHeading(current.heading + dh * SMOOTH);

  const pos = Cesium.Cartesian3.fromDegrees(
    current.lon,
    current.lat,
    current.alt
  );

  if (
    trail.length === 0 ||
    !Cesium.Cartesian3.equals(pos, trail[trail.length - 1])
  ) {
    trail.push(pos);
    if (trail.length > TRAIL_LENGTH) trail.shift();
  }

  requestAnimationFrame(animate);
}

animate();

/* ================= WEBSOCKET ================= */

const ws = new WebSocket(WS_URL);

/* ================= WEBRTC (VIEWER) ================= */

const pc = new RTCPeerConnection({
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
});

const pendingIce = [];

pc.ontrack = e => {
  video.srcObject = e.streams[0];

  // force playback (important on mobile)
  video.play().catch(() => {});
};

pc.onicecandidate = e => {
  if (e.candidate) {
    ws.send(
      JSON.stringify({
        type: "ice",
        to: "phone",
        candidate: e.candidate
      })
    );
  }
};

ws.onopen = () => {
  ws.send(JSON.stringify({ role: "viewer" }));
};

ws.onmessage = async e => {
  const msg = JSON.parse(e.data);

  /* --- WebRTC --- */
  if (msg.type === "offer") {
    await pc.setRemoteDescription(msg.offer);

    // apply queued ICE
    while (pendingIce.length) {
      await pc.addIceCandidate(pendingIce.shift());
    }

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    ws.send(
      JSON.stringify({
        type: "answer",
        answer
      })
    );
    return;
  }

  if (msg.type === "ice") {
    if (pc.remoteDescription) {
      await pc.addIceCandidate(msg.candidate);
    } else {
      pendingIce.push(msg.candidate);
    }
    return;
  }

  /* --- TELEMETRY --- */
  const d = msg;
  const now = Date.now();

  if (lastTelemetry && lastTime) {
    const dt = (now - lastTime) / 1000;
    if (dt > 0) {
      const p1 = Cesium.Cartesian3.fromDegrees(
        lastTelemetry.lon,
        lastTelemetry.lat,
        0
      );
      const p2 = Cesium.Cartesian3.fromDegrees(
        d.lon,
        d.lat,
        0
      );

      speed = smooth(speed, Cesium.Cartesian3.distance(p1, p2) / dt);
      climbRate = smooth(
        climbRate,
        (d.alt - lastTelemetry.alt) / dt
      );
    }
  }

  lastTelemetry = d;
  lastTime = now;

  target.lat = d.lat;
  target.lon = d.lon;
  target.alt = Math.max(0, d.alt);
  target.heading = normalizeHeading(d.heading);

  hud.innerHTML = `
    <b>Drone01</b><br/>
    Altitude: ${target.alt.toFixed(1)} m<br/>
    Speed: ${speed.toFixed(2)} m/s<br/>
    Climb: ${climbRate.toFixed(2)} m/s<br/>
    Heading: ${target.heading.toFixed(0)}°
  `;
};
