// lodash.set 4.3.2 is the last release of the standalone package and is
// vulnerable to prototype pollution (GHSA-p6mc-m468-83gw). grpc-reflection-js
// still depends on it, so the root package.json overrides it with this module,
// which hands out the same function from lodash, where the bug is fixed.
module.exports = require('lodash/set');
