// Only the separately signed QA target uses this entry point.
import './src/auth/polyfills';
import { registerRootComponent } from 'expo';
import TestWallet from './src/money/device/lab/Wallet.native';
registerRootComponent(TestWallet);
