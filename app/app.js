import * as THREE from 'three';

const $ = (s) => document.querySelector(s);
// Depth Anything V2 Metric Indoor Small, exported to ONNX (q8) and served from ./models: depth in metres
const MODEL = 'da2-metric-indoor-small';
const OPENCV = 'https://docs.opencv.org/4.10.0/opencv.js';
const MAX_LIGHTS = 8;
const FLIP_Y = true;        // ponytail: XR camera readback is bottom-up on Chrome/ARCore; flip this if photos come out upside down
const DEFAULT_F35 = 26;     // ponytail: 35 mm-equivalent focal length of a typical phone main camera, used when EXIF has none
const FLIGHT_MS = 1400;

// ---------- lamp catalogue ----------
// gain: floor lamps stand far from walls and ceiling, so the same slider needs more light to look alike
// beam: 0 = omni, 1 = up+down, 2 = down only, 3 = up only; cone = cos of beam half-angle
// wall lamps: local +Z = wall normal, +Y = up. Floor lamps (floor: true): local +Z = up, standing on the floor point.
const LAMPS = {
  halo:   { name: 'Halo',   beam: 1, cone: 0.55, emit: [0, 0, 0.06] },
  kubus:  { name: 'Kubus',  beam: 1, cone: 0.85, emit: [0, 0, 0.05] },
  globe:  { name: 'Globe',  beam: 0, cone: 0,    emit: [0, 0, 0.17] },
  spot:   { name: 'Spot',   beam: 2, cone: 0.8,  emit: [0, -0.06, 0.11] },
  fluter: { name: 'Fluter', floor: true, gain: 8, beam: 3, cone: 0.2, emit: [0, 0, 1.84] },
  schirm: { name: 'Schirm', floor: true, gain: 5, beam: 1, cone: 0.1, emit: [0, 0, 1.42] },
  saeule: { name: 'Säule',  floor: true, gain: 4, beam: 0, cone: 0,   emit: [0, 0, 0.65] },
};

function kelvinColor(k) {
  const t = k / 100, c = (v) => Math.min(255, Math.max(0, v)) / 255;
  let r, g, b;
  if (t <= 66) { r = 255; g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
  else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.1 * Math.pow(t - 60, -0.0755); b = 255; }
  return new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

const bronze = () => new THREE.MeshStandardMaterial({ color: 0x8a6440, metalness: 0.8, roughness: 0.35, side: THREE.DoubleSide });
const bulb = (col) => new THREE.MeshBasicMaterial({ color: col });

function buildLampMeshes(kind, col) {
  const g = new THREE.Group();
  if (kind === 'halo') {
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.12, 32, 1, true, -Math.PI / 2, Math.PI), bronze());
    shell.material.emissive = col.clone().multiplyScalar(0.25);
    g.add(shell, new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.004, 0.06).translate(0, 0.0, 0.03), bulb(col)));
  } else if (kind === 'kubus') {
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.08).translate(0, 0, 0.04), bronze()));
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.002, 0.07).translate(0, 0.051, 0.04), bulb(col)));
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.002, 0.07).translate(0, -0.051, 0.04), bulb(col)));
  } else if (kind === 'globe') {
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.11).rotateX(Math.PI / 2).translate(0, 0, 0.055), bronze()));
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.01).rotateX(Math.PI / 2).translate(0, 0, 0.005), bronze()));
    g.add(new THREE.Mesh(new THREE.SphereGeometry(0.065, 32, 16).translate(0, 0, 0.17), bulb(col)));
  } else if (LAMPS[kind].floor) { // cylinders are built along Y; rotateX(90°) stands them along local Z = up
    const z = (geo, h) => new THREE.Mesh(geo.rotateX(Math.PI / 2).translate(0, 0, h), bronze());
    g.add(z(new THREE.CylinderGeometry(0.13, 0.14, 0.02, 32), 0.01));
    if (kind === 'fluter') {
      g.add(z(new THREE.CylinderGeometry(0.011, 0.011, 1.76), 0.88));
      g.add(z(new THREE.CylinderGeometry(0.2, 0.06, 0.08, 32, 1, true), 1.8));
      g.add(new THREE.Mesh(new THREE.CircleGeometry(0.19, 32).translate(0, 0, 1.83), bulb(col)));
    } else if (kind === 'schirm') {
      g.add(z(new THREE.CylinderGeometry(0.011, 0.011, 1.3), 0.65));
      const shade = z(new THREE.CylinderGeometry(0.2, 0.2, 0.32, 32, 1, true), 1.42);
      shade.material = new THREE.MeshStandardMaterial({ color: 0xf2e8d8, emissive: col.clone().multiplyScalar(0.7), roughness: 0.9, side: THREE.DoubleSide });
      g.add(shade);
    } else {
      g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.2, 32).rotateX(Math.PI / 2).translate(0, 0, 0.62), bulb(col)));
    }
  } else {
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.04).rotateX(Math.PI / 2).translate(0, 0, 0.02), bronze()));
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.03, 0.12, 24).translate(0, 0, 0.11), bronze()));
    g.add(new THREE.Mesh(new THREE.CircleGeometry(0.038, 24).rotateX(Math.PI / 2).translate(0, -0.0605, 0.11), bulb(col)));
  }
  return g;
}

// true vertical: WebXR space is gravity-aligned; for uploads it is estimated from floor/ceiling/table normals
const UP = new THREE.Vector3(0, 1, 0);

// orient object so local +Z = surface normal, local +Y ≈ up
function orient(obj, pos, n) {
  const z = n.clone().normalize();
  const ref = Math.abs(z.dot(UP)) > 0.9 ? roomX.clone() : UP.clone();
  const x = ref.clone().cross(z).normalize();
  const y = z.clone().cross(x);
  obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  obj.position.copy(pos);
}

const isWall = (n) => Math.abs(n.dot(UP)) < 0.7;
const isFloor = (n) => n.dot(UP) > 0.7;

// ---------- three setup ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
$('#stage').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 1.2));
const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100);

const reticle = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.09, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xf08a1c }));
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);
let anchorMarker = null;

// ---------- state ----------
const photos = [];     // { canvas, w, h, proj:Matrix4, cam:Matrix4, calib:[Vector3], depth (m), dw, dh, scale, posed, mesh }
let anchor = null;     // { pos, normal }
const lamps = [];      // { kind, kelvin, power, group }
let selected = null, current = -1, flight = null, addMode = false, uploadMode = false;

// ---------- start ----------
const hasXR = navigator.xr && await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
$('#mode').textContent = hasXR
  ? 'WebXR verfügbar: volles Tracking mit Tiefenkalibrierung.'
  : 'Kein WebXR (z. B. iOS Safari): Kamera-Modus mit Gyroskop, Position wird nicht getrackt.';
$('#go').onclick = () => (hasXR ? startXR() : startFallback()).catch((e) => alert(e.message));
$('#uploadStart').onchange = (e) => uploadFiles(e.target.files);
// three photos of a living room shipped with the app, to try the editor without own photos
$('#example').onclick = async () => {
  busy('Beispielraum wird geladen …');
  const files = await Promise.all([1, 2, 3].map(async (i) => new File([await (await fetch(`examples/raum-${i}.jpg`)).blob()], `raum-${i}.jpg`, { type: 'image/jpeg' })));
  uploadFiles(files);
};
async function uploadFiles(files) {
  uploadMode = true;
  loadEstimator();
  busy('Fotos werden gelesen …');
  for (const it of files) { // File, or { file, f35 } from the phone handoff
    const f = it.file ?? it;
    const img = await createImageBitmap(f); // applies EXIF orientation
    const s = Math.min(1, 1920 / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * s), height: Math.round(img.height * s) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    addPhoto(c, projFromF35(c.width, c.height, it.f35 ?? (await exifF35(f)) ?? DEFAULT_F35), new THREE.Matrix4(), []);
  }
  finishCapture().catch((err) => { busy(null); alert(err.message); });
}

// ---------- phone -> PC handoff ----------
// The PC shows a QR code: ?send=<random topic>#<AES key>. The phone shrinks the photos to editor size (reading the
// EXIF focal length first), encrypts them with AES-GCM and posts them to that topic on ntfy.sh, a free relay that
// keeps files for a few hours. The PC listens on the topic and decrypts. The key sits in the URL fragment, which the
// browser never sends to any server, so the relay only ever sees ciphertext. (WebRTC was tried: on many home
// networks no path is found, and PeerJS's public TURN relay does not answer.)
const RELAY = 'https://ntfy.sh/';
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
const sendTo = new URLSearchParams(location.search).get('send');
if (sendTo) startSender(sendTo, location.hash.slice(1));
else if (matchMedia('(pointer: fine)').matches) startReceiver(); // PC: offer the phone handoff

async function startReceiver() {
  const { default: qrcode } = await import('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/+esm');
  const topic = 'arlicht-' + b64u(crypto.getRandomValues(new Uint8Array(12)));
  const raw = crypto.getRandomValues(new Uint8Array(32)), key = await aesKey(raw);
  const url = new URL(location.href);
  url.search = `?send=${topic}`;
  url.hash = b64u(raw);
  const qr = qrcode(0, 'L');
  qr.addData(url.href);
  qr.make();
  $('#qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  $('#qr').title = url.href;
  $('#handoff').classList.remove('hidden');
  const got = [];
  let expected = 0;
  const es = new EventSource(`${RELAY}${topic}/sse`);
  const finish = () => {
    if (!expected || got.length < expected || !$('#start').classList.contains('show')) return;
    es.close();
    uploadFiles(got);
  };
  es.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.message?.startsWith('done:')) { expected = +m.message.slice(5); return finish(); }
    if (!m.attachment) return;
    $('#handoffText').textContent = `Foto ${got.length + 1} wird empfangen …`;
    const buf = new Uint8Array(await (await fetch(m.attachment.url)).arrayBuffer());
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12)));
    const n = new DataView(plain.buffer).getUint32(0), meta = JSON.parse(new TextDecoder().decode(plain.slice(4, 4 + n)));
    got.push({ file: new File([plain.slice(4 + n)], meta.name, { type: 'image/jpeg' }), f35: meta.f35 });
    $('#handoffText').textContent = `${got.length} Foto(s) empfangen …`;
    finish();
  };
}

async function startSender(topic, k) {
  show('send');
  const status = (t) => ($('#sendStatus').textContent = t);
  if (!k) return status('Der Link ist unvollständig. Bitte den QR-Code am PC neu scannen.');
  const key = await aesKey(unb64u(k));
  status('Bereit. Fotos auswählen.');
  $('#sendPick').onchange = async (e) => {
    const files = [...e.target.files];
    try {
      for (const [i, f] of files.entries()) {
        status(`Sende Foto ${i + 1}/${files.length} …`);
        const f35 = await exifF35(f); // read before shrinking: the canvas drops EXIF
        const img = await createImageBitmap(f), s = Math.min(1, 1920 / Math.max(img.width, img.height));
        const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * s), height: Math.round(img.height * s) });
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const jpg = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
        const meta = new TextEncoder().encode(JSON.stringify({ name: f.name, f35 }));
        const plain = new Uint8Array(4 + meta.length + jpg.length);
        new DataView(plain.buffer).setUint32(0, meta.length);
        plain.set(meta, 4); plain.set(jpg, 4 + meta.length);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
        const body = new Uint8Array(12 + enc.length);
        body.set(iv); body.set(enc, 12);
        const r = await fetch(RELAY + topic, { method: 'PUT', body, headers: { Filename: `${i}.bin` } });
        if (!r.ok) throw new Error(`Upload fehlgeschlagen (${r.status})`);
      }
      await fetch(RELAY + topic, { method: 'POST', body: `done:${files.length}` });
      status(`Fertig: ${files.length} Foto(s) gesendet. Weiter geht's am PC.`);
    } catch (err) {
      status(`${err.message}. Bitte nochmal versuchen.`);
    }
  };
}

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('show', s.id === id));
}
const busy = (txt) => { $('#busy').classList.toggle('show', !!txt); $('#busyText').textContent = txt || ''; };

let estimatorP = null;
function loadEstimator() {
  return (estimatorP ??= (async () => {
    const { pipeline, env } = await import('transformers');
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    // path only, no origin: transformers.js skips its local file-exists check for http(s) URLs and then drops the processor
    env.localModelPath = new URL('./models/', import.meta.url).pathname;
    if (navigator.gpu) {
      try { return await pipeline('depth-estimation', MODEL, { device: 'webgpu', dtype: 'q8' }); }
      catch (e) { console.warn('WebGPU failed, using WASM', e); }
    }
    return pipeline('depth-estimation', MODEL, { device: 'wasm', dtype: 'q8' });
  })());
}

function updateArUi() {
  $('#shutter').textContent = photos.length;
  $('#shutter').disabled = hasXR && !anchor;
  $('#done').disabled = !photos.length;
  $('#status').textContent = hasXR && !anchor
    ? 'Ziele auf die Wand (oder den Boden davor) und setze den Anker.'
    : `Anker gesetzt. Fotos aus mehreren Blickwinkeln machen (${photos.length}).`;
}

// ---------- WebXR capture (Android Chrome) ----------
let hitSource = null, lastHit = null, captureReq = false, readFb = null;
// AR: surfaces ARCore measured (anchor + the centre hit of every photo): exact, unlike the per-photo depth estimate
const tracked = []; // { p, n }
function hitPlane(m, from) { // hit pose matrix -> { p, n } with the normal (pose +Y) facing the viewer
  const p = new THREE.Vector3().setFromMatrixPosition(m), n = new THREE.Vector3(m.elements[4], m.elements[5], m.elements[6]).normalize();
  if (n.dot(from.clone().sub(p)) < 0) n.negate();
  return { p, n };
}

