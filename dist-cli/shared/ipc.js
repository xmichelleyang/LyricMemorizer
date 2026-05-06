"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.IPC_WHISPER = exports.IPC = void 0;
exports.IPC = {
    pickMp3: 'project:pickMp3',
    pickKaraoke: 'project:pickKaraoke',
    createProject: 'project:create',
    listProjects: 'project:list',
    loadProject: 'project:load',
    deleteProject: 'project:delete',
    saveAlignment: 'project:saveAlignment',
    searchLyrics: 'lyrics:search',
    fetchLyrics: 'lyrics:fetch',
    runDemucs: 'sidecar:demucs',
    runAlign: 'sidecar:align',
    runOffset: 'sidecar:offset',
    saveSession: 'session:save',
    exportSessionReport: 'session:export',
    listSessions: 'session:list',
    readSession: 'session:read',
    getSettings: 'settings:get',
    setSettings: 'settings:set',
    preflight: 'preflight:check',
    downloadVoskModel: 'vosk:download',
    readVoskModelBytes: 'vosk:readBytes',
    sidecarProgress: 'sidecar:progress',
    whisperStart: 'whisper:start',
    whisperStop: 'whisper:stop',
    whisperPushPcm: 'whisper:pushPcm',
    whisperReset: 'whisper:reset',
    whisperIsReady: 'whisper:isReady',
    whisperUse: 'whisper:use',
    whisperRelease: 'whisper:release',
    whisperApplyEngine: 'whisper:applyEngine'
};
/** Renderer-bound channels (main → renderer events). */
exports.IPC_WHISPER = {
    ready: 'whisper:event:ready',
    word: 'whisper:event:word',
    error: 'whisper:event:error',
    overloaded: 'whisper:event:overloaded',
    reset: 'whisper:event:reset'
};
