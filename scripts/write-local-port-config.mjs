import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLocalPorts, root } from './local-ports.mjs';

const ports = readLocalPorts();
const outputDirectory = resolve(root, '.azurite/run');
const outputPath = resolve(outputDirectory, 'local-ports.env');

mkdirSync(outputDirectory, { recursive: true });
writeFileSync(outputPath, `${Object.entries(ports).map(([key, value]) => `${key}=${value}`).join('\n')}\n`);