async function startXR() {
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test', 'camera-access'],
    optionalFeatures: ['dom-overlay'],
    domOverlay: { root: $('#ar') },
  });
  renderer.xr.setReferenceSpaceType('local');
  await renderer.xr.setSession(session);
  const space = await session.requestReferenceSpace('viewer');
  // feature points also land on walls that ARCore doesn't recognise as a vertical plane
  hitSource = await session.requestHitTestSource({ space, entityTypes: ['plane', 'point'] })
    .catch(() => session.requestHitTestSource({ space }));
  show('ar');
  loadEstimator(); // download model while user takes photos
  updateArUi();
  $('#anchor').onclick = () => {
    if (!lastHit) return;
    const m = new THREE.Matrix4().fromArray(lastHit);
    anchor = { pos: new THREE.Vector3().setFromMatrixPosition(m), normal: new THREE.Vector3(m.elements[4], m.elements[5], m.elements[6]).normalize() };
    if (anchorMarker) scene.remove(anchorMarker);
    const toCam = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld).sub(anchor.pos);
    if (anchor.normal.dot(toCam) < 0) anchor.normal.negate();
    anchorMarker = isWall(anchor.normal) ? buildLampMeshes('halo', kelvinColor(2700)) : reticle.clone();
    if (isWall(anchor.normal)) orient(anchorMarker, anchor.pos, anchor.normal);
    else { anchorMarker.matrixAutoUpdate = false; anchorMarker.matrix.copy(m); }
    scene.add(anchorMarker);
    updateArUi();
  };
  $('#shutter').onclick = () => (captureReq = true);
  $('#done').onclick = () => session.end();
  session.addEventListener('end', () => { renderer.setAnimationLoop(null); hitSource = null; finishCapture(); });
  renderer.setAnimationLoop(xrFrame);
}

function xrFrame(t, frame) {
  if (!frame) return;
  const ref = renderer.xr.getReferenceSpace();
  const hit = hitSource && frame.getHitTestResults(hitSource)[0];
  const pose = hit && hit.getPose(ref);
  reticle.visible = !!pose;
  lastHit = pose ? Array.from(pose.transform.matrix) : null;
  if (pose) reticle.matrix.fromArray(lastHit);
  if (captureReq) { captureReq = false; captureXR(frame, ref); }
  renderer.render(scene, camera);
}

function captureXR(frame, ref) {
  const view = frame.getViewerPose(ref)?.views[0];
  if (!view?.camera) return alert('Kein Kamerazugriff (camera-access) verfügbar.');
  const gl = renderer.getContext();
  const tex = renderer.xr.getBinding().getCameraImage(view.camera);
  const { width: w, height: h } = view.camera;
  const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  readFb ??= gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, readFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const px = new Uint8ClampedArray(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
  if (FLIP_Y) {
    const row = w * 4, tmp = new Uint8ClampedArray(row);
    for (let y = 0; y < h >> 1; y++) {
      const a = y * row, b = (h - 1 - y) * row;
      tmp.set(px.subarray(a, a + row)); px.copyWithin(a, b, b + row); px.set(tmp, b);
    }
  }
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  canvas.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
  const calib = lastHit ? [new THREE.Vector3(lastHit[12], lastHit[13], lastHit[14])] : []; // hit at screen centre = metric depth sample
  if (lastHit) tracked.push(hitPlane(new THREE.Matrix4().fromArray(lastHit), new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(view.transform.matrix))));
  addPhoto(canvas, new THREE.Matrix4().fromArray(view.projectionMatrix), new THREE.Matrix4().fromArray(view.transform.matrix), calib);
}

// ---------- fallback capture (iOS Safari / desktop): camera + gyro, rotation only ----------
const orientQ = new THREE.Quaternion();
function onOrient(e) {
  if (e.alpha == null) return;
  const d = THREE.MathUtils.DEG2RAD, so = (screen.orientation?.angle ?? window.orientation ?? 0) * d;
  orientQ.setFromEuler(new THREE.Euler(e.beta * d, e.alpha * d, -e.gamma * d, 'YXZ'))
    .multiply(new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2))
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -so));
}

// 35 mm-equivalent focal length is defined on the 43.27 mm full-frame diagonal
function projFromF35(w, h, f35) {
  const fpx = f35 * Math.hypot(w, h) / 43.27;
  return new THREE.PerspectiveCamera(2 * Math.atan(h / 2 / fpx) * 180 / Math.PI, w / h, 0.01, 100).projectionMatrix.clone();
}

// FocalLengthIn35mmFilm (0xA405) from a JPEG's EXIF block, or null
async function exifF35(file) {
  const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
  for (let o = 2; o + 10 < v.byteLength;) {
    const m = v.getUint16(o), len = v.getUint16(o + 2);
    if (m === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
      const t = o + 10, le = v.getUint16(t) === 0x4949;
      const u16 = (q) => v.getUint16(t + q, le), u32 = (q) => v.getUint32(t + q, le);
      const find = (ifd, tag) => { for (let i = 0, n = u16(ifd); i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return ifd + 2 + i * 12; return null; };
      const ex = find(u32(4), 0x8769);
      const e = ex != null && find(u32(ex + 8), 0xa405);
      return e ? u16(e + 8) || null : null;
    }
    if ((m & 0xff00) !== 0xff00) break;
    o += 2 + len;
  }
  return null;
}
const fallbackCam = () => new THREE.Matrix4().makeRotationFromQuaternion(orientQ);

async function startFallback() {
  if (typeof DeviceOrientationEvent?.requestPermission === 'function') await DeviceOrientationEvent.requestPermission().catch(() => {});
  addEventListener('deviceorientation', onOrient);
  const video = $('#video');
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } }, audio: false });
    await video.play();
    video.classList.remove('hidden');
  } catch (e) { console.warn('no camera', e); }
  $('#anchor').classList.add('hidden'); // metric depth model: no anchor needed without hit-test
  show('ar');
  loadEstimator();
  updateArUi();
  $('#shutter').onclick = () => {
    if (!video.videoWidth) return;
    const c = Object.assign(document.createElement('canvas'), { width: video.videoWidth, height: video.videoHeight });
    c.getContext('2d').drawImage(video, 0, 0);
    addPhoto(c, projFromF35(c.width, c.height, DEFAULT_F35), fallbackCam(), []);
  };
  $('#done').onclick = () => {
    video.srcObject?.getTracks().forEach((t) => t.stop());
    removeEventListener('deviceorientation', onOrient);
    finishCapture();
  };
}

function addPhoto(canvas, proj, cam, calib) {
  photos.push({ canvas, w: canvas.width, h: canvas.height, proj, cam, calib, scale: 1, posed: !uploadMode });
  updateArUi();
}

// ---------- depth + reconstruction ----------

// depth map short side -> mesh columns: a finer depth map only shows with a finer mesh (GPU cost grows with the square)
const MESH_W = { 266: 120, 518: 160, 770: 240 };
$('#depthRes').value = localStorage.getItem('depthRes') ?? '266';
$('#depthRes').onchange = (e) => localStorage.setItem('depthRes', e.target.value);
const depthShort = () => ($('#depthRes').value === 'nb3' ? 518 : +$('#depthRes').value);
// p.depth: metres, slightly blurred; p.depthN: a much smoother copy for normals, since under grazing wall-washer
// light every tiny depth bump becomes a visible blotch
function smoothDepth(p) {
  blur(p.depth, p.dw, p.dh, 3);
  p.depthN = Float32Array.from(p.depth);
  for (let k = 0; k < 3; k++) blurEdge(p.depthN, p.dw, p.dh, 10, 0.04);
}
// canvas -> { depth (metres), dw, dh }, from the local model or from Nano Banana 3
async function depthOf(canvas) {
  const S = depthShort(), s = S / Math.min(canvas.width, canvas.height);
  if ($('#depthRes').value === 'nb3') return nb3Depth(canvas, Math.round(canvas.width * s), Math.round(canvas.height * s));
  const est = await loadEstimator();
  // short side = S, so the processor (keep_aspect_ratio, multiple of 14) barely rescales: depth map ≈ photo shape at S
  (est.processor.image_processor ?? est.processor).size = { width: S, height: S };
  const small = scaled(canvas, s);
  const url = URL.createObjectURL(await new Promise((r) => small.toBlob(r, 'image/jpeg', 0.9)));
  const { predicted_depth: d } = await est(url);
  URL.revokeObjectURL(url);
  const [dh, dw] = d.dims.slice(-2);
  return { depth: Float32Array.from(d.data), dw, dh };
}
const scaled = (src, s) => {
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(src.width * s), height: Math.round(src.height * s) });
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
};

// ---------- Nano Banana 3 (Gemini API, with the user's own key; the key stays in this browser) ----------
function geminiKey() {
  let k = localStorage.getItem('geminiKey');
  if (!k) {
    k = prompt('Schlüssel für Nano Banana 3: Vercel-AI-Gateway-Schlüssel (vck_…) oder Gemini-API-Schlüssel (kostenpflichtige Stufe). Er wird nur in diesem Browser gespeichert und nur an Vercel bzw. Google geschickt.')?.trim();
    if (k) localStorage.setItem('geminiKey', k);
  }
  return k;
}
const RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '5:4', '4:5', '21:9'];
const ratioOf = (w, h) => RATIOS.reduce((b, r) => { const [x, y] = r.split(':'); const [bx, by] = b.split(':'); return Math.abs(Math.log((x / y) * (h / w))) < Math.abs(Math.log((bx / by) * (h / w))) ? r : b; });
const b64 = (canvas, type = 'image/png') => canvas.toDataURL(type, 0.92).split(',')[1];
// one call, straight to Google (Gemini key, Interactions API) or via Vercel AI Gateway (vck_ key, Chat Completions);
// returns the last image the model produced
let serverless = null; // null: not tried yet
async function nb3(input, w, h, size = '1K') {
  const chat = input.map((i) => (i.type === 'text' ? { type: 'text', text: i.text } : { type: 'image_url', image_url: { url: `data:${i.mime_type};base64,${i.data}` } }));
  // on Vercel the server function holds the key; elsewhere (Wi-Fi server, localhost) it 404s and the user's own key is used
  let r = localStorage.getItem('geminiKey') || serverless === false ? null
    : await fetch(new URL('../api/nb3', location.href), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: chat }) });
  if (r && (r.status === 404 || r.status === 405 || r.status === 501)) { serverless = false; r = null; }
  const key = r ? '' : geminiKey(), gateway = r || key?.startsWith('vck_');
  if (!r && !key) throw new Error('kein Schlüssel');
  r ??= gateway
    ? await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'google/gemini-nano-banana-3', modalities: ['text', 'image'],
        messages: [{ role: 'user', content: chat }],
      }),
    })
    : await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
      body: JSON.stringify({
        model: 'gemini-nano-banana-3', input,
        generation_config: { thinking_level: 'medium' },
        response_format: { type: 'image', mime_type: 'image/png', image_size: size, aspect_ratio: ratioOf(w, h) },
      }),
    });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j.error?.message ?? `HTTP ${r.status}`;
    if (key && (r.status === 401 || r.status === 403 || /api key/i.test(msg))) localStorage.removeItem('geminiKey');
    throw new Error(msg);
  }
  let url = null;
  if (gateway) {
    const m = j.choices?.[0]?.message;
    url = m?.images?.at(-1)?.image_url?.url;
    if (!url) throw new Error(m?.content || 'kein Bild zurückbekommen');
  } else {
    const imgs = [], texts = [];
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      if (o.type === 'image' && o.data) imgs.push(o);
      else if (o.type === 'text' && o.text) texts.push(o.text);
      else Object.values(o).forEach(walk);
    })(j.steps?.filter((s) => s.type === 'model_output') ?? j);
    if (!imgs.length && j.output_image?.data) imgs.push(j.output_image);
    if (!imgs.length) throw new Error(texts.join(' ') || 'kein Bild zurückbekommen');
    url = `data:${imgs.at(-1).mime_type ?? 'image/png'};base64,${imgs.at(-1).data}`;
  }
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}
// resized copy of the image's pixels, without smoothing (blended colours would decode to wrong depths/labels)
function pixels(img, w, h) {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingEnabled = false;
  x.drawImage(img, 0, 0, w, h);
  return x.getImageData(0, 0, w, h).data;
}
// NB3 metric depth is a rainbow along the RGB cube edges black-red-yellow-green-cyan-blue-magenta-white;
// arc length w in [0,1] -> metres = 10 ((1-w)^-1/2 - 1) (Google's decode_hilbert_depth, scale 0.3, p -3)
// ponytail: sharp corners, the notebook rounds them with r = 10/255; only matters for colours right at a corner
const PATH = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]];
function rainbowMetres(r, g, b) {
  const c = [r, g, b];
  let best = Infinity, w = 0;
  for (let s = 0; s < 7; s++) {
    const A = PATH[s], B = PATH[s + 1], ax = [0, 1, 2].find((k) => A[k] !== B[k]), dir = B[ax] - A[ax];
    const t = Math.min(1, Math.max(0, (c[ax] - A[ax]) * dir));
    let d = 0;
    for (let k = 0; k < 3; k++) d += (c[k] - (k === ax ? A[k] + dir * t : A[k])) ** 2;
    if (d < best) { best = d; w = (s + t) / 7; }
  }
  return 10 * ((1 - Math.min(w, 0.995)) ** -0.5 - 1);
}
const NB3_DEPTH = 'Produce a metric depth map of this image using a continuous rainbow gradient: black at 0m, dark red at 0.38m, red at 0.80m, orange at 1.28m, yellow at 1.83m, yellow-green at 2.47m, green at 3.23m, aquamarine at 4.14m, cyan at 5.28m, sky blue at 6.73m, blue at 8.71m, violet at 11.6m, magenta at 16.5m, pink at 27.4m, pale pink at 50m, and white at infinity. Blend depth smoothly without original colors, textures, or shadows. For transparent surfaces like glass, ignore them and predict the depth of the scene behind them.';
async function nb3Depth(canvas, dw, dh) {
  const src = scaled(canvas, Math.min(1, 1536 / Math.max(canvas.width, canvas.height)));
  const img = await nb3([{ type: 'text', text: NB3_DEPTH }, { type: 'image', mime_type: 'image/jpeg', data: b64(src, 'image/jpeg') }], canvas.width, canvas.height);
  const px = pixels(img, dw, dh), depth = new Float32Array(dw * dh), memo = new Map();
  for (let q = 0; q < depth.length; q++) {
    const key = (px[q * 4] << 16) | (px[q * 4 + 1] << 8) | px[q * 4 + 2];
    let m = memo.get(key);
    if (m === undefined) memo.set(key, (m = rainbowMetres(px[q * 4] / 255, px[q * 4 + 1] / 255, px[q * 4 + 2] / 255)));
    depth[q] = m;
  }
  return { depth, dw, dh };
}
async function finishCapture() {
  if (!photos.length) return show('start');
  aligned = false;
  if (anchorMarker) scene.remove(anchorMarker);
  reticle.visible = false;
  const cloud = $('#depthRes').value === 'nb3';
  busy(cloud ? 'Tiefe kommt von Nano Banana 3 …' : 'KI-Tiefenmodell wird geladen …');
  for (const [i, p] of photos.entries()) {
    busy(`Tiefe wird berechnet … ${i + 1}/${photos.length}`);
    try { Object.assign(p, await depthOf(p.canvas)); }
    catch (e) { busy(null); alert(`Tiefe fehlgeschlagen: ${e.message}`); return show('start'); }
    p.gw = MESH_W[depthShort()] ?? 160;
    console.info(`photo ${i}: depth ${p.dw} x ${p.dh}`);
    smoothDepth(p);
  }
  if (anchor) photos.forEach(calibrate);
  if (uploadMode) photos.forEach(selfCalibrate);
  if (uploadMode && photos.length > 1) {
    busy('Kamerapositionen werden berechnet …');
    await registerPhotos();
  }
  busy('Szene wird aufgebaut …');
  for (const p of photos) {
    p.mesh = buildPhotoMesh(p);
    p.mesh.visible = false;
    scene.add(p.mesh);
  }
  if (uploadMode) estimateUp();
  if (uploadMode && photos.length > 1) {
    alignFloors(); alignFloors(); // second pass: the floor band shifts with the scale
    busy('Tiefen werden abgeglichen …');
    await new Promise((r) => setTimeout(r)); // let the busy text paint
    estimateRoomYaw(); // wall targets snap to the room axes
    refineDepth();
  }
  estimateRoomYaw();
  photos.forEach((p, i) => p.planes && console.info(`photo ${i} final: planes ${rectError(p, p.planes)?.toFixed(1)}° off`)); // incl. refine grid
  // AR: the tracked wall gives the room's axis exactly; the yaw from depth normals can be off by many degrees,
  // and the angle lock would then turn the lamp away from the wall it was anchored to
  if (anchor && isWall(anchor.normal)) roomX.copy(anchor.normal).projectOnPlane(UP).normalize();
  if (anchor && isWall(anchor.normal)) addLamp('halo', anchor.pos, anchor.normal);
  else if (anchor && isFloor(anchor.normal)) addLamp('schirm', anchor.pos, UP);
  else $('#add').onclick();
  selectLamp(null);
  buildThumbs();
  show('editor');
  busy(null);
  goTo(0, false);
  renderer.setAnimationLoop(editorFrame);
}

