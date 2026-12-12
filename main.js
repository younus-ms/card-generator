'use strict';
/**
 * CardGen Unified - offline prepaid card generator.
 * Entry point: node main.js [--port 4200] [--data-dir ./data]
 */
const path = require('path');
const { startServer } = require('./src/server');

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}

const port = parseInt(arg('port', process.env.CARDGEN_PORT || '4200'), 10);
const dataDir = path.resolve(arg('data-dir', process.env.CARDGEN_DATA || path.join(__dirname, 'data')));

startServer({ port, dataDir })
  .then((info) => {
    const line = '='.repeat(58);
    console.log(line);
    console.log('  CardGen Unified 2.0 - offline card generator');
    console.log('  مولد كروت الشحن الموحّد - يعمل بدون إنترنت');
    console.log(line);
    console.log('  Open in your browser:  http://127.0.0.1:' + info.port);
    console.log('  Data folder:           ' + info.dataDir);
    console.log('  Stop:                  press Ctrl+C');
    console.log(line);
  })
  .catch((err) => {
    console.error('Failed to start:', err && err.message ? err.message : err);
    process.exit(1);
  });
