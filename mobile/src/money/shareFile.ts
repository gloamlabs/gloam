import { Platform, Share } from 'react-native';

const FOLDER = 'gloam-share';

/** Deletes what was made to be shared. It holds what people are paid, so it never stays longer than the page it came from. */
export async function clearShared(): Promise<void> {
  if (Platform.OS === 'web') return;
  const { Directory, Paths } = await import('expo-file-system');
  const at = new Directory(Paths.cache, FOLDER);
  if (at.exists) at.delete();
}

/** Hands a text file to the share sheet: mail it, save it, or open it in another app. */
export async function shareFile(name: string, text: string): Promise<void> {
  // Android's share sheet takes no file from here yet, so it gets the words.
  if (Platform.OS !== 'ios') {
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
  await Share.share({ url: file.uri });
}