// Photo 0's camera defines "up" for uploads, and it is rarely held level. Walls are vertical and floor/table are
// horizontal; a sloped (attic) ceiling is neither, so it is left out. Up = the direction most perpendicular to the
// wall normals and most parallel to the floor normals: smallest eigenvector of mean(wall nnT) - mean(floor nnT).
function estimateUp() {
  let est = new THREE.Vector3(0, 1, 0);
  const n = new THREE.Vector3();
  for (let iter = 0; iter < 3; iter++) {
    const W = new Array(9).fill(0), F = new Array(9).fill(0);
    let nw = 0, nf = 0;
    for (const p of photos) {
      const a = p.mesh.geometry.attributes.normal;
      for (let i = 0; i < a.count; i += 3) {
        n.fromBufferAttribute(a, i);
        const d = Math.abs(n.dot(est)), M = d < 0.3 ? (nw++, W) : d > 0.95 ? (nf++, F) : null;
        if (M) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[r * 3 + c] += n.getComponent(r) * n.getComponent(c);
      }
    }
    if (nw + nf < 500) return; // too little structure: keep photo 0's up
    // power iteration on 2I - (W - F): its largest eigenvector is the smallest one of W - F
    const A = W.map((w, k) => (k % 4 === 0 ? 2 : 0) - w / Math.max(nw, 1) + F[k] / Math.max(nf, 1));
    const u = est.clone();
    for (let k = 0; k < 100; k++) u.set(A[0] * u.x + A[1] * u.y + A[2] * u.z, A[3] * u.x + A[4] * u.y + A[5] * u.z, A[6] * u.x + A[7] * u.y + A[8] * u.z).normalize();
    est = u.dot(est) < 0 ? u.negate() : u;
  }
  UP.copy(est);
  console.info('up', UP.toArray().map((v) => v.toFixed(3)).join(' '));
}

// Rooms are boxes: floor ⟂ walls, walls at 90° or parallel. A wrong focal length (EXIF missing, crop, zoom) or a depth
// offset in the model skews every photo a little, and the errors add up across photos. So per photo: find the big
// planes (RANSAC), then grid-search the focal factor k and depth offset b that make those planes most rectangular.
const planeNormal = (P) => { // least-squares plane normal: smallest eigenvector of the covariance (power iteration on tr*I - C)
  const m = P.reduce((s, x) => s.add(x), new THREE.Vector3()).divideScalar(P.length), C = new Array(9).fill(0);
  for (const x of P) { const d = [x.x - m.x, x.y - m.y, x.z - m.z]; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r * 3 + c] += d[r] * d[c]; }
  const tr = C[0] + C[4] + C[8], A = C.map((v, k) => (k % 4 === 0 ? tr : 0) - v), n = new THREE.Vector3(0.3, 0.8, 0.5);
  for (let k = 0; k < 60; k++) n.set(A[0] * n.x + A[1] * n.y + A[2] * n.z, A[3] * n.x + A[4] * n.y + A[5] * n.z, A[6] * n.x + A[7] * n.y + A[8] * n.z).normalize();
  return { n, m };
};
function photoPlanes(p) { // up to 4 planes, each a list of [u, v] samples
  const W = 64, Hh = Math.round(W * p.h / p.w), uv = [], P = [];
  for (let j = 0; j <= Hh; j++) for (let i = 0; i <= W; i++) uv.push([i / W, j / Hh]);
  const pts = (k, b) => uv.map(([u, v]) => camPoint(p, u, v, k, b));
  let left = uv.map((_, i) => i), X = pts(1, 0), seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const planes = [];
  for (let r = 0; r < 4; r++) {
    let best = [];
    for (let it = 0; it < 400; it++) {
      const [a, b, c] = [0, 1, 2].map(() => X[left[Math.floor(rnd() * left.length)]]);
      const n = b.clone().sub(a).cross(c.clone().sub(a));
      if (n.lengthSq() < 1e-8) continue;
      n.normalize();
      const inl = left.filter((i) => Math.abs(n.dot(X[i].clone().sub(a))) < 0.015 * -X[i].z + 0.01);
      if (inl.length > best.length) best = inl;
    }
    if (best.length < uv.length * 0.06) break;
    const { n, m } = planeNormal(best.map((i) => X[i]));
    best = left.filter((i) => Math.abs(n.dot(X[i].clone().sub(m))) < 0.015 * -X[i].z + 0.01);
    planes.push(best.map((i) => uv[i]));
    const set = new Set(best); left = left.filter((i) => !set.has(i));
  }
  return planes;
}
const camPoint = (p, u, v, k = 1, b = 0) => {
  const d = Math.max(0.1, depthAt(p, u, v, p.depthN) + b), e = p.proj.elements;
  return new THREE.Vector3((2 * u - 1) / (e[0] * k) * d, (1 - 2 * v) / (e[5] * k) * d, -d);
};
// weighted mean deviation (degrees) of all plane pairs from the nearest of 0° / 90°
function rectError(p, planes, k = 1, b = 0) {
  const N = planes.map((pl) => [planeNormal(pl.map(([u, v]) => camPoint(p, u, v, k, b))).n, pl.length]);
  let s = 0, w = 0;
  for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) {
    const th = Math.acos(Math.min(1, Math.abs(N[i][0].dot(N[j][0])))) * 180 / Math.PI, ww = Math.sqrt(N[i][1] * N[j][1]);
    s += ww * Math.min(th, 90 - th); w += ww;
  }
  return w ? s / w : null;
}
function selfCalibrate(p, i) {
  const planes = (p.planes = photoPlanes(p));
  const e0 = rectError(p, planes);
  if (planes.length < 3 || e0 === null) return console.info(`calib ${i}: ${planes.length} planes, kept`);
  const dm = median(Array.from(p.depthN));
  const cost = (k, b) => rectError(p, planes, k, b) + 10 * Math.abs(Math.log(k)) + 10 * Math.abs(b / dm); // ponytail: mild pull to EXIF values when planes can't decide
  let best = [cost(1, 0), 1, 0];
  for (let ki = -10; ki <= 10; ki++) for (let bi = -10; bi <= 10; bi++) {
    const k = Math.exp(ki * 0.05), b = bi * 0.05 * dm, c = cost(k, b);
    if (c < best[0]) best = [c, k, b];
  }
  const [, k, b] = best;
  if (k === 1 && b === 0) return console.info(`calib ${i}: ${planes.length} planes, ${e0.toFixed(1)}° off, kept`);
  const e1 = rectError(p, planes, k, b);
  p.proj.elements[0] *= k; p.proj.elements[5] *= k;
  for (const a of [p.depth, p.depthN]) for (let q = 0; q < a.length; q++) a[q] = Math.max(0.1, a[q] + b);
  console.info(`calib ${i}: ${planes.length} planes, focal x${k.toFixed(2)}, depth ${b >= 0 ? '+' : ''}${b.toFixed(2)} m; planes ${e0.toFixed(1)}° -> ${e1.toFixed(1)}° off`);
}

// Every photo has its own depth estimate, and PnP only fixes its scale at the matched features: the floors of two
// photos can end up decimetres apart. The floor is the biggest surface everyone sees, so rescale each photo's depth
// about its own camera (keeps the photo exact from its viewpoint) until its floor sits at the common floor height.
function floorHeight(p) {
  const a = p.mesh.geometry.attributes, n = new THREE.Vector3(), v = new THREE.Vector3(), hs = [];
  for (let i = 0; i < a.normal.count; i++) if (n.fromBufferAttribute(a.normal, i).dot(UP) > 0.9) hs.push(v.fromBufferAttribute(a.position, i).dot(UP));
  if (hs.length < 200) return null;
  hs.sort((x, y) => x - y);
  const low = hs[Math.floor(hs.length * 0.1)] + 0.2; // floor = lowest horizontal surface; tables and shelves lie above
  return median(hs.filter((h) => h < low));
}
let floorRef = null, aligned = false; // aligned: refineDepth made the photos' meshes coincide
function rebuildMesh(p) {
  scene.remove(p.mesh); p.mesh.geometry.dispose(); p.mesh.material.uniforms.map.value.dispose();
  p.mesh = buildPhotoMesh(p); p.mesh.visible = false; scene.add(p.mesh);
}
function alignFloors() {
  const camH = (p) => new THREE.Vector3().setFromMatrixPosition(p.cam).dot(UP);
  const fl = photos.map(floorHeight), known = fl.filter((h) => h !== null);
  if (known.length < 2) return;
  const ref = floorRef = median(known);
  photos.forEach((p, i) => {
    if (fl[i] === null || camH(p) - fl[i] < 0.3) return;
    const s = THREE.MathUtils.clamp((camH(p) - ref) / (camH(p) - fl[i]), 0.6, 1.6); // ponytail: clamp guards a missed floor
    p.scale *= s;
    rebuildMesh(p);
    console.info(`photo ${i}: floor ${fl[i].toFixed(2)} -> ${floorHeight(p)?.toFixed(2)} (target ${ref.toFixed(2)}, scale x${s.toFixed(2)})`);
  });
}

