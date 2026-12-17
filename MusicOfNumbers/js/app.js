const DIGITS_TO_FREQ = [
    261.63, 293.66, 329.63, 392.00, 440.00,
    523.25, 587.33, 659.25, 783.99, 880.00
];

const NOTE_DURATION = 0.35;
const MAX_LEN = 80;

let audioCtx = null;
let sampleBuffers = {};

const player = {
    sequence: [],
    index: 0,
    mode: 'sample',
    isPlaying: false,
    isPaused: false,
    nodes: [],
    nextTime: 0,
    timer: null,
    progressRaf: null
};

function getCtx() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
}

async function loadSamples() {
    const ctx = getCtx();
    const promises = [];

    for (let i = 0; i <= 9; i++) {
        const url = `notes/${i}.ogg`;
        promises.push(
            fetch(url)
                .then(r => {
                    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
                    return r.arrayBuffer();
                })
                .then(ab => ctx.decodeAudioData(ab))
                .then(buf => {
                    sampleBuffers[i] = trimBuffer(buf, 0.45);
                    console.log(`note ${i}: loaded, ${buf.duration.toFixed(2)}s -> trimmed to ${sampleBuffers[i].duration.toFixed(2)}s`);
                })
                .catch(err => {
                    console.error(`note ${i}: FAILED`, err);
                    sampleBuffers[i] = null;
                })
        );
    }
    await Promise.all(promises);
    console.log('samples ready:', Object.keys(sampleBuffers).filter(k => sampleBuffers[k]));
}

function trimBuffer(buffer, maxDuration) {
    const sr = buffer.sampleRate;
    const maxSamples = Math.floor(sr * maxDuration);
    const len = Math.min(buffer.length, maxSamples);
    const out = new AudioBuffer({
        length: len,
        numberOfChannels: buffer.numberOfChannels,
        sampleRate: sr
    });

    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const src = buffer.getChannelData(ch);
        const dst = out.getChannelData(ch);
        dst.set(src.subarray(0, len));
    }
    return out;
}

function playSampleNote(freq, startTime, duration, outNode, ctxOverride) {
    const ctx = ctxOverride || getCtx();
    const digit = DIGITS_TO_FREQ.indexOf(freq);
    const buf = sampleBuffers[digit];

    if (!buf) {
        return playSimpleNote(freq, startTime, duration, outNode, ctxOverride);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.setValueAtTime(1, startTime);
    g.gain.setValueAtTime(1, startTime + duration - 0.02);
    g.gain.linearRampToValueAtTime(0, startTime + duration);

    src.connect(g);
    g.connect(outNode);
    src.start(startTime);
    src.stop(startTime + duration + 0.05);

    return [src, g];
}

function playSimpleNote(freq, startTime, duration, outNode, ctxOverride) {
    const ctx = ctxOverride || getCtx();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.value = freq;

    g.gain.setValueAtTime(0, startTime);
    g.gain.linearRampToValueAtTime(0.3, startTime + 0.01);
    g.gain.setValueAtTime(0.3, startTime + duration - 0.05);
    g.gain.linearRampToValueAtTime(0, startTime + duration);

    osc.connect(g);
    g.connect(outNode);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);

    return [osc, g];
}

function scheduleNote(digit, startTime, outNode, ctxOverride) {
    const freq = DIGITS_TO_FREQ[digit];
    if (player.mode === 'sample') {
        return playSampleNote(freq, startTime, NOTE_DURATION, outNode, ctxOverride);
    }
    return playSimpleNote(freq, startTime, NOTE_DURATION, outNode, ctxOverride);
}

function startProgressLoop() {
    if (player.progressRaf) cancelAnimationFrame(player.progressRaf);

    function tick() {
        if (!player.isPlaying) return;

        const ctx = getCtx();
        const elapsed = ctx.currentTime - player.nextTime;
        const passed = Math.max(0, Math.floor(elapsed / NOTE_DURATION));
        player.index = Math.min(player.sequence.length, passed);
        updateProgress();

        player.progressRaf = requestAnimationFrame(tick);
    }

    player.progressRaf = requestAnimationFrame(tick);
}

