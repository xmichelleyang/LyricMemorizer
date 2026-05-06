# Agent instructions

## Always run the integration test after every change

After making any code change — and before declaring a task complete — run
**both** test suites:

```sh
npm test                  # unit tests (fast)
npm run test:integration  # integration tests (~60s, spawns the Whisper sidecar)
```

This is non-negotiable: run `npm run test:integration` after every change,
not just at the end of a task. The integration test
(`tests/integration/whisperThreeLines.test.ts`) drives the real
`python/whisper_runner.py` end-to-end and is the only thing that catches
regressions in the recognizer pipeline (PCM plumbing, VAD/threshold
changes, sidecar control protocol, etc.). Unit tests alone will not catch
these.

