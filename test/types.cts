import api = require('codexrequest-node');
import https = require('codexrequest-node/https');
const req = api.https.get('https://localhost');
req.end();
new https.Agent().destroy();