function stopProgressLoop() {
    if (player.progressRaf) {
        cancelAnimationFrame(player.progressRaf);
        player.progressRaf = null;
    }
}

function startPlayback(fromIndex = 0) {
    const ctx = getCtx();
    const btnPlay = document.getElementById('playBtn');

    stopAllNodes();
    stopProgressLoop();

    if (player.sequence.length === 0) {
        setStatus('idle', 'Нет цифр');
        return;
    }

    if (fromIndex === 0) player.index = 0;

    player.isPlaying = true;
    player.isPaused = false;
    player.nextTime = ctx.currentTime + 0.08;

    btnPlay.disabled = true;
    updateTransportButtons();
    setStatus('playing', `Играет (${player.sequence.length} нот)`);
    updateProgress();

    const master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
    player.nodes.push(master);

    for (let i = player.index; i < player.sequence.length; i++) {
        const t = player.nextTime + (i - player.index) * NOTE_DURATION;
        const nodes = scheduleNote(player.sequence[i], t, master);
        if (nodes) player.nodes.push(...nodes);
    }

    startViz();
    startProgressLoop();

    const remaining = player.sequence.length - player.index;
    const totalMs = (remaining * NOTE_DURATION + 0.3) * 1000;

    clearTimeout(player.timer);
    player.timer = setTimeout(() => {
        if (player.isPlaying) finishPlayback();
    }, totalMs);
}

function pausePlayback() {
    if (!player.isPlaying || player.isPaused) return;
    const ctx = getCtx();

    player.isPaused = true;
    player.isPlaying = false;

    const elapsed = ctx.currentTime - player.nextTime;
    const passed = Math.max(0, Math.floor(elapsed / NOTE_DURATION));
    player.index = Math.min(player.sequence.length, passed);

    stopAllNodes();
    clearTimeout(player.timer);
    stopProgressLoop();

    document.getElementById('playBtn').disabled = false;
    updateTransportButtons();
    setStatus('paused', `Пауза (${player.index}/${player.sequence.length})`);
    updateProgress();
    stopViz();
}

function resetPlayback() {
    stopAllNodes();
    clearTimeout(player.timer);
    stopProgressLoop();

    player.index = 0;
    player.isPlaying = false;
    player.isPaused = false;

    document.getElementById('playBtn').disabled = false;
    updateTransportButtons();
    setStatus('idle', 'Ожидание');
    updateProgress();
    stopViz();
}

function finishPlayback() {
    player.index = player.sequence.length;
    player.isPlaying = false;
    player.isPaused = false;
    player.nodes = [];

    stopProgressLoop();

    document.getElementById('playBtn').disabled = false;
    updateTransportButtons();
    setStatus('done', 'Проиграно');
    updateProgress();
    stopViz();
}

function stopAllNodes() {
    const ctx = getCtx();
    const now = ctx.currentTime;

    for (const node of player.nodes) {
        try {
            if (node.stop) node.stop(now);
            if (node.disconnect) node.disconnect();
        } catch (e) { }
    }
    player.nodes = [];
}

function setStatus(state, text) {
    const dot = document.getElementById('statusDot');
    const label = document.getElementById('statusText');

    dot.classList.remove('playing', 'paused', 'done');
    if (state === 'playing') dot.classList.add('playing');
    if (state === 'paused') dot.classList.add('paused');
    if (state === 'done') dot.classList.add('done');

    label.textContent = text;
}

function updateTransportButtons() {
    const pauseBtn = document.getElementById('pauseBtn');
    const resumeBtn = document.getElementById('resumeBtn');
    const resetBtn = document.getElementById('resetBtn');

    pauseBtn.disabled = !player.isPlaying || player.isPaused;
    resumeBtn.disabled = !player.isPaused;
    resetBtn.disabled = !player.isPlaying && !player.isPaused;
}

