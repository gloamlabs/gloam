// A free Apple ID (personal team) can't sign App Groups, push, associated domains
// or Sign in with Apple. With GLOAM_PERSONAL_TEAM=1 the build leaves those out, so
// it installs on your own phone: email sign-in, Face ID and local alerts still work;
// Live Activities, Apple sign-in and passkeys wait for the paid team.
const { withEntitlementsPlist } = require('expo/config-plugins');

const PAID_ONLY = [
  'aps-environment',
  'com.apple.security.application-groups',
  'com.apple.developer.associated-domains',
  'com.apple.developer.applesignin',
];

// Modules that are installed add their entitlements on their own, so strip them last.
const withoutPaidEntitlements = (config) =>
  withEntitlementsPlist(config, (c) => {
    for (const key of PAID_ONLY) delete c.modResults[key];
    return c;
  });

module.exports = ({ config }) => {
  // A locally signed mainnet binary must never load the shared preview bundle.
  if (process.env.GLOAM_DEVICE_RELEASE === '1') {
    if (process.env.EXPO_PUBLIC_MONEY_LIVE !== '1' || process.env.EXPO_PUBLIC_MONEY_SEND_LIVE !== '1' ||
        process.env.EXPO_PUBLIC_STELLAR_TESTNET === '1' ||
        !process.env.EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID?.trim() || !process.env.EXPO_PUBLIC_TURNKEY_AUTH_PROXY_CONFIG_ID?.trim()) {
      throw new Error('Device release requires live wallet authentication, both money flags and no testnet.');
    }
    config = { ...config, runtimeVersion: '2-device', updates: { enabled: false } };
  }
  if (process.env.GLOAM_PERSONAL_TEAM !== '1') return config;
  const drop = new Set(['expo-widgets', 'expo-notifications']);
  const { usesAppleSignIn, associatedDomains, ...ios } = config.ios ?? {};
  return withoutPaidEntitlements({
    ...config,
    ios,
    plugins: (config.plugins ?? []).filter((p) => !drop.has(Array.isArray(p) ? p[0] : p)),
  });
};
