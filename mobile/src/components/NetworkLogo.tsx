import { Image } from 'expo-image';
import { View } from 'react-native';

/** A network's logo as a tile. Base's is a small square in an empty picture, so it is drawn larger to fill its own. */
export function NetworkLogo({ name, logo, size = 40, radius = 12 }: { name: string; logo: number; size?: number; radius?: number }) {
  const drawn = name === 'Base' ? size * 1.56 : size;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
      <Image source={logo} style={{ width: drawn, height: drawn }} />
    </View>
  );
}
