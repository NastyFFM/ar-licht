import * as THREE from 'three';

const $ = (s) => document.querySelector(s);
const MODEL = 'onnx-community/depth-anything-v2-small';
const MAX_LIGHTS = 8;
const FLIP_Y = true;        // ponytail: XR camera readback is bottom-up on Chrome/ARCore; flip this if photos come out upside down
const FALLBACK_VFOV = 62;   // ponytail: assumed phone camera FOV (deg, long side) when there is no WebXR; calibrate per device if needed
const FLIGHT_MS = 1400;

// ---------- lamp catalogue ----------
// beam: 0 = omni, 1 = up+down, 2 = down only; cone = cos of beam half-angle
const LAMPS = {
  halo:  { name: 'Halo',  beam: 1, cone: 0.55, emit: [0, 0, 0.06] },
  kubus: { name: 'Kubus', beam: 1, cone: 0.85, emit: [0, 0, 0.05] },
  globe: { name: 'Globe', beam: 0, cone: 0,    emit: [0, 0, 0.17] },
  spot:  { name: 'Spot',  beam: 2, cone: 0.8,  emit: [0, -0.06, 0.11] },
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
  } else {
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.04).rotateX(Math.PI / 2).translate(0, 0, 0.02), bronze()));
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.03, 0.12, 24).translate(0, 0, 0.11), bronze()));
    g.add(new THREE.Mesh(new THREE.CircleGeometry(0.038, 24).rotateX(Math.PI / 2).translate(0, -0.0605, 0.11), bulb(col)));
  }
  return g;
}

// orient object so local +Z = surface normal, local +Y ≈ world up
function orient(obj, pos, n) {
  const z = n.clone().normalize();
  const ref = Math.abs(z.y) > 0.9 ? new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion) : new THREE.Vector3(0, 1, 0);
  const x = ref.clone().cross(z).normalize();
  const y = z.clone().cross(x);
  obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  obj.position.copy(pos);
}

const isWall = (n) => Math.abs(n.y) < 0.7;

// ---------- three setup ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
$('#editor').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 1.2));
const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100);

const reticle = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.09, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xf08a1c }));
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);
let anchorMarker = null;

// ---------- state ----------
const photos = [];     // { canvas, w, h, proj:Matrix4, cam:Matrix4, calib:[Vector3], disp, dw, dh, mesh }
let anchor = null;     // { pos, normal }
const lamps = [];      // { kind, kelvin, power, group }
let selected = null, current = -1, flight = null, addMode = false;

// ---------- start ----------
const hasXR = navigator.xr && await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
$('#mode').textContent = hasXR
  ? 'WebXR verfügbar: volles Tracking mit Tiefenkalibrierung.'
  : 'Kein WebXR (z. B. iOS Safari): Kamera-Modus mit Gyroskop, Position wird nicht getrackt.';
$('#go').onclick = () => (hasXR ? startXR() : startFallback()).catch((e) => alert(e.message));

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('show', s.id === id));
}
const busy = (txt) => { $('#busy').classList.toggle('show', !!txt); $('#busyText').textContent = txt || ''; };

let estimatorP = null;
function loadEstimator() {
  return (estimatorP ??= (async () => {
    const { pipeline } = await import('transformers');
    if (navigator.gpu) {
      try { return await pipeline('depth-estimation', MODEL, { device: 'webgpu', dtype: 'fp16' }); }
      catch (e) { console.warn('WebGPU failed, using WASM', e); }
    }
    return pipeline('depth-estimation', MODEL, { device: 'wasm', dtype: 'q8' });
  })());
}

function updateArUi() {
  $('#shutter').textContent = photos.length;
  $('#shutter').disabled = !anchor;
  $('#done').disabled = !photos.length;
  $('#status').textContent = !anchor
    ? 'Ziele auf die Wand (oder den Boden davor) und setze den Anker.'
    : `Anker gesetzt. Fotos aus mehreren Blickwinkeln machen (${photos.length}).`;
}

// ---------- WebXR capture (Android Chrome) ----------
let hitSource = null, lastHit = null, captureReq = false, readFb = null;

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

