'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');

const [zipPath = 'dist/ccu-extension.zip', keyPath] = process.argv.slice(2);
const key = crypto.createPrivateKey(keyPath ? fs.readFileSync(keyPath) : process.env.CCU_RELEASE_PRIVATE_KEY);
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Release signing requires an Ed25519 key');
fs.writeFileSync(zipPath + '.sig', crypto.sign(null, fs.readFileSync(zipPath), key));
