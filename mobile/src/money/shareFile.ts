import { Platform, Share } from 'react-native';

const FOLDER = 'gloam-share';

/** Deletes what was made to be shared. It holds what people are paid, so it never stays longer than the page it came from. */
export async function clearShared(): Promise<void> {
  if (Platform.OS === 'web') return;
  const { Directory, Paths } = await import('expo-file-system');
  const at = new Directory(Paths.cache, FOLDER);
  if (at.exists) at.delete();
}

/** Hands a CSV file to the share sheet: mail it, save it, or open it in another app. */
export async function shareFile(name: string, text: string): Promise<void> {
  if (Platform.OS === 'web') {
    await Share.share({ message: text, title: name });
    return;
  }
  const { Directory, File, Paths } = await import('expo-file-system');
  await clearShared();
  const at = new Directory(Paths.cache, FOLDER);
  at.create({ intermediates: true });
  const file = new File(at, name);
  file.create();
  await file.write(text);
  // React Native's own share sheet takes a file on iPhone only.
  if (Platform.OS === 'android') {
    const { shareAsync } = await import('expo-sharing');
    await shareAsync(file.uri, { mimeType: 'text/csv', dialogTitle: name });
    return;
  }
  await Share.share({ url: file.uri });
}