function fallbackProj(w, h) {
  const aspect = w / h, vfov = aspect < 1 ? FALLBACK_VFOV : 2 * Math.atan(Math.tan(FALLBACK_VFOV * Math.PI / 360) / aspect) * 180 / Math.PI;
  const c = new THREE.PerspectiveCamera(vfov, aspect, 0.01, 100);
  return c.projectionMatrix.clone();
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
  $('#uploadWrap').classList.remove('hidden');
  show('ar');
  loadEstimator();
  updateArUi();
  $('#anchor').onclick = () => {
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(orientQ);
    anchor = { pos: fwd.clone().multiplyScalar(2), normal: fwd.clone().negate() }; // ponytail: no hit-test here, assume wall 2 m ahead
    updateArUi();
  };
  $('#shutter').onclick = () => {
    if (!video.videoWidth) return;
    const c = Object.assign(document.createElement('canvas'), { width: video.videoWidth, height: video.videoHeight });
    c.getContext('2d').drawImage(video, 0, 0);
    addPhoto(c, fallbackProj(c.width, c.height), fallbackCam(), []);
  };
  $('#upload').onchange = async (e) => {
    for (const f of e.target.files) {
      const img = await createImageBitmap(f);
      const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
      c.getContext('2d').drawImage(img, 0, 0);
      if (!anchor) $('#anchor').onclick();
      addPhoto(c, fallbackProj(c.width, c.height), fallbackCam(), []);
    }
  };
  $('#done').onclick = () => {
    video.srcObject?.getTracks().forEach((t) => t.stop());
    removeEventListener('deviceorientation', onOrient);
    finishCapture();
  };
}

function addPhoto(canvas, proj, cam, calib) {
  photos.push({ canvas, w: canvas.width, h: canvas.height, proj, cam, calib });
  updateArUi();
}

