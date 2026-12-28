import init, { inpaint_fast } from './pkg/photo_heal.js';

let wasmReady = false;
let img = null;
let painting = false;
let maskStrokes = []; // array of arrays of points, for undo
let currentStroke = null;
let brushSize = 20;
let resultData = null;

const uploadArea = document.getElementById('uploadArea');
const fileInput = document.getElementById('fileInput');
const editor = document.getElementById('editor');
const canvasMain = document.getElementById('canvasMain');
const canvasMask = document.getElementById('canvasMask');
const ctxMain = canvasMain.getContext('2d');
const ctxMask = canvasMask.getContext('2d', { willReadFrequently: true });
const cursorRing = document.getElementById('cursorRing');
const brushSlider = document.getElementById('brushSize');
const brushVal = document.getElementById('brushVal');
const btnHeal = document.getElementById('btnHeal');
const btnUndo = document.getElementById('btnUndo');
const btnClear = document.getElementById('btnClear');
const btnDownload = document.getElementById('btnDownload');
const btnNewMask = document.getElementById('btnNewMask');
const btnBefore = document.getElementById('btnBefore');
const btnAfter = document.getElementById('btnAfter');
const btnSlider = document.getElementById('btnSlider');
const resultBar = document.getElementById('resultBar');
const compareWrap = document.getElementById('compareWrap');
const canvasBefore = document.getElementById('canvasBefore');
const canvasAfter = document.getElementById('canvasAfter');
const sliderLine = document.getElementById('sliderLine');
const compareSlider = document.getElementById('compareSlider');
const processing = document.getElementById('processing');
const status = document.getElementById('status');

async function initWasm() {
  try {
    await init();
    wasmReady = true;
  } catch (e) {
    setStatus('Failed to load WASM module: ' + e.message, true);
  }
}

function setStatus(msg, isError = false) {
  status.textContent = msg;
  status.className = 'status' + (isError ? ' error' : '');
}

function hasMaskContent() {
  return maskStrokes.length > 0;
}

function updateButtons() {
  btnHeal.disabled = !hasMaskContent() || !wasmReady;
  btnUndo.disabled = maskStrokes.length === 0;
}

// Upload handling
uploadArea.addEventListener('click', () => fileInput.click());
uploadArea.addEventListener('dragover', e => { e.preventDefault(); uploadArea.classList.add('dragover'); });
uploadArea.addEventListener('dragleave', () => uploadArea.classList.remove('dragover'));
uploadArea.addEventListener('drop', e => {
  e.preventDefault();
  uploadArea.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith('image/')) loadFile(file);
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) loadFile(fileInput.files[0]);
});

function loadFile(file) {
  const reader = new FileReader();
  reader.onload = e => {
    const newImg = new Image();
    newImg.onload = () => {
      img = newImg;
      setupCanvas();
      uploadArea.style.display = 'none';
      editor.style.display = 'block';
      resultBar.style.display = 'none';
      resultData = null;
      maskStrokes = [];
      updateButtons();
      setStatus('Paint over the area you want to remove, then click Heal.');
    };
    newImg.onerror = () => setStatus('Could not load image.', true);
    newImg.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function setupCanvas() {
  // Limit canvas size for performance
  const maxDim = 1200;
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (w > maxDim || h > maxDim) {
    const scale = maxDim / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  canvasMain.width = w;
  canvasMain.height = h;
  canvasMask.width = w;
  canvasMask.height = h;
  ctxMain.drawImage(img, 0, 0, w, h);
  ctxMask.clearRect(0, 0, w, h);

  // Position mask canvas over main
  canvasMask.style.width = canvasMain.offsetWidth + 'px';
  canvasMask.style.height = canvasMain.offsetHeight + 'px';
}

// Painting
function getCanvasPos(e) {
  const rect = canvasMask.getBoundingClientRect();
  const scaleX = canvasMask.width / rect.width;
  const scaleY = canvasMask.height / rect.height;
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY,
  };
}

function paintAt(x, y) {
  ctxMask.globalAlpha = 0.45;
  ctxMask.fillStyle = '#e63946';
  ctxMask.beginPath();
  ctxMask.arc(x, y, brushSize / 2, 0, Math.PI * 2);
  ctxMask.fill();
  ctxMask.globalAlpha = 1;
}

canvasMask.addEventListener('mousedown', e => { startStroke(e); });
canvasMask.addEventListener('mousemove', e => { moveStroke(e); updateCursor(e); });
canvasMask.addEventListener('mouseup', endStroke);
canvasMask.addEventListener('mouseleave', () => { endStroke(); cursorRing.style.display = 'none'; });
canvasMask.addEventListener('mouseenter', (e) => { updateCursor(e); });

canvasMask.addEventListener('touchstart', e => { e.preventDefault(); startStroke(e); }, { passive: false });
canvasMask.addEventListener('touchmove', e => { e.preventDefault(); moveStroke(e); }, { passive: false });
canvasMask.addEventListener('touchend', e => { e.preventDefault(); endStroke(); });

function startStroke(e) {
  painting = true;
  currentStroke = [];
  const pos = getCanvasPos(e);
  currentStroke.push(pos);
  paintAt(pos.x, pos.y);
}

function moveStroke(e) {
  if (!painting) return;
  const pos = getCanvasPos(e);
  currentStroke.push(pos);
  paintAt(pos.x, pos.y);
}

function endStroke() {
  if (!painting) return;
  painting = false;
  if (currentStroke && currentStroke.length > 0) {
    maskStrokes.push(currentStroke);
    currentStroke = null;
    updateButtons();
  }
}

function updateCursor(e) {
  const rect = canvasMask.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  const displayBrush = brushSize * (rect.width / canvasMask.width);
  cursorRing.style.display = 'block';
  cursorRing.style.width = displayBrush + 'px';
  cursorRing.style.height = displayBrush + 'px';
  cursorRing.style.left = clientX - rect.left + canvasMask.offsetLeft + 'px';
  cursorRing.style.top = clientY - rect.top + canvasMask.offsetTop + 'px';
}

brushSlider.addEventListener('input', () => {
  brushSize = parseInt(brushSlider.value);
  brushVal.textContent = brushSize;
});

// Undo
btnUndo.addEventListener('click', () => {
  maskStrokes.pop();
  redrawMask();
  updateButtons();
});

btnClear.addEventListener('click', () => {
  maskStrokes = [];
  redrawMask();
  updateButtons();
});

function redrawMask() {
  ctxMask.clearRect(0, 0, canvasMask.width, canvasMask.height);
  for (const stroke of maskStrokes) {
    for (const pt of stroke) {
      paintAt(pt.x, pt.y);
    }
  }
}

// Build binary mask from the mask canvas
function buildMask() {
  const w = canvasMask.width;
  const h = canvasMask.height;
  const data = ctxMask.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    // Any pixel with alpha > 0 is masked
    mask[i] = data[i * 4 + 3] > 10 ? 255 : 0;
  }
  return mask;
}

// Heal
btnHeal.addEventListener('click', async () => {
  if (!wasmReady || !hasMaskContent()) return;
  const w = canvasMain.width;
  const h = canvasMain.height;

  processing.style.display = 'flex';
  btnHeal.disabled = true;
  setStatus('');

  // Small delay to let UI update
  await new Promise(r => setTimeout(r, 50));

  try {
    const imgData = ctxMain.getImageData(0, 0, w, h);
    const mask = buildMask();

    const t0 = performance.now();
    const result = inpaint_fast(new Uint8Array(imgData.data.buffer), w, h, mask);
    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);

    resultData = new ImageData(new Uint8ClampedArray(result), w, h);
    showResult();
    setStatus(`Healed in ${elapsed}s`);
  } catch (e) {
    setStatus('Healing failed: ' + e.message, true);
  } finally {
    processing.style.display = 'none';
    updateButtons();
  }
});

