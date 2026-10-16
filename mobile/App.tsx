// Marginalia iOS shell: hosts the reader UI (bundled into web/page.ts) in a WKWebView whose
// origin is the vault server, so /api/ calls and IndexedDB behave as in the PWA.
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, StyleSheet, useColorScheme, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import page from './web/page';

const DEFAULT_SERVER = 'http://100.120.4.71:8787';
const SERVER_KEY = 'marginalia.server';

const normalize = (url: string) => url.trim().replace(/\/+$/, '');

export default function App() {
  const dark = useColorScheme() === 'dark';
  const background = { backgroundColor: dark ? '#0d1117' : '#FAF9F6' };
  const [server, setServer] = useState<string | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(SERVER_KEY)
      .then(s => setServer(s || DEFAULT_SERVER))
      .catch(() => setServer(DEFAULT_SERVER));
  }, []);

  const onMessage = useCallback(async (e: WebViewMessageEvent) => {
    let msg: { type?: string; text?: string; url?: string };
    try { msg = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (msg.type === 'copy' && typeof msg.text === 'string') {
      await Clipboard.setStringAsync(msg.text);
    } else if (msg.type === 'setServer' && msg.url) {
      const url = normalize(msg.url);
      if (!/^https?:\/\/[^/]+$/.test(url)) return Alert.alert('Server address', 'Use the form http://100.x.y.z:8787');
      await AsyncStorage.setItem(SERVER_KEY, url);
      setServer(url); // new baseUrl → the page reloads against the new origin
    }
  }, []);

  if (!server) return <View style={[styles.fill, background]} />;

  return (
    <View style={[styles.fill, background]}>
      <StatusBar style="auto" />
      <WebView
        key={server}
        style={[styles.fill, background]}
        source={{ html: page, baseUrl: server + '/' }}
        originWhitelist={['*']}
        onMessage={onMessage}
        // Draw under the notch; the page's CSS pads with env(safe-area-inset-*).
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        keyboardDisplayRequiresUserAction={false}
        allowsLinkPreview={false}
        setSupportMultipleWindows={false}
        decelerationRate="normal"
        // Links that leave the vault open in Safari instead of replacing the reader.
        onShouldStartLoadWithRequest={req => {
          if (req.url.startsWith(server) || req.url.startsWith('about:') || req.url.startsWith('data:')) return true;
          Linking.openURL(req.url);
          return false;
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
