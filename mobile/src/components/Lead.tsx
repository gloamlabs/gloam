import { View } from 'react-native';

import { T } from '@/components/T';

/** What a page is for, in one short line, with at most one quiet line under it. */
export function Lead({ title, sub }: { title: string; sub?: string }) {
  return (
    <View style={{ paddingTop: 18, gap: 8, marginBottom: 18 }}>
      <T size={28} weight="medium" tight announce>
        {title}
      </T>
      {sub ? (
        <T size={14} tone="soft">
          {sub}
        </T>
      ) : null}
    </View>
  );
}