function showResult() {
  // Hide mask canvas, show result
  canvasMask.style.display = 'none';
  ctxMain.putImageData(resultData, 0, 0);
  resultBar.style.display = 'block';
  showMode('after');
}

// Before/After/Slider
let currentMode = 'after';

btnAfter.addEventListener('click', () => showMode('after'));
btnBefore.addEventListener('click', () => showMode('before'));
btnSlider.addEventListener('click', () => showMode('slider'));

function showMode(mode) {
  currentMode = mode;
  [btnAfter, btnBefore, btnSlider].forEach(b => b.classList.remove('active'));

  if (mode === 'after') {
    btnAfter.classList.add('active');
    compareWrap.style.display = 'none';
    document.getElementById('canvasWrap').style.display = 'flex';
    ctxMain.putImageData(resultData, 0, 0);
  } else if (mode === 'before') {
    btnBefore.classList.add('active');
    compareWrap.style.display = 'none';
    document.getElementById('canvasWrap').style.display = 'flex';
    ctxMain.drawImage(img, 0, 0, canvasMain.width, canvasMain.height);
  } else {
    btnSlider.classList.add('active');
    document.getElementById('canvasWrap').style.display = 'none';
    compareWrap.style.display = 'block';
    sliderLine.style.display = 'block';
    compareSlider.style.display = 'block';

    const w = canvasMain.width;
    const h = canvasMain.height;
    canvasBefore.width = w;
    canvasBefore.height = h;
    canvasAfter.width = w;
    canvasAfter.height = h;

    const ctxB = canvasBefore.getContext('2d');
    const ctxA = canvasAfter.getContext('2d');
    ctxB.drawImage(img, 0, 0, w, h);
    ctxA.putImageData(resultData, 0, 0);

    updateSlider();
  }
}

compareSlider.addEventListener('input', updateSlider);

function updateSlider() {
  const pct = compareSlider.value;
  canvasAfter.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
  sliderLine.style.left = pct + '%';
}

// Paint more
btnNewMask.addEventListener('click', () => {
  // Reset to after view, re-enable mask painting
  if (resultData) ctxMain.putImageData(resultData, 0, 0);
  canvasMask.style.display = 'block';
  maskStrokes = [];
  redrawMask();
  resultBar.style.display = 'none';
  document.getElementById('canvasWrap').style.display = 'flex';
  compareWrap.style.display = 'none';
  updateButtons();
  setStatus('Paint over another area and click Heal again.');
});

// Download
btnDownload.addEventListener('click', () => {
  if (!resultData) return;
  const tmpCanvas = document.createElement('canvas');
  tmpCanvas.width = resultData.width;
  tmpCanvas.height = resultData.height;
  tmpCanvas.getContext('2d').putImageData(resultData, 0, 0);
  const link = document.createElement('a');
  link.download = 'healed.png';
  link.href = tmpCanvas.toDataURL('image/png');
  link.click();
});

// Resize observer to keep mask aligned
new ResizeObserver(() => {
  if (img) {
    canvasMask.style.width = canvasMain.offsetWidth + 'px';
    canvasMask.style.height = canvasMain.offsetHeight + 'px';
  }
}).observe(canvasMain);

initWasm();