// Joint refinement, as in consistent video depth (Luo et al. 2020, Kopf et al. 2021): each photo gets a smooth GX x GY
// grid of log depth factors, and each photo but 0 a small pose correction. Levenberg-Marquardt minimises
//  - the 3D gap between both back-projections of every feature match (one spot in the room = one point),
//  - floor samples off the common floor height,
//  - samples of each big plane (RANSAC) off that plane, its normal snapped to up or the nearest room axis (box corners at 90°),
//  - grid roughness and a weak pull to 0, so depth only bends where the matches ask for it.
function refineDepth() {
  const act = photos.filter((p) => p.posed && p.feat);
  if (!cvLib || act.length < 2 || floorRef === null) return;
  const cv = cvLib, NG = GX * GY, LS = 0.5, LP = 0.1, KM = 0.05, KF = 0.03;
  const rayOf = (p, u, v) => { const r = new THREE.Vector3(u * 2 - 1, 1 - v * 2, 0.5).applyMatrix4(p.proj.clone().invert()); return r.divideScalar(-r.z); };
  const sample = (p, u, v) => { const d = depthAt(p, u, v); return d > 0.1 && d < 15 ? { p, c0: rayOf(p, u, v).multiplyScalar(d), w: gridW(u, v) } : null; };
  const toPx = (p, f, X) => { const c = X.clone().applyMatrix4(p.cam.clone().invert()); if (c.z > -0.05) return null; const n = c.applyMatrix4(p.proj); return [(n.x + 1) / 2 * f.w, (1 - n.y) / 2 * f.h]; };
  // matches: ratio test + epipolar check (b's pixel must lie near a's viewing ray seen from b), so depth errors don't reject them
  const matches = [];
  for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
    const a = act[i], b = act[j], fa = a.feat, fb = b.feat, bf = new cv.BFMatcher(cv.NORM_HAMMING), knn = new cv.DMatchVectorVector();
    bf.knnMatch(fa.desc, fb.desc, knn, 2);
    for (let k = 0; k < knn.size(); k++) {
      const m = knn.get(k);
      if (m.size() < 2 || m.get(0).distance > RATIO * m.get(1).distance) continue;
      const pa = fa.pts[m.get(0).queryIdx], pb = fb.pts[m.get(0).trainIdx];
      const sa = sample(a, pa.x / fa.w, pa.y / fa.h), sb = sample(b, pb.x / fb.w, pb.y / fb.h);
      if (!sa || !sb) continue;
      const e0 = toPx(b, fb, sa.c0.clone().multiplyScalar(0.5).applyMatrix4(a.cam)), e1 = toPx(b, fb, sa.c0.clone().multiplyScalar(2).applyMatrix4(a.cam));
      if (!e0 || !e1) continue;
      const dx = e1[0] - e0[0], dy = e1[1] - e0[1], t = THREE.MathUtils.clamp(((pb.x - e0[0]) * dx + (pb.y - e0[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      if (Math.hypot(pb.x - e0[0] - t * dx, pb.y - e0[1] - t * dy) < 8) matches.push([sa, sb]);
    }
    bf.delete(); knn.delete();
  }
  // floor samples: mesh vertices facing up near the common floor height
  const floors = [];
  for (const p of act) {
    const a = p.mesh.geometry.attributes, gw = p.gw, gh = Math.round(gw * p.h / p.w), n = new THREE.Vector3(), x = new THREE.Vector3(), cand = [];
    for (let k = 0; k < a.normal.count; k++)
      if (n.fromBufferAttribute(a.normal, k).dot(UP) > 0.9 && Math.abs(x.fromBufferAttribute(a.position, k).dot(UP) - floorRef) < 0.15) cand.push(k);
    for (let q = 0; q < cand.length; q += Math.max(1, Math.floor(cand.length / 200))) {
      const k = cand[q], s0 = sample(p, (k % (gw + 1)) / gw, 1 - Math.floor(k / (gw + 1)) / gh);
      if (s0) floors.push(s0);
    }
  }
  if (matches.length < 30) return console.warn('refine: only', matches.length, 'matches');
  // walls: the photo's RANSAC planes that face sideways within 20° of a room axis; target normal = that axis, offset free
  const roomZ = roomX.clone().cross(UP), walls = [];
  for (const p of act) for (const pl of p.planes ?? []) {
    const S = pl.filter((_, q) => q % Math.max(1, Math.floor(pl.length / 120)) === 0).map(([u, v]) => sample(p, u, v)).filter(Boolean);
    if (S.length < 20) continue;
    const { n, m } = planeNormal(S.map((s) => s.c0.clone().applyMatrix4(p.cam)));
    if (Math.abs(n.dot(UP)) > Math.cos(THREE.MathUtils.degToRad(20))) { const t = n.dot(UP) > 0 ? UP.clone() : UP.clone().negate(); walls.push({ S, t, d: t.dot(m) }); continue; } // floor, rug, table top
    if (Math.abs(n.dot(UP)) > 0.3) continue; // slanted (sofa back, cushions): not part of the box
    const th = Math.atan2(n.dot(roomZ), n.dot(roomX)), a = Math.round(th / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(th - a) > THREE.MathUtils.degToRad(20)) continue; // slanted: not a wall of the box
    const t = roomX.clone().multiplyScalar(Math.cos(a)).addScaledVector(roomZ, Math.sin(a));
    walls.push({ S, t, d: t.dot(m) });
  }
  // parameters: per photo NG grid values, then (not photo 0) rotation w and translation t about its camera centre; then one offset per wall
  let P = 0;
  for (const [i, p] of act.entries()) { p.grid = new Float64Array(NG); p.gi = P; p.pi = i ? P + NG : -1; P += NG + (i ? 6 : 0); }
  for (const w of walls) w.di = P++;
  const H = new Float64Array(P * P), g = new Float64Array(P);
  const C = new Map();
  const point = (s) => { // world point + Jacobian rows (per axis: [[param, d]])
    const p = s.p, e = Math.exp(s.w.reduce((acc, [k, w]) => acc + p.grid[k] * w, 0));
    const X = s.c0.clone().multiplyScalar(e).applyMatrix4(p.cam), v = X.clone().sub(C.get(p));
    const J = [[], [], []], vv = [v.x, v.y, v.z];
    for (const [k, w] of s.w) for (let c = 0; c < 3; c++) J[c].push([p.gi + k, vv[c] * w]);
    if (p.pi >= 0) {
      const cr = [[0, -v.z, v.y], [v.z, 0, -v.x], [-v.y, v.x, 0]]; // e_a x v, per a; row c = component
      for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) { if (cr[a][c]) J[c].push([p.pi + a, cr[a][c]]); if (a === c) J[c].push([p.pi + 3 + a, 1]); }
    }
    return { X, J };
  };
  const row = (J, r, wt, build) => {
    if (!build) return;
    for (const [a, ja] of J) { g[a] += wt * ja * r; for (const [b, jb] of J) H[a * P + b] += wt * ja * jb; }
  };
  const huber = (n, k) => (n < k ? n * n : 2 * k * n - k * k);
  const system = (build) => {
    if (build) { H.fill(0); g.fill(0); }
    act.forEach((p) => C.set(p, new THREE.Vector3().setFromMatrixPosition(p.cam)));
    let cost = 0;
    for (const [sa, sb] of matches) {
      const A = point(sa), B = point(sb), r = A.X.clone().sub(B.X), n = r.length(), wt = n < KM ? 1 : KM / n;
      cost += huber(n, KM);
      [r.x, r.y, r.z].forEach((rc, c) => row([...A.J[c], ...B.J[c].map(([k, d]) => [k, -d])], rc, wt, build));
    }
    const onPlane = (s, n, d, di) => { // sample s on plane n·X = d (d = param di when di >= 0)
      const A = point(s), r = A.X.dot(n) - d, wt = Math.abs(r) < KF ? 1 : KF / Math.abs(r), J = new Map();
      [n.x, n.y, n.z].forEach((u, c) => A.J[c].forEach(([k, dd]) => J.set(k, (J.get(k) ?? 0) + u * dd)));
      if (di >= 0) J.set(di, -1);
      row([...J], r, wt, build);
      return huber(Math.abs(r), KF);
    };
    for (const s of floors) cost += onPlane(s, UP, floorRef, -1);
    for (const w of walls) for (const s of w.S) cost += onPlane(s, w.t, w.d, w.di);
    for (const p of act) for (let y = 0; y < GY; y++) for (let x = 0; x < GX; x++) {
      const k = y * GX + x;
      for (const nb of [x + 1 < GX ? k + 1 : -1, y + 1 < GY ? k + GX : -1]) if (nb >= 0) {
        const r = LS * (p.grid[k] - p.grid[nb]); cost += r * r;
        row([[p.gi + k, LS], [p.gi + nb, -LS]], r, 1, build);
      }
      cost += (LP * p.grid[k]) ** 2;
      row([[p.gi + k, LP]], LP * p.grid[k], 1, build);
    }
    return cost;
  };
  const gaps = () => { act.forEach((p) => C.set(p, new THREE.Vector3().setFromMatrixPosition(p.cam))); return [median(matches.map(([a, b]) => point(a).X.distanceTo(point(b).X))), median(floors.map((s) => Math.abs(point(s).X.dot(UP) - floorRef))), walls.length ? median(walls.flatMap((w) => w.S.map((s) => Math.abs(point(s).X.dot(w.t) - w.d)))) : 0].map((v) => (v * 100).toFixed(1) + ' cm'); };
  const before = gaps();
  let cost = system(true), lambda = 1e-3;
  for (let it = 0; it < 25 && lambda < 1e4; it++) {
    const A = H.slice();
    for (let k = 0; k < P; k++) A[k * P + k] += lambda * H[k * P + k] + 1e-9;
    const dx = solveLinear(A, g.map((v) => -v), P);
    const saved = act.map((p) => [p.grid.slice(), p.cam.clone()]), savedD = walls.map((w) => w.d);
    for (const w of walls) w.d += dx[w.di];
    for (const p of act) {
      for (let k = 0; k < NG; k++) p.grid[k] = THREE.MathUtils.clamp(p.grid[k] + dx[p.gi + k], -0.5, 0.5);
      if (p.pi < 0) continue;
      const w = new THREE.Vector3(dx[p.pi], dx[p.pi + 1], dx[p.pi + 2]), ang = w.length(), c = new THREE.Vector3().setFromMatrixPosition(p.cam);
      const M = new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z);
      if (ang > 0) M.premultiply(new THREE.Matrix4().makeRotationAxis(w.divideScalar(ang), ang));
      M.premultiply(new THREE.Matrix4().makeTranslation(c.x + dx[p.pi + 3], c.y + dx[p.pi + 4], c.z + dx[p.pi + 5]));
      p.cam.premultiply(M);
    }
    const c2 = system(false);
    if (c2 < cost) { cost = system(true); lambda = Math.max(1e-6, lambda / 3); }
    else { act.forEach((p, i) => { p.grid.set(saved[i][0]); p.cam.copy(saved[i][1]); }); walls.forEach((w, i) => (w.d = savedD[i])); lambda *= 10; }
  }
  aligned = true;
  console.info(`refine: ${matches.length} matches, ${floors.length} floor samples; match gap ${before[0]} -> ${gaps()[0]}, floor gap ${before[1]} -> ${gaps()[1]}; ${walls.length} walls, wall gap ${before[2]} -> ${gaps()[2]}`);
  act.forEach(rebuildMesh);
}
// dense Gaussian elimination with partial pivoting; n is a few hundred at most
function solveLinear(A, b, n) {
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[piv * n + c])) piv = r;
    if (piv !== c) { for (let k = 0; k < n; k++) [A[c * n + k], A[piv * n + k]] = [A[piv * n + k], A[c * n + k]]; [b[c], b[piv]] = [b[piv], b[c]]; }
    const d = A[c * n + c] || 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k]; x[r] = s / (A[r * n + r] || 1e-12); }
  return x;
}

// Angle lock: lamps snap to the room's axes in steps of SNAP_DEG (0 = follow the wall normal freely), so a bumpy
// depth estimate does not bend a lamp. The room's axes: up, plus the dominant wall direction (mod 90°), found by
// averaging 4x the azimuth of all wall normals (the circular-mean trick for a 4-fold symmetric quantity).
let SNAP_DEG = 90;
const roomX = new THREE.Vector3(1, 0, 0);
function estimateRoomYaw() {
  const x0 = new THREE.Vector3(1, 0, 0).projectOnPlane(UP).normalize(), z0 = x0.clone().cross(UP); // horizontal basis
  const n = new THREE.Vector3();
  let c = 0, s = 0;
  for (const p of photos) {
    const a = p.mesh.geometry.attributes.normal;
    for (let i = 0; i < a.count; i += 3) {
      n.fromBufferAttribute(a, i);
      if (Math.abs(n.dot(UP)) > 0.3) continue;
      const th = Math.atan2(n.dot(z0), n.dot(x0));
      c += Math.cos(4 * th); s += Math.sin(4 * th);
    }
  }
  const yaw = Math.atan2(s, c) / 4;
  roomX.copy(x0).multiplyScalar(Math.cos(yaw)).addScaledVector(z0, Math.sin(yaw));
}
function snapNormal(n) {
  if (!SNAP_DEG) return n.clone().normalize();
  const st = THREE.MathUtils.degToRad(SNAP_DEG), roomZ = roomX.clone().cross(UP);
  const el = Math.round(Math.asin(THREE.MathUtils.clamp(n.dot(UP), -1, 1)) / st) * st;
  const az = Math.round(Math.atan2(n.dot(roomZ), n.dot(roomX)) / st) * st;
  const e = THREE.MathUtils.clamp(el, -Math.PI / 2, Math.PI / 2);
  return roomX.clone().multiplyScalar(Math.cos(e) * Math.cos(az)).addScaledVector(roomZ, Math.cos(e) * Math.sin(az)).addScaledVector(UP, Math.sin(e));
}

