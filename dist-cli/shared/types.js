"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ASR_MAX_LATENCY_MS = exports.DEFAULT_SETTINGS = void 0;
exports.DEFAULT_SETTINGS = {
    toleranceMsAuto: 400,
    toleranceMsKaraoke: 700,
    fuzzyThreshold: 0.8,
    preferredMicDeviceId: null,
    countdownSeconds: 3,
    voskModelUrl: '',
    lineMatchThreshold: 0.8,
    asrEngine: 'whisper',
    whisperModel: 'base.en',
    whisperCompute: 'int8',
    whisperLyricPrompt: false,
    micEchoCancellation: false,
    micNoiseSuppression: false,
    micAutoGainControl: false
};
/**
 * Approximate worst-case ASR emission latency (ms) for each engine. Used by
 * `LineScheduler.asrMaxLatencyMs` to delay line resolution so batched
 * Whisper output isn't dropped before the words arrive.
 */
exports.ASR_MAX_LATENCY_MS = {
    vosk: 0,
    whisper: 8000
};
