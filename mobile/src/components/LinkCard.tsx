import { View } from 'react-native';

import { LinkCopyShare } from '@/components/LinkCopyShare';
import { Pick, PickIcon, Picks } from '@/components/Picks';

/**
 * A claim link on its receipt: how it stands on one line, the way to take it
 * back while nobody has used it, and Copy and Share while it is worth anything.
 */
export function LinkCard({ state, note, url, share, onTake }: { state: string; /** Under the state, in place of the link. */ note?: string; url: string; share: boolean; onTake?: () => void }) {
  return (
    <View style={{ marginTop: 18, gap: 10 }}>
      <Picks>
        <Pick first picture={<PickIcon name="link" />} title={state} sub={note ?? url.replace(/^https:\/\/(www\.)?/, '')} spoken={`Claim link. ${state}${note ? `. ${note}` : ''}`} />
        {onTake ? <Pick picture={<PickIcon name="down" />} title="Take it back" sub="While nobody has used it" spoken="Take back this link" hint="Shows it once more before anything moves" onPress={onTake} /> : null}
      </Picks>
      {share ? <LinkCopyShare link={url} bare /> : null}
    </View>
  );
}
