const MP_VERSION = "0.10.21";
const MP_URLS = [
  `https://registry.npmmirror.com/@mediapipe/tasks-vision/${MP_VERSION}/files`,
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`,
];
const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const GESTURES = {
  fist: { label: "握拳", color: [255, 91, 82] },
  point: { label: "食指指向", color: [91, 194, 255] },
  peace: { label: "比耶", color: [119, 245, 156] },
  three: { label: "三指", color: [255, 207, 86] },
  open: { label: "张开手掌", color: [255, 118, 211] },
  thumbsUp: { label: "点赞", color: [177, 139, 255] },
  other: { label: "手势", color: [255, 247, 224] },
};

let videoElement;
let cameraStream;
let handLandmarker;
let hands = [];
let previousHands = [];
let lastVideoTime = -1;
let started = false;
let paintLayer;
let lastPaintPoint = null;
let drawingEnabled = true;

// ---- 音效：每种手势对应一个音符（C 大调五声音阶）----
let noteOsc = null;
let noteEnv = null;
let soundOn = false;
let lastSoundGesture = "";
const GESTURE_NOTES = {
  fist: 261.63,      // C4 握拳 → 红
  point: 293.66,     // D4 食指指向 → 蓝
  peace: 329.63,     // E4 比耶 → 绿
  three: 392.0,      // G4 三指 → 黄
  open: 440.0,       // A4 张开手掌 → 粉
  thumbsUp: 523.25,  // C5 点赞 → 紫
  other: 349.23,     // F4 其他手势 → 米白
};
function initSound() {
  if (noteOsc || !window.p5 || !window.p5.SoundFile) return;
  noteOsc = new p5.Oscillator("triangle");
  noteEnv = new p5.Env();
  noteEnv.setADSR(0.01, 0.08, 0.1, 0.25);
  noteEnv.setRange(0.35, 0);
  noteOsc.amp(noteEnv);
  noteOsc.start();
  soundOn = true;
}
function playGestureNote(gesture) {
  if (!soundOn || !noteOsc || !noteEnv) return;
  noteOsc.freq(GESTURE_NOTES[gesture] || 349.23);
  noteEnv.play();
}

function setup() {
  createCanvas(windowWidth, windowHeight);
  pixelDensity(1);
  paintLayer = createGraphics(width, height);
  paintLayer.pixelDensity(1);
  select("#start").mouseClicked(startExperience);
  select("#clear").mouseClicked(clearArtwork);
}

async function startExperience() {
  if (started) return;
  started = true;
  initSound();
  select("#start").attribute("disabled", "");
  setStatus("正在请求摄像头权限…");

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("请使用 localhost 或 HTTPS 页面打开，并在支持摄像头的浏览器中运行。");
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
    select("#intro").hide();
    setStatus("摄像头已开启，正在加载手势识别…");
    await loadHandLandmarker();
  } catch (error) {
    started = false;
    select("#start").removeAttribute("disabled");
    if (cameraStream) {
      cameraStream.getTracks().forEach((track) => track.stop());
      cameraStream = null;
    }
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
      select("#clear").show();
      setStatus("准备好了！将一只手对准摄像头，试试不同手势。");
      return;
    } catch (error) {
      lastError = error;
    }
  }
  started = false;
  select("#start").removeAttribute("disabled");
  select("#intro").style("display", "flex");
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
    videoElement = null;
  }
  setStatus(`手势模型加载失败，请检查网络连接后重试。${lastError ? ` ${lastError.message}` : ""}`);
}

function draw() {
  background(0);
  if (started && videoElement && handLandmarker && videoElement.readyState >= 2 &&
      videoElement.currentTime !== lastVideoTime) {
    lastVideoTime = videoElement.currentTime;
    const result = handLandmarker.detectForVideo(videoElement, performance.now());
    hands = result.landmarks.map((landmarks, index) => ({
      landmarks: landmarks.map((point) => ({
        x: (1 - point.x) * width,
        y: point.y * height,
      })),
      gesture: classifyGesture(landmarks),
      previous: previousHands[index],
    }));
    previousHands = hands.map((hand) => ({
      x: hand.landmarks[8].x,
      y: hand.landmarks[8].y,
    }));

    if (hands.length > 0) {
      const currentGesture = hands[0].gesture;
      if (currentGesture !== lastSoundGesture) {
        playGestureNote(currentGesture);
        lastSoundGesture = currentGesture;
      }
      paintGestureTrail(hands[0]);
    } else {
      lastPaintPoint = null;
      lastSoundGesture = "";
    }
  }

  image(paintLayer, 0, 0);
  if (hands.length > 0) {
    const labels = [...new Set(hands.map((hand) => GESTURES[hand.gesture].label))];
    select("#gesture").html(`识别到：${labels.join(" · ")}`);
    select("#gesture").show();
    if (started && videoElement && handLandmarker) drawCurrentPointer(hands[0]);
  } else {
    select("#gesture").hide();
  }
}

function classifyGesture(points) {
  const wrist = points[0];
  const thumbExtended = dist(points[4].x, points[4].y, points[5].x, points[5].y) >
    dist(points[3].x, points[3].y, points[5].x, points[5].y) * 1.15;
  const extended = [
    points[8].y < points[6].y,
    points[12].y < points[10].y,
    points[16].y < points[14].y,
    points[20].y < points[18].y,
  ];
  const count = extended.filter(Boolean).length;

  if (thumbExtended && count === 0 && points[4].y < wrist.y) return "thumbsUp";
  if (count === 0 && !thumbExtended) return "fist";
  if (extended[0] && extended[1] && count === 2) return "peace";
  if (extended[0] && count === 1) return "point";
  if (count === 3) return "three";
  if (count === 4) return "open";
  return "other";
}

function paintGestureTrail(hand) {
  const point = hand.landmarks[8];
  const previous = hand.previous;
  const x = previous ? lerp(previous.x, point.x, 0.38) : point.x;
  const y = previous ? lerp(previous.y, point.y, 0.38) : point.y;
  const color = GESTURES[hand.gesture].color;

  if (!drawingEnabled) {
    if (!lastPaintPoint) {
      lastPaintPoint = { x, y };
      return;
    }
    if (dist(lastPaintPoint.x, lastPaintPoint.y, x, y) < 12) return;
    drawingEnabled = true;
  }

  if (!lastPaintPoint) {
    stampPaintDot(x, y, color);
  } else {
    const distance = dist(lastPaintPoint.x, lastPaintPoint.y, x, y);
    const steps = max(1, ceil(distance / 7));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      stampPaintDot(lerp(lastPaintPoint.x, x, t), lerp(lastPaintPoint.y, y, t), color);
    }
  }
  lastPaintPoint = { x, y };
}

function stampPaintDot(x, y, color) {
  const [red, green, blue] = color;
  paintLayer.push();
  paintLayer.noStroke();
  paintLayer.drawingContext.shadowBlur = 18;
  paintLayer.drawingContext.shadowColor = `rgb(${red}, ${green}, ${blue})`;
  paintLayer.fill(red, green, blue, 230);
  paintLayer.circle(x, y, 6);
  paintLayer.drawingContext.shadowBlur = 0;
  paintLayer.fill(255, 255, 255, 180);
  paintLayer.circle(x + random(-3, 3), y + random(-3, 3), 2);
  paintLayer.pop();
}

function drawCurrentPointer(hand) {
  const point = hand.landmarks[8];
  const previous = hand.previous;
  const x = previous ? lerp(previous.x, point.x, 0.38) : point.x;
  const y = previous ? lerp(previous.y, point.y, 0.38) : point.y;
  const [red, green, blue] = GESTURES[hand.gesture].color;
  drawingContext.shadowBlur = 30;
  drawingContext.shadowColor = `rgb(${red}, ${green}, ${blue})`;
  noStroke();
  fill(red, green, blue, 255);
  circle(x, y, 14);
  fill(255, 255, 255, 245);
  circle(x, y, 5);
  drawingContext.shadowBlur = 0;
}

function clearArtwork() {
  paintLayer.clear();
  lastPaintPoint = null;
  drawingEnabled = false;
}

function keyPressed() {
  if (key === "c" || key === "C") clearArtwork();
}

function windowResized() {
  const oldLayer = paintLayer;
  resizeCanvas(windowWidth, windowHeight);
  paintLayer = createGraphics(width, height);
  paintLayer.pixelDensity(1);
  paintLayer.image(oldLayer, 0, 0);
  oldLayer.remove();
}
function setStatus(message) {
  select("#status").html(message);
}
