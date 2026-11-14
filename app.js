const $ = (id) => document.getElementById(id);
const startButton = $("startButton");
const stopButton = $("stopButton");
const status = $("status");
const draft = $("draft");
const captions = $("captions");
const indicator = $("listeningIndicator");
const sensitivity = $("sensitivity");
const sensitivityValue = $("sensitivityValue");
const HF_ENDPOINT = "https://6af238e241f8531cf602d19d.endpoints.huggingface.cloud";
const MODEL_NAME = "cohere-transcribe-03-2026-de-obc";

$("modelName").textContent = MODEL_NAME;

let audioContext, stream, source, processor, analyser, vadTimer;
let listening = false, capturing = false, processing = false;
let silenceSince = 0, captureStarted = 0;
let preRoll = [], captured = [];
const turnQueue = [];
const PRE_ROLL_SECONDS = 0.25;
const SILENCE_MS = 2000;
const MAX_TURN_MS = 12000;

startButton.addEventListener("click", start);
stopButton.addEventListener("click", stop);
sensitivity.addEventListener("input", () => sensitivityValue.value = `${sensitivity.value} / 9`);

function setStatus(message) { status.textContent = message; }
function setListening(isListening) {
  indicator.textContent = isListening ? "Listening" : "Not listening";
  indicator.classList.toggle("active", isListening);
}

function requiredValues() {
  const token = $("hfToken").value.trim();
  const cartUrl = $("cartUrl").value.trim();
  if (!token) throw new Error("Enter the Hugging Face token.");
  if (cartUrl && !cartUrl.startsWith("https://")) throw new Error("The Teams CART URL must start with https://.");
  return { token, cartUrl };
}

async function start() {
  try {
    requiredValues();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: "all", noiseSuppression: true, autoGainControl: true } });
    audioContext = new AudioContext();
    await audioContext.resume();
    source = audioContext.createMediaStreamSource(stream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    processor = audioContext.createScriptProcessor(2048, 1, 1);
    source.connect(analyser);
    source.connect(processor);
    processor.connect(audioContext.destination);
    processor.onaudioprocess = captureAudio;
    listening = true;
    startButton.disabled = true;
    stopButton.disabled = false;
    setListening(true);
    setStatus("Listening for speech…");
    vadTimer = window.setInterval(checkSpeech, 80);
  } catch (error) {
    setStatus(error.message || "Microphone access could not be started.");
  }
}

function captureAudio(event) {
  if (!listening) return;
  const frame = new Float32Array(event.inputBuffer.getChannelData(0));
  preRoll.push(frame);
  const maxFrames = Math.ceil(PRE_ROLL_SECONDS * audioContext.sampleRate / frame.length);
  if (preRoll.length > maxFrames) preRoll.shift();
  if (capturing) captured.push(frame);
}

function checkSpeech() {
  if (!listening) return;
  const samples = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(samples);
  let squareSum = 0;
  for (const value of samples) { const sample = (value - 128) / 128; squareSum += sample * sample; }
  const level = Math.sqrt(squareSum / samples.length);
  const now = Date.now();
  if (level >= speechThreshold()) {
    silenceSince = 0;
    if (!capturing) {
      capturing = true;
      captureStarted = now;
      captured = [...preRoll];
      setStatus("Speech detected…");
    }
  } else if (capturing) {
    if (!silenceSince) silenceSince = now;
    if (now - silenceSince >= SILENCE_MS || now - captureStarted >= MAX_TURN_MS) finishTurn();
  }
}

function finishTurn() {
  if (!capturing) return;
  capturing = false;
  silenceSince = 0;
  const frames = captured;
  captured = [];
  if (frames.length < 2) return;
  turnQueue.push({ frames, sampleRate: audioContext.sampleRate });
  processQueue();
}

async function processQueue() {
  if (processing || !turnQueue.length) return;
  processing = true;
  const turn = turnQueue.shift();
  draft.textContent = "Transcribing…";
  draft.classList.add("working");
  setStatus("Sending speech turn to your ASR model…");
  try {
    const { token, cartUrl } = requiredValues();
    const audio = wavBase64(turn.frames, turn.sampleRate, 16000);
    const response = await fetch(HF_ENDPOINT, {
      method: "POST",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ inputs: audio, parameters: {} })
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 503) {
      throw new Error("The speech model is initializing. This can take a few minutes. Please try again shortly.");
    }
    if (!response.ok) throw new Error(result.error || `ASR request failed (${response.status}).`);
    const text = (result.text || "").trim();
    if (!text) throw new Error("The ASR model returned no text.");
    draft.textContent = text;
    draft.classList.remove("working");
    if (cartUrl) {
      await sendToCart(cartUrl, text);
      addCaption(text, "SUBMITTED TO TEAMS");
      setStatus("Caption submitted to Teams. Listening for the next speech turn…");
    } else {
      addCaption(text, "LOCAL TRANSCRIPT");
      setStatus("Transcribed locally. Add a Teams CART URL to send future captions.");
    }
  } catch (error) {
    draft.textContent = error.message === "The speech model is initializing. This can take a few minutes. Please try again shortly."
      ? error.message
      : "No caption sent.";
    draft.classList.remove("working");
    setStatus(error.message || "Unable to transcribe this speech turn.");
  } finally {
    processing = false;
    processQueue();
  }
}

async function sendToCart(cartUrl, text) {
  try {
    await fetch(cartUrl, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: text });
  } catch (error) {
    throw new Error("The caption could not be submitted to Teams. It was not retried to avoid a duplicate.");
  }
}

function addCaption(text, label) {
  const item = document.createElement("li");
  const time = document.createElement("time");
  time.textContent = `${label} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
  item.append(time, document.createTextNode(text));
  captions.prepend(item);
}

function wavBase64(frames, sourceRate, targetRate) {
  const source = joinFrames(frames);
  const samples = resample(source, sourceRate, targetRate);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  writeString(view, 0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true);
  writeString(view, 8, "WAVE"); writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); writeString(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true));
  const bytes = new Uint8Array(buffer); let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function joinFrames(frames) { const length = frames.reduce((total, frame) => total + frame.length, 0); const output = new Float32Array(length); let offset = 0; for (const frame of frames) { output.set(frame, offset); offset += frame.length; } return output; }
function resample(input, from, to) { if (from === to) return input; const output = new Float32Array(Math.round(input.length * to / from)); const ratio = from / to; for (let i = 0; i < output.length; i++) { const position = i * ratio; const low = Math.floor(position); const high = Math.min(low + 1, input.length - 1); output[i] = input[low] + (input[high] - input[low]) * (position - low); } return output; }
function writeString(view, offset, value) { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); }

function stop() {
  if (capturing) finishTurn();
  listening = false;
  window.clearInterval(vadTimer);
  processor?.disconnect(); source?.disconnect(); analyser?.disconnect();
  stream?.getTracks().forEach((track) => track.stop());
  audioContext?.close();
  startButton.disabled = false; stopButton.disabled = true;
  setListening(false); setStatus("Microphone stopped.");
}

function speechThreshold() {
  return [0.1, 0.09, 0.08, 0.07, 0.06, 0.05, 0.04, 0.025, 0.005][Number(sensitivity.value) - 1];
}
