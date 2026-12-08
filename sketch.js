const MP_VERSION = "0.10.21";
const MP_URLS = [
  `https://registry.npmmirror.com/@mediapipe/tasks-vision/${MP_VERSION}/files`,
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`,
];
const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const NAIL_COUNT = 12;
const TARGET_LINES = 12;
const SNAP_RADIUS = 64;
const DWELL_MS = 350;
const SHAPES = {
  heart: "爱心",
  circle: "圆环",
  star: "星形",
  flower: "花朵",
};
const LINE_COLORS = {
  rose: { label: "霓虹粉", rgb: [255, 55, 155] },
  cyan: { label: "冰蓝", rgb: [70, 210, 255] },
  gold: { label: "暖金", rgb: [255, 190, 65] },
  mint: { label: "薄荷绿", rgb: [96, 250, 181] },
  violet: { label: "紫罗兰", rgb: [180, 122, 255] },
};

let videoElement;
let cameraStream;
let handLandmarker;
let lastVideoTime = -1;
let started = false;
let paintLines = [];
let nails = [];
let nailPoints = [];
let nailShape = [];
let shapeOutline = [];
let discoveredNails = new Set();
let selectedShape = "heart";
let selectedColor = "rose";
let selectedLineStyle = "glow";
let previousTip = null;
let cursorPoint = null;
let cursorSource = "";
let handVisibleUntil = 0;
let missingHandFrames = 0;
let hoveredPin = -1;
let hoverStartedAt = 0;
let lastActivatedPin = -1;
let firstPin = -1;
let lastPin = -1;
let completed = false;
let completedAt = 0;
let savePending = false;
let galleryVisible = false;
let toneOscillator = null;
let soundReady = false;
let lastGestureHint = "";

function setup() {
  createCanvas(windowWidth, windowHeight);
  pixelDensity(1);
  createNails();
  select("#start").mouseClicked(startExperience);
  select("#clear").mouseClicked(clearArtwork);
  select("#save").mouseClicked(saveArtwork);
  select("#gallery-toggle").mouseClicked(toggleGallery);
  select("#gallery-close").mouseClicked(toggleGallery);
  select("#shape").changed(() => selectShape(select("#shape").value()));
  select("#line-color").changed(() => {
    selectedColor = select("#line-color").value();
  });
  select("#line-style").changed(() => {
    selectedLineStyle = select("#line-style").value();
  });
}

function createNails() {
  const samples = [];
  const sampleCount = 1200;
  for (let i = 0; i <= sampleCount; i++) {
    const t = TWO_PI * i / sampleCount;
    samples.push(shapePoint(t));
  }
  nailShape = samples;
  const cumulative = [0];
  for (let i = 1; i < samples.length; i++) {
    cumulative.push(cumulative[i - 1] + dist(
      samples[i - 1].x, samples[i - 1].y, samples[i].x, samples[i].y,
    ));
  }
  const perimeter = cumulative[cumulative.length - 1];
  nailPoints = Array.from({ length: NAIL_COUNT }, (_, index) => {
    const targetDistance = perimeter * index / NAIL_COUNT;
    let segment = 1;
    while (segment < cumulative.length - 1 && cumulative[segment] < targetDistance) segment++;
    const segmentLength = cumulative[segment] - cumulative[segment - 1];
    const mix = (targetDistance - cumulative[segment - 1]) / segmentLength;
    return {
      x: lerp(samples[segment - 1].x, samples[segment].x, mix),
      y: lerp(samples[segment - 1].y, samples[segment].y, mix),
    };
  });
  positionNails();
}

function positionNails() {
  const scaleFactor = width < 600
    ? min(width * 0.026, height * 0.035)
    : min(width * 0.018, height * 0.026);
  const centerX = width * 0.5;
  const centerY = height * 0.52;
  const toScreen = (nail) => ({
    x: centerX + nail.x * scaleFactor,
    y: centerY - nail.y * scaleFactor,
  });
  nails = nailPoints.map(toScreen);
  shapeOutline = nailShape.map(toScreen);
}

function showArtworkControls() {
  select("#shape-controls").style("display", "flex");
  select("#clear").show();
  select("#save").show();
  select("#gallery-toggle").show();
}

function shapePoint(t) {
  if (selectedShape === "circle") {
    return { x: 16 * cos(t), y: 16 * sin(t) };
  }
  if (selectedShape === "flower") {
    const radius = 12 + 4 * cos(6 * t);
    return { x: radius * cos(t), y: radius * sin(t) };
  }
  if (selectedShape === "star") {
    const pointCount = 10;
    const position = t / TWO_PI * pointCount;
    const index = floor(position);
    const mix = position - index;
    const pointAt = (corner) => {
      const angle = -HALF_PI + corner * PI / 5;
      const radius = corner % 2 === 0 ? 16 : 7.5;
      return { x: radius * cos(angle), y: radius * sin(angle) };
    };
    const start = pointAt(index);
    const end = pointAt((index + 1) % pointCount);
    return { x: lerp(start.x, end.x, mix), y: lerp(start.y, end.y, mix) };
  }
  return {
    x: 16 * pow(sin(t), 3),
    y: 13 * cos(t) - 5 * cos(2 * t) - 2 * cos(3 * t) - cos(4 * t),
  };
}

function selectShape(shape) {
  if (!SHAPES[shape] || shape === selectedShape) return;
  selectedShape = shape;
  clearArtwork();
  createNails();
  setStatus(`已切换为${SHAPES[shape]}，移动食指寻找隐藏钉子。`);
}

async function startExperience() {
  if (started) return;
  started = true;
  initCompletionSound();
  select("#start").attribute("disabled", "");
  setStatus("正在请求摄像头权限…");
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("请使用 localhost 或 HTTPS 页面打开，并允许摄像头权限。");
    }
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    videoElement = document.createElement("video");
    videoElement.srcObject = cameraStream;
    videoElement.autoplay = true;
    videoElement.playsInline = true;
    videoElement.muted = true;
    await videoElement.play();
    await loadHandLandmarker();
  } catch (error) {
    started = false;
    select("#start").removeAttribute("disabled");
    stopCamera();
    setStatus(`无法启动：${error.message || "请检查摄像头权限。"}`);
  }
}

async function loadHandLandmarker() {
  let lastError;
  for (const base of MP_URLS) {
    try {
      const vision = await import(`${base}/vision_bundle.mjs`);
      const fileset = await vision.FilesetResolver.forVisionTasks(`${base}/wasm`);
      handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_MODEL_URL },
        runningMode: "VIDEO",
        numHands: 1,
      });
      select("#intro").hide();
      showArtworkControls();
      select("#start").html("摄像头已连接");
      select("#start").removeAttribute("disabled");
      setStatus("手势已就绪：食指停在钉子附近，自动吸附并连线。");
      return;
    } catch (error) {
      lastError = error;
    }
  }
  started = false;
  select("#start").removeAttribute("disabled");
  stopCamera();
  setStatus(`手势模型加载失败，请检查网络后重试。${lastError ? ` ${lastError.message}` : ""}`);
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  videoElement = null;
}

function draw() {
  background(3, 5, 14);
  if (started && videoElement && handLandmarker && videoElement.readyState >= 2 &&
      videoElement.currentTime !== lastVideoTime) {
    lastVideoTime = videoElement.currentTime;
    const result = handLandmarker.detectForVideo(videoElement, performance.now());
    updateHandPointer(result);
  }

  if (cursorSource === "hand" && performance.now() > handVisibleUntil) {
    cursorPoint = null;
    cursorSource = "";
    previousTip = null;
  }
  updateHoveredPin(performance.now());
  drawCompletedOutline();
  drawStringLines();
  drawNails();
  drawCursorAndPreview();
  drawCompletionFlash();
  updateHud();

  if (savePending) {
    drawArtworkMetadata();
    saveCanvas(`string-art-${new Date().toISOString().slice(0, 10)}`, "png");
    addGalleryItem();
    savePending = false;
  }
}

function updateHandPointer(result) {
  const now = performance.now();
  if (!result.landmarks.length) {
    missingHandFrames += 1;
    if (missingHandFrames > 5) {
      previousTip = null;
      handVisibleUntil = 0;
      if (cursorSource === "hand") {
        cursorPoint = null;
        cursorSource = "";
      }
      setGestureHint("未检测到手掌");
    }
    return;
  }

  missingHandFrames = 0;
  const tip = result.landmarks[0][8];
  const rawPoint = { x: (1 - tip.x) * width, y: tip.y * height };
  cursorPoint = previousTip
    ? { x: lerp(previousTip.x, rawPoint.x, 0.32), y: lerp(previousTip.y, rawPoint.y, 0.32) }
    : rawPoint;
  previousTip = cursorPoint;
  cursorSource = "hand";
  handVisibleUntil = now + 220;
  setGestureHint("食指已追踪 · 停住选择钉子");
}

function updateHoveredPin(now) {
  if (!cursorPoint) {
    hoveredPin = -1;
    lastActivatedPin = -1;
    return;
  }
  const nearest = findNearestPin(cursorPoint.x, cursorPoint.y);
  let nextPin = nearest.index;
  if (hoveredPin >= 0) {
    const currentDistance = dist(
      cursorPoint.x, cursorPoint.y, nails[hoveredPin].x, nails[hoveredPin].y,
    );
    if (currentDistance <= SNAP_RADIUS &&
        (nearest.index < 0 || currentDistance <= nearest.distance + 8)) nextPin = hoveredPin;
  }
  if (nextPin !== hoveredPin) {
    hoveredPin = nextPin;
    hoverStartedAt = now;
  }
  if (hoveredPin < 0) {
    lastActivatedPin = -1;
    return;
  }
  discoveredNails.add(hoveredPin);
  if (hoveredPin !== lastActivatedPin && now - hoverStartedAt >= DWELL_MS) {
    selectPin(hoveredPin);
    lastActivatedPin = hoveredPin;
    hoverStartedAt = now;
  }
}

function findNearestPin(x, y) {
  let nearest = -1;
  let nearestDistance = Infinity;
  for (let index = 0; index < nails.length; index++) {
    const nail = nails[index];
    const distance = dist(x, y, nail.x, nail.y);
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return {
    index: nearestDistance <= SNAP_RADIUS ? nearest : -1,
    distance: nearestDistance,
  };
}

function selectPin(index) {
  if (completed || index < 0 || index >= nails.length) return;
  discoveredNails.add(index);
  if (lastPin < 0) {
    firstPin = index;
    lastPin = index;
    discoveredNails.add(index);
    setStatus("起点已点亮。沿外围继续寻找下一个钉子。");
    return;
  }
  if (index === lastPin) return;

  const from = lastPin;
  const edgeKey = [from, index].sort((a, b) => a - b).join(":");
  if (paintLines.some((entry) => entry.key === edgeKey)) {
    lastPin = index;
    setStatus("这两个钉子已经连过，换一个方向继续。");
    return;
  }
  paintLines.push({ from, to: index, key: edgeKey, createdAt: performance.now() });
  discoveredNails.add(from);
  discoveredNails.add(index);
  lastPin = index;

  if (index === firstPin && paintLines.length >= TARGET_LINES - 1) {
    finishArtwork();
  } else if (paintLines.length >= TARGET_LINES - 1) {
    const closingKey = [lastPin, firstPin].sort((a, b) => a - b).join(":");
    if (lastPin !== firstPin && !paintLines.some((entry) => entry.key === closingKey)) {
      paintLines.push({ from: lastPin, to: firstPin, key: closingKey, createdAt: performance.now() });
    }
    discoveredNails.add(firstPin);
    discoveredNails.add(lastPin);
    finishArtwork();
  } else {
    setStatus(progressMessage(paintLines.length));
  }
}

function progressMessage(count) {
  if (count < 4) return `${count} 根弦：沿外围继续连接，心形轮廓正在显现。`;
  if (count < 8) return `${count} 根弦：已经绕过半圈，跟着提示继续。`;
  return `${count} 根弦：快绕完了，最后一段将自动闭合。`;
}

function finishArtwork() {
  completed = true;
  completedAt = performance.now();
  setStatus("图案闭合了！弦线亮起，作品完成。");
  playCompletionTone();
}

function drawCompletedOutline() {
  if (!completed) return;
  const [red, green, blue] = LINE_COLORS[selectedColor].rgb;
  noStroke();
  fill(red, green, blue, 28);
  beginShape();
  for (const point of shapeOutline) vertex(point.x, point.y);
  endShape(CLOSE);
  noFill();
  stroke(red, green, blue, 235);
  strokeWeight(3);
  beginShape();
  for (const point of shapeOutline) vertex(point.x, point.y);
  endShape(CLOSE);
}

function drawStringLines() {
  const [red, green, blue] = LINE_COLORS[selectedColor].rgb;
  const additive = selectedLineStyle === "glow";
  blendMode(additive ? ADD : BLEND);
  for (let index = 0; index < paintLines.length; index++) {
    const string = paintLines[index];
    const start = nails[string.from];
    const end = nails[string.to];
    const reveal = constrain((performance.now() - string.createdAt) / 260, 0, 1);
    const pulse = completed ? 0.85 + sin(frameCount * 0.12) * 0.15 : 1;
    const shake = completed && performance.now() - completedAt < 1300
      ? sin(frameCount * 0.72 + index * 1.7) * 1.1
      : 0;
    const alpha = (selectedLineStyle === "silk" ? 205 : 145) * reveal * pulse;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = max(1, sqrt(dx * dx + dy * dy));
    const offsetX = -dy / length * 2.4;
    const offsetY = dx / length * 2.4;
    drawingContext.save();
    drawingContext.shadowBlur = selectedLineStyle === "glow" ? (completed ? 24 : 16)
      : selectedLineStyle === "dashed" ? 7 : selectedLineStyle === "double" ? 8 : 0;
    drawingContext.shadowColor = `rgba(${red}, ${green}, ${blue}, 0.95)`;
    drawingContext.setLineDash(selectedLineStyle === "dashed" ? [7, 6] : []);
    stroke(red, green, blue, alpha);
    strokeWeight(selectedLineStyle === "silk" ? 0.9 : selectedLineStyle === "double" ? 1.2 : 1.6);
    const startX = start.x + shake;
    const startY = start.y - shake;
    const endX = end.x - shake;
    const endY = end.y + shake;
    if (selectedLineStyle === "double") {
      line(startX + offsetX, startY + offsetY, endX + offsetX, endY + offsetY);
      line(startX - offsetX, startY - offsetY, endX - offsetX, endY - offsetY);
    } else {
      line(startX, startY, endX, endY);
    }
    drawingContext.restore();
  }
  blendMode(BLEND);
}

function drawNails() {
  for (let index = 0; index < nails.length; index++) {
    if (!discoveredNails.has(index)) continue;
    const nail = nails[index];
    const isHovered = index === hoveredPin;
    const isAnchor = index === lastPin;
    const [red, green, blue] = LINE_COLORS[selectedColor].rgb;
    const pulse = isHovered ? 1 + sin(frameCount * 0.18) * 0.12 : 1;
    drawingContext.shadowBlur = isHovered || isAnchor ? 34 : 12;
    drawingContext.shadowColor = isHovered
      ? "rgba(255, 255, 255, 1)"
      : `rgba(${red}, ${green}, ${blue}, 1)`;
    noStroke();
    fill(isHovered ? 255 : red, isHovered ? 255 : green, isHovered ? 255 : blue);
    circle(nail.x, nail.y, (isHovered ? 19 : isAnchor ? 14 : 10) * pulse);
    drawingContext.shadowBlur = 0;
    if (isHovered) {
      noFill();
      stroke(255, 255, 255, 155);
      strokeWeight(1.5);
      circle(nail.x, nail.y, 48 + sin(frameCount * 0.12) * 6);
    }
  }
}

function drawCursorAndPreview() {
  if (!cursorPoint) return;
  const nearest = findNearestPin(cursorPoint.x, cursorPoint.y);
  const snapped = nearest.index >= 0 ? nails[nearest.index] : cursorPoint;
  if (lastPin >= 0 && !completed) {
    const anchor = nails[lastPin];
    const [red, green, blue] = LINE_COLORS[selectedColor].rgb;
    drawingContext.save();
    drawingContext.setLineDash([5, 8]);
    drawingContext.shadowBlur = 10;
    drawingContext.shadowColor = `rgba(${red}, ${green}, ${blue}, 0.8)`;
    stroke(red, green, blue, 125);
    strokeWeight(1);
    line(anchor.x, anchor.y, snapped.x, snapped.y);
    drawingContext.restore();
  }
  drawingContext.shadowBlur = 20;
  drawingContext.shadowColor = "rgba(255, 255, 255, 0.9)";
  noStroke();
  fill(255, 255, 255, 235);
  circle(snapped.x, snapped.y, nearest.index >= 0 ? 11 : 7);
  drawingContext.shadowBlur = 0;
  if (hoveredPin >= 0) {
    const progress = constrain((performance.now() - hoverStartedAt) / DWELL_MS, 0, 1);
    noFill();
    stroke(255, 255, 255, 220);
    strokeWeight(2);
    arc(nails[hoveredPin].x, nails[hoveredPin].y, 50, 50,
      -HALF_PI, -HALF_PI + TWO_PI * progress);
  }
}

function drawCompletionFlash() {
  if (!completed) return;
  const age = performance.now() - completedAt;
  if (age > 1300) return;
  const alpha = map(age, 0, 1300, 42, 0, true);
  noStroke();
  const [red, green, blue] = LINE_COLORS[selectedColor].rgb;
  fill(red, green, blue, alpha);
  rect(0, 0, width, height);
}

function updateHud() {
  const count = min(paintLines.length, TARGET_LINES);
  select("#hud").html(
    `${discoveredNails.size} / ${NAIL_COUNT} 钉已发现 · ${count} / ${TARGET_LINES} 根弦${completed ? " · 已闭合" : ""}`,
  );
  if (hoveredPin >= 0) {
    const progress = min(100, floor((performance.now() - hoverStartedAt) / DWELL_MS * 100));
    setGestureHint(`发现 ${hoveredPin + 1} 号钉 · 停留 ${progress}%`);
  }
}

function setGestureHint(message) {
  if (message === lastGestureHint) return;
  lastGestureHint = message;
  select("#gesture").html(message);
}

function clearArtwork() {
  paintLines = [];
  firstPin = -1;
  lastPin = -1;
  hoveredPin = -1;
  lastActivatedPin = -1;
  discoveredNails.clear();
  completed = false;
  completedAt = 0;
  setStatus("画布已清空。沿外围寻找隐藏钉子，逐步点亮心形。");
}

function initCompletionSound() {
  if (soundReady || !window.p5 || !window.p5.Oscillator) return;
  toneOscillator = new p5.Oscillator("sine");
  toneOscillator.amp(0);
  toneOscillator.start();
  soundReady = true;
}

function playCompletionTone() {
  if (!soundReady || !toneOscillator) return;
  toneOscillator.freq(523.25);
  toneOscillator.amp(0.18, 0.04);
  setTimeout(() => toneOscillator.freq(659.25), 160);
  setTimeout(() => toneOscillator.freq(783.99), 320);
  setTimeout(() => toneOscillator.amp(0, 0.45), 620);
}

function drawArtworkMetadata() {
  const colorLabel = LINE_COLORS[selectedColor].label;
  noStroke();
  fill(0, 180);
  rect(16, height - 76, 360, 60, 8);
  fill(255, 247, 234);
  textAlign(LEFT, CENTER);
  textSize(12);
  text(`${new Date().toLocaleString("zh-CN")} · ${SHAPES[selectedShape]} · ${colorLabel}`, 28, height - 56);
  text(`${paintLines.length} 根弦 · ${completed ? "已闭合" : "进行中"}`, 28, height - 34);
}

function saveArtwork() {
  savePending = true;
}

function addGalleryItem() {
  const canvas = document.querySelector("canvas");
  if (!canvas) return;
  const imageElement = document.createElement("img");
  imageElement.src = canvas.toDataURL("image/png");
  imageElement.alt = `弦艺术作品 ${paintLines.length} 根弦`;
  imageElement.title = `${new Date().toLocaleString("zh-CN")} · ${paintLines.length} 根弦`;
  select("#gallery-items").elt.prepend(imageElement);
  select("#gallery").show();
  galleryVisible = true;
}

function toggleGallery() {
  galleryVisible = !galleryVisible;
  if (galleryVisible) select("#gallery").show();
  else select("#gallery").hide();
}

function keyPressed() {
  if (key === "c" || key === "C") clearArtwork();
  if (key === " ") {
    saveArtwork();
    return false;
  }
  if (key === "g" || key === "G") toggleGallery();
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  positionNails();
}

function setStatus(message) {
  select("#status").html(message);
}
