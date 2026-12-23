import { Linking, Platform } from 'react-native';

/**
 * A page of gloam.trade (help, terms) opened over the app, so closing it comes
 * straight back. The phone's own browser shows it and Gloam can't read it. A
 * build without that module opens the browser app instead.
 */
export async function openPage(url: string): Promise<void> {
  if (Platform.OS !== 'web') {
    try {
      const { openBrowserAsync, WebBrowserPresentationStyle } = await import('expo-web-browser');
      await openBrowserAsync(url, { presentationStyle: WebBrowserPresentationStyle.PAGE_SHEET });
      return;
    } catch {
      // Falls through to the browser app.
    }
  }
  await Linking.openURL(url).catch(() => {});
}
