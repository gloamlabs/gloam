import { Platform } from 'react-native';

import { FILE_MAX_BYTES } from './payrollFile';

const LISTS = ['text/csv', 'text/comma-separated-values', 'text/tab-separated-values', 'text/plain', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'];

/** The spreadsheet a person picks, read into memory. Null when they closed the picker. */
export async function pickList(): Promise<Uint8Array | null> {
  const { File } = await import('expo-file-system');
  const got = await File.pickFileAsync({ mimeTypes: LISTS });
  if (got.canceled) return null;
  const file = got.result;
  try {
    if (file.size > FILE_MAX_BYTES) throw new Error('That file is too big to be a list of people.');
    return await file.bytes();
  } finally {
    // iOS hands over a copy, with everyone's pay in it: it goes as soon as it is read. Elsewhere this is their own file.
    if (Platform.OS === 'ios') {
      try {
        file.delete();
      } catch {
        // The system clears its own copies too.
      }
    }
  }
}
