// Android takes a picture of the app as it leaves the screen, for the app switcher, before
// LockGate's glass is drawn: the balance stayed readable there. Android 13 and later can be
// told not to take it. Screenshots someone takes on purpose still work.
const { withMainActivity } = require('expo/config-plugins');

const CALL = 'setRecentsScreenshotEnabled(false)';
const AFTER = 'super.onCreate(null)';

module.exports = (config) =>
  withMainActivity(config, (c) => {
    const src = c.modResults.contents;
    if (src.includes(CALL)) return c;
    if (c.modResults.language !== 'kt' || src.split(AFTER).length !== 2) throw new Error('withoutRecentsPicture: MainActivity changed, so the app switcher would show the balance');
    c.modResults.contents = src.replace(AFTER, `${AFTER}\n    if (android.os.Build.VERSION.SDK_INT >= 33) ${CALL}`);
    return c;
  });