// separable box blur in place: model depth is bumpy, bumps show up as speckle in the relighting
function blur(a, w, h, r) {
  const t = new Float32Array(a.length);
  for (const [n, m, s1, s2] of [[w, h, 1, w], [h, w, w, 1]]) {
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
      let sum = 0, c = 0;
      for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++, c++) sum += a[j * s2 + k * s1];
      t[j * s2 + i * s1] = sum / c;
    }
    a.set(t);
  }
}

// separable box blur that only averages neighbours within `rel` of the centre depth, so furniture edges stay sharp
function blurEdge(a, w, h, r, rel) {
  const t = new Float32Array(a.length);
  for (const [n, m, s1, s2] of [[w, h, 1, w], [h, w, w, 1]]) {
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
      const c = a[j * s2 + i * s1], lim = c * rel;
      let sum = 0, cnt = 0;
      for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) {
        const v = a[j * s2 + k * s1];
        if (Math.abs(v - c) < lim) { sum += v; cnt++; }
      }
      t[j * s2 + i * s1] = sum / cnt;
    }
    a.set(t);
  }
}

const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
// bilinear: nearest-pixel lookup turns a slanted wall into stair steps, which show up as stripes in the lighting
const depthAt = (p, u, v, arr = p.depth) => { // u,v in [0,1], v=0 top; metres incl. per-photo scale
  const fx = THREE.MathUtils.clamp(u, 0, 1) * (p.dw - 1), fy = THREE.MathUtils.clamp(v, 0, 1) * (p.dh - 1);
  const x = Math.min(p.dw - 2, Math.floor(fx)), y = Math.min(p.dh - 2, Math.floor(fy)), ax = fx - x, ay = fy - y, i = y * p.dw + x;
  const top = arr[i] * (1 - ax) + arr[i + 1] * ax, bot = arr[i + p.dw] * (1 - ax) + arr[i + p.dw + 1] * ax;
  return (top * (1 - ay) + bot * ay) * p.scale * (p.grid ? Math.exp(gridW(u, v).reduce((s, [k, w]) => s + p.grid[k] * w, 0)) : 1);
};
// per-photo depth correction: log factors on a coarse GX x GY grid over the image, bilinear in between (see refineDepth)
const GX = 8, GY = 6;
const gridW = (u, v) => {
  const fx = THREE.MathUtils.clamp(u, 0, 1) * (GX - 1), fy = THREE.MathUtils.clamp(v, 0, 1) * (GY - 1);
  const x = Math.min(GX - 2, Math.floor(fx)), y = Math.min(GY - 2, Math.floor(fy)), ax = fx - x, ay = fy - y, k = y * GX + x;
  return [[k, (1 - ax) * (1 - ay)], [k + 1, ax * (1 - ay)], [k + GX, (1 - ax) * ay], [k + GX + 1, ax * ay]];
};

// The model already outputs metres; in AR, nudge each photo's scale to the tracked anchor + centre hit.
function calibrate(p) {
  const view = p.cam.clone().invert(), ratios = [];
  for (const w of [anchor.pos, ...p.calib]) {
    const c = w.clone().applyMatrix4(view);
    if (c.z > -0.05) continue;
    const n = c.clone().applyMatrix4(p.proj);
    if (Math.abs(n.x) > 1 || Math.abs(n.y) > 1) continue;
    ratios.push(-c.z / depthAt(p, (n.x + 1) / 2, (1 - n.y) / 2));
  }
  if (ratios.length) p.scale = THREE.MathUtils.clamp(median(ratios), 0.5, 2); // ponytail: clamp guards against a hit on the wrong surface
}

// ---------- upload mode: camera poses from feature matches (ORB + PnP, OpenCV.js) ----------
let cvP = null, cvLib = null;
function loadCV() {
  return (cvP ??= new Promise((res, rej) => {
    const s = Object.assign(document.createElement('script'), { src: OPENCV, async: true, onerror: rej });
    // cv is an Emscripten module with its own .then that resolves to itself: never await/resolve it directly
    s.onload = () => {
      const cv = window.cv;
      const done = () => { delete cv.then; res({ cv }); };
      if (cv.Mat) done(); else cv.onRuntimeInitialized = done;
    };
    document.head.appendChild(s);
  }));
}

const MATCH_PX = 1600; // white walls + repetitive wood/wicker: 960 px & 3000 ORB found only ~30 matches, this ~140
const RATIO = 0.8;
function features(cv, p) {
  const s = Math.min(1, MATCH_PX / Math.max(p.w, p.h)), w = Math.round(p.w * s), h = Math.round(p.h * s);
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  c.getContext('2d').drawImage(p.canvas, 0, 0, w, h);
  const rgba = cv.matFromImageData(c.getContext('2d').getImageData(0, 0, w, h)), gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  const orb = new cv.ORB(5000), kp = new cv.KeyPointVector(), desc = new cv.Mat(), none = new cv.Mat();
  orb.detectAndCompute(gray, none, kp, desc);
  const pts = Array.from({ length: kp.size() }, (_, i) => kp.get(i).pt);
  [rgba, gray, orb, kp, none].forEach((m) => m.delete());
  return { w, h, pts, desc, fx: p.proj.elements[0] * w / 2, fy: p.proj.elements[5] * h / 2 };
}

// pose of photo b from 3D points of an already posed photo a; returns { inliers, cam, ratios }
function solvePose(cv, a, fa, b, fb) {
  const bf = new cv.BFMatcher(cv.NORM_HAMMING), knn = new cv.DMatchVectorVector();
  bf.knnMatch(fa.desc, fb.desc, knn, 2);
  const obj = [], img = [];
  for (let i = 0; i < knn.size(); i++) {
    const m = knn.get(i);
    if (m.size() < 2 || m.get(0).distance > RATIO * m.get(1).distance) continue;
    const pa = fa.pts[m.get(0).queryIdx], pb = fb.pts[m.get(0).trainIdx];
    const z = depthAt(a, pa.x / fa.w, pa.y / fa.h);
    if (!(z > 0.1 && z < 15)) continue;
    const v = new THREE.Vector3((pa.x - fa.w / 2) / fa.fx * z, -(pa.y - fa.h / 2) / fa.fy * z, -z).applyMatrix4(a.cam);
    obj.push(v.x, v.y, v.z); img.push(pb.x, pb.y);
  }
  bf.delete(); knn.delete();
  if (img.length < 2 * 12) return { inliers: 0 };
  const O = cv.matFromArray(obj.length / 3, 3, cv.CV_64F, obj), I = cv.matFromArray(img.length / 2, 2, cv.CV_64F, img);
  const K = cv.matFromArray(3, 3, cv.CV_64F, [fb.fx, 0, fb.w / 2, 0, fb.fy, fb.h / 2, 0, 0, 1]);
  const dist = cv.Mat.zeros(4, 1, cv.CV_64F), rvec = new cv.Mat(), tvec = new cv.Mat(), inl = new cv.Mat(), R = new cv.Mat();
  const ok = cv.solvePnPRansac(O, I, K, dist, rvec, tvec, false, 500, 10, 0.99, inl);
  let res = { inliers: 0 };
  if (ok && inl.rows >= 15) { // ponytail: 15 locates harder photos; wrong poses get caught by the epipolar check in refineDepth
    cv.Rodrigues(rvec, R);
    const r = R.data64F, t = tvec.data64F;
    // OpenCV camera (x right, y down, z forward) -> three camera (y up, z backward)
    const view = new THREE.Matrix4().set(r[0], r[1], r[2], t[0], -r[3], -r[4], -r[5], -t[1], -r[6], -r[7], -r[8], -t[2], 0, 0, 0, 1);
    const ratios = [];
    for (let k = 0; k < inl.rows; k++) {
      const i = inl.data32S[k], c = new THREE.Vector3(obj[3 * i], obj[3 * i + 1], obj[3 * i + 2]).applyMatrix4(view);
      ratios.push(-c.z / depthAt(b, img[2 * i] / fb.w, img[2 * i + 1] / fb.h));
    }
    res = { inliers: inl.rows, cam: view.invert(), ratios };
  }
  [O, I, K, dist, rvec, tvec, inl, R].forEach((m) => m.delete());
  return res;
}

// photo 0 defines the world; every other photo is located against the posed photo it shares most matches with
async function registerPhotos() {
  const { cv } = await loadCV();
  const f = photos.map((p) => features(cv, p));
  photos[0].posed = true;
  for (let pass = 0; pass < 2; pass++) { // second pass picks up photos that only overlap with later ones
    for (const [i, b] of photos.entries()) {
      if (b.posed) continue;
      let best = { inliers: 0 };
      for (const [j, a] of photos.entries()) {
        if (!a.posed) continue;
        const r = solvePose(cv, a, f[j], b, f[i]);
        if (r.inliers > best.inliers) best = r;
      }
      if (!best.cam) continue;
      b.cam = best.cam; b.posed = true;
      b.scale *= THREE.MathUtils.clamp(median(best.ratios), 0.5, 2); // make this photo's depth agree with the shared world scale
      console.info(`photo ${i}: ${best.inliers} inliers, depth scale ${median(best.ratios).toFixed(2)}`);
    }
  }
  photos.forEach((p, i) => (p.feat = f[i])); // kept for mapping lamp positions between photos
  cvLib = cv;
  const lost = photos.filter((p) => !p.posed).length;
  if (lost) console.warn(lost, 'photo(s) could not be located; they share photo 0 pose');
}

const lightUniforms = {
  amb: { value: 0.55 },
  nL: { value: 0 },
  lPos: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lCol: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lDir: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lPar: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lExt: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector2()) }, // range (m), beam edge width (cos units)
};

const relightVS = `varying vec3 vW, vN; varying vec2 vUv;
void main(){ vUv = uv; vN = mat3(modelMatrix) * normal; vW = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vW,1.); }`;
const relightFS = `uniform sampler2D map; uniform float amb, opacity; uniform int nL;
uniform vec3 lPos[${MAX_LIGHTS}], lCol[${MAX_LIGHTS}], lDir[${MAX_LIGHTS}], lPar[${MAX_LIGHTS}]; uniform vec2 lExt[${MAX_LIGHTS}];
varying vec3 vW, vN; varying vec2 vUv;
void main(){
  vec3 base = texture2D(map, vUv).rgb;
  vec3 n = normalize(vN);
  if (dot(n, cameraPosition - vW) < 0.) n = -n;
  vec3 acc = vec3(0.);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= nL) break;
    vec3 L = lPos[i] - vW; float d2 = dot(L, L); L *= inversesqrt(d2);
    float c = dot(-L, lDir[i]), beam = lPar[i].z;
    float spot = beam < .5 ? 1. : smoothstep(lPar[i].y, lPar[i].y + lExt[i].y, beam < 1.5 ? abs(c) : beam < 2.5 ? -c : c);
    float r = d2 / (lExt[i].x * lExt[i].x), win = clamp(1. - r * r, 0., 1.); // smooth cut-off at the range
    acc += lCol[i] * lPar[i].x * (max(dot(n, L), 0.) * spot + .02) / (d2 + .02) * win * win;
  }
  gl_FragColor = vec4(base * (amb + acc), opacity);
  #include <colorspace_fragment>
}`;

