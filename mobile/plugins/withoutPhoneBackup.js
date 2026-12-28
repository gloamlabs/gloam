// Android copies an app's files to Google's backup, and to a new phone, unless told
// not to. The keys here never leave the phone, so the copy could not be opened there:
// the new phone would hold sealed records it can't read. The account's own sealed
// backup is what a new phone reads. (iOS: AsyncStorage keeps itself out of iCloud.)
const fs = require('node:fs');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');

const NAME = 'gloam_no_backup';
const everything = ['root', 'file', 'database', 'sharedpref', 'external'].map((d) => `    <exclude domain="${d}" path="." />`).join('\n');
const RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${everything}
  </cloud-backup>
  <device-transfer>
${everything}
  </device-transfer>
</data-extraction-rules>
`;

module.exports = (config) => {
  config = { ...config, android: { ...config.android, allowBackup: false } };
  config = withAndroidManifest(config, (c) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    app.$['android:allowBackup'] = 'false';
    // Android 12 and later copy between phones whatever allowBackup says.
    app.$['android:dataExtractionRules'] = `@xml/${NAME}`;
    return c;
  });
  return withDangerousMod(config, [
    'android',
    async (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, `${NAME}.xml`), RULES);
      return c;
    },
  ]);
};