// ---------- depth + reconstruction ----------
async function finishCapture() {
  if (!photos.length) return show('start');
  if (anchorMarker) scene.remove(anchorMarker);
  reticle.visible = false;
  busy('KI-Tiefenmodell wird geladen …');
  const est = await loadEstimator();
  for (const [i, p] of photos.entries()) {
    busy(`Tiefe wird berechnet … ${i + 1}/${photos.length}`);
    const s = Math.min(1, 640 / Math.max(p.w, p.h));
    const small = Object.assign(document.createElement('canvas'), { width: Math.round(p.w * s), height: Math.round(p.h * s) });
    small.getContext('2d').drawImage(p.canvas, 0, 0, small.width, small.height);
    const url = URL.createObjectURL(await new Promise((r) => small.toBlob(r, 'image/jpeg', 0.9)));
    const { predicted_depth: d } = await est(url);
    URL.revokeObjectURL(url);
    const [dh, dw] = d.dims.slice(-2);
    let max = 0;
    for (const v of d.data) max = Math.max(max, v);
    p.disp = Float32Array.from(d.data, (v) => Math.max(v / max, 0.02));
    p.dw = dw; p.dh = dh;
    blur(p.disp, dw, dh, 3);
  }
  busy('Szene wird aufgebaut …');
  photos.forEach(calibrate);
  const as = photos.filter((p) => p.fit).map((p) => p.fit.a).sort((a, b) => a - b); // ponytail: photos without visible calibration points borrow the median scale
  const medA = as.length ? as[as.length >> 1] : 0.8;
  for (const p of photos) {
    p.fit ??= { a: medA, b: 0 };
    p.mesh = buildPhotoMesh(p);
    p.mesh.visible = false;
    scene.add(p.mesh);
  }
  if (isWall(anchor.normal)) addLamp('halo', anchor.pos, anchor.normal); // floor anchor only calibrates scale
  else $('#add').onclick();
  selectLamp(null);
  buildThumbs();
  show('editor');
  busy(null);
  goTo(0, false);
  renderer.setAnimationLoop(editorFrame);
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

function sampleDisp(p, u, v) { // u,v in [0,1], v=0 top
  const x = Math.min(p.dw - 1, Math.max(0, Math.round(u * (p.dw - 1))));
  const y = Math.min(p.dh - 1, Math.max(0, Math.round(v * (p.dh - 1))));
  return p.disp[y * p.dw + x];
}

// Depth Anything gives relative disparity d. Model metric depth as 1/z = a*d + b,
// fitted from known metric points (anchor + centre hit-test of this photo).
function calibrate(p) {
  const view = p.cam.clone().invert(), pairs = [];
  for (const w of [anchor.pos, ...p.calib]) {
    const c = w.clone().applyMatrix4(view);
    if (c.z > -0.05) continue;
    const n = c.clone().applyMatrix4(p.proj);
    if (Math.abs(n.x) > 1 || Math.abs(n.y) > 1) continue;
    pairs.push([sampleDisp(p, (n.x + 1) / 2, (1 - n.y) / 2), -c.z]);
  }
  if (pairs.length >= 2 && Math.abs(pairs[0][0] - pairs[1][0]) > 0.05) {
    const [[d1, z1], [d2, z2]] = pairs;
    const a = (1 / z1 - 1 / z2) / (d1 - d2), b = 1 / z1 - a * d1;
    if (a > 0 && a * 0.02 + b > 0.05) return (p.fit = { a, b });
  }
  if (pairs.length) p.fit = { a: pairs.reduce((s, [d, z]) => s + 1 / (z * d), 0) / pairs.length, b: 0 };
}

const lightUniforms = {
  amb: { value: 0.55 },
  nL: { value: 0 },
  lPos: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lCol: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lDir: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  lPar: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
};

const relightVS = `varying vec3 vW, vN; varying vec2 vUv;
void main(){ vUv = uv; vN = mat3(modelMatrix) * normal; vW = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vW,1.); }`;
const relightFS = `uniform sampler2D map; uniform float amb, opacity; uniform int nL;
uniform vec3 lPos[${MAX_LIGHTS}], lCol[${MAX_LIGHTS}], lDir[${MAX_LIGHTS}], lPar[${MAX_LIGHTS}];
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
    float spot = beam < .5 ? 1. : smoothstep(lPar[i].y, lPar[i].y + .15, beam < 1.5 ? abs(c) : -c);
    acc += lCol[i] * lPar[i].x * (max(dot(n, L), 0.) * spot + .02) / (d2 + .02);
  }
  gl_FragColor = vec4(base * (amb + acc), opacity);
  #include <colorspace_fragment>
}`;

function buildPhotoMesh(p) {
  const gw = 160, gh = Math.round(gw * p.h / p.w);
  const pos = new Float32Array((gw + 1) * (gh + 1) * 3), uv = new Float32Array((gw + 1) * (gh + 1) * 2), idx = [];
  const invP = p.proj.clone().invert(), v = new THREE.Vector3();
  for (let j = 0, k = 0; j <= gh; j++) for (let i = 0; i <= gw; i++, k++) {
    const u = i / gw, t = j / gh; // t = 0 bottom
    const d = sampleDisp(p, u, 1 - t);
    const z = THREE.MathUtils.clamp(1 / (p.fit.a * d + p.fit.b), 0.1, 20);
    v.set(u * 2 - 1, t * 2 - 1, 0.5).applyMatrix4(invP);
    v.multiplyScalar(z / -v.z).applyMatrix4(p.cam);
    pos.set([v.x, v.y, v.z], k * 3);
    uv.set([u, t], k * 2);
    if (i < gw && j < gh) { const a = k, b = k + 1, c = k + gw + 1, e = c + 1; idx.push(a, b, e, a, e, c); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  geo.computeVertexNormals();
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
  let W = innerWidth, H = innerHeight;
  if (W / H > a) W = H * a; else H = W / a;
  renderer.setSize(Math.round(W), Math.round(H));
}
addEventListener('resize', () => current >= 0 && fitCanvas(photos[current]));

function goTo(i, animate = true) {
  if (i === current || flight) return;
  const from = photos[current], to = photos[i];
  fitCanvas(to);
  photos.forEach((p) => (p.mesh.visible = p === from || p === to));
  if (!animate || !from) {
    const { pos, q } = poseOf(to);
    camera.position.copy(pos); camera.quaternion.copy(q); setProjection(to.proj);
    to.mesh.material.uniforms.opacity.value = 1;
    to.mesh.visible = true;
  } else {
    flight = { from, to, a: poseOf(from), b: poseOf(to), t0: performance.now() };
    from.mesh.renderOrder = 0; to.mesh.renderOrder = 1;
    to.mesh.material.uniforms.opacity.value = 0;
  }
  current = i;
  document.querySelectorAll('#thumbs img').forEach((img, k) => img.classList.toggle('on', k === i));
}

function updateFlight() {
  if (!flight) return;
  const { from, to, a, b } = flight;
  const t = Math.min(1, (performance.now() - flight.t0) / FLIGHT_MS);
  const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  camera.quaternion.slerpQuaternions(a.q, b.q, e);
  camera.position.lerpVectors(a.pos, b.pos, e)
    .add(new THREE.Vector3(0, 0, 0.5 * Math.sin(Math.PI * e)).applyQuaternion(camera.quaternion)); // pull back mid-flight for a sense of space
  const m = new THREE.Matrix4();
  for (let k = 0; k < 16; k++) m.elements[k] = THREE.MathUtils.lerp(from.proj.elements[k], to.proj.elements[k], e);
  setProjection(m);
  to.mesh.material.uniforms.opacity.value = THREE.MathUtils.smoothstep(e, 0.2, 0.8);
  if (t === 1) { from.mesh.visible = false; flight = null; }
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
  const u = lightUniforms;
  u.nL.value = lamps.length;
  lamps.forEach((l, i) => {
    const def = LAMPS[l.kind], g = l.group;
    g.updateMatrixWorld();
    u.lPos.value[i].fromArray(def.emit).applyMatrix4(g.matrixWorld);
    u.lDir.value[i].set(0, 1, 0).applyQuaternion(g.quaternion);
    const c = kelvinColor(l.kelvin);
    u.lCol.value[i].set(c.r, c.g, c.b);
    u.lPar.value[i].set(l.power, def.cone, def.beam);
  });
  renderer.render(scene, camera);
}

// ---------- editor: lamps ----------
const ring = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.18, 48), new THREE.MeshBasicMaterial({ color: 0xf08a1c, depthTest: false, transparent: true }));
ring.renderOrder = 10;

function addLamp(kind, pos, normal) {
  const l = { kind, kelvin: 2700, power: 1.5, group: new THREE.Group() };
  orient(l.group, pos, normal);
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

function selectLamp(l) {
  ring.removeFromParent();
  selected = l;
  $('#props').classList.toggle('hidden', !l);
  $('#add').disabled = lamps.length >= MAX_LIGHTS;
  if (!l) return;
  l.group.add(ring);
  $('#kelvin').value = l.kelvin;
  $('#power').value = l.power;
  document.querySelectorAll('#types button').forEach((b) => b.classList.toggle('on', b.dataset.kind === l.kind));
}

$('#types').append(...Object.entries(LAMPS).map(([k, d]) => {
  const b = Object.assign(document.createElement('button'), { textContent: d.name });
  b.dataset.kind = k;
  b.onclick = () => { selected.kind = k; rebuildLamp(selected); selectLamp(selected); };
  return b;
}));
$('#kelvin').oninput = (e) => { selected.kelvin = +e.target.value; rebuildLamp(selected); };
$('#power').oninput = (e) => { selected.power = +e.target.value; };
$('#amb').oninput = (e) => { lightUniforms.amb.value = +e.target.value; };
$('#del').onclick = () => { selected.group.removeFromParent(); lamps.splice(lamps.indexOf(selected), 1); selectLamp(null); };
$('#desel').onclick = () => selectLamp(null);
$('#add').onclick = () => { addMode = !addMode; $('#add').classList.toggle('on', addMode); $('#hint').classList.toggle('hidden', !addMode); };

// ---------- editor: picking ----------
const ray = new THREE.Raycaster();
function rayAt(x, y) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
  return ray;
}
const hitPhoto = (x, y) => rayAt(x, y).intersectObject(photos[current].mesh)[0]?.point;

// normal from a small screen-space cross around the tap: much steadier than a single noisy triangle
function surfaceAt(x, y) {
  const p = hitPhoto(x, y);
  if (!p) return null;
  const s = 18, l = hitPhoto(x - s, y), r = hitPhoto(x + s, y), u = hitPhoto(x, y - s), d = hitPhoto(x, y + s);
  let n = l && r && u && d ? r.clone().sub(l).cross(u.clone().sub(d)).normalize() : new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
  if (n.dot(camera.position.clone().sub(p)) < 0) n.negate();
  return { p, n };
}

let dragging = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (flight || current < 0) return;
  if (addMode) {
    const s = surfaceAt(e.clientX, e.clientY);
    if (!s) return;
    selectLamp(addLamp('halo', s.p, s.n));
    $('#add').onclick();
    return;
  }
  const hit = rayAt(e.clientX, e.clientY).intersectObjects(lamps.map((l) => l.group), true)[0];
  const l = hit && lamps.find((l) => l.group.getObjectById(hit.object.id));
  selectLamp(l || null);
  if (l) { dragging = l; renderer.domElement.setPointerCapture(e.pointerId); }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const s = surfaceAt(e.clientX, e.clientY);
  if (s) orient(dragging.group, s.p, s.n);
});
renderer.domElement.addEventListener('pointerup', () => (dragging = null));