function buildPhotoMesh(p) {
  const gw = p.gw ?? 160, gh = Math.round(gw * p.h / p.w);
  const N = (gw + 1) * (gh + 1);
  const pos = new Float32Array(N * 3), posN = new Float32Array(N * 3), nrm = new Float32Array(N * 3), uv = new Float32Array(N * 2), idx = [];
  const invP = p.proj.clone().invert(), ray = new THREE.Vector3(), v = new THREE.Vector3();
  for (let j = 0, k = 0; j <= gh; j++) for (let i = 0; i <= gw; i++, k++) {
    const u = i / gw, t = j / gh; // t = 0 bottom
    ray.set(u * 2 - 1, t * 2 - 1, 0.5).applyMatrix4(invP);
    ray.divideScalar(-ray.z);
    for (const [arr, out] of [[p.depth, pos], [p.depthN, posN]]) {
      v.copy(ray).multiplyScalar(THREE.MathUtils.clamp(depthAt(p, u, 1 - t, arr), 0.1, 20)).applyMatrix4(p.cam);
      out.set([v.x, v.y, v.z], k * 3);
    }
    uv.set([u, t], k * 2);
    if (i < gw && j < gh) { const a = k, b = k + 1, c = k + gw + 1, e = c + 1; idx.push(a, b, e, a, e, c); }
  }
  // normals by central differences on the smoothed surface
  const P = (i, j) => v.fromArray(posN, (Math.min(gh, Math.max(0, j)) * (gw + 1) + Math.min(gw, Math.max(0, i))) * 3).clone();
  for (let j = 0, k = 0; j <= gh; j++) for (let i = 0; i <= gw; i++, k++) {
    const n = P(i + 1, j).sub(P(i - 1, j)).cross(P(i, j + 1).sub(P(i, j - 1))).normalize();
    nrm.set([n.x, n.y, n.z], k * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.computeBoundingSphere();
  const map = new THREE.CanvasTexture(p.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.ShaderMaterial({
    vertexShader: relightVS, fragmentShader: relightFS, transparent: true, side: THREE.DoubleSide,
    uniforms: { ...lightUniforms, map: { value: map }, opacity: { value: 1 } },
  });
  return new THREE.Mesh(geo, mat);
}

// ---------- editor: views + flight ----------
const poseOf = (p) => { const pos = new THREE.Vector3(), q = new THREE.Quaternion(); p.cam.decompose(pos, q, new THREE.Vector3()); return { pos, q }; };

function setProjection(m) {
  camera.projectionMatrix.copy(m);
  camera.projectionMatrixInverse.copy(m).invert();
}

function fitCanvas(p) {
  const a = p.w / p.h;
  let W = $('#stage').clientWidth, H = $('#stage').clientHeight; // PC: the stage left of the settings column
  if (W / H > a) W = H * a; else H = W / a;
  renderer.setSize(Math.round(W), Math.round(H));
}
addEventListener('resize', () => current >= 0 && fitCanvas(photos[current]));

function goTo(i, animate = true) {
  if ((i === current && !free) || flight) return;
  let from = photos[current], f0 = 0, start = null;
  const to = photos[i];
  if (free) {
    start = free; // the lamp starts exactly where the orbit view had it // leave the orbit from where the camera is, keeping its current photo mix so nothing pops
    if (free.b === to) { from = free.a; f0 = free.f; } else if (free.a === to) { from = free.b; f0 = 1 - free.f; } else from = free.a;
    free = null;
  }
  fitCanvas(to);
  photos.forEach((p) => (p.mesh.visible = p === from || p === to));
  if (!animate || !from) {
    const { pos, q } = poseOf(to);
    camera.position.copy(pos); camera.quaternion.copy(q); setProjection(to.proj);
    to.mesh.visible = true;
    zoomK = 1;
  } else {
    const fromPhoto = f0 === 0 && camera.position.distanceTo(poseOf(from).pos) < 1e-4;
    const { b, end } = zoomedPose(to);
    flight = { from, to, f0, start: start || mixOf(from), end, pull: fromPhoto && zoomK === 1 ? 0.5 : 0, a: { pos: camera.position.clone(), q: camera.quaternion.clone() },
      pa: camera.projectionMatrix.clone(), pb: mixProj(end), b, t0: performance.now(), e: 0 };
  }
  current = i;
  document.querySelectorAll('#thumbs img').forEach((img, k) => img.classList.toggle('on', k === i));
}

function updateFlight() {
  if (!flight) return;
  const { from, to, a, b, pa, pull } = flight;
  const t = Math.min(1, (performance.now() - flight.t0) / FLIGHT_MS);
  const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  camera.quaternion.slerpQuaternions(a.q, b.q, e);
  camera.position.lerpVectors(a.pos, b.pos, e)
    .add(new THREE.Vector3(0, 0, pull * Math.sin(Math.PI * e)).applyQuaternion(camera.quaternion)); // pull back mid-flight for a sense of space
  const m = new THREE.Matrix4();
  for (let k = 0; k < 16; k++) m.elements[k] = THREE.MathUtils.lerp(pa.elements[k], flight.pb.elements[k], e);
  setProjection(m);
  flight.e = e;
  if (t === 1) { if (from !== to) from.mesh.visible = false; free = zoomK === 1 ? null : flight.end; flight = null; } // zoomed: stays an in-between view
}

function buildThumbs() {
  const box = $('#thumbs');
  box.innerHTML = '';
  photos.forEach((p, i) => {
    const s = 96 / p.h, c = Object.assign(document.createElement('canvas'), { width: Math.round(p.w * s), height: 96 });
    c.getContext('2d').drawImage(p.canvas, 0, 0, c.width, c.height);
    const img = Object.assign(new Image(), { src: c.toDataURL('image/jpeg', 0.7) });
    img.onclick = () => goTo(i);
    box.appendChild(img);
  });
}

function editorFrame() {
  updateFlight();
  camera.updateMatrixWorld();
  if (flight) {
    const { from, to, f0, e, start, end } = flight;
    return renderBlend(from, to, f0 + (1 - f0) * THREE.MathUtils.smoothstep(e, 0.1, 0.9), [start, end, e]);
  }
  if (free) return renderBlend(free.a, free.b, free.f, [free]);
  setLamps(mixOf(photos[current]));
  renderer.render(scene, camera);
}

// A view mix { a, b, f }: photo b weighs f against photo a. mixOf(p) is photo p alone.
const mixOf = (p) => ({ a: p, b: p, f: 0 });
const mixProj = ({ a, b, f }) => { const m = new THREE.Matrix4(); for (let k = 0; k < 16; k++) m.elements[k] = THREE.MathUtils.lerp(a.proj.elements[k], b.proj.elements[k], f); return m; };
// Lamps (meshes + light uniforms) as mix m0 shows them, e of the way on to how mix m1 shows them.
// Each mix puts the lamp f of the way between its spots in its two photos. Both renderings of a blend get the same
// pose, and it follows the view's weights continuously, so it never jumps.
function setLamps(m0, m1 = m0, e = 0) {
  const u = lightUniforms;
  u.nL.value = lamps.length;
  lamps.forEach((l, i) => {
    const def = LAMPS[l.kind], g = l.group;
    const pose = ({ a, b, f }) => { const s = snapped(l, a), t = snapped(l, b); return { pos: s.pos.clone().lerp(t.pos, f), q: s.q.clone().slerp(t.q, f) }; };
    const p0 = pose(m0), p1 = pose(m1);
    g.position.lerpVectors(p0.pos, p1.pos, e);
    g.quaternion.slerpQuaternions(p0.q, p1.q, e);
    g.updateMatrixWorld();
    u.lPos.value[i].fromArray(def.emit).applyMatrix4(g.matrixWorld);
    u.lDir.value[i].set(0, def.floor ? 0 : 1, def.floor ? 1 : 0).applyQuaternion(g.quaternion);
    const c = kelvinColor(l.kelvin);
    u.lCol.value[i].set(c.r, c.g, c.b);
    u.lPar.value[i].set(l.power * (def.gain ?? 1), Math.cos(THREE.MathUtils.degToRad(l.angle)), def.beam);
    u.lExt.value[i].set(l.range, 0.01 + 0.4 * l.soft);
  });
}

// Flight: render the old and the new photo separately, then blend per pixel.
// Where both have content it is a plain crossfade; where only one does, that one shows at full strength right away
// instead of fading against black. A blurred coverage of the other photo turns the seam between the two cases
// into a soft ramp; black is left only where neither photo has anything.
const rtA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }), rtB = rtA.clone();
const blendScene = new THREE.Scene();
const blendQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: { a: { value: rtA.texture }, b: { value: rtB.texture }, f: { value: 0 }, stepUv: { value: new THREE.Vector2() } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
  fragmentShader: `uniform sampler2D a, b; uniform float f; uniform vec2 stepUv; varying vec2 vUv;
void main(){
  vec4 A = texture2D(a, vUv), B = texture2D(b, vUv);
  float ca = 0., cb = 0.; // soft coverage: 7x7 box over a few % of the screen
  for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) {
    vec2 o = vUv + vec2(x, y) * stepUv;
    ca += texture2D(a, o).a; cb += texture2D(b, o).a;
  }
  ca /= 49.; cb /= 49.;
  float wa = A.a * mix(1., 1. - f, cb), wb = B.a * mix(1., f, ca);
  gl_FragColor = vec4((A.rgb * wa + B.rgb * wb) / max(wa + wb, 1e-3), 1.);
  #include <colorspace_fragment>
}`,
  depthTest: false, depthWrite: false,
}));
blendQuad.frustumCulled = false;
blendScene.add(blendQuad);
const bufSize = new THREE.Vector2();

// photo `to` weighs f in the image mix; lampArgs go to setLamps
function renderBlend(from, to, f, lampArgs) {
  renderer.getDrawingBufferSize(bufSize);
  for (const [rt, show] of [[rtA, from], [rtB, to]]) {
    rt.setSize(bufSize.x, bufSize.y);
    photos.forEach((p) => (p.mesh.visible = p === show));
    setLamps(...lampArgs); // one lamp pose for both renderings, so it never shows twice
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
  }
  renderer.setRenderTarget(null);
  photos.forEach((p) => (p.mesh.visible = p === from || p === to));
  blendQuad.material.uniforms.f.value = f;
  blendQuad.material.uniforms.stepUv.value.set(1 / bufSize.x, 1 / bufSize.y).multiplyScalar(0.03 * bufSize.y / 3); // seam ramp ≈ 6 % of the height
  renderer.render(blendScene, camera);
}

// ---------- editor: lamps ----------
const ring = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.18, 48), new THREE.MeshBasicMaterial({ color: 0xf08a1c, depthTest: false, transparent: true }));
ring.renderOrder = 10;

// Without the joint refinement (AR, a single photo, too few matches) each photo has its own depth, so the same wall
// sits a few cm apart between photos. A lamp keeps one world position, but in every photo it is pushed along that camera's ray onto the photo's own surface.
const SNAP_MAX = 0.4; // m; a surface this much *in front* of the lamp is an occluder (e.g. a chair), so keep the lamp behind it
function snapped(l, p) {
  let s = l.snap.get(p);
  if (s) return s;
  const obj = new THREE.Object3D();
  const ln = snapNormal(l.n);
  orient(obj, l.pos, ln); // the lamp as placed
  // after the joint refinement all meshes share one room (gaps of a few cm): optionally the lamp stays exactly where it
  // was put in every photo (no jumps), else it is fitted to each photo's own surface (closer per photo, may jump a little)
  if (aligned && !$('#lampFit').checked) { l.snap.set(p, (s = { pos: obj.position.clone(), q: obj.quaternion.clone() })); return s; }
  const o = new THREE.Vector3().setFromMatrixPosition(p.cam);
  // The depth model is off by different amounts in every photo, so 3D positions carry over only roughly. The wall
  // does better: its pixels map between photos through a plane homography. Map the lamp's pixel and a pixel 15 cm
  // above it, and stick both onto this photo's own surface: position and the lamp's up come from there.
  const H = l.src && p !== l.src ? wallHomography(l, p) : null;
  const toB = (P) => { // world point (as seen in photo src) -> ray of photo p through the mapped pixel
    const v = P.clone().applyMatrix4(l.src.cam.clone().invert()).applyMatrix4(l.src.proj);
    const x = (v.x + 1) / 2 * l.src.feat.w, y = (1 - v.y) / 2 * l.src.feat.h, w = H[6] * x + H[7] * y + H[8];
    const u = (H[0] * x + H[1] * y + H[2]) / w / p.feat.w, t = (H[3] * x + H[4] * y + H[5]) / w / p.feat.h;
    return new THREE.Vector3(u * 2 - 1, 1 - t * 2, 0.5).applyMatrix4(p.proj.clone().invert()).applyMatrix4(p.cam).sub(o).normalize();
  };
  const dir = H ? toB(l.pos) : l.pos.clone().sub(o).normalize();
  // expected distance: where the ray meets the lamp's wall plane
  const den = dir.dot(l.n), te = Math.abs(den) > 0.05 ? l.pos.clone().sub(o).dot(l.n) / den : -1;
  const dist = te > 0 ? te : l.pos.distanceTo(o);
  const hit = new THREE.Raycaster(o, dir).intersectObject(p.mesh)[0];
  // surface behind the expected spot: always snap (a floating lamp is never right); far in front: an occluder
  // (e.g. a chair), so the lamp stays behind it. Depth disagrees by tens of cm between photos, hence the relative margin.
  const onSurface = hit && hit.distance - dist > -Math.max(SNAP_MAX, 0.25 * dist);
  obj.position.copy(onSurface ? hit.point : o.clone().addScaledVector(dir, dist));
  if (H && onSurface && !SNAP_DEG && !LAMPS[l.kind].floor) { // angle lock: orientation comes from the room axes alone
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(obj.quaternion);
    const hu = new THREE.Raycaster(o, toB(l.pos.clone().addScaledVector(up, 0.15))).intersectObject(p.mesh)[0];
    if (hu) { // keep the wall normal, take the roll from the mapped up pixel
      const z = ln.clone(), y = hu.point.sub(hit.point);
      y.addScaledVector(z, -y.dot(z));
      if (y.lengthSq() > 1e-6) {
        y.normalize();
        obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z));
      }
    }
  }
  l.snap.set(p, (s = { pos: obj.position.clone(), q: obj.quaternion.clone() }));
  return s;
}
// src/uv: the photo and normalized pixel (v from top) where the lamp was put, for carrying it into the other photos
function moveLamp(l, pos, n, src = null, uv = null) { Object.assign(l, { pos: pos.clone(), n: n.clone(), src, uv }); l.snap.clear(); }