const viz = {
    canvas: null,
    ctx: null,
    rafId: null,
    running: false,
    phase: 0,
    intensity: 0,
    targetIntensity: 0
};

function initViz() {
    viz.canvas = document.getElementById('vizCanvas');
    viz.ctx = viz.canvas.getContext('2d');
    resizeViz();
    window.addEventListener('resize', resizeViz);
}

function resizeViz() {
    if (!viz.canvas) return;
    const rect = viz.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    viz.canvas.width = rect.width * dpr;
    viz.canvas.height = rect.height * dpr;
    viz.canvas.style.width = rect.width + 'px';
    viz.canvas.style.height = rect.height + 'px';
    viz.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function startViz() {
    if (viz.running) return;
    viz.running = true;
    viz.phase = 0;
    viz.intensity = 0;
    viz.targetIntensity = 1;
    loopViz();
}

function stopViz() {
    viz.targetIntensity = 0;
}

function loopViz() {
    if (!viz.running) return;

    const ctx = viz.ctx;
    const w = viz.canvas.width / (window.devicePixelRatio || 1);
    const h = viz.canvas.height / (window.devicePixelRatio || 1);

    viz.intensity += (viz.targetIntensity - viz.intensity) * 0.08;

    viz.phase += 0.12;
    const pulse = 0.5 + 0.5 * Math.sin(viz.phase);

    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const baseR = Math.min(w, h) * 0.28;
    const r = baseR * (0.85 + 0.15 * pulse * viz.intensity);

    const alpha = 0.05 + 0.1 * viz.intensity;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, `rgba(106, 141, 255, ${alpha})`);
    grad.addColorStop(0.6, `rgba(106, 141, 255, ${alpha * 0.4})`);
    grad.addColorStop(1, 'rgba(106, 141, 255, 0)');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = `rgba(106, 141, 255, ${0.08 * viz.intensity})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.7, 0, Math.PI * 2);
    ctx.stroke();

    if (viz.targetIntensity === 0 && viz.intensity < 0.01) {
        viz.running = false;
        viz.intensity = 0;
        ctx.clearRect(0, 0, w, h);
        return;
    }

    viz.rafId = requestAnimationFrame(loopViz);
}

async function exportWav() {
    const input = document.getElementById('numberInput').value.trim();
    const digits = input.replace(/\D/g, '');

    if (!digits) {
        setExportStatus('Нет цифр для экспорта');
        return;
    }

    const sequence = digits.slice(0, MAX_LEN).split('').map(Number);
    const mode = document.getElementById('modeSelect').value;

    const btn = document.getElementById('exportBtn');
    btn.disabled = true;
    setExportStatus('Рендерим…');

    try {
        const wavBlob = await renderToWav(sequence, mode);
        const durationSec = (sequence.length * NOTE_DURATION).toFixed(1);
        downloadBlob(wavBlob, `music-${digits.slice(0, 8)}.wav`);
        setExportStatus(`Готово (${(wavBlob.size / 1024).toFixed(1)} КБ, ${durationSec} с)`);
    } catch (e) {
        setExportStatus('Ошибка экспорта');
    } finally {
        btn.disabled = false;
    }
}

function setExportStatus(text) {
    document.getElementById('exportStatus').textContent = text;
}

async function renderToWav(sequence, mode) {
    const sampleRate = 44100;
    const totalDuration = sequence.length * NOTE_DURATION + 0.5;
    const length = Math.ceil(sampleRate * totalDuration);

    const offline = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(
        2, length, sampleRate
    );

    const master = offline.createGain();
    master.gain.value = 1;
    master.connect(offline.destination);

    const startAt = 0.05;
    for (let i = 0; i < sequence.length; i++) {
        const t = startAt + i * NOTE_DURATION;
        const freq = DIGITS_TO_FREQ[sequence[i]];

        if (mode === 'sample' && sampleBuffers[sequence[i]]) {
            const src = offline.createBufferSource();
            src.buffer = sampleBuffers[sequence[i]];
            const g = offline.createGain();
            g.gain.setValueAtTime(1, t);
            g.gain.setValueAtTime(1, t + NOTE_DURATION - 0.02);
            g.gain.linearRampToValueAtTime(0, t + NOTE_DURATION);
            src.connect(g);
            g.connect(master);
            src.start(t);
            src.stop(t + NOTE_DURATION + 0.05);
        } else {
            playSimpleNote(freq, t, NOTE_DURATION, master, offline);
        }
    }

    const buffer = await offline.startRendering();
    return encodeWav(buffer);
}

function encodeWav(audioBuffer) {
    const numChannels = audioBuffer.numberOfChannels;
    const sampleRate = audioBuffer.sampleRate;
    const length = audioBuffer.length;
    const bytesPerSample = 2;
    const blockAlign = numChannels * bytesPerSample;
    const dataSize = length * blockAlign;
    const bufferSize = 44 + dataSize;

    const ab = new ArrayBuffer(bufferSize);
    const view = new DataView(ab);

    let pos = 0;
    const writeString = (str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(pos++, str.charCodeAt(i));
    };
    const writeUint32 = (v) => { view.setUint32(pos, v, true); pos += 4; };
    const writeUint16 = (v) => { view.setUint16(pos, v, true); pos += 2; };

    writeString('RIFF');
    writeUint32(bufferSize - 8);
    writeString('WAVE');

    writeString('fmt ');
    writeUint32(16);
    writeUint16(1);
    writeUint16(numChannels);
    writeUint32(sampleRate);
    writeUint32(sampleRate * blockAlign);
    writeUint16(blockAlign);
    writeUint16(16);

    writeString('data');
    writeUint32(dataSize);

    const channels = [];
    for (let c = 0; c < numChannels; c++) {
        channels.push(audioBuffer.getChannelData(c));
    }

    for (let i = 0; i < length; i++) {
        for (let c = 0; c < numChannels; c++) {
            let sample = Math.max(-1, Math.min(1, channels[c][i]));
            view.setInt16(pos, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
            pos += 2;
        }
    }

    return new Blob([ab], { type: 'audio/wav' });
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function updateProgress() {
    const fill = document.getElementById('progressFill');
    const text = document.getElementById('progressText');
    if (!fill || !text) return;

    const total = player.sequence.length;
    const current = player.index;
    const pct = total > 0 ? (current / total) * 100 : 0;

    fill.style.width = pct + '%';
    text.textContent = `${current} / ${total}`;
}

document.getElementById('playBtn').addEventListener('click', () => {
    getCtx();
    const val = document.getElementById('numberInput').value.trim();
    const digits = val.replace(/\D/g, '');

    if (!digits) {
        setStatus('idle', 'Введи число');
        return;
    }

    player.sequence = digits.slice(0, MAX_LEN).split('').map(Number);
    player.mode = document.getElementById('modeSelect').value;
    startPlayback(0);
});

document.getElementById('pauseBtn').addEventListener('click', pausePlayback);
document.getElementById('resumeBtn').addEventListener('click', () => {
    if (player.isPaused) startPlayback(player.index);
});
document.getElementById('resetBtn').addEventListener('click', resetPlayback);
document.getElementById('exportBtn').addEventListener('click', exportWav);

document.getElementById('clearBtn').addEventListener('click', () => {
    document.getElementById('numberInput').value = '';
    document.getElementById('numberInput').focus();
    resetPlayback();
});

document.querySelectorAll('.preset').forEach(btn => {
    btn.addEventListener('click', () => {
        document.getElementById('numberInput').value = btn.dataset.value;
        document.getElementById('playBtn').click();
    });
});

document.getElementById('numberInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('playBtn').click();
});

document.getElementById('modeSelect').addEventListener('change', () => {
    player.mode = document.getElementById('modeSelect').value;
});

updateTransportButtons();
initViz();
loadSamples();