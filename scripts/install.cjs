'use strict';
const { existsSync } = require('node:fs');
const path = require('node:path');
const platformTag = require('./platform.cjs');
const binary = path.resolve(__dirname, `../native/codex_tls.${platformTag()}.node`);
if (!existsSync(binary)) require('./build.cjs');
