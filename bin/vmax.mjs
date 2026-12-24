#!/usr/bin/env node
// SQLite in Node still announces itself as experimental. Other warnings stay.
const print = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (w) => w.name === 'ExperimentalWarning' || print.forEach((show) => show(w)));
await import('../dist/cli.js');