// homography src -> b (feature pixels) of the lamp's wall: matches near the lamp's pixel whose point (from src's depth)
// lies near the lamp's plane. ponytail: a picture leaning against the wall passes as wall (depth can't tell ~10 cm
// apart); next to it that is a close enough local plane. Few points or a bad fit -> null, the global pose is used.
function wallHomography(l, b) {
  const a = l.src, cv = cvLib, fa = a.feat, fb = b.feat;
  if (!cv || !fa || !fb || !b.posed) return null;
  a.pairs ??= new Map();
  let pr = a.pairs.get(b);
  if (!pr) {
    const bf = new cv.BFMatcher(cv.NORM_HAMMING), knn = new cv.DMatchVectorVector();
    bf.knnMatch(fa.desc, fb.desc, knn, 2);
    pr = [];
    for (let i = 0; i < knn.size(); i++) {
      const m = knn.get(i);
      if (m.size() < 2 || m.get(0).distance > RATIO * m.get(1).distance) continue;
      const pa = fa.pts[m.get(0).queryIdx], pb = fb.pts[m.get(0).trainIdx], z = depthAt(a, pa.x / fa.w, pa.y / fa.h);
      if (!(z > 0.1 && z < 15)) continue;
      const P = new THREE.Vector3((pa.x - fa.w / 2) / fa.fx * z, -(pa.y - fa.h / 2) / fa.fy * z, -z).applyMatrix4(a.cam);
      pr.push([pa.x, pa.y, pb.x, pb.y, P]);
    }
    bf.delete(); knn.delete();
    a.pairs.set(b, pr);
  }
  const cx = l.uv.x * fa.w, cy = l.uv.y * fa.h, tol = Math.max(0.05, 0.03 * l.pos.distanceTo(new THREE.Vector3().setFromMatrixPosition(a.cam)));
  const onWall = pr.filter((m) => Math.abs(m[4].clone().sub(l.pos).dot(l.n)) < tol);
  let sel = [];
  for (const R of [0.2, 0.3, 0.45, 0.7]) {
    const r2 = (R * Math.max(fa.w, fa.h)) ** 2;
    sel = onWall.filter((m) => (m[0] - cx) ** 2 + (m[1] - cy) ** 2 < r2);
    if (sel.length >= 25) break;
  }
  if (sel.length < 12) return null;
  const A = cv.matFromArray(sel.length, 2, cv.CV_32F, sel.flatMap((m) => [m[0], m[1]]));
  const B = cv.matFromArray(sel.length, 2, cv.CV_32F, sel.flatMap((m) => [m[2], m[3]]));
  const mask = new cv.Mat(), H = cv.findHomography(A, B, cv.RANSAC, 5, mask);
  const out = !H.empty() && cv.countNonZero(mask) >= 10 ? Array.from(H.data64F) : null;
  [A, B, mask, H].forEach((m) => m.delete());
  return out;
}

// beam half-angle in degrees from the catalogue's cone (cos)
const defAngle = (kind) => Math.round(THREE.MathUtils.radToDeg(Math.acos(LAMPS[kind].cone)));
function addLamp(kind, pos, normal) {
  const l = { kind, kelvin: 2700, power: 1.5, angle: defAngle(kind), range: 6, soft: 0.35, group: new THREE.Group(), snap: new Map() };
  moveLamp(l, pos, normal);
  lamps.push(l);
  scene.add(l.group);
  rebuildLamp(l);
  return l;
}

function rebuildLamp(l) {
  l.group.clear();
  l.group.add(buildLampMeshes(l.kind, kelvinColor(l.kelvin)));
  if (l === selected) l.group.add(ring);
}

// one lamp per scene: the panel always shows it; selecting only shows the ring and allows dragging
function selectLamp(l) {
  ring.removeFromParent();
  selected = l;
  if (l) l.group.add(ring);
  syncPanel();
}
function syncPanel() {
  const l = lamps[0];
  $('#props').classList.toggle('hidden', !selected); // inspector only while the lamp is selected; a click on nothing closes it
  $('#add').classList.toggle('hidden', !!l);
  if (!l) return;
  $('#kelvin').value = l.kelvin;
  $('#power').value = l.power;
  $('#kOut').textContent = `${l.kelvin} K`;
  $('#pOut').textContent = `${Math.round((l.power / 4) * 100)} %`;
  const omni = !LAMPS[l.kind].beam; // a bare bulb has no beam: angle and edge do nothing
  $('#angle').value = l.angle; $('#aOut').textContent = omni ? '–' : `${l.angle * 2}°`;
  $('#range').value = l.range; $('#rOut').textContent = `${l.range.toFixed(1)} m`;
  $('#soft').value = l.soft; $('#sOut').textContent = omni ? '–' : `${Math.round(l.soft * 100)} %`;
  $('#angle').disabled = $('#soft').disabled = omni;
  document.querySelectorAll('#types button').forEach((b) => b.classList.toggle('on', b.dataset.kind === l.kind));
}

for (const [label, floor] of [['Wandleuchten', false], ['Stehleuchten', true]]) {
  $('#types').append(Object.assign(document.createElement('span'), { className: 'types-label', textContent: label }),
    ...Object.entries(LAMPS).filter(([, d]) => !!d.floor === floor).map(([k, d]) => {
      const b = Object.assign(document.createElement('button'), { textContent: d.name });
      b.dataset.kind = k;
      b.onclick = () => {
        if (!!LAMPS[lamps[0].kind].floor === floor) { Object.assign(lamps[0], { kind: k, angle: defAngle(k) }); rebuildLamp(lamps[0]); syncPanel(); }
        else { pendingKind = k; $('#add').onclick(); } // wall <-> floor: needs a new spot
      };
      return b;
    }));
}
$('#kelvin').oninput = (e) => { lamps[0].kelvin = +e.target.value; rebuildLamp(lamps[0]); syncPanel(); };
$('#power').oninput = (e) => { lamps[0].power = +e.target.value; syncPanel(); };
for (const k of ['angle', 'range', 'soft']) $('#' + k).oninput = (e) => { lamps[0][k] = +e.target.value; syncPanel(); };
$('#snap').onchange = (e) => { SNAP_DEG = +e.target.value; lamps.forEach((l) => l.snap.clear()); };
$('#lampFit').onchange = () => lamps.forEach((l) => l.snap.clear());
$('#amb').oninput = (e) => { lightUniforms.amb.value = +e.target.value; };
$('#closeProps').onclick = () => selectLamp(null);
$('#miniProps').onclick = () => { const m = $('#props').classList.toggle('mini'); $('#miniProps').setAttribute('aria-expanded', !m); $('#miniProps').textContent = m ? '+' : '–'; };
const desktop = matchMedia('(min-width: 900px) and (orientation: landscape)'); // settings column beside the photo
// while a slider is held, only that slider stays visible, so its effect on the photo can be seen
for (const r of document.querySelectorAll('#props input[type=range]')) {
  r.addEventListener('pointerdown', () => { if (desktop.matches) return; $('#props').classList.add('tuning'); r.closest('label').classList.add('active'); });
}
addEventListener('pointerup', () => { $('#props').classList.remove('tuning'); document.querySelectorAll('#props label.active').forEach((x) => x.classList.remove('active')); });
$('#del').onclick = () => { lamps.splice(0).forEach((l) => l.group.removeFromParent()); selectLamp(null); };
let pendingKind = 'halo';
const lastKind = ['halo', 'schirm']; // [wall, floor]
$('#add').onclick = () => {
  if (eraseMode) $('#erase').onclick();
  if (free) snapToNearest();
  addMode = !addMode;
  if (!addMode && lamps[0]) pendingKind = lamps[0].kind;
  $('#hint').textContent = 'Tippe an die Wand für eine Wandleuchte oder auf den Boden für eine Stehleuchte.';
  $('#add').classList.toggle('on', addMode);
  $('#hint').classList.toggle('hidden', !addMode);
  $('#stage').classList.toggle('adding', addMode);
};


// ---------- editor: remove an object (Nano Banana 3) ----------
// tap -> NB3 segments the object under the finger -> mask, grown past shadows -> NB3 mask edit fills in what is
// behind it -> only the masked pixels replace the photo -> new depth there, scaled to match the old depth around it
// ponytail: only the current photo changes; the object stays in the other photos
// separable dilation by r pixels with a running count per row/column
function dilate(m, w, h, r) {
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (const [src, dst, n, len, at] of [[m, t, h, w, (a, b) => a * w + b], [t, o, w, h, (a, b) => b * w + a]]) {
    for (let a = 0; a < n; a++) {
      let c = 0;
      for (let b = 0; b <= Math.min(r, len - 1); b++) c += src[at(a, b)];
      for (let b = 0; b < len; b++) {
        dst[at(a, b)] = c > 0 ? 1 : 0;
        if (b + r + 1 < len) c += src[at(a, b + r + 1)];
        if (b - r >= 0) c -= src[at(a, b - r)];
      }
    }
  }
  return o;
}
async function eraseAt(p, u, v) {
  const k = Math.min(2048 / Math.max(p.w, p.h), 1), base = scaled(p.canvas, k), W = base.width, H = base.height;
  busy('Objekt wird erkannt …');
  const seg = await nb3([{ type: 'image', mime_type: 'image/jpeg', data: b64(base, 'image/jpeg') }, { type: 'text', text:
    `Based on this image, generate an image of the corresponding segmentation map, where the one object or piece of furniture at point [${Math.round(v * 1000)}, ${Math.round(u * 1000)}] (as [y, x], normalized to 0-1000) is solid white, with all of its parts, and every other pixel is solid black. If there is no object at that point, just reply "Nothing to segment."` }], W, H);
  const px = pixels(seg, W, H);
  let mask = new Uint8Array(W * H), n = 0;
  for (let q = 0; q < mask.length; q++) n += mask[q] = px[q * 4] + px[q * 4 + 1] + px[q * 4 + 2] > 381 ? 1 : 0;
  if (n < 0.0005 * W * H || n > 0.6 * W * H) throw new Error('kein einzelnes Objekt an dieser Stelle gefunden');
  mask = dilate(mask, W, H, Math.round(0.015 * Math.max(W, H))); // past contact shadows and the soft object edge
  const mc = Object.assign(document.createElement('canvas'), { width: W, height: H }), mx = mc.getContext('2d'), md = mx.createImageData(W, H);
  for (let q = 0; q < mask.length; q++) md.data.set(mask[q] ? [255, 255, 255, 255] : [0, 0, 0, 255], q * 4);
  mx.putImageData(md, 0, 0);
  busy('Objekt wird entfernt …');
  const out = await nb3([
    { type: 'image', mime_type: 'image/jpeg', data: b64(base, 'image/jpeg'), annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] },
    { type: 'image', mime_type: 'image/png', data: b64(mc), annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
    { type: 'text', text: 'The first image is a photo, the second is a mask of the same size: white marks the area to change, black must stay exactly as it is. Remove the object inside the masked area completely, together with its shadow and reflections. Fill the area with what is behind it, continuing the walls, floor, skirting boards and lighting of the room seamlessly and in the same perspective. Do not add anything new. Return only the edited photo at the same size.' },
  ], W, H, '2K');
  // only the masked pixels change: the model may shift the rest slightly
  for (let q = 0; q < mask.length; q++) md.data[q * 4 + 3] = mask[q] ? 255 : 0;
  mx.putImageData(md, 0, 0);
  const patch = Object.assign(document.createElement('canvas'), { width: p.w, height: p.h }), px2 = patch.getContext('2d');
  px2.drawImage(out, 0, 0, p.w, p.h);
  px2.globalCompositeOperation = 'destination-in';
  px2.drawImage(mc, 0, 0, p.w, p.h);
  p.canvas.getContext('2d').drawImage(patch, 0, 0);
  busy('Tiefe wird neu berechnet …');
  const d = await depthOf(p.canvas);
  smoothDepth(d);
  // new depth inside the mask, scaled so that it matches the old depth outside of it
  const inMask = (x, y) => mask[Math.min(H - 1, Math.floor((y / p.dh) * H)) * W + Math.min(W - 1, Math.floor((x / p.dw) * W))];
  const at = (x, y) => d.depth[Math.min(d.dh - 1, Math.round((y / (p.dh - 1)) * (d.dh - 1))) * d.dw + Math.min(d.dw - 1, Math.round((x / (p.dw - 1)) * (d.dw - 1)))];
  const ratios = [];
  for (let y = 0; y < p.dh; y += 2) for (let x = 0; x < p.dw; x += 2) if (!inMask(x, y)) ratios.push(p.depth[y * p.dw + x] / at(x, y));
  const f = median(ratios);
  for (let y = 0; y < p.dh; y++) for (let x = 0; x < p.dw; x++) if (inMask(x, y)) p.depth[y * p.dw + x] = at(x, y) * f;
  p.depthN = Float32Array.from(p.depth);
  for (let k = 0; k < 3; k++) blurEdge(p.depthN, p.dw, p.dh, 10, 0.04);
  const vis = p.mesh.visible, old = p.mesh;
  p.mesh = buildPhotoMesh(p);
  p.mesh.visible = vis;
  scene.remove(old);
  old.geometry.dispose(); old.material.uniforms.map.value.dispose(); old.material.dispose();
  scene.add(p.mesh);
  lamps.forEach((l) => l.snap.clear());
  buildThumbs();
  $('#thumbs').children[current]?.classList.add('on');
}
let eraseMode = false;
$('#erase').onclick = () => {
  if (addMode) $('#add').onclick();
  if (free) snapToNearest();
  eraseMode = !eraseMode;
  $('#hint').textContent = 'Tippe auf das Möbelstück, das aus diesem Foto verschwinden soll.';
  $('#erase').classList.toggle('on', eraseMode);
  $('#hint').classList.toggle('hidden', !eraseMode);
  $('#stage').classList.toggle('adding', eraseMode);
};

// ---------- editor: picking ----------
const ray = new THREE.Raycaster();
function rayAt(x, y) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
  return ray;
}
// three interpolates the (smoothed) vertex normal at the hit point
function surfaceAt(x, y) {
  const hit = rayAt(x, y).intersectObject(photos[current].mesh)[0];
  if (!hit?.normal) return null;
  const n = hit.normal.clone().normalize();
  if (n.dot(camera.position.clone().sub(hit.point)) < 0) n.negate();
  // AR: the depth estimate is off by decimetres and differently in every photo, so a lamp moved on it lands elsewhere
  // in the other views. If the clicked surface is one ARCore measured, put the lamp on that plane instead: the
  // photo poses are tracked too, so it then sits at the same spot in every view.
  let best = null;
  for (const t of anchor ? [{ p: anchor.pos, n: anchor.normal }, ...tracked] : tracked) {
    const off = Math.abs(hit.point.clone().sub(t.p).dot(t.n)), den = ray.ray.direction.dot(t.n);
    if (t.n.dot(n) < 0.8 || off > 0.4 || Math.abs(den) < 0.1 || (best && off >= best.off)) continue;
    const d = t.p.clone().sub(ray.ray.origin).dot(t.n) / den;
    if (d > 0) best = { off, p: ray.ray.origin.clone().addScaledVector(ray.ray.direction, d), n: t.n.clone() };
  }
  if (best) return { p: best.p, n: best.n, uv: { x: hit.uv.x, y: 1 - hit.uv.y } };
  return { p: hit.point, n, uv: { x: hit.uv.x, y: 1 - hit.uv.y } };
}

