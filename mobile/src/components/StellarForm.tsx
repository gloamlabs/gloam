import { type ComponentRef, createContext, useCallback, useContext, useRef } from 'react';
import { Keyboard, ScrollView, TextInput, View, type ScrollViewProps, type TextInputProps } from 'react-native';

import { usePalette } from '@/theme';
import { Button } from './Button';
import { useKeyboardHeight } from './useKeyboardLift';

const Focus = createContext<(field: ComponentRef<typeof TextInput> | null) => void>(() => {});

export function StellarInput(props: TextInputProps) {
  const focus = useContext(Focus);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  return <TextInput {...props} ref={input} onFocus={() => focus(input.current)} onBlur={() => focus(null)} />;
}

export function StellarForm(props: ScrollViewProps) {
  const keyboard = useKeyboardHeight();
  const p = usePalette();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const field = useRef<ComponentRef<typeof TextInput> | null>(null);
  const offset = useRef(0);
  const reveal = useCallback(() => {
    requestAnimationFrame(() => {
      const input = field.current;
      if (!input?.isFocused()) return;
      scroll.current?.measureInWindow((_, top, _w, height) => {
        input.measureInWindow((_x, y, _width, h) => {
          if (input !== field.current || height <= h) return;
          // Keep the next action visible even when switching keyboard types.
          const bottom = top + height - Math.min(120, height - h - 12);
          const delta = y < top + 12 ? y - top - 12 : Math.max(0, y + h - bottom);
          if (delta) scroll.current?.scrollTo({ y: Math.max(0, offset.current + delta), animated: true });
        });
      });
    });
  }, []);
  return (
    <Focus.Provider value={input => { field.current = input; if (input) reveal(); }}>
      <View style={{ flex: 1, paddingBottom: keyboard, backgroundColor: p.bg }}>
        <ScrollView {...props} ref={scroll} keyboardDismissMode="on-drag" scrollEventThrottle={16}
          onLayout={reveal} onScroll={e => { offset.current = e.nativeEvent.contentOffset.y; }} />
        {keyboard > 0 && <View style={{ alignSelf: 'flex-end' }}><Button kind="quiet" label="Done" onPress={Keyboard.dismiss} /></View>}
      </View>
    </Focus.Provider>
  );
}
