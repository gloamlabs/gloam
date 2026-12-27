import { Image } from 'expo-image';
import { View } from 'react-native';

import type { ReactNode } from 'react';

import { HoldingRow } from '@/components/HoldingRow';
import { Icon } from '@/components/Icon';
import { NetworkLogo } from '@/components/NetworkLogo';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { tokenLogo } from '@/money/tokenLogo';
import { usePalette } from '@/theme';

export type NetworkChoice<Id> = {
  id: Id;
  name: string;
  logo: number;
  /** The coin it is in there: its logo and name stand at the right. Several: their logos do. */
  coin?: string | readonly string[];
  sub?: string;
};
export type NetworkGroup<Id> = { label?: string; rows: readonly NetworkChoice<Id>[] };

/**
 * One question, every network that answers it: where money comes from, or where it lands. The
 * question on the margin, then the networks in groups, the way the wallet's own Network page
 * lists them. What makes one group different from the next is said once, over it.
 */
export function NetworkPage<Id extends string | number | null>({
  title,
  ask,
  say,
  stepKey,
  groups,
  value,
  onPick,
  onClose,
  onBack,
  children,
}: {
  title: string;
  ask: string;
  /** One line under the question. */
  say?: string;
  stepKey: string;
  groups: readonly NetworkGroup<Id>[];
  /** The one chosen now; left out when nothing is yet. */
  value?: Id;
  onPick: (id: Id) => void;
  onClose: () => void;
  onBack?: () => void;
  children?: ReactNode;
}) {
  const p = usePalette();
  return (
    <Tray page title={title} stepKey={stepKey} onClose={onClose} onBack={onBack}>
      <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
        {ask}
      </T>
      {say ? (
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          {say}
        </T>
      ) : null}
      {groups
        .filter((g) => g.rows.length)
        .map((g, at) => (
          <View key={g.label ?? at} style={{ marginTop: at === 0 && !g.label ? 14 : 22 }}>
            {g.label ? (
              <T size={13} weight="medium" tone="soft" accessibilityRole="header" style={{ marginBottom: 2 }}>
                {g.label}
              </T>
            ) : null}
            {g.rows.map((r) => {
              const on = value !== undefined && r.id === value;
              const coins = typeof r.coin === 'string' ? [r.coin] : (r.coin ?? []);
              return (
                <HoldingRow
                  key={`${r.id}`}
                  picture={<NetworkLogo name={r.name} logo={r.logo} />}
                  name={r.name}
                  sub={r.sub}
                  spoken={coins.join(' or ') || r.name}
                  on={on}
                  right={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={{ flexDirection: 'row' }}>
                        {coins.map((c, i) =>
                          tokenLogo(c) ? <Image key={c} source={tokenLogo(c)} style={{ width: 20, height: 20, borderRadius: 10, marginLeft: i ? -6 : 0, borderWidth: coins.length > 1 ? 1.5 : 0, borderColor: p.bg }} /> : null,
                        )}
                      </View>
                      {coins.length === 1 ? (
                        <T size={14} tone="soft">
                          {coins[0]}
                        </T>
                      ) : null}
                      {on ? <Icon name="check" size={18} color={p.text} /> : value === undefined ? <Icon name="chevron" size={16} color={p.textSoft} /> : null}
                    </View>
                  }
                  onPress={() => onPick(r.id)}
                />
              );
            })}
          </View>
        ))}
      {children}
    </Tray>
  );
}
