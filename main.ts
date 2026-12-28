// Sandbox entrypoint: hand the bind receipt to the scorer, nothing else.
// The live bot (driver.mjs) runs on the entrant's own machine; the grading
// sandbox is network-isolated and only reads /output/PREDICTED.json.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('/output', { recursive: true });
copyFileSync('/bot/PREDICTED.json', '/output/PREDICTED.json');
