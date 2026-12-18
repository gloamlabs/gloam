const assert = require('node:assert/strict');
const configure = require('../app.config.js');
const { build } = require('../eas.json');
const config = require('../app.json').expo;

Object.assign(process.env, {
  GLOAM_PERSONAL_TEAM: '0',
  GLOAM_DEVICE_RELEASE: '0',
  EXPO_PUBLIC_STELLAR_TESTNET: '0',
  EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID: 'fixture-org',
  EXPO_PUBLIC_TURNKEY_AUTH_PROXY_CONFIG_ID: 'fixture-proxy',
  ...build.preview.env,
});
assert.equal(process.env.EXPO_PUBLIC_MONEY_SEND_LIVE, '0');
assert.equal(configure({ config }), config);
process.env.GLOAM_DEVICE_RELEASE = '1';
const rejected = () => assert.throws(() => configure({ config }), /Device release requires/);
rejected();
Object.assign(process.env, build.production.env);
for (const [key, bad] of Object.entries({
  EXPO_PUBLIC_MONEY_LIVE: '0',
  EXPO_PUBLIC_MONEY_SEND_LIVE: '0',
  EXPO_PUBLIC_STELLAR_TESTNET: '1',
  EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID: ' ',
  EXPO_PUBLIC_TURNKEY_AUTH_PROXY_CONFIG_ID: '',
})) {
  const saved = process.env[key];
  process.env[key] = bad;
  rejected();
  process.env[key] = saved;
}
for (const team of ['0', '1']) {
  process.env.GLOAM_PERSONAL_TEAM = team;
  const device = configure({ config: structuredClone(config) });
  assert.equal(device.updates.enabled, false);
  assert.notEqual(device.runtimeVersion, config.runtimeVersion);
  if (team === '1') assert.equal(device.ios.associatedDomains, undefined);
}
console.log('Device release checks passed for preview, invalid configurations and both signing modes.');

for (const team of ['0','1']) {
  process.env.GLOAM_PERSONAL_TEAM=team;
  const result=configure({config:structuredClone(config)});
  assert.equal(result.name,'Gloam Wallet');
  assert.equal(result.ios.bundleIdentifier,'trade.gloam.app');
  assert.equal(result.android.package,'trade.gloam.app');
  assert.equal(result.scheme,'gloam');
}
console.log('Gloam Wallet name and app identity verified.');
