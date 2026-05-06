"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.pythonExecutable = pythonExecutable;
exports.pythonScript = pythonScript;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/** CLI-side mirror of electron/sidecar/python.ts (no electron import). */
function pythonExecutable() {
    const override = process.env.LYRIC_PYTHON;
    if (override)
        return override;
    const isWin = process.platform === 'win32';
    const venvRel = isWin
        ? path.join('python', '.venv', 'Scripts', 'python.exe')
        : path.join('python', '.venv', 'bin', 'python');
    const roots = [
        path.resolve(__dirname, '..', '..'),
        path.resolve(__dirname, '..'),
        process.cwd()
    ];
    for (const root of roots) {
        const candidate = path.join(root, venvRel);
        if (fs.existsSync(candidate))
            return candidate;
    }
    return isWin ? 'python.exe' : 'python';
}
function pythonScript(name) {
    const roots = [
        path.resolve(__dirname, '..', '..', 'python'),
        path.resolve(__dirname, '..', 'python'),
        path.resolve(process.cwd(), 'python')
    ];
    for (const root of roots) {
        const candidate = path.join(root, name);
        if (fs.existsSync(candidate))
            return candidate;
    }
    return path.resolve(process.cwd(), 'python', name);
}
