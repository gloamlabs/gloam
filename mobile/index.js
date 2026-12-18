// Turnkey's OTP encryption depends on @noble/hashes. It captures global crypto
// on first import, including when a wallet screen imports it before sign-in.
import './src/auth/polyfills';
import 'expo-router/entry';