// ---------- editor: free orbit ----------
// Drag on empty space turns the camera around the lamp. The view mixes the two photos whose cameras are closest
// to it (the same blend as a flight), so the lamp stays put while the room comes from the best-fitting photos.
// With "Einrasten" on, letting go flies to the nearest photo; off, the camera stays where it was left.
let free = null, orbit = null; // free: { a, b, f } photo mix of an off-photo view; orbit: active drag
function photoMix(at = camera.position, rot = camera.quaternion) {
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(rot);
  const d = photos.map((p) => {
    const { pos, q } = poseOf(p);
    return { p, d: pos.distanceTo(at) + 1.5 * fwd.angleTo(new THREE.Vector3(0, 0, -1).applyQuaternion(q)) };
  }).sort((x, y) => x.d - y.d);
  if (d.length < 2) return { a: d[0].p, b: d[0].p, f: 0 };
  // weights 1/d - 1/d3: the second photo fades to zero just as a third one catches up with it, so the mix (and with it
  // the lamp pose and the projection) changes continuously, also when the nearest photos swap
  const [d1, d2] = [d[0].d, d[1].d], d3 = d[2]?.d ?? Infinity;
  const w1 = d3 === Infinity ? d2 : d2 * (d3 - d1), w2 = d3 === Infinity ? d1 : d1 * (d3 - d2);
  return { a: d[0].p, b: d[1].p, f: w1 + w2 > 1e-9 ? w2 / (w1 + w2) : 0 };
}
// Orbit centre: the point all photo cameras look at (least squares to their optical axes). Turning around it moves the
// camera along the path the photos were taken from, so letting go lands close to the next photo. Fallback: lamp/centre.
function viewFocus() {
  const ps = photos.filter((p) => p.posed !== false && p.cam);
  if (ps.length < 2) return null;
  const A = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0).elements, b = [0, 0, 0];
  for (const p of ps) {
    const { pos: o, q } = poseOf(p), d = new THREE.Vector3(0, 0, -1).applyQuaternion(q), dd = [d.x, d.y, d.z], oo = [o.x, o.y, o.z];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const m = (r === c ? 1 : 0) - dd[r] * dd[c]; A[c * 3 + r] += m; b[r] += m * oo[c]; }
  }
  const M = new THREE.Matrix3().fromArray(A);
  if (Math.abs(M.determinant()) < 1e-3) return null; // all axes (nearly) parallel
  const X = new THREE.Vector3(...b).applyMatrix3(M.invert());
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), t = X.clone().sub(camera.position).dot(fwd);
  return t > 0.5 && t < 12 ? X : null; // behind the view or absurdly far: no use as a centre
}
function orbitPivot() {
  const f = viewFocus();
  if (f) return f;
  const l = selected || lamps[0];
  if (l) return l.group.position.clone();
  const hit = rayAt(...(() => { const r = renderer.domElement.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })())
    .intersectObject(photos[current].mesh)[0];
  return hit ? hit.point : camera.position.clone().add(new THREE.Vector3(0, 0, -3).applyQuaternion(camera.quaternion));
}
// the lamp's pivot (its origin) as the view mix (a, b, f) shows it
const lampPivot = (l, { a, b, f }) => snapped(l, a).pos.clone().lerp(snapped(l, b).pos, f);
// A drag scrubs along the photos: around the focus, sorted by azimuth, radius, height and view direction are
// interpolated between neighbouring photos, so at a photo's azimuth the camera stands exactly in that photo and letting
// go hardly moves it. Past the outermost photos it keeps turning around the focus. Vertical drag tilts on top of that.
// ponytail: photos more than 180° apart around the focus get split at the back; fine for photos of one corner.
function orbitPath(F) {
  const x0 = new THREE.Vector3(1, 0, 0).projectOnPlane(UP).normalize(), z0 = x0.clone().cross(UP);
  const flat = (v) => v.clone().addScaledVector(UP, -v.dot(UP));
  const azOf = (v) => Math.atan2(v.dot(z0), v.dot(x0)), ac = azOf(flat(camera.position.clone().sub(F)));
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const pts = photos.filter((p) => p.posed !== false && p.cam).map((p) => {
    const { pos, q } = poseOf(p), v = pos.sub(F), h = v.dot(UP);
    return { a: wrap(azOf(flat(v)) - ac), r: flat(v).length(), h, q };
  }).sort((s, t) => s.a - t.a);
  return { F, x0, z0, ac, pts };
}
function pathPose({ F, x0, z0, ac, pts }, a) {
  const i = pts.findIndex((s) => s.a > a), s = pts[Math.max(0, i < 0 ? pts.length - 1 : i - 1)], t = i <= 0 ? s : pts[i];
  const f = t === s ? 0 : (a - s.a) / (t.a - s.a);
  const q = s.q.clone().slerp(t.q, f);
  if (t === s) q.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, -(a - s.a))); // past the last photo: keep turning
  const dir = x0.clone().multiplyScalar(Math.cos(a + ac)).addScaledVector(z0, Math.sin(a + ac));
  return { pos: F.clone().addScaledVector(dir, THREE.MathUtils.lerp(s.r, t.r, f)).addScaledVector(UP, THREE.MathUtils.lerp(s.h, t.h, f)), q };
}
function orbitStart() {
  const F = viewFocus();
  if (!F) return null;
  const path = orbitPath(F), p0 = pathPose(path, 0);
  // offset of the current view from the path (zoomed, or left between photos): kept constant during the drag
  return { path, a: 0, pitch: 0, dPos: camera.position.clone().sub(p0.pos), dq: camera.quaternion.clone().multiply(p0.q.clone().invert()) };
}
function orbitBy(dx, dy) {
  const W = renderer.domElement.clientWidth, o = orbit.path;
  if (o) {
    o.a += dx / W * Math.PI / 2;
    o.pitch = THREE.MathUtils.clamp(o.pitch - dy / W * Math.PI / 2, -1.2, 1.2);
    const { pos, q } = pathPose(o.path, o.a);
    pos.add(o.dPos); q.premultiply(o.dq);
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0).applyQuaternion(q), o.pitch);
    camera.position.copy(pos.sub(o.path.F).applyQuaternion(tilt).add(o.path.F));
    camera.quaternion.copy(q.premultiply(tilt));
    free = photoMix();
    setProjection(mixProj(free));
    return;
  }
  const l = selected || lamps[0];
  const mix = free || { a: photos[current], b: photos[current], f: 0 };
  const pivot = orbit.pivot, lampAt = l ? lampPivot(l, mix) : pivot; // lampAt: the lamp as currently shown, to follow below
  const yaw = new THREE.Quaternion().setFromAxisAngle(UP, -dx / W * Math.PI / 2);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  let pitch = new THREE.Quaternion().setFromAxisAngle(right, -dy / W * Math.PI / 2);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).applyQuaternion(pitch);
  if (Math.abs(fwd.dot(UP)) > 0.9) pitch = new THREE.Quaternion(); // no flipping over the top
  const rot = yaw.multiply(pitch);
  camera.position.sub(pivot).applyQuaternion(rot).add(pivot);
  camera.quaternion.premultiply(rot);
  viewMoved(l, lampAt);
}
// Zoom: move the camera along the line to the lamp's pivot (k < 1 = closer), keeping the lamp where it is on screen
function zoomBy(k) {
  const l = selected || lamps[0];
  const pivot = l ? lampPivot(l, free || { a: photos[current], b: photos[current], f: 0 }) : orbitPivot();
  const v = camera.position.clone().sub(pivot), d = THREE.MathUtils.clamp(v.length() * k, 0.3, 12);
  zoomK *= d / v.length();
  if (Math.abs(zoomK - 1) < 0.03) zoomK = 1; // back at photo distance: flights land exactly in the photo again
  camera.position.copy(pivot).addScaledVector(v.normalize(), d);
  viewMoved(l, pivot);
}
// after the camera moved: new photo mix, follow the lamp if the mix shifted it, matching projection
function viewMoved(l, pivot) {
  free = photoMix();
  if (l) camera.position.add(lampPivot(l, free).sub(pivot)); // the new mix moves the lamp a little: follow it, so it stays put on screen
  setProjection(mixProj(free));
}
// Zoom survives snapping and photo changes: zoomK is the distance to the lamp relative to the photo's own.
// A flight to photo p ends on p's line of sight to the lamp at that zoom, as the in-between view (mix) found there.
let zoomK = 1;
function zoomedPose(p) {
  const l = selected || lamps[0], b = poseOf(p);
  if (zoomK === 1 || !l) return { b, end: mixOf(p) };
  const pivot = lampPivot(l, mixOf(p));
  b.pos.sub(pivot).multiplyScalar(zoomK).add(pivot);
  const end = photoMix(b.pos, b.q);
  b.pos.add(lampPivot(l, end).sub(pivot)); // same lamp-follow as while orbiting
  return { b, end };
}
function snapToNearest() { if (free) goTo(photos.indexOf(free.f > 0.5 ? free.b : free.a)); }

let dragging = null;
$('#stage').addEventListener('pointerdown', (e) => { if (e.target === $('#stage') && !addMode) selectLamp(null); }); // black bars around the photo
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (flight || current < 0) return;
  if (addMode && free) return snapToNearest(); // placing works on a photo, not between two
  if (eraseMode) {
    if (free) return snapToNearest();
    const hit = rayAt(e.clientX, e.clientY).intersectObject(photos[current].mesh)[0];
    if (!hit?.uv) return;
    const p = photos[current];
    $('#erase').onclick();
    eraseAt(p, hit.uv.x, 1 - hit.uv.y).catch((err) => alert(`Entfernen fehlgeschlagen: ${err.message}`)).finally(() => busy(null));
    return;
  }
  if (addMode) {
    const s = surfaceAt(e.clientX, e.clientY);
    if (!s || !(isFloor(s.n) || isWall(s.n))) return;
    // the surface decides: floor -> floor lamp, wall -> wall lamp; the chosen kind if it fits, else the last one of that type
    const floor = isFloor(s.n);
    if (!!LAMPS[pendingKind].floor !== floor) pendingKind = lastKind[+floor];
    lastKind[+floor] = pendingKind;
    const old = lamps.splice(0)[0];
    old?.group.removeFromParent();
    const l = addLamp(pendingKind, s.p, floor ? UP : s.n);
    if (old) Object.assign(l, { kelvin: old.kelvin, power: old.power, range: old.range, soft: old.soft });
    moveLamp(l, s.p, floor ? UP : s.n, photos[current], s.uv);
    rebuildLamp(l);
    selectLamp(l);
    $('#add').onclick();
    return;
  }
  const hit = rayAt(e.clientX, e.clientY).intersectObjects(lamps.map((l) => l.group), true)[0];
  const l = hit && lamps.find((l) => l.group.getObjectById(hit.object.id));
  renderer.domElement.setPointerCapture(e.pointerId);
  if (l && free) { selectLamp(l); return snapToNearest(); } // dragging the lamp works on a photo, not between two
  if (l) { selectLamp(l); dragging = l; if (!desktop.matches) $('#props').classList.add('tuning'); return; } // inspector out of the way while moving, as with a slider
  orbit = { x: e.clientX, y: e.clientY, moved: false, pivot: orbitPivot(), path: orbitStart() };
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (orbit) {
    const dx = e.clientX - orbit.x, dy = e.clientY - orbit.y;
    if (!orbit.moved && Math.hypot(dx, dy) < 5) return;
    orbit.moved = true; orbit.x = e.clientX; orbit.y = e.clientY;
    return orbitBy(dx, dy);
  }
  if (!dragging) return;
  const s = surfaceAt(e.clientX, e.clientY), floor = LAMPS[dragging.kind].floor;
  if (s && (!floor || isFloor(s.n))) moveLamp(dragging, s.p, floor ? UP : s.n, photos[current], s.uv);
});
renderer.domElement.addEventListener('pointerup', () => {
  if (orbit && !orbit.moved) selectLamp(null); // a click on nothing closes the inspector
  if (orbit?.moved && $('#snapView').checked) snapToNearest();
  else if (orbit?.moved) markThumb();
  orbit = dragging = null;
});
const markThumb = () => free && document.querySelectorAll('#thumbs img').forEach((img, k) => img.classList.toggle('on', photos[k] === (free.f > 0.5 ? free.b : free.a)));

// zoom towards the lamp: mouse wheel, and pinch with two fingers (zoom does not snap back into a photo)
renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (flight || current < 0 || addMode) return;
  zoomBy(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))); // ctrlKey: trackpad pinch arrives as a wheel with small deltas
  markThumb();
}, { passive: false });
const touches = new Map();
let pinch = 0;
const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
renderer.domElement.addEventListener('pointerdown', (e) => {
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2 && !flight && current >= 0 && !addMode) { orbit = dragging = null; pinch = spread(); }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2 && pinch) { const d = Math.max(spread(), 20); zoomBy(pinch / d); pinch = d; markThumb(); } // floor: fingers almost touching
});
for (const t of ['pointerup', 'pointercancel']) renderer.domElement.addEventListener(t, (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = 0; });
