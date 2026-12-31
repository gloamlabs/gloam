// From Android 15 a text view draws a line a hair wider than React Native measured it, so a line
// as wide as its own words lost the last one ("Bring your wallet" read "Bring your"). This has
// Android draw text at the width it was measured. Older Androids don't know the setting.
const { withAndroidStyles } = require('expo/config-plugins');

const STYLE = 'GloamText';
const set = (style, name, value) => {
  style.item = [...(style.item ?? []).filter((i) => i.$.name !== name), { $: { name }, _: value }];
};

module.exports = (config) =>
  withAndroidStyles(config, (c) => {
    const { resources } = c.modResults;
    const app = (resources.style ?? []).find((s) => s.$.name === 'AppTheme');
    if (!app) throw new Error('withoutCutWords: no AppTheme, so words would be cut off on Android 15 and later');
    let text = resources.style.find((s) => s.$.name === STYLE);
    if (!text) resources.style.push((text = { $: { name: STYLE, parent: 'Widget.AppCompat.TextView' }, item: [] }));
    set(text, 'android:useBoundsForWidth', 'false');
    set(app, 'android:textViewStyle', `@style/${STYLE}`);
    return c;
  });
