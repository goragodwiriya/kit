/** What tests get as '@playwright/test': the same, but what goes wrong in the page unseen is told with the result */
const real = require('../node_modules/@playwright/test');

exports.test = real.test.extend({
  problems: [async ({page}, use, info) => {
    const {watch} = await import('./shared.mjs');
    const problems = watch(page);
    await use(problems);
    if (problems.length) await info.attach('problems', {body: problems.join('\n'), contentType: 'text/plain'});
  }, {auto: true}]
});
exports.default = exports.test;
exports.expect = real.expect;
exports.devices = real.devices;
exports.request = real.request;
exports.chromium = real.chromium;
exports.mergeTests = real.mergeTests;
exports.mergeExpects = real.mergeExpects;
exports.defineConfig = real.defineConfig;
